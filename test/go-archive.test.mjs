import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { reviewMerge } from "../src/review.mjs";
import { command, executable } from "../src/workflow.mjs";
import { fileURLToPath } from "node:url";

test("review identifies the archive chosen by an internal Linux installer on ARM64", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "graph-go-archive-"));
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args) => command("git", [
    "-c", "user.name=Graph Merge Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", ...args,
  ], repo);
  const writeInstaller = (selection, filename) => writeFile(join(repo, "Taskfile.yml"), JSON.stringify({
    version: "3",
    tasks: {
      setup: { cmds: [{ task: "install" }] },
      install: { internal: true, cmds: [
        'if [[ "$OSTYPE" == "linux-gnu"* ]]; then\n'
        + '  GO_VERSION="1.25.3"\n'
        + '  if [ "$INSTALL_GO" = true ]; then\n'
        + selection
        + '    if ! wget "https://go.dev/dl/' + filename + '"; then\n'
        + '      exit 1\n'
        + '    fi\n'
        + '  fi\n'
        + 'fi',
      ] },
    },
  }));
  await git("init", "-b", "base");
  await git("commit", "--allow-empty", "-m", "Before setup");
  await git("switch", "-c", "installer");
  await writeInstaller("", "go${GO_VERSION}.linux-amd64.tar.gz");
  await git("add", "Taskfile.yml");
  await git("commit", "-m", "Add installer");
  await git("switch", "-c", "portable");
  await writeInstaller(
    '    case "$(uname -m)" in\n'
    + '      x86_64) GO_ARCH="amd64";;\n'
    + '      aarch64|arm64) GO_ARCH="arm64";;\n'
    + '      *) exit 1;;\n'
    + '    esac\n'
    + '    GO_TARBALL="go${GO_VERSION}.linux-${GO_ARCH}.tar.gz"\n',
    "${GO_TARBALL}",
  );
  await git("commit", "-am", "Select the host archive");
  const options = { repo, left: "base", entry: "setup", goArchive: true,
    relate: executable(process.env.RELATE_BIN, "relate") };
  const original = await reviewMerge({ ...options, right: "installer" });
  assert.equal(original.checks.base.status, "entry-unavailable");
  assert.equal(original.checks.right.status, "violation");
  assert.equal(original.checks.merged.status, "violation");
  assert.equal(original.mergeOnly, false);
  assert.equal(original.checks.merged.archives[0].archive, "go1.25.3.linux-amd64.tar.gz");
  assert.deepEqual(original.checks.merged.archives[0].trace.map(({ step }) => step), ["setup", "install", "Go archive"]);
  const cli = fileURLToPath(new URL("../src/review.mjs", import.meta.url));
  await assert.rejects(command(process.execPath,
    [cli, repo, "auto", "base", "installer", "setup", "--go-archive", "linux-arm64"], repo),
  (error) => error.code === 1 && JSON.parse(error.stdout).checks.merged.status === "violation");
  const fixed = await reviewMerge({ ...options, right: "portable" });
  assert.equal(fixed.checks.merged.status, "covered");
  assert.equal(fixed.checks.merged.archives[0].archive, "go1.25.3.linux-arm64.tar.gz");

  await git("switch", "-c", "dynamic");
  await writeInstaller('    GO_TARBALL="$(pick-archive)"\n', "${GO_TARBALL}");
  await git("commit", "-am", "Delegate archive selection");
  const dynamic = await reviewMerge({ ...options, right: "dynamic" });
  assert.equal(dynamic.checks.merged.status, "inconclusive");
});
