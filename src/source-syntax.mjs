import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { LineCounter, parseDocument } from "yaml";
import ts from "typescript";
import { readGitText } from "./git-yaml.mjs";
import { traceSyntaxReview } from "./graph.mjs";
import { command, executable } from "./workflow.mjs";

function typescriptDiagnostic(text) {
  const path = "/candidate.mts";
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const options = { noResolve: true, noLib: true, types: [], experimentalDecorators: true };
  const program = ts.createProgram([path], options, {
    getSourceFile: (file) => file === path ? source : undefined,
    getDefaultLibFileName: () => "",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (file) => file,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (file) => file === path,
    readFile: (file) => file === path ? text : undefined,
  });
  // Restrict the binder check to local declaration collisions. No imports or project type checks.
  const collisionCodes = new Set([2300, 2393, 2440, 2451]);
  const diagnostic = program.getSyntacticDiagnostics(source)[0]
    ?? program.getSemanticDiagnostics(source).find(({ code }) => collisionCodes.has(code));
  if (!diagnostic) return undefined;
  return { line: source.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " ") };
}

async function inspectSyntax({ directory, role, revision, source, text }) {
  const result = { role, revision, status: "covered", line: 0, message: "" };
  if (text === undefined) return { ...result, status: "entry-unavailable" };
  let javascript = text;
  if (!source.endsWith(".mjs")) {
    try {
      javascript = stripTypeScriptTypes(text, { mode: "strip" });
    } catch (error) {
      if (error.code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX" || error.code === "ERR_INVALID_TYPESCRIPT_SYNTAX") {
        const diagnostic = typescriptDiagnostic(text);
        if (diagnostic) return { ...result, status: "violation", ...diagnostic };
        if (error.code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") return result;
      }
      return { ...result, status: "inconclusive", message: error.code ?? "TypeScript stripping failed" };
    }
  }
  const file = join(directory, `${role}.mjs`);
  await writeFile(file, javascript);
  try {
    await command(process.execPath, ["--check", file], directory,
      { env: { ...process.env, NODE_OPTIONS: "" } });
    return result;
  } catch (error) {
    const diagnostic = error.stderr?.match(/\.mjs:(\d+)\r?\n[\s\S]*?\r?\n\r?\nSyntaxError: ([^\r\n]+)/);
    if (error.code !== 1 || !diagnostic) throw error;
    return { ...result, status: "violation", line: Number(diagnostic[1]), message: diagnostic[2] };
  }
}

const condition = (value) => String(value ?? "").trim().replace(/^\$\{\{\s*|\s*\}\}$/g, "").trim();
const outsideQueue = /^github\.event_name\s*!=\s*'merge_group'$/;
const onlyQueue = /^github\.event_name\s*==\s*'merge_group'$/;
const failureGuard = /^github\.event_name\s*!=\s*'merge_group'\s*&&\s*steps\.([\w-]+)\.outputs\.[\w-]+\s*==\s*'failure'$/;

function queueGates(text, file, sameOnBothHeads) {
  if (text === undefined) return { gates: [], parseIssue: { file, line: 0, reason: "Workflow is absent from the candidate." } };
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { lineCounter });
  const firstProblem = Math.min(...document.errors.map((error) => error.pos[0]));
  const parsed = document.toJS({ maxAliasCount: 20 });
  const trigger = parsed?.on;
  const listens = Array.isArray(trigger) ? trigger.includes("merge_group")
    : typeof trigger === "string" ? trigger === "merge_group"
      : trigger && Object.hasOwn(trigger, "merge_group")
        && (trigger.merge_group?.types === undefined
          || (Array.isArray(trigger.merge_group.types) && trigger.merge_group.types.includes("checks_requested")));
  const triggerEnd = document.getIn(["on"], true)?.range?.[2] ?? Infinity;
  // A parser error in a later, unrelated job does not change an earlier job's conditions.
  const jobs = listens && triggerEnd <= firstProblem ? parsed.jobs ?? {} : {};
  const gates = Object.entries(jobs).flatMap(([aggregate, job]) => {
    const jobEnd = document.getIn(["jobs", aggregate], true)?.range?.[2];
    if (jobEnd === undefined || jobEnd > firstProblem) return [];
    if (condition(job?.if) !== "always()" || !Array.isArray(job.steps)) return [];
    const needs = typeof job.needs === "string" ? [job.needs] : job.needs;
    if (!Array.isArray(needs) || !needs.length || !needs.every((name) => typeof name === "string" && Object.hasOwn(jobs, name))) {
      return [];
    }
    const steps = job.steps;
    const status = steps.findIndex((step) => outsideQueue.test(condition(step?.if))
      && typeof step.id === "string" && /^toJson\(needs\)$/i.test(condition(step.with?.jobs)));
    if (status < 0) return [];
    const failure = steps.findIndex((step) => failureGuard.exec(condition(step?.if))?.[1] === steps[status].id
      && typeof step.run === "string" && /^\s*exit 1\s*$/m.test(step.run));
    const pass = steps.findIndex((step) => onlyQueue.test(condition(step?.if))
      && typeof step.run === "string" && /^echo "[^"\r\n$\\`]*"\s*$/.test(step.run.trim()));
    if (failure < 0 || pass < 0 || steps.some((step, index) => index !== failure && index !== pass
      && !outsideQueue.test(condition(step?.if)))) return [];
    const line = (index, key) => {
      const offset = document.getIn(["jobs", aggregate, "steps", index, key], true)?.range?.[0];
      return offset === undefined ? 0 : lineCounter.linePos(offset).line;
    };
    return needs.map((dependency) => ({ aggregate, dependency, file, statusLine: line(status, "if"),
      failureLine: line(failure, "if"), passLine: line(pass, "run"), sameOnBothHeads }));
  });
  return { gates, ...(document.errors.length ? { parseIssue: {
    file, line: lineCounter.linePos(firstProblem).line,
    reason: "The YAML parser rejected a later portion. Queue findings only use jobs parsed before that point.",
  } } : {}) };
}

function validatePaths(source, workflow) {
  if (!/^[\w./-]+\.(ts|mts|mjs)$/.test(source ?? "") || source.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Specify a repository-relative .ts, .mts or .mjs module.");
  }
  if (workflow && !/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(workflow)) {
    throw new Error("Specify a YAML file directly under .github/workflows.");
  }
}

export async function checkCandidateSyntax({ directory, git, revision, source, workflow, relate }) {
  validatePaths(source, workflow);
  const { status, message, line } = await inspectSyntax({ directory, role: "candidate", revision, source,
    text: await readGitText(git, revision, source, true) });
  const violations = status === "violation" ? [{ syntax: { file: source, line, message } }] : [];
  const report = { source, status, violations };
  if (workflow) {
    const { gates, parseIssue } = queueGates(await readGitText(git, revision, workflow, true), workflow, null);
    const { queue } = await traceSyntaxReview({ directory, relate, checks: [], gates });
    report.queue = queue;
    if (parseIssue) report.workflowParseIssue = parseIssue;
  }
  return report;
}

export async function reviewSyntax({ repo, left, right, candidate, source, fixed, workflow, relate }) {
  const revisions = { left, right, combined: candidate, ...(fixed ? { fixed } : {}) };
  if (!Object.values(revisions).every((revision) => /^[a-f0-9]{40}$/.test(revision ?? ""))) {
    throw new Error("Supply exact Git object IDs for the two original heads, candidate and optional fix.");
  }
  validatePaths(source, workflow);
  const git = (...args) => command("git", ["--no-replace-objects", "--literal-pathspecs", ...args], resolve(repo));
  const directory = await mkdtemp(join(tmpdir(), "graph-merge-syntax-"));
  try {
    const checks = await Promise.all(Object.entries(revisions).map(async ([role, revision]) =>
      inspectSyntax({ directory, role, revision, source, text: await readGitText(git, revision, source, true) })));
    let workflowCheck = { gates: [] };
    if (workflow) {
      const [leftWorkflow, rightWorkflow, mergedWorkflow] = await Promise.all(
        [left, right, candidate].map((revision) => readGitText(git, revision, workflow, true)));
      workflowCheck = queueGates(mergedWorkflow, workflow, leftWorkflow === mergedWorkflow && rightWorkflow === mergedWorkflow);
    }
    return { source, checks, ...await traceSyntaxReview({ directory, relate, checks, gates: workflowCheck.gates }),
      ...(workflowCheck.parseIssue ? { workflowParseIssue: workflowCheck.parseIssue } : {}) };
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [repo, left, right, candidate, source, workflow, fixed] = process.argv.slice(2);
    if (!repo || !source) {
      throw new Error("Usage: npm run review:syntax -- REPO LEFT RIGHT CANDIDATE FILE [WORKFLOW] [FIXED]");
    }
    const result = await reviewSyntax({ repo, left, right, candidate, source, workflow, fixed,
      relate: executable(process.env.RELATE_BIN, "relate") });
    console.log(JSON.stringify(result, null, 2));
    const { status } = result.checks.find(({ role }) => role === "combined");
    process.exitCode = status === "covered" ? 0 : status === "violation" ? 1 : 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
