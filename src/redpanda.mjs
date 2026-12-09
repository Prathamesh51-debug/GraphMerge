import { isAbsolute } from "node:path";
import { reviewMerge } from "./review.mjs";
import { fetchUpstreamRepository, removeUpstreamRepository } from "./upstream-repository.mjs";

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
export const redpandaPolicy = { task: "proto:install-buf", workflow: ".github/workflows/buf.yml" };
let download;

export function fetchRedpandaRepository() {
  return fetchUpstreamRepository({
    name: "redpanda", url: `${upstream}.git`, depth: 60,
    revisions: {
      ...Object.fromEntries(branches.map(({ pr, commit }) => [`pr-${pr}`, commit])),
      broken: redpandaEvidence.failure.commit, "upstream-fix": fix,
    },
  });
}

export async function replayRedpanda({ relate, applyFix, exportBufGraph }) {
  const local = process.env.GRAPH_MERGE_REDPANDA_REPO;
  if (local && !isAbsolute(local)) throw new Error("Set GRAPH_MERGE_REDPANDA_REPO to an absolute path.");
  const repo = local || await (download ??= fetchRedpandaRepository().catch((error) => {
    download = undefined;
    throw new Error("Could not fetch the pinned Redpanda revisions from GitHub. Retry or set GRAPH_MERGE_REDPANDA_REPO.", { cause: error });
  }));
  const [left, right] = branches.map(({ commit }) => commit);
  return reviewMerge({ repo, left, right, relate, bufVersion: redpandaPolicy,
    bufVersionRepair: applyFix ? fix : undefined, exportBufGraph });
}

export async function disposeRedpanda() {
  const directory = await download?.catch(() => undefined);
  download = undefined;
  if (directory) await removeUpstreamRepository(directory);
}
