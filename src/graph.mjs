import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { command } from "./workflow.mjs";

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

function cypherRows(rows) {
  return "[" + rows.map((row) => "{" + Object.entries(row)
    .map(([key, value]) => key + ":" + JSON.stringify(value)).join(",") + "}").join(",") + "]";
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
  if (!Object.keys(paths).length) return { paths: labeledPaths, violations: [] };
  const directory = await mkdtemp(join(workflow.directory, "evidence-"));
  const store = join(directory, "case.rl");
  const nodes = [];
  const links = [];
  for (const [run, events] of Object.entries(labeledPaths)) {
    const withEntry = [{ step: run, kind: "entry", source: "", origin: "base" }, ...events];
    for (const [index, { step, kind, source, origin, cacheable = false, predecessors, directory: cwd = ".",
      bindings = {}, rendered = step }] of withEntry.entries()) {
      nodes.push({ key: `${run}:${index}`, step, kind, source, origin, run, cacheable,
        cwd, bindings: JSON.stringify(bindings), rendered });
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
  const query = policy ? policyQuery.replace(/'(publish|validate)'/g, (_, name) => JSON.stringify(policy[name])) : policyQuery;
  const { stdout } = await command(relate, ["--database", store, "--read-only", "--mode", "json", query], directory);
  const violations = JSON.parse(stdout).data;
  if (!Array.isArray(violations)) throw new Error("Relate did not return policy results.");
  const targets = new Set();
  return { paths: labeledPaths, violations: violations.filter(({ target }) => {
    if (targets.has(target)) return false;
    targets.add(target);
    return true;
  }), store };
}
