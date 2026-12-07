import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectRevision } from "./graph.mjs";
import { command, executable, expandWorkflow } from "./workflow.mjs";

export async function reviewMerge({ repo, base, left, right, entry, validate, publish, relate }) {
  if (![entry, validate, publish].every(Boolean) || validate === publish) {
    throw new Error("Specify an entry task and distinct, exact validation and publish commands.");
  }
  const directory = await mkdtemp(join(tmpdir(), "graph-merge-review-"));
  try {
    const clone = join(directory, "repository");
    const source = resolve(repo);
    const git = (cwd, ...args) => command("git", [
      "-c", "core.hooksPath=disabled-graph-merge-hooks", ...args,
    ], cwd);
    const commits = await Promise.all([base, left, right].map(async (ref) =>
      (await git(source, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`)).stdout.trim()));
    await git(directory, "clone", "--bare", "--no-local", "--", source, clone);
    const [baseId, leftId, rightId] = commits;
    const { stdout: actualBase } = await git(clone, "merge-base", "--all", leftId, rightId);
    if (actualBase.trim() !== baseId) throw new Error("The selected base must be the branches’ single Git merge base.");
    let tree;
    try {
      tree = (await git(clone, "merge-tree", "--write-tree", leftId, rightId)).stdout.trim();
    } catch (error) {
      if (error.code === 1) throw new Error("Git reports a merge conflict. Resolve it before reviewing the merged workflow.");
      throw error;
    }
    const workflow = { directory, inspect: (revision) => expandWorkflow(async (file) => {
      const { stdout } = await git(clone, "show", `${revision}:${file}`);
      try {
        return JSON.parse(stdout);
      } catch {
        throw new Error(`Use JSON-compatible YAML in ${file} for this analyzer.`);
      }
    }, {
      entries: { [entry]: entry },
      commandLabel: (item) => item.trim() === item && item && !/[\r\n]|\{\{|\}\}/.test(item) ? item : undefined,
    }) };
    const references = await Promise.all(commits.map(workflow.inspect));
    const checks = {};
    for (const [name, revision] of Object.entries({ base: baseId, left: leftId, right: rightId, merged: tree })) {
      const result = await inspectRevision(workflow, relate, revision, references, { validate, publish });
      const reachesPublish = result.paths[entry].some((event) => event.kind === "command" && event.step === publish);
      checks[name] = {
        status: result.violations.length ? "violation" : reachesPublish ? "covered" : "publish-unreachable",
        violations: result.violations,
      };
    }
    return {
      entry, validate, publish,
      mergeOnly: checks.merged.status === "violation"
        && [checks.base, checks.left, checks.right].every(({ status }) => status !== "violation"),
      checks,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const input = process.argv.slice(2);
  if (input.length !== 7) {
    console.error('Usage: npm run review -- REPO BASE LEFT RIGHT ENTRY "VALIDATE COMMAND" "PUBLISH COMMAND"');
    process.exitCode = 2;
  } else {
    const [repo, base, left, right, entry, validate, publish] = input;
    try {
      const report = await reviewMerge({ repo, base, left, right, entry, validate, publish,
        relate: executable(process.env.RELATE_BIN, "relate") });
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.checks.merged.status === "violation" ? 1 : report.checks.merged.status === "covered" ? 0 : 2;
    } catch (error) {
      console.error(error.stderr?.trim() || error.message);
      process.exitCode = 2;
    }
  }
}
