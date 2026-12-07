import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { reviewMerge } from "../src/review.mjs";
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
    `jobs:\n  check:\n    steps:\n      - uses: bufbuild/buf-action@v1\n        with:\n          format: true\n${pin}`);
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
  const report = await reviewMerge(options);
  assert.equal(report.mergeOnly, true);
  assert.deepEqual(Object.values(report.checks).map(({ status }) => status), ["unpinned", "covered", "unpinned", "violation"]);
  assert.deepEqual(report.checks.merged.violations, [{
    taskfile: { file: "taskfiles/format.yaml", line: 5, task: "format:bootstrap", version: "1.4.0" },
    githubActions: { file: workflow, line: 7, job: "check", step: 1, version: "1.2.3" },
  }]);
  await git("switch", "-c", "dynamic-pin", "base");
  await actions("          version: ${{ vars.BUF_VERSION }}\n");
  await git("commit", "-am", "Use an Actions variable");
  assert.equal((await reviewMerge({ ...options, left: "dynamic-pin" })).checks.merged.status, "inconclusive");
});
