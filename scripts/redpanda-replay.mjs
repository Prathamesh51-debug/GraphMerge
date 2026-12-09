import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fetchRedpandaRepository, redpandaEvidence } from "../src/redpanda.mjs";
import { removeUpstreamRepository } from "../src/upstream-repository.mjs";
import { command } from "../src/workflow.mjs";

export async function withRedpandaMerge(run) {
  const local = process.env.GRAPH_MERGE_REDPANDA_REPO;
  if (local && !isAbsolute(local)) throw new Error("Set GRAPH_MERGE_REDPANDA_REPO to an absolute path.");
  const directory = await mkdtemp(join(tmpdir(), "graph-merge-redpanda-verification-"));
  let source;
  try {
    source = local || await fetchRedpandaRepository();
    const repo = join(directory, "redpanda.git");
    await command("git", ["clone", "--bare", "--no-local", "--", source, repo], directory, { timeout: 120_000 });
    const git = (...args) => command("git", args, repo);
    const [left, right] = redpandaEvidence.branches.map(({ commit }) => commit);
    const tree = (await git("merge-tree", "--write-tree", left, right)).stdout.trim();
    assert.equal(tree, "80dba8cc25266a8cca73678e112ed76c004f225e", "Git must reconstruct the original merge tree.");
    return await run({ directory, repo, git, left, right, tree });
  } finally {
    await Promise.all([
      removeUpstreamRepository(directory),
      ...(!local && source ? [removeUpstreamRepository(source)] : []),
    ]);
  }
}
