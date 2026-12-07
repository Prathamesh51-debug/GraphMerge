import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute } from "node:path";
import { reviewMerge } from "./review.mjs";
import { command } from "./workflow.mjs";

const upstream = "https://github.com/redpanda-data/console";
const branches = [
  { pr: 2512, commit: "3072e996260cab825beb3bc1af88f8059f925f41", run: "27663504126",
    change: "Pin Buf in GitHub Actions", version: "1.65.0" },
  { pr: 2518, commit: "de1d202c18e765b522e5df9aa3469969911442a9", run: "27814701846",
    change: "Upgrade Buf and reformat protos", version: "1.71.0" },
];
const fix = "652575c18b914853d865fca1f914b9f411bd312f";
export const redpandaEvidence = {
  upstream, branches,
  failure: { commit: "1b041b7d750b944250d10bf5896808f05508a04b", run: "28034072486" },
  fix: { pr: 2529, commit: fix },
};
const bufVersion = { task: "proto:install-buf", workflow: ".github/workflows/buf.yml" };
let download;

async function fetchOriginalRevisions() {
  const directory = await mkdtemp(`${tmpdir()}/graph-merge-redpanda-`);
  const git = (...args) => command("git", args, directory, {
    timeout: 90_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  try {
    await git("init", "--bare");
    await git("fetch", "--depth=60", "--no-tags", `${upstream}.git`,
      ...branches.map(({ pr, commit }) => `${commit}:refs/heads/pr-${pr}`),
      `${fix}:refs/heads/upstream-fix`);
    await git("symbolic-ref", "HEAD", "refs/heads/pr-2512");
    return directory;
  } catch (error) {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    throw new Error("Could not fetch the pinned Redpanda revisions from GitHub. Retry or set GRAPH_MERGE_REDPANDA_REPO.");
  }
}

export async function replayRedpanda({ relate, applyFix }) {
  const local = process.env.GRAPH_MERGE_REDPANDA_REPO;
  if (local && !isAbsolute(local)) throw new Error("Set GRAPH_MERGE_REDPANDA_REPO to an absolute path.");
  const repo = local || await (download ??= fetchOriginalRevisions().catch((error) => {
    download = undefined;
    throw error;
  }));
  const [left, right] = branches.map(({ commit }) => commit);
  return reviewMerge({ repo, left, right, relate, bufVersion, bufVersionRepair: applyFix ? fix : undefined });
}

export async function disposeRedpanda() {
  const directory = await download?.catch(() => undefined);
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
