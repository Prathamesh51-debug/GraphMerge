import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkTaskEntry } from "../src/task-entry.mjs";
import { executable } from "../src/workflow.mjs";

test("trace a CI call through a shared action only when the called task is internal", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "graph-task-entry-"));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const workflow = ".github/workflows/test.yml";
  const manifestFile = "Taskfile.yaml";
  const task = "prepare";
  const first = "./.github/actions/prepare";
  const second = "./.github/actions/bootstrap";
  const reusable = ".github/workflows/shared.yml";
  const docs = new Map([
    [workflow, { jobs: {
      check: { steps: [{ uses: first }] },
      review: { steps: [{ uses: first }] },
      shared: { uses: "./" + reusable },
    } }],
    [reusable, { jobs: { nested: { steps: [{ uses: first }] } } }],
    [first.slice(2) + "/action.yml", { runs: { using: "composite", steps: [{ uses: second }] } }],
    [second.slice(2) + "/action.yaml", { runs: { using: "composite", steps: [{ run: "task prepare" }] } }],
  ]);
  const definition = { internal: true, cmds: ["test prerequisites"] };
  docs.set(manifestFile, { tasks: { prepare: definition } });
  const inspect = () => checkTaskEntry({
    directory, manifestFile, task, workflow, relate: executable(process.env.RELATE_BIN, "relate"),
    read: async (file) => docs.has(file) ? { value: docs.get(file), line: () => 4 } : undefined,
  });
  const failed = await inspect();
  assert.equal(failed.status, "violation");
  assert.deepEqual(failed.violations.map(({ trace }) => trace.map(({ name }) => name)), [
    ["check", first, second, "task prepare", "prepare"],
    ["review", first, second, "task prepare", "prepare"],
    ["shared", "nested", first, second, "task prepare", "prepare"],
  ]);
  definition.internal = false;
  assert.equal((await inspect()).status, "covered");
  definition.internal = true;
  docs.get(second.slice(2) + "/action.yaml").runs.steps[0].run = "cat <<'TXT'\ntask prepare\nTXT";
  const unknown = await inspect();
  assert.equal(unknown.status, "inconclusive");
  assert.deepEqual(unknown.violations, []);
  definition.internal = false;
  const publicTask = await inspect();
  assert.equal(publicTask.status, "covered");
  assert.equal(publicTask.resolvedCalls, 0);
  definition.internal = true;

  docs.set(workflow, { jobs: { matrix: {
    strategy: { matrix: { include: [{ target: "prepare" }, { target: "test" }] } },
    steps: [{ run: "# Select the build task\ntask ${{ matrix.target }}" }],
  } } });
  const matrixCall = await inspect();
  assert.equal(matrixCall.status, "violation");
  assert.deepEqual(matrixCall.violations.map(({ trace }) => trace.map(({ name }) => name)),
    [["matrix", "task prepare", "prepare"]]);
  docs.get(workflow).jobs.matrix.strategy.matrix.include[0].target = "${{ inputs.target }}";
  assert.equal((await inspect()).status, "inconclusive");
});
