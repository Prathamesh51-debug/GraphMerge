import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkBufVersion, validateBufPolicy } from "./buf-version.mjs";
import { findManifest, findWorkflows, readGitYaml } from "./git-yaml.mjs";
import { checkCandidateSyntax } from "./source-syntax.mjs";
import { checkTaskEntry } from "./task-entry.mjs";
import { checkWorkflowNeeds } from "./workflow-needs.mjs";
import { command, executable } from "./workflow.mjs";

export async function checkCandidate({ repo, revision, task, workflow, source, relate, policy = "buf-version", captureTaskGraph }) {
  if (!/^[a-f0-9]{40}$/.test(revision ?? "")) throw new Error("Supply the exact 40-character candidate commit SHA.");
  if (!["buf-version", "task-entry", "source-syntax", "workflow-needs"].includes(policy)) {
    throw new Error("Choose the buf-version, task-entry, source-syntax or workflow-needs policy.");
  }
  const scanAll = policy === "task-entry" && (workflow === undefined || workflow === "");
  if (scanAll) {
    if (typeof task !== "string" || !/^[\w.-]+$/.test(task)) throw new Error("Task entry checks require a root Taskfile task.");
  } else if (policy === "workflow-needs") {
    if (typeof workflow !== "string" || !/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(workflow)) {
      throw new Error("Specify a YAML file directly under .github/workflows.");
    }
  } else if (policy !== "source-syntax") {
    validateBufPolicy({ task, workflow });
    if (policy === "task-entry" && task.includes(":")) throw new Error("Task entry checks require a root Taskfile task.");
  }
  const git = (...args) => command("git", ["--no-replace-objects", "--literal-pathspecs", ...args], resolve(repo));
  const { stdout } = await git("rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`);
  if (stdout.trim() !== revision) throw new Error("The candidate SHA must identify a commit.");
  if (policy === "workflow-needs") {
    return { revision, policy, ...await checkWorkflowNeeds({ git, revision, workflow }) };
  }
  const directory = await mkdtemp(join(tmpdir(), "graph-merge-check-"));
  try {
    if (policy === "source-syntax") {
      return { revision, policy, ...await checkCandidateSyntax({ directory, git, revision, source, workflow, relate }) };
    }
    const manifestFile = await findManifest(git, revision);
    const read = (file) => readGitYaml(git, revision, file, true);
    const options = { directory, relate, task, manifestFile, read, captureTaskGraph };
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
      workflows.push({ file, status: result.status, resolvedCalls: result.resolvedCalls });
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

const reportCode = (value) => `<code>${String(value).replace(/\r\n?|\n/g, "⏎")
  .replace(/[^a-zA-Z0-9./: %+\-]/gu, (character) => `&#${character.codePointAt(0)};`)}</code>`;
const reportLocation = ({ file, line }) => reportCode(line ? `${file}:${line}` : file);
const dependencyTitle = ({ kind }) => kind === "cycle" ? "CI job dependency cycle" : "Missing CI job dependency";

function checkMarkdown(report, heading, scan) {
  const { policy, status, violations, impact = [], queue = [], workflowParseIssue } = report;
  const markdown = [`### ${heading}`, ""];
  if (scan) {
    markdown.push(`Scanned **${scan.total}** workflows. Resolved task calls in **${scan.matched}**.`, "");
    if (scan.unresolved.length) {
      markdown.push("Unresolved workflows", "", ...scan.unresolved.slice(0, 30).map((file) => `- ${reportCode(file)}`), "");
      if (scan.unresolved.length > 30) markdown.push(`${scan.unresolved.length - 30} more unresolved workflows appear in the check log.`, "");
    }
  }
  const findings = violations.slice(0, 30);
  if (findings[0]?.trace) {
    markdown.push("**Paths to the internal Taskfile task**", "");
    for (const { trace } of findings) {
      markdown.push(`- ${trace.map((node) => `${reportCode(node.name)} (${reportLocation(node)})`).join(" → ")}`);
    }
    markdown.push("");
  } else if (findings[0]?.syntax) {
    const { syntax } = findings[0];
    markdown.push(`Module syntax failed at ${reportLocation(syntax)}.`, "", reportCode(syntax.message), "");
  } else if (findings[0]?.dependency) {
    for (const { dependency } of findings) {
      markdown.push(`- ${dependencyTitle(dependency)} at ${reportLocation(dependency)}. ${dependency.jobs.map(reportCode).join(" → ")}`);
    }
    markdown.push("");
  } else if (findings.length) {
    markdown.push("| Job | GitHub Actions pin | Taskfile version |", "| --- | --- | --- |");
    for (const { taskfile, githubActions } of findings) {
      markdown.push(`| ${reportCode(githubActions.job)} | ${reportCode(githubActions.version)} at ${reportLocation(githubActions)} | ${reportCode(taskfile.version)} at ${reportLocation(taskfile)} |`);
    }
    markdown.push("");
  } else {
    const detail = status === "covered" ? ({
      "buf-version": "All detected Buf pins match the Taskfile.",
      "task-entry": "The resolved task calls are valid.",
      "source-syntax": `Module syntax passed for ${reportCode(report.source)}.`,
      "workflow-needs": "Every declared dependency names a job, and the workflow dependency graph is acyclic.",
    }[policy] ?? "The configured policy passed.")
      : status === "unpinned" ? "A Buf action has no explicit version pin. The check requires a matching pin."
        : "Graph Merge could not verify this candidate within the supported policy.";
    markdown.push(detail, "");
  }
  if (violations.length > findings.length) markdown.push(`${violations.length - findings.length} more findings appear in the check log.`, "");
  if (impact.length) {
    markdown.push("**Downstream job dependencies**", "",
      ...impact.map((path) => `- ${path.map(reportCode).join(" → ")}`), "");
  }
  if (queue.length) {
    markdown.push("**Merge-queue status bypasses**", "", ...queue.map((gate) =>
      `- ${reportCode(gate.dependency)} → ${reportCode(gate.aggregate)}. The status read at ${reportLocation({ file: gate.file, line: gate.statusLine })} is disabled on the queue. It runs the success step at ${reportLocation({ file: gate.file, line: gate.passLine })}.`), "");
  }
  if (workflowParseIssue) {
    markdown.push(`Workflow coverage at ${reportLocation(workflowParseIssue)}. ${workflowParseIssue.reason}`, "");
  }
  return markdown.join("\n");
}

export function formatCandidate(report) {
  const { revision, status, violations } = report;
  const summary = `Graph Merge · ${status} · ${revision}`;
  const annotations = violations.map(({ taskfile, githubActions, trace, syntax, dependency }) => {
    if (dependency) {
      const { file, line, jobs } = dependency;
      return `::error file=${escapeProperty(file)}${line ? `,line=${line}` : ""},title=${dependencyTitle(dependency)}::${escapeMessage(jobs.join(" → "))}`;
    }
    if (syntax) {
      return `::error file=${escapeProperty(syntax.file)},line=${syntax.line},title=Module syntax error::${escapeMessage(syntax.message)}`;
    }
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
  let scan;
  if (report.workflows) {
    const unresolved = report.workflows.filter(({ status }) => status === "inconclusive").map(({ file }) => file);
    const detail = unresolved.length ? ` Unresolved workflows: ${unresolved.join(", ")}.` : "";
    const matched = report.workflows.filter(({ resolvedCalls }) => resolvedCalls > 0).length;
    scan = { total: report.workflows.length, matched, unresolved };
    annotations.push(`::notice title=Workflow scan::${escapeMessage(`Scanned ${scan.total} workflows and resolved task calls in ${matched}.${detail}`)}`);
  }
  return { summary, annotations, markdown: checkMarkdown(report, summary, scan),
    exitCode: status === "covered" ? 0 : status === "violation" ? 1 : 2 };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [repo, revision, task, workflow, policy, source] = process.argv.slice(2);
    if (![6, 7, 8].includes(process.argv.length)) {
      throw new Error('Usage: node src/check.mjs REPO CANDIDATE_SHA TASK WORKFLOW [POLICY] [SOURCE]');
    }
    const report = await checkCandidate({ repo, revision, task, workflow, policy, source,
      relate: executable(process.env.RELATE_BIN, "relate") });
    const result = formatCandidate(report);
    console.log(result.summary);
    for (const annotation of result.annotations) console.log(annotation);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, result.markdown);
    process.exitCode = result.exitCode;
  } catch (error) {
    console.error(`::error title=Graph Merge could not review this commit::${escapeMessage(error.message)}`);
    process.exitCode = 2;
  }
}
