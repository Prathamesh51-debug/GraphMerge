import { posix } from "node:path";
import { findBufMismatches } from "./graph.mjs";

const literalVersion = (value) => typeof value === "string"
  && /^v?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(value);

export function validateBufPolicy({ task, workflow }) {
  if (typeof task !== "string" || typeof workflow !== "string"
    || !/^[\w.-]+(?::[\w.-]+)*$/.test(task)
    || !/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(workflow)) {
    throw new Error("Specify a task name and a YAML file directly under .github/workflows.");
  }
}

export async function checkBufVersion({ manifestFile, read, task, workflow, directory, relate, captureGraph }) {
  if (!manifestFile) return { status: "entry-unavailable", violations: [] };
  const parts = task.split(":");
  const name = parts.pop();
  let file = manifestFile;
  let manifest = await read(file);
  for (const namespace of parts) {
    const include = manifest.value?.includes?.[namespace];
    const includeFile = typeof include === "string" ? include : include?.taskfile;
    if (typeof includeFile !== "string" || !/^[\w./-]+\.ya?ml$/.test(includeFile)
      || posix.isAbsolute(includeFile) || (typeof include === "object" && include.flatten)) {
      return { status: "inconclusive", violations: [] };
    }
    file = posix.join(posix.dirname(file), includeFile);
    if (file.startsWith("../")) return { status: "inconclusive", violations: [] };
    manifest = await read(file);
    if (!manifest) return { status: "inconclusive", violations: [] };
  }
  const versionPath = ["tasks", name, "vars", "BUF_VERSION"];
  const version = manifest.value?.tasks?.[name]?.vars?.BUF_VERSION;
  if (!literalVersion(version)) return { status: "inconclusive", violations: [] };
  const taskfile = { file, line: manifest.line(versionPath), task, version };
  const workflowDocument = await read(workflow);
  if (!workflowDocument) return { status: "entry-unavailable", taskfile, violations: [] };
  const jobs = workflowDocument.value?.jobs ?? {};
  const pins = Object.entries(jobs).flatMap(([job, definition]) =>
    (Array.isArray(definition?.steps) ? definition.steps : []).flatMap((step, index) => {
      if (typeof step?.uses !== "string" || !/^bufbuild\/buf-action@/i.test(step.uses)) return [];
      const version = step.with?.version;
      const field = version === undefined ? ["uses"] : ["with", "version"];
      return [{
        file: workflow, line: workflowDocument.line(["jobs", job, "steps", index, ...field]),
        job, step: index + 1, ...(version === undefined ? {} : { version }),
      }];
    }));
  if (!pins.length) return { status: "entry-unavailable", taskfile, pins, violations: [] };
  const explicit = pins.filter(({ version }) => literalVersion(version));
  const { violations, impact, store } = explicit.length ? await findBufMismatches(directory, relate, taskfile, explicit, jobs, captureGraph)
    : { violations: [], impact: [] };
  const impactSources = new Map();
  for (const path of impact) {
    for (let index = 1; index < path.length; index += 1) {
      const from = path[index - 1];
      const to = path[index];
      const needs = jobs[to].needs;
      const field = ["jobs", to, "needs"];
      if (Array.isArray(needs)) field.push(needs.indexOf(from));
      const line = workflowDocument.line(field) ?? workflowDocument.line(["jobs", to, "needs"]);
      impactSources.set(JSON.stringify([from, to]), { file: workflow, line, from, to });
    }
  }
  const status = violations.length ? "violation"
    : pins.some(({ version }) => version !== undefined && !literalVersion(version)) ? "inconclusive"
      : explicit.length === pins.length ? "covered" : "unpinned";
  return { status, taskfile, pins, violations, impact, impactSources: [...impactSources.values()],
    ...(captureGraph && store ? { store } : {}) };
}
