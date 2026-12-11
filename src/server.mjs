import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createDemo } from "./demo.mjs";
import { dependencyReplays, disposeDependencyReplays, replayDependency } from "./dependency-replays.mjs";
import { birdnetEvidence, disposeBirdnet, grepBirdnet, replayBirdnet } from "./birdnet.mjs";
import { bufImpactQuery, bufMismatchQuery, policyQuery } from "./graph.mjs";
import { disposeOppia, oppiaEvidence, replayOppia } from "./oppia.mjs";
import { disposeRedpanda, redpandaEvidence, replayRedpanda } from "./redpanda.mjs";
import { listRepositoryBranches, reviewMerge } from "./review.mjs";
import { executable, toolVersion } from "./workflow.mjs";

const task = executable(process.argv[2] ?? process.env.TASK_BIN, "task");
const relate = executable(process.argv[3] ?? process.env.RELATE_BIN, "relate");
const versions = { git: toolVersion("Git", "git"), relate: toolVersion("Relate", relate) };
const port = Number(process.env.GRAPH_MERGE_PORT ?? 4173);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Choose a port between 1024 and 65535.");
const sessions = new Map();
const maxSessions = 12;
const maxAge = 30 * 60 * 1000;
const staticFiles = new Map([
  ["/", ["frontends.html", "text/html"]],
  ["/report", ["index.html", "text/html"]],
  ["/app.mjs", ["app.mjs", "text/javascript"]],
  ["/redpanda", ["redpanda.html", "text/html"]],
  ["/redpanda.mjs", ["redpanda.mjs", "text/javascript"]],
  ["/birdnet", ["birdnet.html", "text/html"]],
  ["/birdnet.mjs", ["birdnet.mjs", "text/javascript"]],
  ["/oppia", ["oppia.html", "text/html"]],
  ["/oppia.mjs", ["oppia.mjs", "text/javascript"]],
  ["/review.mjs", ["review.mjs", "text/javascript"]],
  ["/styles.css", ["styles.css", "text/css"]],
  ["/cases", ["cases.html", "text/html"]],
  ["/guide", ["repository-guide.html", "text/html"]],
  ["/evidence", ["evidence.html", "text/html"]],
  ["/case-evidence.mjs", ["case-evidence.mjs", "text/javascript"]],
  ["/frontends", ["frontends.html", "text/html"]],
  ["/frontends.css", ["frontends.css", "text/css"]],
  ["/frontends.mjs", ["frontends.mjs", "text/javascript"]],
  ["/theme.js", ["theme.js", "text/javascript"]],
  ["/studies", ["studies.html", "text/html"]],
  ["/studies.css", ["studies.css", "text/css"]],
  ["/studies.mjs", ["studies.mjs", "text/javascript"]],
  ["/media/walkthrough.mp4", ["media/walkthrough.mp4", "video/mp4"]],
  ["/media/judge-evidence.zip", ["media/judge-evidence.zip", "application/zip"]],
  ["/dependencies", ["dependencies.html", "text/html"]],
  ["/dependencies.mjs", ["dependencies.mjs", "text/javascript"]],
]);

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function video(response, contents, range) {
  const length = contents.length;
  const headers = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes" };
  if (!range) {
    response.writeHead(200, { ...headers, "Content-Length": length });
    return response.end(contents);
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const [, first, last] = match ?? [];
  const start = first ? Number(first) : Math.max(0, length - Number(last));
  const end = first && last ? Math.min(Number(last), length - 1) : length - 1;
  if (!match || !(first || last) || start >= length || end < start) {
    response.writeHead(416, { ...headers, "Content-Range": `bytes */${length}` });
    return response.end();
  }
  response.writeHead(206, { ...headers, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${length}` });
  return response.end(contents.subarray(start, end + 1));
}

async function requestData(request) {
  if (request.headers["content-type"] !== "application/json") throw new Error("Expected a JSON request.");
  let data = "";
  for await (const chunk of request.setEncoding("utf8")) {
    data += chunk;
    if (data.length > 8192) throw new Error("The request is too large.");
  }
  const body = JSON.parse(data);
  if (!body || Array.isArray(body) || typeof body !== "object") throw new Error("Expected a form submission.");
  return body;
}

let reviewing = false;
let replayingRedpanda = false;
let replayingBirdnet = false;
let replayingOppia = false;
const activeDependencies = new Set();

const server = createServer(async (request, response) => {
  if (!["127.0.0.1", "localhost"].some((host) => request.headers.host === `${host}:${port}`)) {
    return json(response, 403, { error: "Open the demo at the local address printed in the terminal." });
  }
  if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) {
    return json(response, 403, { error: "The demo only accepts requests from this page." });
  }
  const path = /^\/(dependencies|studies|frontends|redpanda|birdnet|oppia)?\?/.test(request.url)
    ? request.url.split("?", 1)[0]
    : request.url;
  const token = /(?:^|; )graph-merge=([a-f0-9-]{36})(?:$|;)/.exec(request.headers.cookie ?? "")?.[1];
  const session = sessions.get(token);
  try {
    if (request.method === "GET" && staticFiles.has(path)) {
      const [file, type] = staticFiles.get(path);
      const contents = await readFile(new URL(`../web/${file}`, import.meta.url));
      if (type === "video/mp4") return video(response, contents, request.headers.range);
      const contentType = /^(text\/)/.test(type) ? `${type}; charset=utf-8` : type;
      response.writeHead(200, { "Content-Type": contentType, "Content-Length": contents.length });
      return response.end(contents);
    }
    if (request.method === "GET" && path === "/api/engine") {
      return json(response, 200, { versions, policyQuery });
    }
    if (request.method === "GET" && path === "/api/redpanda") {
      return json(response, 200, { ...redpandaEvidence, queries: { mismatch: bufMismatchQuery, impact: bufImpactQuery } });
    }
    if (request.method === "GET" && path === "/api/birdnet") {
      return json(response, 200, birdnetEvidence);
    }
    if (request.method === "GET" && path === "/api/oppia") {
      return json(response, 200, oppiaEvidence);
    }
    const dependency = /^\/api\/dependency-replays\/([a-z-]+)(?:\/(originals|broken|fixed))?$/.exec(path);
    if (dependency) {
      const [, id, stage] = dependency;
      const entry = dependencyReplays.get(id);
      if (!entry) return json(response, 404, { error: "Unknown dependency replay." });
      if (request.method === "GET" && !stage) return json(response, 200, entry);
      if (request.method === "POST" && stage) {
        if (request.headers.origin !== `http://${request.headers.host}`) {
          return json(response, 403, { error: "Open the replay in this browser." });
        }
        if (activeDependencies.has(id)) return json(response, 409, { error: "This replay is already running." });
        activeDependencies.add(id);
        try {
          return json(response, 200, await replayDependency(entry, stage));
        } catch (error) {
          console.error(error);
          return json(response, 422, { error: "Could not review the upstream revision. Check the terminal and retry." });
        } finally {
          activeDependencies.delete(id);
        }
      }
    }
    if (request.method === "POST" && ["/api/oppia/merge", "/api/oppia/fixed"].includes(path)) {
      if (request.headers.origin !== `http://${request.headers.host}`) {
        return json(response, 403, { error: "Open the Oppia replay in this browser." });
      }
      if (replayingOppia) return json(response, 409, { error: "An Oppia replay is already running." });
      replayingOppia = true;
      try {
        return json(response, 200, await replayOppia({ relate, includeFix: path.endsWith("/fixed") }));
      } catch (error) {
        console.error(error);
        return json(response, 422, { error: "Could not reproduce the Oppia revision. Check the terminal and retry." });
      } finally {
        replayingOppia = false;
      }
    }
    if (request.method === "POST" && ["/api/birdnet/grep", "/api/birdnet/original", "/api/birdnet/fixed"].includes(path)) {
      if (request.headers.origin !== `http://${request.headers.host}`) {
        return json(response, 403, { error: "Open the BirdNET-Go replay in this browser." });
      }
      if (replayingBirdnet) return json(response, 409, { error: "A BirdNET-Go replay is already running." });
      replayingBirdnet = true;
      try {
        if (path.endsWith("/grep")) return json(response, 200, await grepBirdnet());
        return json(response, 200, await replayBirdnet({ relate, fixed: path.endsWith("/fixed") }));
      } catch (error) {
        const message = "stderr" in error ? "Git or Relate could not finish the BirdNET-Go replay. Check the terminal and retry." : error.message;
        if ("stderr" in error) console.error(error);
        return json(response, 422, { error: message });
      } finally {
        replayingBirdnet = false;
      }
    }
    if (request.method === "POST" && /^\/api\/redpanda\/(merge|repair|graph\/(merged|repaired))$/.test(path)) {
      if (request.headers.origin !== `http://${request.headers.host}`) {
        return json(response, 403, { error: "Open the Redpanda replay in this browser." });
      }
      if (replayingRedpanda) return json(response, 409, { error: "A Redpanda replay is already running." });
      replayingRedpanda = true;
      try {
        const exportBufGraph = path.startsWith("/api/redpanda/graph/") ? path.split("/").at(-1) : undefined;
        const applyFix = path.endsWith("/repair") || exportBufGraph === "repaired";
        const report = await replayRedpanda({ relate, applyFix, exportBufGraph });
        if (!exportBufGraph) return json(response, 200, report);
        if (!report.bufGraph) return json(response, 404, { error: "The replay did not produce a Relate database." });
        response.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="redpanda-${exportBufGraph}.rl"`,
          "Cache-Control": "no-store",
        });
        return response.end(report.bufGraph);
      } catch (error) {
        const message = "stderr" in error ? "Git or Relate could not finish the Redpanda replay. Check the terminal and retry." : error.message;
        if ("stderr" in error) console.error(error);
        return json(response, 422, { error: message });
      } finally {
        replayingRedpanda = false;
      }
    }
    if (request.method === "POST" && ["/api/repositories", "/api/review"].includes(path)) {
      if (request.headers.origin !== `http://${request.headers.host}`) {
        return json(response, 403, { error: "Open the review form in this browser." });
      }
      try {
        const { repo, left, right, entry, validate, publish, workflow, policy = "publication" } = await requestData(request);
        const repository = await listRepositoryBranches(repo);
        if (path === "/api/repositories") return json(response, 200, repository);
        if (left === right || !repository.branches.includes(left) || !repository.branches.includes(right)) {
          throw new Error("Choose two different local branches.");
        }
        if (!["publication", "buf-version", "task-entry", "go-archive"].includes(policy)) throw new Error("Choose a review policy.");
        const fields = policy === "publication" ? [entry, validate, publish] : [entry];
        if (!fields.every((value) => typeof value === "string" && value.trim() === value && value.length > 0)) {
          throw new Error("Complete the fields for the selected policy.");
        }
        if (reviewing) return json(response, 409, { error: "A repository review is already running." });
        reviewing = true;
        try {
          return json(response, 200, await reviewMerge({
            repo: repository.repo, left: "refs/heads/" + left, right: "refs/heads/" + right, entry, validate, publish, relate,
            bufVersion: policy === "buf-version" ? { task: entry, workflow } : undefined,
            taskEntry: policy === "task-entry" ? { task: entry, workflow } : undefined,
            goArchive: policy === "go-archive",
          }));
        } finally {
          reviewing = false;
        }
      } catch (error) {
        const message = "stderr" in error ? "Git or Relate could not finish this review. Check the selected branches and Taskfile." : error.message;
        return json(response, 422, { error: message });
      }
    }
    if (request.method === "POST" && path === "/api/session") {
      if (session?.loading || session?.demo?.busy) {
        return json(response, 409, { error: "Let the current run finish before resetting." });
      }
      try {
        toolVersion("Go Task", task);
      } catch {
        return json(response, 422, { error: "Install Go Task or restart with TASK_BIN set to run the report workflow." });
      }
      for (const [id, candidate] of sessions) {
        if (!candidate.loading && !candidate.demo.busy && Date.now() - candidate.updated > maxAge) {
          sessions.delete(id);
          await candidate.demo.dispose();
        }
      }
      if (!session && sessions.size >= maxSessions) {
        return json(response, 503, { error: "All demo sessions are in use." });
      }
      const id = session ? token : randomUUID();
      const next = { loading: true, updated: Date.now() };
      sessions.set(id, next);
      try {
        next.demo = await createDemo({ task, relate });
        next.loading = false;
      } catch (error) {
        if (session) sessions.set(id, session);
        else sessions.delete(id);
        throw error;
      }
      if (session) await session.demo.dispose();
      response.setHeader("Set-Cookie", `graph-merge=${id}; Path=/; HttpOnly; SameSite=Strict`);
      return json(response, 200, next.demo.state());
    }
    if (!session || session.loading) return json(response, 404, { error: "Start a demo session first." });
    session.updated = Date.now();
    if (request.method === "GET" && /^\/api\/store\/(merged|repaired)$/.test(path)) {
      const version = path.split("/").at(-1);
      const file = session.demo.store(version);
      if (!file) return json(response, 404, { error: "Run that version before exporting its store." });
      const bytes = await readFile(file);
      response.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="graph-merge-${version}.rl"`,
      });
      return response.end(bytes);
    }
    if (request.method === "POST" && /^\/api\/(merge|invalid|repair)$/.test(path)) {
      if (session.demo.busy) return json(response, 409, { error: "A run is already in progress." });
      return json(response, 200, await session.demo.perform(path.split("/").at(-1)));
    }
    return json(response, 404, { error: "Unknown demo action." });
  } catch (error) {
    console.error(error);
    return json(response, 500, { error: "The run could not finish. Check the terminal, then retry or reset the demo." });
  }
});

server.listen(port, "127.0.0.1", () => console.log(`Graph Merge is running at http://127.0.0.1:${port}`));
process.once("SIGINT", () => {
  server.close(async () => {
    await Promise.allSettled([disposeRedpanda(), disposeBirdnet(), disposeOppia(), disposeDependencyReplays(),
      ...[...sessions.values()].map((session) => session.demo?.dispose())]);
  });
});
