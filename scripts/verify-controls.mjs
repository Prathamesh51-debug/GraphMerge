import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { readGitYaml } from "../src/git-yaml.mjs";
import { reviewMerge } from "../src/review.mjs";
import { fetchUpstreamRepository, removeUpstreamRepository } from "../src/upstream-repository.mjs";
import { command, executable } from "../src/workflow.mjs";

const cases = [
  {
    name: "ferretdb",
    url: "https://github.com/FerretDB/FerretDB.git",
    environment: "GRAPH_MERGE_FERRETDB_REPO",
    depth: 256,
    left: "8c2c8b5cc3cefd90d28415e60db26bd390a84970",
    right: "53b8505f24b43f47566278cdc151700ef2f6d023",
    tree: "6a638ee970d434461d3a42ab74459b293575fae5",
    bases: ["00f5a2894a4864c97337175336e2b3788bb591dc", "783d39086cadbfdcecaf458053e0a25b9c06e828"],
    entry: "test-integration-yugabytedb",
    validate: "go test -c -o /dev/null ./...",
  },
  {
    name: "goreleaser",
    url: "https://github.com/goreleaser/goreleaser.git",
    environment: "GRAPH_MERGE_GORELEASER_REPO",
    depth: 10,
    left: "c48e97ec05dc3a28423122b0e45aeb21134fcae8",
    right: "1985b7548d4982d698a4fcaec0230ba4f1a8c2a2",
    tree: "144f0deb8032545e0beabb352c17a8f572ff6591",
    bases: ["861d26abb1395cef74ecb40da373d952b8cd0fca"],
    entry: "ci",
    validate: "go mod tidy",
    publish: "go build",
  },
];
const relate = executable(process.env.RELATE_BIN, "relate");

async function verify({ name, url, environment, depth, left, right, tree, bases, entry, validate, publish }) {
  const local = process.env[environment];
  if (local && !isAbsolute(local)) throw new Error(`Set ${environment} to an absolute path.`);
  const repo = local || await fetchUpstreamRepository({ name, url, depth, revisions: { left, right } });
  try {
    let target = publish;
    if (!target) {
      const git = (...args) => command("git", ["--no-replace-objects", "--literal-pathspecs", ...args], repo);
      const taskfile = await readGitYaml(git, left, "Taskfile.yml");
      const integrationTest = taskfile.value.tasks[entry].cmds.find((step) =>
        typeof step === "string" && step.trimStart().startsWith("../bin/envtool{{exeExt}} tests run"));
      assert.ok(integrationTest, "Expected the original YugabyteDB test invocation.");
      target = integrationTest.trim();
    }
    const report = await reviewMerge({ repo, left, right, entry, validate, publish: target, relate });
    const statuses = Object.fromEntries(["left", "right", "merged"].map((key) => [key, report.checks[key].status]));
    assert.equal(report.mergedTree, tree, name);
    assert.deepEqual(report.bases.map(({ revision }) => revision).sort(), bases, name);
    assert.deepEqual(Object.values(statuses), ["covered", "covered", "covered"], name);
    assert.equal(report.mergeOnly, false, name);
    assert.deepEqual(report.checks.merged.violations, [], name);
    return { repository: name, originalHeads: [left, right], mergeTree: tree, mergeBases: bases,
      entry, validation: validate, statuses, mergeOnlyFindings: 0 };
  } finally {
    if (!local) await removeUpstreamRepository(repo);
  }
}

const results = await Promise.allSettled(cases.map(verify));
for (const result of results) if (result.status === "rejected") throw result.reason;
console.log(JSON.stringify({ scope: "Exact original Git heads and one configured Taskfile policy per repository.",
  controls: results.map(({ value }) => value) }, null, 2));
