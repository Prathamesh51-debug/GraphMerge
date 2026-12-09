import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { birdnetEvidence, fetchBirdnetRepository } from "../src/birdnet.mjs";
import { disposeOppia, openOppiaReplay, oppiaEvidence } from "../src/oppia.mjs";
import { redpandaEvidence, redpandaPolicy } from "../src/redpanda.mjs";
import { removeUpstreamRepository } from "../src/upstream-repository.mjs";
import { command } from "../src/workflow.mjs";
import { withRedpandaMerge } from "./redpanda-replay.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const action = parse(await readFile(new URL("../action.yml", import.meta.url), "utf8"));
const review = action.runs.steps.find(({ id }) => id === "review");
assert.equal(review?.shell, "bash", "The composite Action must expose its Bash review step.");

async function runReview({ directory, repo, event, revision, status, code, task = "", workflow = "",
  source = "", policy = "buf-version" }) {
  const summary = join(directory, `summary-${event}-${revision}`);
  const options = {
    env: {
      ...process.env,
      GRAPH_MERGE_ACTION_PATH: root,
      GRAPH_MERGE_REPO: repo,
      GRAPH_MERGE_TASK: task,
      GRAPH_MERGE_WORKFLOW: workflow,
      GRAPH_MERGE_POLICY: policy,
      GRAPH_MERGE_SOURCE: source,
      GITHUB_EVENT_NAME: event,
      GITHUB_SHA: revision,
      GITHUB_STEP_SUMMARY: summary,
    },
    timeout: 90_000,
  };
  const result = await command(process.env.GRAPH_MERGE_BASH || "bash", ["-eo", "pipefail", "-c", review.run], root, options)
    .then(({ stdout }) => ({ code: 0, stdout }), ({ code, stdout, stderr }) => ({ code, stdout, stderr }));
  assert.equal(result.code, code, `${event} ${revision}\n${result.stdout}\n${result.stderr ?? ""}`);
  const output = result.stdout.replaceAll("\r\n", "\n").trimEnd();
  let markdown;
  if (status) {
    const heading = `Graph Merge · ${status} · ${revision}`;
    assert.equal(output.split("\n")[0], heading);
    markdown = await readFile(summary, "utf8");
    assert.ok(markdown.startsWith(`### ${heading}\n\n`));
  }
  return { annotations: output.split("\n").filter((line) => line.startsWith("::")), markdown };
}

await withRedpandaMerge(async ({ directory, repo, git, left, right, tree }) => {
  // GitHub's check accepts commit SHAs. Wrap the exact reconstructed tree in a local commit.
  const merge = (await git("-c", "user.name=Graph Merge", "-c", "user.email=ci@example.invalid",
    "-c", "commit.gpgsign=false", "commit-tree", tree, "-p", left, "-p", right, "-m", "Replay original Redpanda merge"))
    .stdout.trim();

  const cases = [
    { label: "original pin PR", event: "pull_request", revision: left, status: "covered", code: 0 },
    { label: "original upgrade PR", event: "pull_request", revision: right, status: "unpinned", code: 2 },
    { label: "original combined tree", event: "merge_group", revision: merge, status: "violation", code: 1 },
    { label: "historical landed commit", event: "merge_group", revision: redpandaEvidence.failure.commit, status: "violation", code: 1 },
    { label: "upstream fix", event: "merge_group", revision: redpandaEvidence.fix.commit, status: "covered", code: 0 },
    { label: "unsupported event", event: "push", revision: merge, code: 2 },
  ];
  const rows = [];
  for (const { label, event, revision, status, code } of cases) {
    const { annotations, markdown } = await runReview({ directory, repo, event, revision, status, code, ...redpandaPolicy });
    if (code === 1) {
      const pins = [[51, "validate"], [85, "push-to-registry"], [120, "archive-label"]];
      assert.deepEqual(annotations, [
        ...pins.map(([line, job]) => `::error file=.github/workflows/buf.yml,line=${line},title=Buf version mismatch::Job ${job} pins Buf 1.65.0. taskfiles/proto.yaml:138 sets BUF_VERSION to 1.71.0 for proto:install-buf.`),
        "::notice title=Downstream job dependency::validate → push-to-registry",
      ], label);
      assert.equal(markdown.split("\n").filter((line) => line.startsWith("| <code>")).length, 3);
      assert.match(markdown, /<code>1\.65\.0<\/code> at <code>\.github\/workflows\/buf\.yml:51<\/code>/);
      assert.match(markdown, /<code>1\.71\.0<\/code> at <code>taskfiles\/proto\.yaml:138<\/code>/);
      assert.match(markdown, /<code>validate<\/code> → <code>push-to-registry<\/code>/);
    } else {
      const expected = status === "unpinned" ? ["::error title=Graph Merge policy could not pass::Candidate result was unpinned."]
        : status ? [] : ["::error::Graph Merge requires a pull_request or merge_group event."];
      assert.deepEqual(annotations, expected, label);
      if (status === "covered") assert.match(markdown, /All detected Buf pins match the Taskfile/);
      if (status === "unpinned") assert.match(markdown, /no explicit version pin/);
    }
    console.log(`${label}: exit ${code} (${status ?? "rejected"})`);
    rows.push(`| ${label} | \`${revision.slice(0, 12)}\` | ${status ?? "rejected"} | ${code} |`);
    // Preserve the evidence in the log without turning expected failures into workflow errors.
    for (const annotation of annotations) console.log(`  ${annotation.slice(2)}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, [
      "### Redpanda merge check replay", "",
      `Reconstructed Git tree \`${tree}\` from the original PR heads.`, "",
      "| Candidate | Commit | Policy result | Exit code |",
      "| --- | --- | --- | --- |", ...rows, "",
      "The combined tree and landed commit each reported three file annotations and the `validate → push-to-registry` dependency.",
      `[Original CI for #${redpandaEvidence.branches[0].pr}](${redpandaEvidence.upstream}/actions/runs/${redpandaEvidence.branches[0].run}) · `
        + `[Original CI for #${redpandaEvidence.branches[1].pr}](${redpandaEvidence.upstream}/actions/runs/${redpandaEvidence.branches[1].run}) · `
        + `[Landed CI](${redpandaEvidence.upstream}/actions/runs/${redpandaEvidence.failure.run}) · `
        + `[Upstream fix](${redpandaEvidence.upstream}/pull/${redpandaEvidence.fix.pr})`, "",
    ].join("\n"));
  }
});

const local = process.env.GRAPH_MERGE_BIRDNET_REPO;
if (local && !isAbsolute(local)) throw new Error("Set GRAPH_MERGE_BIRDNET_REPO to an absolute path.");
const directory = await mkdtemp(join(tmpdir(), "graph-merge-birdnet-action-"));
let repo;
try {
  const { task, revisions: { pr, fixed } } = birdnetEvidence;
  repo = local || await fetchBirdnetRepository({ pr, fixed });
  const options = { directory, repo, task, policy: "task-entry", event: "pull_request" };
  const original = await runReview({ ...options, revision: pr, status: "violation", code: 1 });
  const repaired = await runReview({ ...options, revision: fixed, status: "covered", code: 0 });
  assert.equal(original.annotations.filter((line) => line.startsWith("::error file=")).length, 7);
  assert.equal(repaired.annotations.filter((line) => line.startsWith("::error")).length, 0);
  for (const { annotations, markdown } of [original, repaired]) {
    assert.ok(annotations.includes("::notice title=Workflow scan::Scanned 19 workflows and resolved task calls in 5."));
    assert.match(markdown, /Scanned \*\*19\*\* workflows\. Resolved task calls in \*\*5\*\*/);
  }
  assert.match(original.markdown, /\.github\/workflows\/golangci-test\.yml:24.*\.github\/workflows\/golangci-lint\.yml:18.*Taskfile\.yml:660/);
  assert.match(repaired.markdown, /The resolved task calls are valid/);
  console.log("BirdNET-Go: seven paths in the original check summary, zero after the upstream fix.");
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY,
      "\n### BirdNET-Go workflow scan\n\nScanned 19 workflows in each revision. The original PR reports seven paths across five workflows. The upstream fix reports zero.\n\n"
      + original.markdown + "\n" + repaired.markdown);
  }
} finally {
  await Promise.all([removeUpstreamRepository(directory), ...(!local && repo ? [removeUpstreamRepository(repo)] : [])]);
}

const oppiaDirectory = await mkdtemp(join(tmpdir(), "graph-merge-oppia-action-"));
try {
  const { repo } = await openOppiaReplay();
  const { branches, landed, fixed, source, workflow } = oppiaEvidence;
  const options = { directory: oppiaDirectory, repo, source, workflow, policy: "source-syntax" };
  for (const { commit } of branches) {
    const original = await runReview({ ...options, event: "pull_request", revision: commit, status: "covered", code: 0 });
    assert.deepEqual(original.annotations, []);
  }
  const combined = await runReview({ ...options, event: "merge_group", revision: landed, status: "violation", code: 1 });
  assert.deepEqual(combined.annotations, [
    `::error file=${source},line=216,title=Module syntax error::Identifier 'blogUrl' has already been declared`,
  ]);
  assert.match(combined.markdown, /Module syntax failed at .*:216/);
  assert.match(combined.markdown, /acceptance&#95;test<\/code> → <code>check&#95;workflow&#95;statuses/);
  assert.match(combined.markdown, /full&#95;stack&#95;tests\.yml:307.*full&#95;stack&#95;tests\.yml:327/);
  assert.match(combined.markdown, /full&#95;stack&#95;tests\.yml:362/);
  const repaired = await runReview({ ...options, event: "merge_group", revision: fixed.commit, status: "covered", code: 0 });
  assert.deepEqual(repaired.annotations, []);
  assert.match(repaired.markdown, /Module syntax passed for/);
  console.log("Oppia: both original PRs passed, the exact landed candidate failed at line 216, and the upstream fix passed.");
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, "\n### Oppia merge candidate syntax\n\n"
      + combined.markdown + "\n" + repaired.markdown);
  }
} finally {
  await Promise.all([removeUpstreamRepository(oppiaDirectory), disposeOppia()]);
}
