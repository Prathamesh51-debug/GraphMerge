import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { fetchRedpandaRepository, redpandaEvidence, redpandaPolicy } from "../src/redpanda.mjs";
import { removeUpstreamRepository } from "../src/upstream-repository.mjs";
import { command } from "../src/workflow.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const action = parse(await readFile(new URL("../action.yml", import.meta.url), "utf8"));
const review = action.runs.steps.find(({ id }) => id === "review");
assert.equal(review?.shell, "bash", "The composite Action must expose its Bash review step.");

const [left, right] = redpandaEvidence.branches.map(({ commit }) => commit);
const local = process.env.GRAPH_MERGE_REDPANDA_REPO;
if (local && !isAbsolute(local)) throw new Error("Set GRAPH_MERGE_REDPANDA_REPO to an absolute path.");
const directory = await mkdtemp(join(tmpdir(), "graph-merge-action-"));
let source;
try {
  source = local || await fetchRedpandaRepository();
  const repo = join(directory, "redpanda.git");
  await command("git", ["clone", "--bare", "--no-local", "--", source, repo], directory, { timeout: 120_000 });
  const git = (...args) => command("git", args, repo);
  const tree = (await git("merge-tree", "--write-tree", left, right)).stdout.trim();
  assert.equal(tree, "80dba8cc25266a8cca73678e112ed76c004f225e", "Git must reconstruct the original merge tree.");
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
    const summary = join(directory, `summary-${event}-${revision}`);
    const options = {
      env: {
        ...process.env,
        GRAPH_MERGE_ACTION_PATH: root,
        GRAPH_MERGE_REPO: repo,
        GRAPH_MERGE_TASK: redpandaPolicy.task,
        GRAPH_MERGE_WORKFLOW: redpandaPolicy.workflow,
        GRAPH_MERGE_POLICY: "buf-version",
        GITHUB_EVENT_NAME: event,
        GITHUB_SHA: revision,
        GITHUB_STEP_SUMMARY: summary,
      },
      timeout: 60_000,
    };
    const result = await command(process.env.GRAPH_MERGE_BASH || "bash", ["-eo", "pipefail", "-c", review.run], root, options)
      .then(({ stdout }) => ({ code: 0, stdout }), ({ code, stdout, stderr }) => ({ code, stdout, stderr }));
    assert.equal(result.code, code, `${label}\n${result.stdout}\n${result.stderr ?? ""}`);
    const output = result.stdout.replaceAll("\r\n", "\n").trimEnd();
    if (status) {
      const heading = `Graph Merge · ${status} · ${revision}`;
      assert.equal(output.split("\n")[0], heading, label);
      assert.equal(await readFile(summary, "utf8"), `### ${heading}\n`, label);
    }
    const annotations = output.split("\n").filter((line) => line.startsWith("::"));
    if (code === 1) {
      const pins = [[51, "validate"], [85, "push-to-registry"], [120, "archive-label"]];
      assert.deepEqual(annotations, [
        ...pins.map(([line, job]) => `::error file=.github/workflows/buf.yml,line=${line},title=Buf version mismatch::Job ${job} pins Buf 1.65.0. taskfiles/proto.yaml:138 sets BUF_VERSION to 1.71.0 for proto:install-buf.`),
        "::notice title=Downstream job dependency::validate → push-to-registry",
      ], label);
    } else {
      const expected = status === "unpinned" ? ["::error title=Graph Merge policy could not pass::Candidate result was unpinned."]
        : status ? [] : ["::error::Graph Merge requires a pull_request or merge_group event."];
      assert.deepEqual(annotations, expected, label);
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
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  if (!local && source) await removeUpstreamRepository(source);
}
