import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { command } from "./workflow.mjs";
import { inspectGoArchive } from "./go-archive.mjs";

export const policyQuery = `
MATCH p=(start:Event {kind:'entry'})-[:NEXT*1..32]->(publish:Event {kind:'command', step:'publish'})
WHERE NOT EXISTS {
  MATCH (validation:Event {kind:'command', step:'validate', cacheable:false})-[:NEXT*1..32]->(publish)
}
RETURN start.run AS run, publish.key AS target,
       [event IN nodes(p) |
         {step:event.step, kind:event.kind, source:event.source, origin:event.origin, cacheable:event.cacheable,
          directory:event.directory}] AS trace
ORDER BY length(p), run
`.trim();

const archiveQuery = `
MATCH p=(start:Event {kind:'entry'})-[:NEXT*1..32]->(download:Event {kind:'command', step:'Go archive'})
RETURN download.key AS target,
       [event IN nodes(p) |
         {step:event.step, kind:event.kind, source:event.source}] AS trace
ORDER BY length(p)
`.trim();

function cypherRows(rows) {
  return "[" + rows.map((row) => "{" + Object.entries(row)
    .map(([key, value]) => key + ":" + JSON.stringify(value)).join(",") + "}").join(",") + "]";
}

export async function traceSyntaxReview({ directory, relate, checks, gates }) {
  const database = join(directory, "syntax.rl");
  const write = (cypher) => command(relate, ["--database", database, cypher], directory);
  const query = async (cypher) => JSON.parse((await command(relate,
    ["--database", database, "--read-only", "--mode", "json", cypher], directory)).stdout).data;
  let introduced = [];
  if (checks.length) {
    await write(`
UNWIND ${cypherRows(checks)} AS check
CREATE (:SourceRevision {role:check.role, revision:check.revision, status:check.status,
                        line:check.line, message:check.message})
`);
    await write(`
MATCH (combined:SourceRevision {role:'combined'}), (branch:SourceRevision)
WHERE branch.role IN ['left', 'right']
CREATE (combined)-[:COMBINES]->(branch)
`);
    introduced = await query(`
MATCH (combined:SourceRevision {role:'combined', status:'violation'})-[:COMBINES]->(left:SourceRevision {role:'left', status:'covered'}),
      (combined)-[:COMBINES]->(right:SourceRevision {role:'right', status:'covered'})
RETURN combined.line AS line, combined.message AS message
`);
  }
  if (!gates.length) return { introduced, queue: [] };
  await write(`
UNWIND ${cypherRows(gates)} AS gate
MERGE (aggregate:ActionsJob {name:gate.aggregate})
MERGE (dependency:ActionsJob {name:gate.dependency})
CREATE (dependency)-[:REQUIRED_BY]->(aggregate)
MERGE (aggregate)-[:USES_STATUS_CHECK]->(status:WorkflowGate {
  file:gate.file, statusLine:gate.statusLine, failureLine:gate.failureLine, passLine:gate.passLine,
  readsFailureOnMergeGroup:false, passesOnMergeGroup:true
})
SET status.sameOnBothHeads = gate.sameOnBothHeads
`);
  const queue = await query(`
MATCH (dependency:ActionsJob)-[:REQUIRED_BY]->(aggregate:ActionsJob)-[:USES_STATUS_CHECK]->(gate:WorkflowGate)
WHERE gate.readsFailureOnMergeGroup = false AND gate.passesOnMergeGroup = true
RETURN dependency.name AS dependency, aggregate.name AS aggregate, gate.file AS file,
       gate.statusLine AS statusLine, gate.failureLine AS failureLine, gate.passLine AS passLine,
       gate.sameOnBothHeads AS sameOnBothHeads
ORDER BY aggregate, dependency
`);
  return { introduced, queue };
}

export const taskEntryPathQuery = `
MATCH path=(job:TaskEntry {kind:'job'})-[:INVOKES*2..10]->(:TaskEntry {kind:'task'})
RETURN [entry IN nodes(path) | entry.index] AS trace
ORDER BY job.index
`.trim();

export const taskEntryEvidenceQuery = `
MATCH path=(job:TaskEntry {kind:'job'})-[:INVOKES*2..10]->(:TaskEntry {kind:'task'})
RETURN job.file AS workflow, job.name AS job,
       [entry IN nodes(path) | {kind:entry.kind, name:entry.name, file:entry.file, line:entry.line}] AS path
ORDER BY workflow, job, size(path)
`.trim();

export async function writeTaskEntryGraph(directory, relate, store, nodes, edges) {
  await command(relate, ["--database", store, `
UNWIND ${cypherRows(nodes.map(({ kind, name, file, line }, index) => ({ kind, name, file, line: line ?? null, index })))} AS entry
CREATE (:TaskEntry {index:entry.index, kind:entry.kind, name:entry.name, file:entry.file, line:entry.line})
`], directory);
  await command(relate, ["--database", store, `
UNWIND ${cypherRows(edges)} AS edge
MATCH (parent:TaskEntry {index:edge.parent}), (child:TaskEntry {index:edge.index})
CREATE (parent)-[:INVOKES]->(child)
`], directory);
}

export async function findInternalTaskPaths(directory, relate, nodes, edges) {
  const workspace = await mkdtemp(join(directory, "task-entry-"));
  const store = join(workspace, "task-entry.rl");
  await writeTaskEntryGraph(directory, relate, store, nodes, edges);
  const { stdout } = await command(relate, ["--database", store, "--read-only", "--mode", "json", taskEntryPathQuery], directory);
  return JSON.parse(stdout).data.map(({ trace }) => ({ trace: trace.map((index) => nodes[index]) }));
}

export const bufMismatchQuery = `
MATCH (task:BufInstaller)-[:REQUIRES_SAME_BUF_VERSION]->(action:BufAction)<-[:USES_BUF]-(job:ActionsJob)
WHERE task.version <> action.version
RETURN action.index AS index, job.name AS job, task.version AS taskVersion, action.version AS actionVersion,
       task.file AS taskFile, task.line AS taskLine, action.file AS actionFile, action.line AS actionLine
ORDER BY action.index
`.trim();

export const bufImpactQuery = `
MATCH (task:BufInstaller)-[:REQUIRES_SAME_BUF_VERSION]->(action:BufAction)<-[:USES_BUF]-(source:ActionsJob)
WHERE task.version <> action.version
MATCH path=(source)-[:REQUIRED_BY*1..8]->(dependent:ActionsJob)
WHERE dependent <> source
RETURN DISTINCT [job IN nodes(path) | job.name] AS jobs
ORDER BY size(jobs), jobs
LIMIT 40
`.trim();

export async function findBufMismatches(directory, relate, taskfile, pins, jobs, captureGraph) {
  const workspace = await mkdtemp(join(directory, "buf-pins-"));
  const store = join(workspace, "case.rl");
  const rows = pins.map(({ version, job, file, line }, index) => ({
    index, job, version: version.replace(/^v/, ""), file, line: line ?? null,
  }));
  const installer = { version: taskfile.version.replace(/^v/, ""), file: taskfile.file, line: taskfile.line ?? null };
  await command(relate, ["--database", store, `
UNWIND ${cypherRows([installer])} AS installer
CREATE (task:BufInstaller {version:installer.version, file:installer.file, line:installer.line})
WITH task
UNWIND ${cypherRows(rows)} AS pin
MERGE (job:ActionsJob {name:pin.job})
CREATE (task)-[:REQUIRES_SAME_BUF_VERSION]->(action:BufAction {
  index:pin.index, version:pin.version, file:pin.file, line:pin.line
})
CREATE (job)-[:USES_BUF]->(action)
`], workspace);
  const query = (cypher) => command(relate, ["--database", store, "--read-only", "--mode", "json", cypher], workspace);
  const { stdout } = await query(bufMismatchQuery);
  const violations = JSON.parse(stdout).data.map(({ index }) => ({ taskfile, githubActions: pins[index] }));
  const edges = Object.entries(jobs).flatMap(([job, definition]) => {
    const needs = typeof definition?.needs === "string" ? [definition.needs] : definition?.needs;
    return Array.isArray(needs) ? needs.filter((name) => typeof name === "string" && Object.hasOwn(jobs, name))
      .map((dependency) => ({ job, dependency })) : [];
  });
  if (edges.length && (violations.length || captureGraph)) {
    await command(relate, ["--database", store, `
UNWIND ${cypherRows(edges)} AS edge
MERGE (job:ActionsJob {name:edge.job})
MERGE (dependency:ActionsJob {name:edge.dependency})
MERGE (dependency)-[:REQUIRED_BY]->(job)
`], workspace);
  }
  const impact = violations.length && edges.length ? JSON.parse((await query(bufImpactQuery)).stdout).data.map(({ jobs }) => jobs) : [];
  return { violations, impact, store };
}

function atSources({ declarations }) {
  return new Map(declarations.map((event) => [event.source, event.step]));
}

export async function inspectRevision(workflow, relate, revision, references, policy = null) {
  const { paths } = await workflow.inspect(revision);
  const sources = references.map(atSources);
  const bases = sources.slice(0, -2);
  const [changeA, changeB] = sources.slice(-2);
  const originOf = ({ source, step }) => {
    if (bases.every((base) => base.get(source) === step)) return "base";
    if (bases.some((base) => base.get(source) === step)) return "base-ambiguous";
    if (changeA.get(source) === step) return changeB.get(source) === step ? "both-branches" : "change-a";
    if (changeB.get(source) === step) return "change-b";
    return policy ? "combined" : "repair";
  };
  const labeledPaths = Object.fromEntries(Object.entries(paths).map(([run, events]) => [
    run, events.map((event) => ({ ...event, origin: originOf(event) })),
  ]));
  if (!Object.keys(paths).length) return { paths: labeledPaths, violations: [], archives: [] };
  const directory = await mkdtemp(join(workflow.directory, "evidence-"));
  const store = join(directory, "case.rl");
  const nodes = [];
  const links = [];
  const archives = new Map();
  for (const [run, events] of Object.entries(labeledPaths)) {
    const withEntry = [{ step: run, kind: "entry", source: "", origin: "base" }, ...events];
    for (const [index, { step, kind, source, origin, cacheable = false, predecessors, directory: cwd = ".",
      bindings = {}, rendered = step }] of withEntry.entries()) {
      const key = `${run}:${index}`;
      if (policy?.goArchive && kind === "command") {
        const archive = inspectGoArchive(rendered);
        if (archive) archives.set(key, archive);
        nodes.push({ key, step: archive ? "Go archive" : "shell command", kind, source, origin, run, cacheable,
          cwd, bindings: "", rendered: "" });
      } else {
        nodes.push({ key, step, kind, source, origin, run, cacheable,
          cwd, bindings: JSON.stringify(bindings), rendered });
      }
      for (const before of predecessors ?? []) links.push({ a: `${run}:${before + 1}`, b: `${run}:${index}` });
    }
  }
  const loadGraph = `
UNWIND ${cypherRows(nodes)} AS e
CREATE (:Event {key:e.key, step:e.step, kind:e.kind, source:e.source, origin:e.origin,
  run:e.run, cacheable:e.cacheable, directory:e.cwd, bindings:e.bindings, rendered:e.rendered})
`;
  await command(relate, ["--database", store, loadGraph], directory);
  const loadLinks = `
UNWIND ${cypherRows(links)} AS link
MATCH (a:Event {key:link.a}), (b:Event {key:link.b})
CREATE (a)-[:NEXT]->(b)
`;
  await command(relate, ["--database", store, loadLinks], directory);
  const query = policy?.goArchive ? archiveQuery
    : policy ? policyQuery.replace(/'(publish|validate)'/g, (_, name) => JSON.stringify(policy[name])) : policyQuery;
  const { stdout } = await command(relate, ["--database", store, "--read-only", "--mode", "json", query], directory);
  const matches = JSON.parse(stdout).data;
  if (!Array.isArray(matches)) throw new Error("Relate did not return policy results.");
  const targets = new Set();
  const results = matches.filter(({ target }) => {
    if (targets.has(target)) return false;
    targets.add(target);
    return true;
  });
  if (policy?.goArchive) {
    return { paths: labeledPaths, archives: results.map(({ target, trace }) => ({ ...archives.get(target), trace })), store };
  }
  return { paths: labeledPaths, violations: results, store };
}
