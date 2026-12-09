import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { checkCandidate } from "./check.mjs";
import { birdnetEvidence, fetchBirdnetRepository } from "./birdnet.mjs";
import { readGitYaml } from "./git-yaml.mjs";
import { fetchRedpandaRepository, redpandaEvidence, redpandaPolicy } from "./redpanda.mjs";
import { reviewMerge } from "./review.mjs";
import { removeUpstreamRepository } from "./upstream-repository.mjs";
import { command, executable } from "./workflow.mjs";

const impactedJobs = ["validate", "push-to-registry", "archive-label"];
const dependency = [["validate", "push-to-registry"]];
const relate = executable(process.env.RELATE_BIN, "relate");

async function usingRepository(environmentKey, fetchRepository, verify) {
  const local = process.env[environmentKey];
  if (local && !isAbsolute(local)) throw new Error(`Set ${environmentKey} to an absolute path.`);
  const repo = local || await fetchRepository();
  try {
    return await verify(repo);
  } finally {
    if (!local) await removeUpstreamRepository(repo);
  }
}

async function verifyRedpanda(repo) {
  const [left, right] = redpandaEvidence.branches.map(({ commit }) => commit);
  const report = await reviewMerge({
    repo, left, right, relate, bufVersion: redpandaPolicy, bufVersionRepair: redpandaEvidence.fix.commit,
  });
  assert.deepEqual(Object.values(report.checks).map(({ status }) => status),
    ["unpinned", "covered", "unpinned", "violation"]);
  assert.equal(report.mergeOnly, true);
  assert.deepEqual(report.checks.merged.violations.map(({ githubActions }) => githubActions.job), impactedJobs);
  assert.deepEqual(report.checks.merged.impact, dependency);
  assert.deepEqual(report.checks.merged.impactSources, [
    { file: redpandaPolicy.workflow, line: 65, from: "validate", to: "push-to-registry" },
  ]);
  assert.equal(report.repair.check.status, "covered");
  assert.deepEqual(report.repair.check.violations, []);

  const [landed, upstreamFix] = await Promise.all([redpandaEvidence.failure.commit, redpandaEvidence.fix.commit]
    .map((revision) => checkCandidate({ repo, revision, relate, ...redpandaPolicy })));
  assert.deepEqual(landed.violations, report.checks.merged.violations);
  assert.deepEqual(landed.impact, dependency);
  assert.deepEqual(landed.impactSources, report.checks.merged.impactSources);
  assert.equal(upstreamFix.status, "covered");
  return {
    pullRequests: redpandaEvidence.branches,
    landedCi: redpandaEvidence.failure,
    originalMerge: report,
    candidateChecks: { landed, upstreamFix },
  };
}

async function verifyBirdnet(repo) {
  const cases = [];
  const { task, revisions } = birdnetEvidence;
  for (const { file: workflow, jobs: jobPaths } of birdnetEvidence.workflows) {
    const checks = {};
    for (const [label, revision] of Object.entries(revisions)) {
      const result = await checkCandidate({ repo, revision, relate, task, workflow, policy: "task-entry" });
      assert.equal(result.status, ["before", "fixed"].includes(label) ? "covered" : "violation");
      checks[label] = result;
    }
    for (const label of ["pr", "landed"]) {
      assert.deepEqual(checks[label].violations.map(({ trace }) => trace.map(({ kind, name }) => [kind, name])),
        jobPaths.map((jobs) => [
          ...jobs.map((job, index) => [index === 0 ? "job" : "reusable-job", job]),
          ["action", "./.github/actions/setup-tensorflow"], ["call", `task ${task}`], ["task", task],
        ]));
    }
    const git = (...args) => command("git", ["--no-replace-objects", "--literal-pathspecs", ...args], repo);
    const { value } = await readGitYaml(git, revisions.landed, workflow);
    const directCall = jobPaths.some(([job]) => value.jobs[job].steps?.some((step) => typeof step.run === "string"
      && step.run.split(/\r?\n/).some((line) => line.trim() === `task ${task}`)));
    assert.equal(directCall, false);
    cases.push({ workflow, jobs: jobPaths.map(([job]) => job), directCall, checks });
  }
  const candidate = (revision) => checkCandidate({ repo, revision, relate, task, policy: "task-entry" });
  const original = await candidate(revisions.pr);
  const fixed = await candidate(revisions.fixed);
  assert.equal(original.status, "violation");
  assert.equal(fixed.status, "covered");
  assert.equal(original.violations.length, 7);
  assert.deepEqual(original.workflows.filter(({ status }) => status === "violation").map(({ file }) => file).sort(),
    birdnetEvidence.workflows.map(({ file }) => file).sort());
  assert.equal(fixed.violations.length, 0);
  return { cases, candidateChecks: { original, fixed } };
}

try {
  const [redpanda, birdnetResult] = await Promise.allSettled([
    usingRepository("GRAPH_MERGE_REDPANDA_REPO", fetchRedpandaRepository, verifyRedpanda),
    usingRepository("GRAPH_MERGE_BIRDNET_REPO", fetchBirdnetRepository, verifyBirdnet),
  ]);
  if (redpanda.status === "rejected") throw redpanda.reason;
  if (birdnetResult.status === "rejected") throw birdnetResult.reason;
  console.log(JSON.stringify({
    result: "verified",
    scope: "Pinned historical configuration replays. The checker reads manifests without running upstream workflows.",
    redpanda: redpanda.value,
    birdnet: birdnetResult.value,
  }, null, 2));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
