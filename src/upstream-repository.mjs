import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "./workflow.mjs";

export function removeUpstreamRepository(directory) {
  return rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}

export async function fetchUpstreamRepository({ name, url, depth, revisions, blobless = false, filter }) {
  const directory = await mkdtemp(join(tmpdir(), `graph-merge-${name}-`));
  const git = (...args) => command("git", args, directory, {
    timeout: 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  try {
    await git("init", "--bare");
    const refs = Object.entries(revisions).map(([label, commit]) => `${commit}:refs/heads/${label}`);
    const objectFilter = filter ?? (blobless ? "blob:none" : undefined);
    if (objectFilter) await git("remote", "add", "origin", url);
    await git("fetch", `--depth=${depth}`, "--no-tags",
      ...(objectFilter ? ["--filter=" + objectFilter, "origin"] : [url]), ...refs);
    await git("symbolic-ref", "HEAD", `refs/heads/${Object.keys(revisions)[0]}`);
    return directory;
  } catch (error) {
    await removeUpstreamRepository(directory).catch((cleanupError) => {
      process.emitWarning(`Could not clean up the interrupted upstream fetch: ${cleanupError.code}`);
    });
    throw error;
  }
}
