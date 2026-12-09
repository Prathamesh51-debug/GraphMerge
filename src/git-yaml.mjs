import { LineCounter, parseDocument } from "yaml";

const manifests = ["Taskfile.yml", "taskfile.yml", "Taskfile.yaml", "taskfile.yaml"];
const blob = /^100(?:644|755) blob \w+\t(.+)$/;

export async function findManifest(git, revision) {
  const { stdout } = await git("ls-tree", revision, "--", ...manifests);
  const files = new Set(stdout.split(/\r?\n/).filter(Boolean).map((line) => line.split("\t")[1]));
  const names = manifests.filter((file) => files.has(file));
  if (names.length > 1) throw new Error("Multiple root Taskfiles make the workflow entry ambiguous.");
  return names[0];
}

export async function findWorkflows(git, revision) {
  const { stdout } = await git("ls-tree", "-r", "-z", "--name-only", revision, "--", ".github/workflows/");
  return stdout.split("\0").filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file));
}

export async function readGitText(git, revision, file, optional = false) {
  const { stdout: tree } = await git("ls-tree", revision, "--", file);
  if (!tree.trim() && optional) return undefined;
  if (blob.exec(tree.trimEnd())?.[1] !== file) throw new Error(`Expected a committed regular file at ${file}.`);
  const { stdout } = await git("show", `${revision}:${file}`);
  return stdout;
}

export async function readGitYaml(git, revision, file, optional = false) {
  const stdout = await readGitText(git, revision, file, optional);
  if (stdout === undefined) return undefined;
  const lineCounter = new LineCounter();
  const document = parseDocument(stdout, { lineCounter });
  if (document.errors.length) throw new Error(`Invalid YAML in ${file}.`);
  return {
    value: document.toJS({ maxAliasCount: 20 }),
    line(path) {
      const offset = document.getIn(path, true)?.range?.[0];
      if (offset !== undefined) return lineCounter.linePos(offset).line;
    },
  };
}
