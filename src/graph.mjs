import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { command } from "./workflow.mjs";

export const policyQuery = `
MATCH p=(start:Event {kind:'entry'})-[:NEXT*1..32]->(publish:Event {kind:'command', step:'publish'})
WHERE none(event IN nodes(p) WHERE event.kind = 'command' AND event.step = 'validate' AND NOT event.cacheable)
RETURN start.run AS run,
       [event IN nodes(p) |
         {step:event.step, kind:event.kind, source:event.source, origin:event.origin, cacheable:event.cacheable}] AS trace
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
  const [base, changeA, changeB] = references.map(atSources);
  const originOf = ({ source, step }) => {
    if (base.get(source) === step) return "base";
    if (changeA.get(source) === step) return "change-a";
    if (changeB.get(source) === step) return "change-b";
    return policy ? "combined" : "repair";
  };
  const labeledPaths = Object.fromEntries(Object.entries(paths).map(([run, events]) => [
    run, events.map((event) => ({ ...event, origin: originOf(event) })),
  ]));
  const directory = await mkdtemp(join(workflow.directory, "evidence-"));
  const store = join(directory, "case.rl");
  const nodes = [];
  const links = [];
  for (const [run, events] of Object.entries(labeledPaths)) {
    const withEntry = [{ step: run, kind: "entry", source: "", origin: "base" }, ...events];
    for (const [index, { step, kind, source, origin, cacheable = false }] of withEntry.entries()) {
      nodes.push({ key: `${run}:${index}`, step, kind, source, origin, run, cacheable });
      if (index) links.push({ a: `${run}:${index - 1}`, b: `${run}:${index}` });
    }
  }
  const loadGraph = `
UNWIND ${cypherRows(nodes)} AS e
CREATE (:Event {key:e.key, step:e.step, kind:e.kind, source:e.source, origin:e.origin, run:e.run, cacheable:e.cacheable})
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
  return { paths: labeledPaths, violations, store };
}
