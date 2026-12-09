import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { reviewMerge } from "../src/review.mjs";
import { checkCandidate, formatCandidate } from "../src/check.mjs";
import { bufImpactQuery, bufMismatchQuery } from "../src/graph.mjs";
import { command, executable } from "../src/workflow.mjs";

test("review compares the Buf action pin with a Taskfile.yaml include in each revision", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "graph-buf-review-"));
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args) => command("git", [
    "-c", "user.name=Graph Merge Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", ...args,
  ], repo);
  const workflow = ".github/workflows/format.yml";
  const installer = (version) => writeFile(join(repo, "taskfiles", "format.yaml"),
    `version: 3\ntasks:\n  bootstrap:\n    vars:\n      BUF_VERSION: ${version}\n`);
  const actions = (pin = "") => writeFile(join(repo, workflow),
    `jobs:\n  check:\n    steps:\n      - uses: bufbuild/buf-action@v1\n        with:\n          format: true\n${pin}`
      + "  publish:\n    needs: check\n  notify:\n    needs: [publish]\n");
  await git("init", "-b", "base");
  await mkdir(join(repo, ".github", "workflows"), { recursive: true });
  await mkdir(join(repo, "taskfiles"));
  await writeFile(join(repo, "Taskfile.yaml"), "version: 3\nincludes:\n  format: taskfiles/format.yaml\n");
  await installer("1.2.3");
  await actions();
  await git("add", ".");
  await git("commit", "-m", "Add formatting workflow");
  await git("switch", "-c", "ci-pin");
  await actions("          version: 1.2.3\n");
  await git("commit", "-am", "Pin the formatter in Actions");
  await git("switch", "-c", "upgrade", "base");
  await installer("1.4.0");
  await git("commit", "-am", "Upgrade the Taskfile formatter");

  const options = { repo, left: "ci-pin", right: "upgrade", bufVersion: { task: "format:bootstrap", workflow },
    relate: executable(process.env.RELATE_BIN, "relate") };
  const report = await reviewMerge({ ...options, exportBufGraph: "merged" });
  assert.equal(report.mergeOnly, true);
  assert.deepEqual(report.findings, [{ status: "new", foundIn: { bases: [], left: false, right: false } }]);
  assert.deepEqual(Object.values(report.checks).map(({ status }) => status), ["unpinned", "covered", "unpinned", "violation"]);
  assert.deepEqual(report.checks.merged.violations, [{
    taskfile: { file: "taskfiles/format.yaml", line: 5, task: "format:bootstrap", version: "1.4.0" },
    githubActions: { file: workflow, line: 7, job: "check", step: 1, version: "1.2.3" },
  }]);
  assert.deepEqual(report.checks.merged.impact, [["check", "publish"], ["check", "publish", "notify"]]);
  assert.deepEqual(report.checks.merged.impactSources, [
    { file: workflow, line: 9, from: "check", to: "publish" },
    { file: workflow, line: 11, from: "publish", to: "notify" },
  ]);
  const database = join(repo, "candidate.rl");
  await writeFile(database, report.bufGraph);
  const query = async (cypher) => JSON.parse((await command(options.relate,
    ["--database", database, "--read-only", "--mode", "json", cypher], repo)).stdout).data;
  assert.deepEqual(await query(bufMismatchQuery), [{
    index: 0, job: "check", taskVersion: "1.4.0", actionVersion: "1.2.3",
    taskFile: "taskfiles/format.yaml", taskLine: 5, actionFile: workflow, actionLine: 7,
  }]);
  assert.deepEqual(await query(bufImpactQuery), [{ jobs: ["check", "publish"] }, { jobs: ["check", "publish", "notify"] }]);
  const candidate = async (revision) => checkCandidate({
    repo, revision, task: options.bufVersion.task, workflow, relate: options.relate,
  });
  const sha = async (ref) => (await git("rev-parse", ref)).stdout.trim();
  const merge = (await git("commit-tree", (await git("merge-tree", "--write-tree", "ci-pin", "upgrade")).stdout.trim(),
    "-p", "ci-pin", "-p", "upgrade", "-m", "Combine changes")).stdout.trim();
  assert.equal(formatCandidate(await candidate(await sha("ci-pin"))).exitCode, 0);
  assert.equal(formatCandidate(await candidate(await sha("upgrade"))).exitCode, 2);
  const failed = formatCandidate(await candidate(merge));
  assert.equal(failed.exitCode, 1);
  assert.match(failed.annotations[0], /format.yml,line=7.*format.yaml:5/);
  await assert.rejects(candidate("HEAD"), /exact 40-character/);
  await git("switch", "-c", "dynamic-pin", "base");
  await actions("          version: ${{ vars.BUF_VERSION }}\n");
  await git("commit", "-am", "Use an Actions variable");
  assert.equal((await reviewMerge({ ...options, left: "dynamic-pin" })).checks.merged.status, "inconclusive");
  await git("switch", "upgrade");
  await git("merge", "--no-edit", "ci-pin");
  const existing = await reviewMerge({ ...options, left: "base" });
  assert.equal(existing.mergeOnly, false);
  assert.deepEqual(existing.findings, [{ status: "existing", foundIn: { bases: [], left: false, right: true } }]);
});

test("candidate annotations escape values from workflow job names", () => {
  const result = formatCandidate({
    revision: "a".repeat(40),
    status: "violation",
    violations: [{
      taskfile: { file: "Taskfile.yml", line: 6, task: "install-buf", version: "1.71.0" },
      githubActions: { file: ".github/workflows/buf.yml", line: 7, job: "check\n%example|<label>", version: "1.65.0" },
    }],
  });
  assert.match(result.annotations[0], /check%0A%25example/);
  assert.doesNotMatch(result.annotations[0], /\n/);
  assert.match(result.markdown, /check&#9166;%example&#124;&#60;label&#62;/);
  assert.match(result.markdown, /\.github\/workflows\/buf\.yml:7/);
});
