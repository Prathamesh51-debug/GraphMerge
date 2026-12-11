import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { birdnetEvidence } from "../src/birdnet.mjs";
import { checkCandidate } from "../src/check.mjs";
import { taskEntryEvidenceQuery, writeTaskEntryGraph } from "../src/graph.mjs";
import { command } from "../src/workflow.mjs";
import { setupRelate } from "./setup-relate.mjs";

const [repository, output] = process.argv.slice(2);
if (!repository || !output) throw new Error("Supply the BirdNET-Go repository and an output directory.");
const repo = resolve(repository);
const dest = resolve(output);
const relate = process.env.RELATE_BIN || await setupRelate();
const directory = await mkdtemp(join(tmpdir(), "graph-merge-export-"));
const nodes = [];
const edges = [];
try {
  const result = await checkCandidate({
    repo, relate, revision: birdnetEvidence.revisions.pr, task: birdnetEvidence.task, policy: "task-entry",
    captureTaskGraph(graph) {
      const offset = nodes.length;
      nodes.push(...graph.nodes);
      edges.push(...graph.edges.map(({ parent, index }) => ({ parent: parent + offset, index: index + offset })));
    },
  });
  const store = join(directory, "birdnet.rl");
  await writeTaskEntryGraph(directory, relate, store, nodes, edges);
  const { stdout } = await command(relate, ["--database", store, "--read-only", "--mode", "json", taskEntryEvidenceQuery], directory);
  const { data: paths } = JSON.parse(stdout);
  const signatures = (traces) => traces.map(trace => JSON.stringify(trace.map(hop => [hop.kind, hop.name, hop.file, hop.line ?? null]))).sort();
  assert.deepEqual(signatures(paths.map(({ path }) => path)), signatures(result.violations.map(({ trace }) => trace)));
  assert.equal(paths.length, 7);
  assert.equal(new Set(paths.map(({ workflow }) => workflow)).size, 5);
  await copyFile(store, join(dest, "birdnet.rl"));
  await writeFile(join(dest, "paths.cypher"), taskEntryEvidenceQuery + "\n");
  await writeFile(join(dest, "expected.json"), JSON.stringify({
    revision: result.revision, workflowsScanned: result.workflows.length, paths,
  }, null, 2) + "\n");
  console.log("Exported 7 verified paths across 5 workflows.");
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
