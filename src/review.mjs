import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkBufVersion, validateBufPolicy } from "./buf-version.mjs";
import { findManifest, readGitYaml } from "./git-yaml.mjs";
import { checkTaskEntry } from "./task-entry.mjs";
import { inspectRevision } from "./graph.mjs";
import { command, executable, expandWorkflow } from "./workflow.mjs";

export async function listRepositoryBranches(input) {
  if (typeof input !== "string" || !isAbsolute(input) || /^(?:\\\\|\/\/)/.test(input)) {
    throw new Error("Enter the absolute path of a local Git working tree.");
  }
  let repo, refs;
  try {
    repo = (await command("git", ["rev-parse", "--show-toplevel"], input)).stdout.trim();
    refs = (await command("git", ["for-each-ref", "--format=%(refname:short)", "refs/heads/"], repo)).stdout;
  } catch {
    throw new Error("Git could not read that working tree. Check the folder and its permissions.");
  }
  return { repo, branches: refs.split(/\r?\n/).filter(Boolean) };
}

export async function reviewMerge({
  repo, base, left, right, entry, validate, publish, goArchive = false, bufVersion, bufVersionRepair, exportBufGraph, taskEntry, relate,
}) {
  const workflowPolicy = bufVersion ?? taskEntry;
  if (workflowPolicy) validateBufPolicy(workflowPolicy);
  if (taskEntry?.task.includes(":")) throw new Error("Task entry checks require a root Taskfile task.");
  if (!workflowPolicy && (!entry || (!goArchive && (![validate, publish].every(Boolean) || validate === publish)))) {
    throw new Error("Specify an entry task and distinct, exact validation and publish commands.");
  }
  const directory = await mkdtemp(join(tmpdir(), "graph-merge-review-"));
  let failed = false;
  try {
    const clone = join(directory, "repository");
    const source = resolve(repo);
    const git = (cwd, ...args) => command("git", [
      "-c", "core.hooksPath=disabled-graph-merge-hooks", ...args,
    ], cwd);
    const [leftId, rightId] = await Promise.all([left, right].map(async (ref) =>
      (await git(source, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`)).stdout.trim()));
    let baseIds;
    try {
      const { stdout } = await git(source, "merge-base", "--all", leftId, rightId);
      baseIds = stdout.trim().split(/\s+/);
    } catch (error) {
      if (error.code === 1) throw new Error("Git found no common merge base in the available history.");
      throw error;
    }
    if (base && base !== "auto") {
      if (baseIds.length > 1) throw new Error("Git found multiple merge bases. Use auto to review all of them.");
      const selected = (await git(source, "rev-parse", "--verify", "--end-of-options", `${base}^{commit}`)).stdout.trim();
      if (selected !== baseIds[0]) throw new Error("The selected revision is not the single Git merge base.");
    }
    const commits = [...baseIds, leftId, rightId];
    await git(directory, "clone", "--bare", "--no-local", "--", source, clone);
    let tree;
    try {
      tree = (await git(clone, "merge-tree", "--write-tree", leftId, rightId)).stdout.trim();
    } catch (error) {
      if (error.code === 1) throw new Error("Git reports a merge conflict. Resolve it before reviewing the merged workflow.");
      throw error;
    }
    const readObjects = (...args) => git(clone, ...args);
    const workflow = {
      directory,
      async inspect(revision) {
        const manifestFile = await findManifest(readObjects, revision);
        if (!manifestFile) return { paths: {}, declarations: [] };
        return expandWorkflow(async (file) => (await readGitYaml(readObjects, revision, file)).value, {
          manifestFile,
          entries: { [entry]: entry },
          commandLabel: (item) => item.trim() || undefined,
          staticReview: true,
          allowMissingEntries: true,
        });
      },
    };
    const references = [];
    if (!workflowPolicy) {
      for (const commit of commits) references.push(await workflow.inspect(commit));
    }
    let graph;
    async function check(revision, captureGraph = false) {
      if (workflowPolicy) {
        const inspect = bufVersion ? checkBufVersion : checkTaskEntry;
        const { store, ...report } = await inspect({
          ...workflowPolicy, directory, relate, manifestFile: await findManifest(readObjects, revision),
          read: (file) => readGitYaml(readObjects, revision, file, true), captureGraph,
        });
        if (store) graph = await readFile(store);
        return report;
      }
      const result = await inspectRevision(workflow, relate, revision, references, { validate, publish, goArchive });
      const events = result.paths[entry];
      if (goArchive) {
        const archives = result.archives;
        const status = !events ? "entry-unavailable" : ["violation", "inconclusive", "covered"]
          .find((name) => archives.some((archive) => archive.status === name)) ?? "no-archive";
        return { status, archives };
      }
      if (!events) return { status: "entry-unavailable", violations: [], checkpoints: [], calls: [], resolvedCommands: [] };
      const commands = events.filter(({ kind }) => kind === "command");
      const publication = commands.filter(({ step }) => step === publish);
      const uncertain = ({ target }) => {
        const position = Number(target.slice(target.lastIndexOf(":") + 1)) - 1;
        const pending = [...events[position].predecessors];
        const visited = new Set();
        for (const before of pending) {
          if (before < 0 || visited.has(before)) continue;
          visited.add(before);
          const { kind, step, cacheable, predecessors } = events[before];
          if (kind === "command" && (step.includes("{{") || (step === validate && cacheable))) return true;
          pending.push(...predecessors);
        }
        return false;
      };
      const definite = result.violations.some((violation) => !uncertain(violation));
      const unknown = result.violations.length || (!publication.length && commands.some(({ step }) => step.includes("{{")));
      return {
        status: definite ? "violation" : unknown ? "inconclusive" : publication.length ? "covered" : "publish-unreachable",
        violations: result.violations,
        checkpoints: commands.filter(({ step }) => step === validate || step === publish),
        calls: events.filter(({ kind }) => kind === "call"),
        resolvedCommands: commands.filter(({ step, rendered }) => step !== rendered),
      };
    }
    const bases = [];
    for (const revision of baseIds) bases.push({ revision, ...await check(revision) });
    const statuses = new Set(bases.map(({ status }) => status));
    const baseCheck = bases.length === 1 ? bases[0]
      : { status: statuses.size === 1 ? bases[0].status : "mixed" };
    const checks = { base: baseCheck, left: await check(leftId), right: await check(rightId),
      merged: await check(tree, exportBufGraph === "merged") };
    const earlier = [...bases, checks.left, checks.right];
    let findings;
    if (workflowPolicy) {
      const identity = (violation) => JSON.stringify(bufVersion
        ? [violation.githubActions.job, violation.githubActions.step, violation.githubActions.version, violation.taskfile.version]
        : violation.trace.map(({ kind, file, name }) => [kind, file, name]));
      const known = earlier.map(({ violations }) => new Set(violations.map(identity)));
      findings = checks.merged.violations.map((violation) => {
        const key = identity(violation);
        const foundIn = {
          bases: bases.filter((_, index) => known[index].has(key)).map(({ revision }) => revision),
          left: known[bases.length].has(key),
          right: known[bases.length + 1].has(key),
        };
        const seen = foundIn.bases.length || foundIn.left || foundIn.right;
        return { foundIn, status: seen ? "existing" : earlier.some(({ status }) => status === "inconclusive") ? "unknown" : "new" };
      });
    }
    let repair;
    if (bufVersion && bufVersionRepair) {
      const upstreamCommit = (await git(clone, "rev-parse", "--verify", "--end-of-options", `${bufVersionRepair}^{commit}`)).stdout.trim();
      const { stdout: patch } = await git(clone, "diff", "--no-ext-diff", "--no-textconv", "--binary",
        `${upstreamCommit}^`, upstreamCommit, "--", bufVersion.workflow);
      if (!patch) throw new Error("The upstream commit does not change this workflow.");
      const patchFile = join(directory, "upstream.patch");
      await writeFile(patchFile, patch);
      await git(clone, "read-tree", tree);
      await git(clone, "apply", "--cached", "--whitespace=nowarn", patchFile);
      const repairedTree = (await git(clone, "write-tree")).stdout.trim();
      repair = { upstreamCommit, tree: repairedTree, check: await check(repairedTree, exportBufGraph === "repaired") };
    }
    return {
      ...(workflowPolicy ? { policy: bufVersion ? "buf-version" : "task-entry", ...workflowPolicy } : {
        entry, ...(goArchive ? { policy: "go-archive", platform: "linux-arm64", scenario: "Go installation required" }
          : { validate, publish }),
      }), bases, mergedTree: tree,
      mergeOnly: checks.merged.status === "violation"
        && earlier.every(({ status }) =>
          ["covered", "publish-unreachable", "entry-unavailable", "no-archive", "unpinned"].includes(status)),
      checks, ...(findings ? { findings } : {}), ...(repair ? { repair } : {}), ...(graph ? { bufGraph: graph } : {}),
    };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch (cleanupError) {
      if (!failed) throw cleanupError;
      process.emitWarning(`The temporary review directory could not be removed: ${cleanupError.code}`);
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const input = process.argv.slice(2);
  const bufVersion = input[4] === "--buf-version" ? { task: input[5], workflow: input[6] } : undefined;
  const taskEntry = input[4] === "--task-entry" ? { task: input[5], workflow: input[6] } : undefined;
  const goArchive = !bufVersion && !taskEntry && input[5] === "--go-archive";
  if (input.length !== 7 || (goArchive && input[6] !== "linux-arm64")) {
    console.error('Usage: npm run review -- REPO AUTO_OR_BASE LEFT RIGHT ENTRY "VALIDATE COMMAND" "PUBLISH COMMAND"');
    console.error("       npm run review -- REPO AUTO_OR_BASE LEFT RIGHT ENTRY --go-archive linux-arm64");
    console.error("       npm run review -- REPO AUTO_OR_BASE LEFT RIGHT --buf-version INSTALL_TASK WORKFLOW");
    console.error("       npm run review -- REPO AUTO_OR_BASE LEFT RIGHT --task-entry TASK WORKFLOW");
    process.exitCode = 2;
  } else {
    const [repo, base, left, right, entry, validate, publish] = input;
    try {
      const report = await reviewMerge({ repo, base, left, right, entry, validate, publish, goArchive, bufVersion, taskEntry,
        relate: executable(process.env.RELATE_BIN, "relate") });
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.checks.merged.status === "violation" ? 1 : report.checks.merged.status === "covered" ? 0 : 2;
    } catch (error) {
      console.error(error.stderr?.trim() || error.message);
      process.exitCode = 2;
    }
  }
}
