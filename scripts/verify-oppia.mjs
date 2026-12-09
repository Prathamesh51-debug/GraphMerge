import assert from "node:assert/strict";
import { disposeOppia, oppiaEvidence, replayOppia } from "../src/oppia.mjs";
import { executable } from "../src/workflow.mjs";

const { upstream, branches, landedTree, failedRun, fixed } = oppiaEvidence;
const relate = executable(process.env.RELATE_BIN, "relate");
try {
  const result = await replayOppia({ relate, includeFix: true });
  assert.equal(result.checks[2].revision, landedTree);
  assert.deepEqual(result.checks.map(({ status }) => status), ["covered", "covered", "violation", "covered"]);
  assert.deepEqual(result.introduced, [{
    line: 216, message: "Identifier 'blogUrl' has already been declared",
  }]);
  const gap = result.queue.find(({ dependency }) => dependency === "acceptance_test");
  assert.equal(gap?.aggregate, "check_workflow_statuses");
  assert.equal(gap?.sameOnBothHeads, true);
  assert.equal(gap?.passLine, 327);
  assert.equal(result.workflowParseIssue?.line, 362);
  const inherited = await replayOppia({ relate, checkInherited: true });
  assert.equal(inherited.checks[0].status, "violation");
  assert.deepEqual(inherited.introduced, []);
  console.log(JSON.stringify({ result, upstream: {
    greenOriginalRuns: branches.map(({ run }) => `${upstream}/actions/runs/${run}`),
    failedDownstreamRun: `${upstream}/actions/runs/${failedRun}`, repair: `${upstream}/pull/${fixed.pr}`,
  } }, null, 2));
} finally {
  await disposeOppia();
}
