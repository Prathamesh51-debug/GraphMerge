import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listRepositoryBranches, reviewMerge } from "../src/review.mjs";
import { command, executable } from "../src/workflow.mjs";

test("review finds a merge-only publication on an independently defined workflow", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "graph-review-test-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => command("git", [
    "-c", "user.name=Graph Merge Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", ...args,
  ], repo);
  const manifest = (file, contents) => writeFile(join(repo, file), JSON.stringify({ version: "3", ...contents }));
  const validate = "check-inventory";
  const publish = "export-inventory";
  await git("init", "-b", "base");
  await manifest("Taskfile.yml", {
    includes: { exports: { taskfile: "./export.yml", flatten: true } },
    tasks: { inventory: { cmds: [{ task: "full" }] }, full: { cmds: [validate, publish] } },
  });
  await manifest("export.yml", { tasks: { cached: { cmds: [validate, publish] } } });
  await git("add", ".");
  await git("commit", "-m", "Create inventory workflow");
  await git("switch", "-c", "cache");
  await manifest("Taskfile.yml", {
    includes: { exports: { taskfile: "./export.yml", flatten: true } },
    tasks: { inventory: { cmds: [{ task: "cached" }] }, full: { cmds: [validate, publish] } },
  });
  await git("commit", "-am", "Use cached output");
  await git("switch", "-c", "export-only", "base");
  await manifest("export.yml", { tasks: { cached: { cmds: [publish] } } });
  await git("commit", "-am", "Simplify cached export");
  const options = { repo, base: "base", left: "cache", right: "export-only", entry: "inventory", validate, publish,
    relate: executable(process.env.RELATE_BIN, "relate") };
  const head = (await git("rev-parse", "HEAD")).stdout;
  assert.deepEqual((await listRepositoryBranches(repo)).branches, ["base", "cache", "export-only"]);
  const report = await reviewMerge({ ...options, base: undefined });
  assert.equal(report.mergeOnly, true);
  assert.deepEqual(Object.values(report.checks).map(({ status }) => status), ["covered", "covered", "covered", "violation"]);
  assert.deepEqual(report.checks.merged.violations[0].trace.map(({ step }) => step), ["inventory", "cached", publish]);
  assert.equal((await git("rev-parse", "HEAD")).stdout, head);
  assert.equal((await git("status", "--porcelain")).stdout, "");
  assert.equal((await reviewMerge({ ...options, publish: "publish-something-else" })).checks.merged.status, "publish-unreachable");
  await assert.rejects(reviewMerge({ ...options, base: "cache" }), /single Git merge base/);

  await git("switch", "-c", "ordinary-yaml", "base");
  await git("mv", "Taskfile.yml", "Taskfile.yaml");
  await writeFile(join(repo, "Taskfile.yaml"), `version: '3'
env:
  MODE: ci
tasks:
  inventory:
    desc: Export inventory
    cmds:
      - task: check
      - export-inventory
      - 'echo {{.MODE}}'
  check:
    internal: true
    sources: [inventory.csv]
    generates: [validation.json]
    cmds:
      - check-inventory
  unrelated:
    deps: [check]
    cmds:
      - echo skipped
`);
  await git("commit", "-am", "Use standard YAML and source-based caching");
  const cached = await reviewMerge({ ...options, left: "base", right: "ordinary-yaml" });
  assert.equal(cached.checks.merged.status, "inconclusive");
  assert.equal(cached.checks.merged.checkpoints[0].cacheable, true);
  const internal = await reviewMerge({ ...options, left: "base", right: "ordinary-yaml", entry: "check" });
  assert.equal(internal.checks.merged.status, "entry-unavailable");

  await git("switch", "-c", "malformed", "base");
  await writeFile(join(repo, "Taskfile.yml"), "version: '3'\ntasks: [\n");
  await git("commit", "-am", "Add malformed YAML fixture");
  await assert.rejects(reviewMerge({ ...options, left: "base", right: "malformed" }), /Invalid YAML in Taskfile\.yml/);

  await git("switch", "-c", "parallel", "base");
  await writeFile(join(repo, "Taskfile.yml"), `version: '3'
tasks:
  inventory:
    dir: reports
    vars:
      MODE: fast
    deps:
      - task: check
        vars:
          MODE:
            ref: .MODE
      - compile
    cmds:
      - export-inventory
  check:
    run: once
    cmds:
      - 'echo {{.MODE}}'
      - check-inventory
  compile:
    dir: reports
    cmd: compile-inventory
`);
  await git("commit", "-am", "Join independent checks before export");
  const parallel = { ...options, left: "base", right: "parallel" };
  const resultWithDeps = (await reviewMerge(parallel)).checks.merged;
  assert.equal(resultWithDeps.status, "covered");
  assert.equal(resultWithDeps.calls[0].bindings.MODE, "fast");
  assert.deepEqual(resultWithDeps.checkpoints.map(({ directory }) => directory), [".", "reports"]);
  assert.equal(resultWithDeps.resolvedCommands[0].rendered, "echo fast");
  const peer = await reviewMerge({ ...parallel, publish: "compile-inventory" });
  assert.equal(peer.checks.merged.status, "violation", "A sibling dependency cannot validate another sibling");
});

test("Git reconciles two merge bases and the review reports a task absent in one", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "graph-review-bases-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  async function git(...args) {
    return (await command("git", [
      "-c", "user.name=Graph Merge Test", "-c", "user.email=test@example.invalid",
      "-c", "commit.gpgsign=false", ...args,
    ], repo)).stdout.trim();
  }
  await git("init", "-b", "root");
  await writeFile(join(repo, "Taskfile.yml"), 'version: "3"\ntasks: {}\n');
  await git("add", "Taskfile.yml");
  await git("commit", "-m", "Start Taskfile");
  await git("switch", "-c", "workflow");
  await writeFile(join(repo, "Taskfile.yml"), 'version: "3"\ntasks:\n  report:\n    cmds: [validate-report, export-report]\n');
  await git("commit", "-am", "Add report workflow");
  await git("switch", "-c", "documentation", "root");
  await writeFile(join(repo, "README.md"), "# Inventory report\n");
  await git("add", "README.md");
  await git("commit", "-m", "Describe the report");

  const tree = await git("merge-tree", "--write-tree", "workflow", "documentation");
  const left = await git("commit-tree", tree, "-p", "workflow", "-p", "documentation", "-m", "Merge documentation");
  const right = await git("commit-tree", tree, "-p", "documentation", "-p", "workflow", "-m", "Merge workflow");
  await git("branch", "left-review", left);
  await git("branch", "right-review", right);

  const options = {
    repo, base: "auto", left: "left-review", right: "right-review", entry: "report",
    validate: "validate-report", publish: "export-report", relate: executable(process.env.RELATE_BIN, "relate"),
  };
  const report = await reviewMerge(options);
  assert.equal(report.mergedTree, tree);
  assert.deepEqual(report.bases.map(({ status }) => status).sort(), ["covered", "entry-unavailable"]);
  assert.equal(report.checks.base.status, "mixed");
  assert.equal(report.checks.merged.status, "covered");
  assert.equal(report.mergeOnly, false);
  assert.equal((await git("status", "--porcelain")), "");
  await assert.rejects(reviewMerge({ ...options, base: "workflow" }), /Use auto to review all of them/);
});
