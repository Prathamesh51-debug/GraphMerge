import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkBufVersion, validateBufPolicy } from "./buf-version.mjs";
import { findManifest, findWorkflows, readGitYaml } from "./git-yaml.mjs";
import { checkTaskEntry } from "./task-entry.mjs";
import { command, executable } from "./workflow.mjs";

export async function checkCandidate({ repo, revision, task, workflow, relate, policy = "buf-version" }) {
  if (!/^[a-f0-9]{40}$/.test(revision ?? "")) throw new Error("Supply the exact 40-character candidate commit SHA.");
  if (!["buf-version", "task-entry"].includes(policy)) throw new Error("Choose the buf-version or task-entry policy.");
  const scanAll = policy === "task-entry" && (workflow === undefined || workflow === "");
  if (scanAll) {
    if (typeof task !== "string" || !/^[\w.-]+$/.test(task)) throw new Error("Task entry checks require a root Taskfile task.");
  } else {
    validateBufPolicy({ task, workflow });
    if (policy === "task-entry" && task.includes(":")) throw new Error("Task entry checks require a root Taskfile task.");
  }
  const git = (...args) => command("git", ["--no-replace-objects", "--literal-pathspecs", ...args], resolve(repo));
  const { stdout } = await git("rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`);
  if (stdout.trim() !== revision) throw new Error("The candidate SHA must identify a commit.");
  const directory = await mkdtemp(join(tmpdir(), "graph-merge-check-"));
  try {
    const manifestFile = await findManifest(git, revision);
    const read = (file) => readGitYaml(git, revision, file, true);
    const options = { directory, relate, task, manifestFile, read };
    if (!scanAll) {
      const check = policy === "task-entry" ? checkTaskEntry : checkBufVersion;
      return { revision, policy, ...await check({ ...options, workflow }) };
    }

    const files = await findWorkflows(git, revision);
    const documents = new Map();
    const readOnce = (file) => {
      if (!documents.has(file)) documents.set(file, read(file));
      return documents.get(file);
    };
    const workflows = [];
    const violations = [];
    for (const file of files) {
      const result = await checkTaskEntry({ ...options, workflow: file, read: readOnce });
      workflows.push({ file, status: result.status });
      violations.push(...result.violations);
    }
    const statuses = new Set(workflows.map(({ status }) => status));
    const status = ["violation", "inconclusive", "covered"].find((value) => statuses.has(value)) ?? "entry-unavailable";
    return { revision, policy, status, violations, workflows };
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}

const escapeMessage = (value) => String(value).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const escapeProperty = (value) => escapeMessage(value).replaceAll(":", "%3A").replaceAll(",", "%2C");

export function formatCandidate(report) {
  const { revision, status, violations } = report;
  const summary = `Graph Merge · ${status} · ${revision}`;
  const annotations = violations.map(({ taskfile, githubActions, trace }) => {
    if (trace) {
      const { file, line } = trace[trace[1].kind === "reusable-job" ? 0 : 1];
      const path = trace.map((node) => `${node.name} (${node.file}${node.line ? `:${node.line}` : ""})`).join(" → ");
      return `::error file=${escapeProperty(file)}${line ? `,line=${line}` : ""},title=CI calls an internal Taskfile task::${escapeMessage(path)}`;
    }
    const location = githubActions.line ? `,line=${githubActions.line}` : "";
    const sourceLine = taskfile.line ? `:${taskfile.line}` : "";
    const message = `Job ${githubActions.job} pins Buf ${githubActions.version}. `
      + `${taskfile.file}${sourceLine} sets BUF_VERSION to ${taskfile.version} for ${taskfile.task}.`;
    return `::error file=${escapeProperty(githubActions.file)}${location},title=Buf version mismatch::${escapeMessage(message)}`;
  });
  if (!annotations.length && status !== "covered") {
    annotations.push(`::error title=Graph Merge policy could not pass::Candidate result was ${status}.`);
  }
  for (const jobs of report.impact ?? []) {
    annotations.push(`::notice title=Downstream job dependency::${escapeMessage(jobs.join(" → "))}`);
  }
  if (report.workflows) {
    const unresolved = report.workflows.filter(({ status }) => status === "inconclusive").map(({ file }) => file);
    const detail = unresolved.length ? ` Unresolved workflows: ${unresolved.join(", ")}.` : "";
    const matched = report.workflows.filter(({ status }) => status === "covered" || status === "violation").length;
    annotations.push(`::notice title=Workflow scan::${escapeMessage(`Scanned ${report.workflows.length} workflows and resolved task calls in ${matched}.${detail}`)}`);
  }
  return { summary, annotations, exitCode: status === "covered" ? 0 : status === "violation" ? 1 : 2 };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [repo, revision, task, workflow, policy] = process.argv.slice(2);
    if (![6, 7].includes(process.argv.length)) throw new Error('Usage: node src/check.mjs REPO CANDIDATE_SHA TASK WORKFLOW [POLICY] (use "" to scan all workflows with task-entry)');
    const report = await checkCandidate({ repo, revision, task, workflow, policy, relate: executable(process.env.RELATE_BIN, "relate") });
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
