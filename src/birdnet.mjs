import { isAbsolute } from "node:path";
import { checkCandidate } from "./check.mjs";
import { fetchUpstreamRepository, removeUpstreamRepository } from "./upstream-repository.mjs";

const upstream = "https://github.com/tphakala/birdnet-go";
export const birdnetEvidence = {
  upstream,
  pullRequest: 3192,
  passingRun: "26545893162",
  task: "check-tensorflow",
  revisions: {
    before: "6709641b734da7d7e497f3813596efd9b9f41abc",
    pr: "60018d4ea78cc5a97a2414ee2511d69a5cc31094",
    landed: "afe6b3fd5aa8b4298ec7d12a6cf4e49d8e1bbca2",
    fixed: "1147ed54614f9ebcd43fde771f145d80c89b51fd",
  },
  workflows: [
    { file: ".github/workflows/frontend-e2e-test.yml", title: "Playwright E2E", jobs: [["e2e-tests"]] },
    { file: ".github/workflows/reverse-proxy-test.yml", title: "Nginx reverse proxy", jobs: [["reverse-proxy-tests"]] },
    { file: ".github/workflows/frontend-integration-test.yml", title: "Frontend integration", jobs: [["browser-integration-tests"]] },
    { file: ".github/workflows/golangci-lint.yml", title: "Go lint", jobs: [["golangci"]] },
    { file: ".github/workflows/golangci-test.yml", title: "Go tests", jobs: [["golangci", "golangci"], ["unit-tests"], ["testcontainer-tests"]] },
  ],
};
let download;

export function fetchBirdnetRepository(revisions = birdnetEvidence.revisions) {
  return fetchUpstreamRepository({
    name: "birdnet", url: `${upstream}.git`, depth: 1, revisions, blobless: true,
  });
}

export async function replayBirdnet({ relate, fixed }) {
  const local = process.env.GRAPH_MERGE_BIRDNET_REPO;
  if (local && !isAbsolute(local)) throw new Error("Set GRAPH_MERGE_BIRDNET_REPO to an absolute path.");
  const { pr, fixed: fixedCommit } = birdnetEvidence.revisions;
  const repo = local || await (download ??= fetchBirdnetRepository({ pr, fixed: fixedCommit }).catch((error) => {
    download = undefined;
    throw new Error("Could not fetch BirdNET-Go. Retry or set GRAPH_MERGE_BIRDNET_REPO.", { cause: error });
  }));
  const revision = birdnetEvidence.revisions[fixed ? "fixed" : "pr"];
  const result = await checkCandidate({ repo, revision, task: birdnetEvidence.task, relate, policy: "task-entry" });
  const workflows = birdnetEvidence.workflows.map(({ file, title }) => ({
    title, file, status: result.workflows.find((check) => check.file === file)?.status ?? "entry-unavailable",
    violations: result.violations.filter(({ trace }) => trace[0].file === file),
  }));
  return { revision, workflows, status: result.status, checkedWorkflows: result.workflows.length };
}

export async function disposeBirdnet() {
  const directory = await download?.catch(() => undefined);
  download = undefined;
  if (directory) await removeUpstreamRepository(directory);
}
