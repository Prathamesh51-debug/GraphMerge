import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { redpandaEvidence } from "../src/redpanda.mjs";
import { command } from "../src/workflow.mjs";
import { withRedpandaMerge } from "./redpanda-replay.mjs";

const [oldPath, newPath] = process.argv.slice(2);
if (process.argv.length !== 4) {
  throw new Error("Usage: npm run verify:formatter -- PATH_TO_BUF_1_65_0 PATH_TO_BUF_1_71_0");
}
const binaries = { "1.65.0": resolve(oldPath), "1.71.0": resolve(newPath) };
const readProto = async (path) => (await readFile(path, "utf8")).replaceAll("\r\n", "\n");
for (const [version, binary] of Object.entries(binaries)) {
  const { stdout } = await command(binary, ["--version"], process.cwd());
  assert.equal(stdout.trim(), version, `Expected Buf ${version} at ${binary}.`);
}

await withRedpandaMerge(async ({ directory, git, left, right, tree }) => {
  const cases = [
    { label: "original-pin-pr", revision: left, version: "1.65.0", expectedChanges: 0 },
    { label: "original-upgrade-pr", revision: right, version: "1.71.0", expectedChanges: 0 },
    { label: "combined-tree-with-ci-pin", revision: tree, version: "1.65.0", expectedChanges: 37 },
    { label: "combined-tree-with-taskfile-version", revision: tree, version: "1.71.0", expectedChanges: 0 },
    { label: "landed-commit", revision: redpandaEvidence.failure.commit, version: "1.65.0", expectedChanges: 37 },
    { label: "upstream-fix", revision: redpandaEvidence.fix.commit, version: "1.71.0", expectedChanges: 0 },
  ];
  const results = [];
  for (const { label, revision, version, expectedChanges } of cases) {
    const cwd = join(directory, label);
    await mkdir(cwd);
    const { stdout } = await git("ls-tree", "-r", "-z", revision, "--", "proto/");
    const files = stdout.split("\0").filter((entry) => entry.endsWith(".proto")).map((entry) => {
      const match = /^100644 blob [a-f0-9]{40}\t(proto\/[\w./-]+\.proto)$/.exec(entry);
      assert.ok(match, "The replay expects ordinary committed proto files.");
      return match[1];
    });
    assert.equal(files.length, 61, label);
    const archive = "source.tar";
    await git("archive", "--format=tar", `--output=${join(cwd, archive)}`, revision, "--", ...files);
    await command("tar", ["-xf", archive], cwd);
    const originals = await Promise.all(files.map((file) => readProto(join(cwd, file))));
    await command(binaries[version], ["format", "proto", "--write"], cwd, {
      env: { ...process.env, BUF_CACHE_DIR: join(directory, "buf-cache") },
      timeout: 60_000,
    });
    const formatted = await Promise.all(files.map((file) => readProto(join(cwd, file))));
    const changedFiles = files.filter((_, index) => originals[index] !== formatted[index]);
    assert.equal(changedFiles.length, expectedChanges, `${label} with Buf ${version}`);
    results.push({ label, revision, version, checkedFiles: files.length, changedFiles });
  }
  console.log(JSON.stringify({ result: "verified", tree, results }, null, 2));
});
