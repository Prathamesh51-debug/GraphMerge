import { readGitYaml } from "./git-yaml.mjs";

export async function checkWorkflowNeeds({ git, revision, workflow }) {
  const document = await readGitYaml(git, revision, workflow, true);
  const jobs = document?.value?.jobs;
  const violations = [];
  if (!jobs || typeof jobs !== "object" || Array.isArray(jobs) || !Object.keys(jobs).length) {
    return { status: "entry-unavailable", violations };
  }
  const edges = new Map(Object.keys(jobs).map(job => [job, []]));
  let unresolved = false;
  for (const [job, definition] of Object.entries(jobs)) {
    if (!definition || typeof definition !== "object" || Array.isArray(definition)) {
      unresolved = true;
      continue;
    }
    if (!Object.hasOwn(definition, "needs")) continue;
    const { needs } = definition;
    const list = Array.isArray(needs) ? needs : [needs];
    for (const [index, target] of list.entries()) {
      if (typeof target !== "string" || !/^[A-Za-z_][\w-]*$/.test(target)) {
        unresolved = true;
        continue;
      }
      const location = ["jobs", job, "needs"];
      const line = document.line(Array.isArray(needs) ? [...location, index] : location) ?? document.line(location);
      if (!edges.has(target)) {
        violations.push({ dependency: { kind: "missing", file: workflow, line, jobs: [job, target] } });
      } else {
        edges.get(job).push({ target, line });
      }
    }
  }

  // Walk each job once. An edge to a job on the active stack closes a cycle.
  const complete = new Set();
  const active = new Map();
  const stack = [];
  const enter = (job) => {
    active.set(job, stack.length);
    stack.push({ job, remaining: edges.get(job).values() });
  };
  for (const job of edges.keys()) {
    if (complete.has(job)) continue;
    enter(job);
    while (stack.length) {
      const current = stack.at(-1);
      const { value, done } = current.remaining.next();
      if (done) {
        active.delete(current.job);
        complete.add(current.job);
        stack.pop();
        continue;
      }
      const { target, line } = value;
      if (active.has(target)) {
        const cycle = stack.slice(active.get(target)).map(entry => entry.job).concat(target);
        violations.push({ dependency: { kind: "cycle", file: workflow, line, jobs: cycle } });
      } else if (!complete.has(target)) {
        enter(target);
      }
    }
  }
  return { status: violations.length ? "violation" : unresolved ? "inconclusive" : "covered", violations };
}
