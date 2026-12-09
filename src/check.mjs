import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkBufVersion, validateBufPolicy } from "./buf-version.mjs";
import { findManifest, readGitYaml } from "./git-yaml.mjs";
import { command, executable } from "./workflow.mjs";

export async function checkCandidate({ repo, revision, task, workflow, relate }) {
  if (!/^[a-f0-9]{40}$/.test(revision ?? "")) throw new Error("Supply the exact 40-character candidate commit SHA.");
  validateBufPolicy({ task, workflow });
  const git = (...args) => command("git", ["--no-replace-objects", "--literal-pathspecs", ...args], resolve(repo));
  const { stdout } = await git("rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`);
  if (stdout.trim() !== revision) throw new Error("The candidate SHA must identify a commit.");
  const directory = await mkdtemp(join(tmpdir(), "graph-merge-check-"));
  try {
    return { revision, ...await checkBufVersion({
      directory, relate, task, workflow, manifestFile: await findManifest(git, revision),
      read: (file) => readGitYaml(git, revision, file, true),
    }) };
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}

const escapeMessage = (value) => String(value).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const escapeProperty = (value) => escapeMessage(value).replaceAll(":", "%3A").replaceAll(",", "%2C");

export function formatCandidate(report) {
  const { revision, status, violations } = report;
  const summary = `Graph Merge · ${status} · ${revision}`;
  const annotations = violations.map(({ taskfile, githubActions }) => {
    const location = githubActions.line ? `,line=${githubActions.line}` : "";
    const sourceLine = taskfile.line ? `:${taskfile.line}` : "";
    const message = `Job ${githubActions.job} pins Buf ${githubActions.version}. `
      + `${taskfile.file}${sourceLine} sets BUF_VERSION to ${taskfile.version} for ${taskfile.task}.`;
    return `::error file=${escapeProperty(githubActions.file)}${location},title=Buf version mismatch::${escapeMessage(message)}`;
  });
  if (!annotations.length && status !== "covered") {
    annotations.push(`::error title=Buf policy could not pass::Candidate result was ${status}. Verify the installer and explicit Actions pins.`);
  }
  for (const jobs of report.impact ?? []) {
    annotations.push(`::notice title=Downstream job dependency::${escapeMessage(jobs.join(" → "))}`);
  }
  return { summary, annotations, exitCode: status === "covered" ? 0 : status === "violation" ? 1 : 2 };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [repo, revision, task, workflow] = process.argv.slice(2);
    if (process.argv.length !== 6) throw new Error("Usage: node src/check.mjs REPO CANDIDATE_SHA INSTALL_TASK WORKFLOW");
    const report = await checkCandidate({ repo, revision, task, workflow, relate: executable(process.env.RELATE_BIN, "relate") });
    const result = formatCandidate(report);
    console.log(result.summary);
    for (const annotation of result.annotations) console.log(annotation);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `### ${result.summary}\n`);
    process.exitCode = result.exitCode;
  } catch (error) {
    console.error(`::error title=Graph Merge could not review this commit::${escapeMessage(error.message)}`);
    process.exitCode = 2;
  }
}
