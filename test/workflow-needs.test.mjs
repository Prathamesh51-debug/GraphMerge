import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkCandidate, formatCandidate } from "../src/check.mjs";
import { command } from "../src/workflow.mjs";

test("workflow-needs checks the exact commit and reports source lines for missing jobs and cycles", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "graph-merge-needs-test-"));
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args) => command("git", [
    "-c", "user.name=Graph Merge Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args,
  ], repo);
  const workflow = ".github/workflows/build.yml";
  await git("init");
  await mkdir(join(repo, ".github", "workflows"), { recursive: true });
  const save = async (body) => {
    await writeFile(join(repo, workflow), body);
    await git("add", ".");
    await git("commit", "-m", "Set workflow dependencies");
    return (await git("rev-parse", "HEAD")).stdout.trim();
  };
  const valid = await save("jobs:\n  build: {}\n  test:\n    needs: build\n  publish:\n    needs: [test, build]\n");
  const broken = await save("jobs:\n  build:\n    needs: publish\n  test:\n    needs: build\n  publish:\n    needs: [test, removed]\n");
  const dynamic = await save("jobs:\n  build: {}\n  test:\n    needs: \${{ inputs.job }}\n");
  const check = (revision, file = workflow) => checkCandidate({ repo, revision, workflow: file, policy: "workflow-needs" });
  assert.equal(formatCandidate(await check(valid)).exitCode, 0);
  const report = await check(broken);
  assert.equal(formatCandidate(report).exitCode, 1);
  assert.deepEqual(report.violations.map(({ dependency }) => dependency.kind).sort(), ["cycle", "missing"]);
  assert.match(formatCandidate(report).annotations.join("\n"), /line=7,title=Missing CI job dependency/);
  assert.match(formatCandidate(report).markdown, /build.*publish.*test.*build/s);
  assert.equal(formatCandidate(await check(dynamic)).exitCode, 2);
  assert.equal(formatCandidate(await check(valid, ".github/workflows/absent.yml")).exitCode, 2);
});
