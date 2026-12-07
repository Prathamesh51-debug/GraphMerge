import { execFile, execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const example = fileURLToPath(new URL("../examples/report/", import.meta.url));
export const testCases = {
  normal: { entry: "ci-normal", input: "valid" },
  retry: { entry: "ci-retry", input: "valid" },
  invalid: { entry: "ci-retry", input: "invalid" },
};

export async function command(tool, args, cwd, extra = {}) {
  return exec(tool, args, { cwd, timeout: 15_000, windowsHide: true, maxBuffer: 1024 * 1024, ...extra });
}

export function checkTools(task, relate) {
  return Object.fromEntries([["git", "git"], ["task", task], ["relate", relate]].map(([name, path]) => {
    try {
      return [name, execFileSync(path, ["--version"], {
        timeout: 5_000, encoding: "utf8", windowsHide: true,
      }).trim().split(/\r?\n/)[0]];
    } catch {
      throw new Error(`Install ${name === "task" ? "Go Task" : name} or set its executable path in the launch command.`);
    }
  }));
}

export async function createWorkflow() {
  const directory = await mkdtemp(join(tmpdir(), "graph-merge-"));
  const repo = join(directory, "workflow");
  const git = (...args) => command("git", [
    "-c", "user.name=Graph Merge", "-c", "user.email=demo@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=.git/demo-no-hooks", ...args,
  ], repo);
  const read = async (file) => JSON.parse(await readFile(join(repo, file), "utf8"));
  const change = async (file, name, cmds) => {
    const manifest = await read(file);
    manifest.tasks[name].cmds = cmds;
    await writeFile(join(repo, file), JSON.stringify(manifest, null, 2) + "\n");
  };

  try {
    await cp(example, repo, { recursive: true });
    await git("init", "-b", "base");
    await git("add", "Taskfile.yml", "routes.yml", "processing.yml", "steps.mjs");
    await git("commit", "-m", "Create report workflow");
    await git("switch", "-c", "change-a");
    await change("routes.yml", "retry", [{ task: "fast" }]);
    await git("add", "routes.yml");
    await git("commit", "-m", "Route retries through fast processing");
    await git("switch", "-c", "change-b", "base");
    await change("processing.yml", "fast", ["node steps.mjs publish"]);
    await git("add", "processing.yml");
    await git("commit", "-m", "Publish directly from fast processing");
  } catch (error) {
    await rm(directory, { force: true, recursive: true });
    throw error;
  }

  const inspect = async (revision) => expandWorkflow(async (file) => {
    const { stdout } = await git("show", `${revision}:${file}`);
    return JSON.parse(stdout);
  });
  return {
    repo, directory, inspect, git,
    async merge() {
      const branches = (await git("branch", "--list", "merged")).stdout;
      if (!branches.trim()) {
        await git("switch", "-c", "merged", "change-a");
        await git("merge", "--no-ff", "change-b", "-m", "Merge routing and fast processing");
      }
      const { stdout } = await git("rev-list", "--parents", "-n", "1", "merged");
      if (stdout.trim().split(" ").length !== 3) throw new Error("Expected a two-parent Git merge.");
    },
    async repair() {
      if ((await git("branch", "--list", "repaired")).stdout.trim()) return;
      await git("switch", "-c", "repaired", "merged");
      await change("processing.yml", "fast", ["node steps.mjs validate", "node steps.mjs publish"]);
      await git("add", "processing.yml");
      await git("commit", "-m", "Validate before publishing on the fast path");
    },
    async dispose() {
      await rm(directory, { recursive: true, force: true });
    },
  };
}

export async function expandWorkflow(read, {
  manifestFile = "Taskfile.yml",
  entries = { normal: "ci-normal", retry: "ci-retry" },
  commandLabel = (item) => /^node steps\.mjs (reset|validate|prepare|publish|smoke)$/.exec(item)?.[1],
  staticReview = false,
  allowMissingEntries = false,
} = {}) {
  const root = await read(manifestFile);
  const tasks = new Map();
  const metadata = staticReview ? ["env", "vars"] : [];
  const supportedTask = staticReview
    ? ["cmds", "cmd", "desc", "summary", "env", "vars", "sources", "generates", "deps", "dir", "run", "internal"]
    : ["cmds"];
  function register(file, manifest, permitted) {
    if (!manifest || String(manifest.version) !== "3" || !manifest.tasks
      || Object.keys(manifest).some((key) => !permitted.includes(key))) {
      throw new Error(`Cannot analyze unsupported Taskfile fields in ${file}.`);
    }
    for (const [name, definition] of Object.entries(manifest.tasks)) {
      if (tasks.has(name)) throw new Error(`Duplicate task ${name} in ${file}.`);
      tasks.set(name, { file, definition });
    }
  }
  register(manifestFile, root, ["version", "tasks", "includes", ...metadata]);
  for (const spec of Object.values(root.includes ?? {})) {
    if (Object.keys(spec).length !== 2 || spec.flatten !== true || !/^\.\/[a-z-]+\.ya?ml$/.test(spec.taskfile)) {
      throw new Error("Cannot analyze this Taskfile include.");
    }
    const file = basename(spec.taskfile);
    register(file, await read(file), ["version", "tasks", ...metadata]);
  }
  const commandsOf = (definition) => definition?.cmds ?? (typeof definition?.cmd === "string" ? [definition.cmd] : []);
  function callSpec(item) {
    if (item && typeof item === "object" && typeof item.task === "string"
      && Object.keys(item).every((key) => key === "task" || (staticReview && key === "vars"))) return item;
  }
  function readScope(vars, parent = {}) {
    return Object.fromEntries(Object.entries(vars ?? {}).map(([name, value]) => {
      const ref = typeof value?.ref === "string" && /^\.(\w+)$/.exec(value.ref);
      const template = typeof value === "string" && /^\{\{\s*\.(\w+)\s*\}\}$/.exec(value);
      if (ref || template) {
        const match = ref || template;
        const inherited = Object.hasOwn(parent, match[1]) ? parent[match[1]] : null;
        return [name, template && inherited !== null ? String(inherited) : inherited];
      }
      const literal = ["string", "number", "boolean"].includes(typeof value)
        && !(typeof value === "string" && value.includes("{{"));
      return [name, literal ? value : null];
    }));
  }
  const declarations = [];
  // Index literal declarations even when their tasks are unreachable in this revision.
  for (const [name, { file, definition }] of tasks) {
    const commands = commandsOf(definition);
    for (const [index, item] of (Array.isArray(commands) ? commands : []).entries()) {
      const step = typeof item === "string" ? commandLabel(item) : item?.task;
      if (step) declarations.push({ step, source: `${file} · ${name} · command ${index + 1}` });
    }
    for (const [index, item] of (Array.isArray(definition?.deps) ? definition.deps : []).entries()) {
      const step = typeof item === "string" ? item : callSpec(item)?.task;
      if (step) declarations.push({ step, source: `${file} · ${name} · dependency ${index + 1}` });
    }
  }
  function expandEntry(entry) {
    const events = [];
    const once = new Set();
    const append = (event, predecessors) => {
      if (events.length >= 32) throw new Error("Workflow exceeds the supported path bound.");
      events.push({ ...event, predecessors });
      return [events.length - 1];
    };
    function expand(name, active, frontier, inheritedCache = false, bindings = {}, explicitBindings = {}) {
      if (active.has(name) || !tasks.has(name)) throw new Error(`Cannot expand task ${name}.`);
      const { file, definition } = tasks.get(name);
      const commands = commandsOf(definition);
      if (!definition || !Array.isArray(commands)
        || (definition.cmd !== undefined && (typeof definition.cmd !== "string" || definition.cmds !== undefined))
        || (definition.deps !== undefined && !Array.isArray(definition.deps))
        || (definition.internal !== undefined && typeof definition.internal !== "boolean")
        || (definition.run !== undefined && !["always", "once"].includes(definition.run))
        || Object.keys(definition).some((key) => !supportedTask.includes(key))) {
        throw new Error(`Cannot analyze task ${name} in ${file}.`);
      }
      if (definition.run === "once") {
        if (once.has(name)) throw new Error(`Cannot analyze repeated run-once task ${name}.`);
        once.add(name);
      }
      const rawDir = definition.dir ?? ".";
      if (typeof rawDir !== "string" || rawDir.includes("{{") || /[:\\]/.test(rawDir) || posix.isAbsolute(rawDir)) {
        throw new Error(`Cannot analyze the working directory for ${name}.`);
      }
      const directory = posix.normalize(rawDir);
      const scope = { ...bindings, ...readScope(definition.vars, bindings), ...explicitBindings };
      const cacheable = inheritedCache || Boolean(definition.sources || definition.generates);
      const stack = new Set([...active, name]);
      function invoke(call, source, previous) {
        const passed = readScope(call.vars, scope);
        const next = append({ step: call.task, kind: "call", source, file, cacheable, directory, bindings: passed }, previous);
        return expand(call.task, stack, next, cacheable, bindings, passed);
      }
      const dependencies = definition.deps ?? [];
      let previous = dependencies.length ? dependencies.flatMap((item, index) => {
        const call = typeof item === "string" ? { task: item } : callSpec(item);
        if (!call) throw new Error(`Cannot analyze dependency ${index + 1} of ${name}.`);
        return invoke(call, `${file} · ${name} · dependency ${index + 1}`, frontier);
      }) : frontier;
      for (const [index, item] of commands.entries()) {
        const source = `${file} · ${name} · command ${index + 1}`;
        const call = callSpec(item);
        if (call) {
          previous = invoke(call, source, previous);
        } else {
          const step = typeof item === "string" && commandLabel(item);
          if (!step) throw new Error(`Cannot analyze command in ${source}.`);
          const rendered = step.replace(/\{\{\s*\.(\w+)\s*\}\}/g, (template, key) =>
            Object.hasOwn(scope, key) && scope[key] !== null ? String(scope[key]) : template);
          previous = append({ step, kind: "command", source, file, cacheable, directory,
            bindings: explicitBindings, rendered }, previous);
        }
      }
      return previous;
    }
    expand(entry, new Set(), [-1], false, readScope(root.vars));
    return events;
  }
  return {
    paths: Object.fromEntries(Object.entries(entries)
      .filter(([, task]) => !allowMissingEntries || (tasks.has(task) && tasks.get(task).definition?.internal !== true))
      .map(([run, task]) => [run, expandEntry(task)])),
    declarations,
  };
}

export async function runWorkflow(workflow, tool, revision, testCase) {
  const { entry, input } = testCases[testCase];
  await workflow.git("switch", revision);
  let status = "passed";
  try {
    await command(tool, ["--taskfile", "Taskfile.yml", entry], workflow.repo, {
      env: { ...process.env, DEMO_INPUT: input },
    });
  } catch (error) {
    if (!error.stderr?.includes("Validation rejected the negative report total.")) throw error;
    status = "rejected";
  }
  const journal = (await readFile(join(workflow.repo, "journal.jsonl"), "utf8"))
    .trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const amount = journal.some(({ step }) => step === "publish")
    ? JSON.parse(await readFile(join(workflow.repo, "report.json"), "utf8")).amount
    : null;
  return { revision, testCase, status, journal, amount };
}

export function executable(value, fallback) {
  return value ? resolve(value) : fallback;
}
