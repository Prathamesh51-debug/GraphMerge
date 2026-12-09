import { isAbsolute } from "node:path";
import { reviewSyntax } from "./source-syntax.mjs";
import { fetchUpstreamRepository, removeUpstreamRepository } from "./upstream-repository.mjs";
import { command } from "./workflow.mjs";

export const oppiaEvidence = {
  upstream: "https://github.com/oppia/oppia",
  branches: [
    { pr: 27597, commit: "873199b81244f83504d43dfc9739459d5394499e", run: "40167335898", line: 28 },
    { pr: 27505, commit: "6a13b389d3fb08e19cbeacaa7491c70b5c11cdab", run: "40174245234", line: 214 },
  ],
  firstLanded: "b0a2a9f48df64f2041807c0ff73bf6d4a01f0027",
  landed: "7e5f82dfdd0cd633e13a555f4c926f16fc8e7701",
  landedTree: "79271558a4ef1e3309f0cac017612d2c917b5ce4",
  fixed: { pr: 27811, commit: "6b9292ddd2979cb5d3133bab98695e391fd9fd7c" },
  failedRun: "40452939697",
  failedJobs: 38,
  source: "core/tests/playwright-acceptance-tests/utilities/user/logged-out-user.ts",
  workflow: ".github/workflows/full_stack_tests.yml",
};
const { upstream, branches, firstLanded, landed, landedTree, fixed, source, workflow } = oppiaEvidence;
const [left, right] = branches.map(({ commit }) => commit);
let download;

async function prepareOppia() {
  const local = process.env.GRAPH_MERGE_OPPIA_REPO;
  if (local && !isAbsolute(local)) throw new Error("Set GRAPH_MERGE_OPPIA_REPO to an absolute path.");
  const repo = local || await fetchUpstreamRepository({
    name: "oppia", url: `${upstream}.git`, depth: 100, blobless: true,
    revisions: { left, right, "first-landed": firstLanded, landed, fixed: fixed.commit },
  });
  try {
    const git = (...args) => command("git", args, repo, { timeout: 120_000 });
    const candidate = (await git("merge-tree", "--write-tree", firstLanded, right)).stdout.trim();
    const historical = (await git("rev-parse", `${landed}^{tree}`)).stdout.trim();
    if (candidate !== historical || candidate !== landedTree) throw new Error("Git did not reproduce the historical Oppia merge tree.");
    return { repo, candidate, downloaded: !local };
  } catch (error) {
    if (!local) await removeUpstreamRepository(repo);
    throw error;
  }
}

export function openOppiaReplay() {
  return download ??= prepareOppia().catch((error) => {
    download = undefined;
    throw error;
  });
}

export async function replayOppia({ relate, includeFix, checkInherited = false }) {
  const { repo, candidate } = await openOppiaReplay();
  return reviewSyntax({
    repo, left: checkInherited ? landed : left, right, candidate, source, workflow, relate,
    ...(includeFix ? { fixed: fixed.commit } : {}),
  });
}

export async function disposeOppia() {
  const checkout = await download?.catch(() => undefined);
  download = undefined;
  if (checkout?.downloaded) await removeUpstreamRepository(checkout.repo);
}
