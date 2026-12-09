import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { reviewSyntax } from "../src/source-syntax.mjs";
import { fetchUpstreamRepository, removeUpstreamRepository } from "../src/upstream-repository.mjs";
import { command, executable } from "../src/workflow.mjs";

const left = "873199b81244f83504d43dfc9739459d5394499e";
const right = "6a13b389d3fb08e19cbeacaa7491c70b5c11cdab";
const firstLanded = "b0a2a9f48df64f2041807c0ff73bf6d4a01f0027";
const landed = "7e5f82dfdd0cd633e13a555f4c926f16fc8e7701";
const fixed = "6b9292ddd2979cb5d3133bab98695e391fd9fd7c";
const source = "core/tests/playwright-acceptance-tests/utilities/user/logged-out-user.ts";
const workflow = ".github/workflows/full_stack_tests.yml";
const origin = "https://github.com/oppia/oppia";
const local = process.env.GRAPH_MERGE_OPPIA_REPO;
if (local && !isAbsolute(local)) throw new Error("Set GRAPH_MERGE_OPPIA_REPO to an absolute path.");
const repo = local || await fetchUpstreamRepository({
  name: "oppia", url: `${origin}.git`, depth: 100, blobless: true,
  revisions: { left, right, "first-landed": firstLanded, landed, fixed },
});
try {
  const git = (...args) => command("git", args, repo, { timeout: 120_000 });
  const { stdout: merge } = await git("merge-tree", "--write-tree", firstLanded, right);
  const candidate = merge.trim();
  assert.equal(candidate, "79271558a4ef1e3309f0cac017612d2c917b5ce4");
  assert.equal(candidate, (await git("rev-parse", `${landed}^{tree}`)).stdout.trim());
  const result = await reviewSyntax({ repo, left, right, candidate, fixed, source, workflow,
    relate: executable(process.env.RELATE_BIN, "relate") });
  assert.deepEqual(result.checks.map(({ status }) => status), ["covered", "covered", "violation", "covered"]);
  assert.deepEqual(result.introduced, [{
    line: 216, message: "Identifier 'blogUrl' has already been declared",
  }]);
  const gap = result.queue.find(({ dependency }) => dependency === "acceptance_test");
  assert.equal(gap?.aggregate, "check_workflow_statuses");
  assert.equal(gap?.sameOnBothHeads, true);
  assert.equal(gap?.passLine, 327);
  assert.equal(result.workflowParseIssue?.line, 362);
  const inherited = await reviewSyntax({ repo, left: landed, right, candidate, source,
    relate: executable(process.env.RELATE_BIN, "relate") });
  assert.equal(inherited.checks[0].status, "violation");
  assert.deepEqual(inherited.introduced, []);
  console.log(JSON.stringify({ result, upstream: {
    greenOriginalRuns: [`${origin}/actions/runs/40167335898`, `${origin}/actions/runs/40174245234`],
    failedDownstreamRun: `${origin}/actions/runs/40452939697`, repair: `${origin}/pull/27811`,
  } }, null, 2));
} finally {
  if (!local) await removeUpstreamRepository(repo);
}
