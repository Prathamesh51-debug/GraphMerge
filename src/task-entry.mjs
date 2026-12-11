import { findInternalTaskPaths } from "./graph.mjs";

// Resolve standalone calls from the checkout root, including literal matrix entries.
const taskLine = /^\s*(?:go\s+tool\s+)?task\s+(['"]?)([\w.-]+)\1\s*(?:#.*)?$/;
const taskHint = /(?:^|[\s;&|])(?:go\s+tool\s+)?task\s+/;
const matrixField = /\$\{\{\s*matrix\.([\w-]+)\s*\}\}/g;
const localAction = /^\.\/([\w.-]+(?:\/[\w.-]+)*)\/?$/;
const localWorkflow = /^\.\/(\.github\/workflows\/[\w.-]+\.ya?ml)$/;
const atRoot = (cwd) => cwd === undefined || cwd === "." || cwd === "./"
  || (typeof cwd === "string" && /^\$\{\{\s*github\.workspace\s*\}\}$/.test(cwd));

function taskCommands(script, matrix) {
  const lines = script.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  if (lines.length !== 1) return [];
  const [line] = lines;
  const single = taskLine.exec(line);
  if (single) return [single[2]];
  const include = matrix?.include;
  if (!Array.isArray(include) || include.length === 0 || include.length > 256 || Object.keys(matrix).length !== 1
    || ![...line.matchAll(matrixField)].length) return [];
  return include.map((entry) => taskLine.exec(line.replace(matrixField, (expression, field) => {
    const value = entry && typeof entry === "object" && Object.hasOwn(entry, field) ? entry[field] : undefined;
    return typeof value === "string" && /^[\w.-]+$/.test(value) ? value : expression;
  }))?.[2]);
}

export async function checkTaskEntry({ directory, relate, manifestFile, read, task, workflow, captureTaskGraph }) {
  const empty = (status) => ({ status, violations: [], resolvedCalls: 0 });
  if (!manifestFile) return empty("entry-unavailable");
  const manifest = await read(manifestFile);
  const tasks = manifest.value?.tasks ?? {};
  const definition = Object.hasOwn(tasks, task) ? tasks[task] : undefined;
  const pipeline = await read(workflow);
  if (!pipeline) return empty("entry-unavailable");
  if (definition?.internal !== undefined && typeof definition.internal !== "boolean") return empty("inconclusive");
  const internal = definition?.internal === true;
  const publicTask = definition && typeof definition === "object" && !Array.isArray(definition)
    && !Object.hasOwn(definition, "<<") && !internal;
  const nodes = [];
  const edges = [];
  const documents = new Map();
  const target = add({
    kind: "task", name: task, file: manifestFile, line: manifest.line(["tasks", task, internal ? "internal" : undefined].filter(Boolean)),
  });
  let unknown = false;
  let calls = 0;
  function add(node, parent) {
    if (nodes.length >= 512) throw new Error("Too many workflow steps for task entry review.");
    const index = nodes.push(node) - 1;
    if (parent !== undefined) edges.push({ parent, index });
    return index;
  }
  async function scan(steps, file, document, pointer, parent, cwd, ancestors, matrix) {
    for (const [index, step] of (Array.isArray(steps) ? steps : []).entries()) {
      if (typeof step?.run === "string") {
        const script = step.run.trim();
        const commands = taskCommands(script, matrix);
        const callsTarget = commands.includes(task);
        const unresolved = !commands.length || commands.includes(undefined);
        if ((unresolved && taskHint.test(script) && (script.includes(task) || /\$|\{\{/.test(script))) ||
          (callsTarget && !atRoot(step["working-directory"] ?? cwd))) {
          unknown = true;
        }
        if (callsTarget && atRoot(step["working-directory"] ?? cwd)) {
          calls++;
          const source = add({ kind: "call", name: `task ${task}`, file, line: document.line([...pointer, index, "run"]) }, parent);
          edges.push({ parent: source, index: target });
        }
      }
      if (typeof step?.uses !== "string" || !step.uses.startsWith("./")) continue;
      const path = localAction.exec(step.uses)?.[1];
      if (!path || path.split("/").some((segment) => segment === "." || segment === "..")
        || ancestors.includes(path) || ancestors.length >= 8) {
        unknown = true;
        continue;
      }
      if (!documents.has(path)) {
        const actionFile = `${path}/action.yml`;
        const alternate = `${path}/action.yaml`;
        const [action, other] = await Promise.all([read(actionFile), read(alternate)]);
        documents.set(path, action && other ? {} : action ? { file: actionFile, document: action } : { file: alternate, document: other });
      }
      const action = documents.get(path);
      if (action.document?.value?.runs?.using !== "composite") {
        unknown = true;
        continue;
      }
      const use = add({ kind: "action", name: step.uses, file, line: document.line([...pointer, index, "uses"]) }, parent);
      await scan(action.document.value.runs.steps, action.file, action.document, ["runs", "steps"], use, cwd, [...ancestors, path]);
    }
  }
  async function scanJobs(document, file, parent, ancestors) {
    for (const [job, value] of Object.entries(document.value?.jobs ?? {})) {
      const pointer = ["jobs", job];
      const local = typeof value?.uses === "string" && value.uses.startsWith("./");
      const node = add({
        kind: parent === undefined ? "job" : "reusable-job", name: job, file,
        line: document.line(local ? [...pointer, "uses"] : pointer),
      }, parent);
      if (local) {
        const calledFile = localWorkflow.exec(value.uses)?.[1];
        if (!calledFile || ancestors.includes(calledFile) || ancestors.length >= 8) {
          unknown = true;
          continue;
        }
        const called = await read(calledFile);
        if (!called?.value?.jobs) {
          unknown = true;
          continue;
        }
        await scanJobs(called, calledFile, node, [...ancestors, calledFile]);
      } else {
        await scan(value?.steps, file, document, [...pointer, "steps"], node,
          value?.defaults?.run?.["working-directory"] ?? document.value?.defaults?.run?.["working-directory"],
          ancestors, value?.strategy?.matrix);
      }
    }
  }
  await scanJobs(pipeline, workflow, undefined, [workflow]);
  if (publicTask && (calls || unknown)) return { status: "covered", violations: [], resolvedCalls: calls };
  if (!calls) return empty(unknown ? "inconclusive" : "entry-unavailable");
  if (!definition) return empty("inconclusive");
  const violations = internal ? await findInternalTaskPaths(directory, relate, nodes, edges) : [];
  if (violations.length && captureTaskGraph) captureTaskGraph({ nodes, edges });
  return { status: violations.length ? "violation" : unknown ? "inconclusive" : "covered", violations, resolvedCalls: calls };
}
