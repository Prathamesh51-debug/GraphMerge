import assert from "node:assert/strict";
import test from "node:test";
import { createDemo } from "../src/demo.mjs";
import { executable, expandWorkflow } from "../src/workflow.mjs";

test("unsupported workflow semantics never return coverage", async () => {
  await assert.rejects(expandWorkflow(async () => ({
    version: "3", tasks: { "ci-normal": { cmds: ["echo arbitrary command"] } },
  })), /Cannot analyze command/);
});

test("real Git, Task and Relate expose and repair the merged retry bug", async (t) => {
  const demo = await createDemo({
    task: executable(process.env.TASK_BIN, "task"),
    relate: executable(process.env.RELATE_BIN, "relate"),
  });
  t.after(demo.dispose);
  assert.deepEqual(demo.state().branches.map((branch) => [branch.run.status, branch.violations.length]),
    [["passed", 0], ["passed", 0]]);
  const merged = await demo.perform("merge");
  assert.equal(merged.merged.normal.status, "passed");
  assert.equal(merged.merged.run.status, "passed");
  assert.deepEqual(merged.merged.violations.map((violation) => violation.run), ["retry"]);
  assert.deepEqual(merged.merged.violations[0].trace.filter(({ origin }) => origin !== "base")
    .map(({ origin }) => origin), ["change-a", "change-b"]);
  const observed = await demo.perform("invalid");
  assert.equal(observed.invalid.amount, -7);
  const fixed = await demo.perform("repair");
  assert.equal(fixed.repaired.run.amount, 7);
  assert.deepEqual(fixed.repaired.run.journal.map(({ step }) => step), ["validate", "publish", "smoke"]);
  assert.deepEqual(fixed.repaired.rejected.journal, [{ step: "validate", status: "rejected" }]);
  assert.equal(fixed.repaired.rejected.amount, null);
  assert.equal(fixed.repaired.violations.length, 0);
  assert.deepEqual(await demo.perform("repair"), fixed);
});
