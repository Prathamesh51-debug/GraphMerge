import { execFile, execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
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
  entries = { normal: "ci-normal", retry: "ci-retry" },
  commandLabel = (item) => /^node steps\.mjs (reset|validate|prepare|publish|smoke)$/.exec(item)?.[1],
  staticReview = false,
} = {}) {
  const root = await read("Taskfile.yml");
  const tasks = new Map();
  const metadata = staticReview ? ["env", "vars"] : [];
  const supportedTask = staticReview
    ? ["cmds", "desc", "summary", "env", "vars", "sources", "generates"]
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
  register("Taskfile.yml", root, ["version", "tasks", "includes", ...metadata]);
  for (const spec of Object.values(root.includes ?? {})) {
    if (Object.keys(spec).length !== 2 || spec.flatten !== true || !/^\.\/[a-z-]+\.yml$/.test(spec.taskfile)) {
      throw new Error("Cannot analyze this Taskfile include.");
    }
    const file = basename(spec.taskfile);
    register(file, await read(file), ["version", "tasks", ...metadata]);
  }
  function eventsFor(name, { file, definition }) {
    if (!definition || !Array.isArray(definition.cmds) || Object.keys(definition).some((key) => !supportedTask.includes(key))) {
      throw new Error(`Cannot analyze task ${name} in ${file}.`);
    }
    return definition.cmds.map((item, index) => {
      const source = `${file} · ${name} · command ${index + 1}`;
      if (typeof item === "object" && item && Object.keys(item).length === 1 && typeof item.task === "string") {
        return { step: item.task, kind: "call", source, file };
      }
      const step = typeof item === "string" && commandLabel(item);
      if (!step) throw new Error(`Cannot analyze command in ${source}.`);
      return { step, kind: "command", source, file };
    });
  }
  const declarations = [];
  // Index literal declarations even when their tasks are unreachable in this revision.
  for (const [name, { file, definition }] of tasks) {
    for (const [index, item] of (Array.isArray(definition?.cmds) ? definition.cmds : []).entries()) {
      const step = typeof item === "string" ? commandLabel(item) : item?.task;
      if (step) declarations.push({ step, source: `${file} · ${name} · command ${index + 1}` });
    }
  }
  function expand(name, active, events, inheritedCache = false) {
    if (active.has(name) || !tasks.has(name)) throw new Error(`Cannot expand task ${name}.`);
    const stack = new Set([...active, name]);
    const task = tasks.get(name);
    const cacheable = inheritedCache || Boolean(task.definition?.sources || task.definition?.generates);
    for (const event of eventsFor(name, task)) {
      if (events.length >= 32) throw new Error("Workflow exceeds the supported path bound.");
      events.push({ ...event, cacheable });
      if (event.kind === "call") expand(event.step, stack, events, cacheable);
    }
    return events;
  }
  return {
    paths: Object.fromEntries(Object.entries(entries).map(([run, task]) => [run, expand(task, new Set(), [])])),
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
