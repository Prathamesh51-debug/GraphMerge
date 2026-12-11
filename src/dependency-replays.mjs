import { isAbsolute } from "node:path";
import { checkCandidate } from "./check.mjs";
import { readGitYaml } from "./git-yaml.mjs";
import { fetchUpstreamRepository, removeUpstreamRepository } from "./upstream-repository.mjs";
import { checkWorkflowNeeds } from "./workflow-needs.mjs";
import { command } from "./workflow.mjs";

const revision = (label, sha, links = []) => ({ label, sha, links });
const link = (label, path) => ({ label, path });

const entries = [
  {
    id: "sergeant", name: "Sergeant", repo: "Skords-01/Sergeant", category: "merge-only",
    workflow: ".github/workflows/ci.yml",
    description: "One PR renamed a smoke test. Another added a reporting job that still depended on its old name.",
    qualification: "The affected CI workflow passed on both original heads. The split PR also had an unrelated failed iOS workflow. The timing PR’s green CI run was recorded on push.",
    originals: [
      revision("Split smoke E2E into critical flow", "813cf326749124fbb413de4b9a6472e875cac98b",
        [link("Original PR", "pull/940"), link("Passing CI", "actions/runs/24995077199")]),
      revision("Add pipeline duration trend", "d25b950acfb156572a1cc00c8ea1e215c47c8461",
        [link("Original PR", "pull/951"), link("Passing CI", "actions/runs/24995511055")]),
    ],
    broken: revision("Historical landed merge", "d0d738d6afd9fef3c4e8ce594a59ce7b15bfa59a",
      [link("Failed CI", "actions/runs/24995822718")]),
    fixed: revision("Point the summary at critical-flow", "b9d78f132e5999e9be5ac3f1f1faf45c599dd1ee"),
    fixedNote: "This clears the dependency check. The recorded upstream run still had other failures.",
    pairTree: "410d7bb85485e8f08005284528b786f2cf2bea21",
  },
  {
    id: "darwin-nix", name: "darwin-nix", repo: "dezren39/darwin-nix", category: "merge-only",
    workflow: ".github/workflows/flake-checks-build.yml",
    description: "One PR removed nix-eval. Another added a ci-fix job that still depended on it.",
    qualification: "Both original heads pass the local dependency check. The affected workflow passed after the cleanup landed, but no hosted run was found for the other original head.",
    originals: [
      revision("Remove retired CI jobs", "64740f2ab9b415972f10257d13c266b994ab31fd",
        [link("Original PR", "pull/1181"), link("Passing CI after this PR landed", "actions/runs/41047947520")]),
      revision("Add the CI repair job", "1a3ac3d50a98d051d9e8b362e78ebf1c5e73da5d", [link("Original PR", "pull/1183")]),
    ],
    broken: revision("Landed merge", "4e52e1cae9c4882ea1ba7ff0d15ecf85d21650a1",
      [link("Failed CI", "actions/runs/41057856448")]),
    fixed: revision("Repair the dangling dependency", "bdebf5396de764acffa550e3405b80f98c3e04a7", [link("Repair PR", "pull/1186")]),
    pairTree: "3a64314627590a6e490069ea80a541f36f83a3ac",
  },
  {
    id: "spackle", name: "Spackle", repo: "A2-ai/spackle", category: "inherited",
    workflow: ".github/workflows/build.yaml",
    description: "The release job pointed to a missing prepare job in a reusable workflow.",
    originals: [
      revision("Main-side revision", "6b7d3875192db13ab24fd475d43224cdef384275", [link("Passing build", "actions/runs/25119359543")]),
      revision("WASM branch before merge", "20aac13b6b06c058dde7538a2a39047cafdd25c7"),
    ],
    broken: revision("Landed WASM merge", "794b9622dd102177721e84c6ba173b25aae2f567", [link("Failed release workflow", "actions/runs/25123557256")]),
    fixed: revision("Fix the job reference", "3f7c835a2ed8f487d540ce0eff906ae47c45ab40"),
  },
  {
    id: "burn-lm", name: "Burn-LM", repo: "tracel-ai/burn-lm", category: "inherited",
    workflow: ".github/workflows/publish.yml",
    description: "The registry job needed publish-burn-lm-llamas, while the defined job used the singular llama.",
    originals: [
      revision("Release branch before merge", "16ba7528d008872504efc7467faf09b39e633c6e"),
      revision("Update publish order", "860adcf77cdd0387b98ec5161649cab2b7895633"),
    ],
    broken: revision("Merge main into the release branch", "01593f3467f156758bc87714614838ea5062d812",
      [link("Failed publish workflow", "actions/runs/16731567706")]),
    fixed: revision("Correct the publishing dependency", "eb18926deac0cdf077c26baf320648231e15a678",
      [link("Publish workflow history", "actions/workflows/publish.yml")]),
  },
  {
    id: "kmagmux", name: "KMagMux", repo: "arran4/KMagMux", category: "inherited",
    workflow: ".github/workflows/ci.yml",
    description: "The Qt release job still needed cpp-qt-build-test after the branch changed the workflow.",
    originals: [
      revision("Main before merge", "2751994338b2ebc10eb5468ea2e65599535cb25d"),
      revision("Fix cppcheck warning in LocalProgramConnector", "72097399b7e1d62e45578b2abe723fcaf45fb218", [link("Original PR", "pull/136")]),
    ],
    broken: revision("Landed cppcheck PR", "62039a91c952144f619a0f56d32c41d7fbec85ff"),
    fixed: revision("Correct invalid job dependency", "e5ff70546e0a4d96cfe9d9f4b5789cfccb5da069", [link("Repair PR", "pull/137")]),
  },
  {
    id: "aixle", name: "Aixle Insights", repo: "AixleHQ/insights", category: "inherited",
    workflow: ".github/workflows/ci.yml",
    description: "The migration job still listed two checks that were removed from the workflow.",
    originals: [
      revision("Main before merge", "da559cbecd8cd482697f5074aef9dc7a9de16e3c"),
      revision("Package migration PR head", "a90f36c66dd21c55b9a4afb1dfa9a6b6d95c5f87", [link("Original PR", "pull/250")]),
    ],
    broken: revision("Landed package migration", "94be134ddafa656e3c53ae033ef9122b873e4063"),
    fixed: revision("Remove stale job dependencies", "5fad7b95817ba05c1f672a8d1f55fa9a9cef4a5e"),
  },
  {
    id: "dot", name: "U.S. DOT event platform", repo: "US-Department-of-Transportation/enterprise_event_driven_platform", category: "commit",
    workflow: ".github/workflows/ci.yml",
    description: "The end-to-end test still depended on a build job named build after the build job name changed.",
    originals: [revision("Previous commit", "7c93eb077a939baf42cbc587a5a3ec36347b8542")],
    broken: revision("Map decision-maker service to its database", "bf3ac7c92516b01a0e1fc787dcc23a2339cf0480"),
    fixed: revision("Point the tests at build-services", "dcb1585f1b01a76a442172980b731c26c9372763"),
  },
  {
    id: "phpworkbench", name: "PHPWorkbench", repo: "lexusblack/phpworkbench", category: "commit",
    workflow: ".github/workflows/build-packages.yml",
    description: "Publishing the release depended on a Windows packaging job whose name had changed.",
    originals: [revision("Previous release commit", "eb3ebd3d9885c8656ae18bce38301f786347aa00")],
    broken: revision("Release with broken Windows job reference", "dc4be64883f71dcbd95664c70604bdacd616d85e"),
    fixed: revision("Point publishing at package-windows-exe", "e501a993bb7b49a2dc11a1d390daeccdfc01fe72"),
  },
];

export const dependencyReplays = new Map(entries.map(entry => [entry.id, entry]));
const downloads = new Map();

async function repository(entry) {
  const local = JSON.parse(process.env.GRAPH_MERGE_DEPENDENCY_REPOS ?? "{}")[entry.id];
  if (local !== undefined && (typeof local !== "string" || !isAbsolute(local))) {
    throw new Error("Dependency replay checkout must be an absolute path.");
  }
  if (local) return local;
  if (!downloads.has(entry.id)) {
    const revisions = Object.fromEntries([...entry.originals, entry.broken, entry.fixed].map(({ sha }, i) => ["case-" + i, sha]));
    downloads.set(entry.id, fetchUpstreamRepository({
      name: entry.id, url: "https://github.com/" + entry.repo + ".git",
      depth: entry.pairTree ? 30 : 1, blobless: true, revisions,
    }).catch(error => {
      downloads.delete(entry.id);
      throw error;
    }));
  }
  return downloads.get(entry.id);
}

export async function replayDependency(entry, stage) {
  const repo = await repository(entry);
  const revisions = stage === "originals" ? entry.originals : [entry[stage]];
  const git = (...args) => command("git", ["--no-replace-objects", ...args], repo, { timeout: 120_000 });
  const results = [];
  for (const source of revisions) {
    await git("cat-file", "-s", `${source.sha}:${entry.workflow}`);
    const report = await checkCandidate({ repo, revision: source.sha, policy: "workflow-needs", workflow: entry.workflow });
    results.push({ source, report });
  }
  if (stage === "fixed") {
    await git("cat-file", "-s", `${entry.broken.sha}:${entry.workflow}`);
    const broken = await checkWorkflowNeeds({ git, revision: entry.broken.sha, workflow: entry.workflow });
    const fixed = await readGitYaml(git, entry.fixed.sha, entry.workflow);
    const jobs = fixed.value.jobs ?? {};
    const changes = [...new Set(broken.violations.map(({ dependency }) => dependency.jobs[0]))].map((job) => {
      const missing = !Object.hasOwn(jobs, job);
      const needs = jobs[job]?.needs;
      const line = fixed.line(["jobs", job, "needs"]) ?? fixed.line(["jobs", job]);
      return { job, missing, needs: Array.isArray(needs) ? needs : typeof needs === "string" ? [needs] : [], line };
    });
    return { results, changes };
  }
  if (stage !== "broken" || !entry.pairTree) return { results };

  const { stdout } = await git("merge-tree", "--write-tree", ...entry.originals.map(({ sha }) => sha));
  const tree = stdout.trim();
  if (tree !== entry.pairTree) throw new Error("Unexpected reconstructed merge tree.");
  const combined = await checkWorkflowNeeds({ git, revision: tree, workflow: entry.workflow });
  return { results, pair: { tree, ...combined } };
}

export async function disposeDependencyReplays() {
  const pending = [...downloads.values()];
  downloads.clear();
  await Promise.allSettled(pending.map(async directory => removeUpstreamRepository(await directory)));
}
