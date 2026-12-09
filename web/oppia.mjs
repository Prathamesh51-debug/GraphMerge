const byId = (id) => document.getElementById(id);
const flow = byId("oppia-flow");
const result = byId("oppia-result");
const status = byId("oppia-status");
const action = byId("oppia-action");
const reset = byId("oppia-reset");
const error = byId("oppia-error");
const evidence = byId("oppia-evidence");
const prEvent = byId("oppia-pr-event");
const queueEvent = byId("oppia-queue-event");
const initialResult = result.firstElementChild.cloneNode(true);
let source;
let gate;
let phase = "branches";

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function link(url, label) {
  const node = element("a", "", label);
  node.href = url;
  node.target = "_blank";
  node.rel = "noopener";
  return node;
}

function location(commit, file, line, label = file.split("/").at(-1)) {
  return link(`${source.upstream}/blob/${commit}/${file}${line ? `#L${line}` : ""}`, line ? `${label}:${line}` : label);
}

async function request(path, method = "GET") {
  const response = await fetch("/api/oppia" + path, { method });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function renderBranches() {
  byId("oppia-branches").replaceChildren(...source.branches.map((branch, index) => {
    const card = element("article", `rp-branch ${index ? "violet" : "blue"}`);
    const heading = element("div", "rp-branch-meta");
    heading.append(link(`${source.upstream}/pull/${branch.pr}`, `PR #${branch.pr}`),
      element("code", "", branch.commit.slice(0, 8)));
    const ci = element("div", "rp-record");
    ci.append(element("span", "badge good", "✓ CI passed"),
      link(`${source.upstream}/actions/runs/${branch.run}`, "Original Full-stack run ↗"));
    card.append(heading, element("h3", "", "Declares blogUrl"), location(branch.commit, source.source, branch.line), ci);
    return card;
  }));
}

function showEvent(isQueue) {
  if (!gate) return;
  queueEvent.setAttribute("aria-pressed", String(isQueue));
  prEvent.setAttribute("aria-pressed", String(!isQueue));
  const note = byId("oppia-event-description");
  if (isQueue) {
    note.replaceChildren("The status read and failure step are disabled. The aggregate runs an ",
      location(source.landed, gate.file, gate.passLine, "echo-only success step"), ".");
  } else {
    note.replaceChildren("The aggregate ",
      location(source.landed, gate.file, gate.statusLine, "reads the dependency status"),
      " and ", location(source.landed, gate.file, gate.failureLine, "fails if the status check reports failure"), ".");
  }
}

function render(report, repaired) {
  const combined = report.checks.find(({ role }) => role === "combined");
  const fixed = report.checks.find(({ role }) => role === "fixed");
  const finding = report.introduced[0];
  gate = report.queue.find(({ dependency }) => dependency === "acceptance_test");
  if (!finding || !gate?.sameOnBothHeads || (repaired && fixed?.status !== "covered")) {
    throw new Error("The original merge or fix returned an unexpected result.");
  }
  const heading = element("div", "rp-result-heading");
  const title = element("h3", "", repaired ? "Upstream fix passes" : "Duplicate declaration");
  title.tabIndex = -1;
  heading.append(title, element("span", `badge ${repaired ? "good" : "warning"}`,
    repaired ? "Syntax passes" : "Merge-only failure"));
  const diagnostic = element("div", "oppia-diagnostic");
  if (repaired) {
    diagnostic.append(element("p", "", "The repair removes the second declaration."),
      link(`${source.upstream}/commit/${source.fixed.commit}`, `Fixed commit ${fixed.revision.slice(0, 8)} ↗`));
  } else {
    diagnostic.append(element("code", "", finding.message), location(source.landed, report.source, finding.line));
  }
  result.replaceChildren(heading, diagnostic);
  byId("oppia-tree").textContent = combined.revision;
  const path = byId("oppia-path");
  path.replaceChildren(element("code", "", gate.dependency), element("span", "rp-impact-arrow", "→"),
    element("code", "", gate.aggregate));
  showEvent(true);
  const parser = byId("oppia-parse-note");
  parser.parentElement.hidden = !report.workflowParseIssue;
  if (report.workflowParseIssue) {
    const issue = report.workflowParseIssue;
    parser.replaceChildren(issue.reason, " ", location(source.landed, issue.file, issue.line));
  }
  evidence.hidden = false;
  flow.dataset.phase = repaired ? "repaired" : "merged";
  if (repaired) title.focus({ preventScroll: true });
}

async function advance() {
  const repaired = phase === "merged";
  action.disabled = true;
  reset.disabled = true;
  error.hidden = true;
  flow.setAttribute("aria-busy", "true");
  flow.dataset.operation = repaired ? "repair" : "merge";
  status.textContent = repaired ? "Checking the exact upstream fix…" : "Reconstructing the historical Git tree and checking syntax…";
  try {
    render(await request(repaired ? "/fixed" : "/merge", "POST"), repaired);
    phase = repaired ? "repaired" : "merged";
    status.textContent = repaired ? "The upstream revision clears the syntax check."
      : "Git reproduced the landed tree. The TypeScript syntax check failed.";
    action.hidden = repaired;
    action.textContent = "Check upstream fix";
    reset.hidden = false;
  } catch (failure) {
    status.textContent = "Retry the replay.";
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    action.disabled = false;
    reset.disabled = false;
    flow.setAttribute("aria-busy", "false");
    delete flow.dataset.operation;
  }
}

function restart() {
  phase = "branches";
  flow.dataset.phase = phase;
  gate = undefined;
  result.replaceChildren(initialResult.cloneNode(true));
  evidence.hidden = true;
  error.hidden = true;
  status.textContent = "Both original PRs passed Full-stack tests.";
  action.textContent = "Replay queue merge";
  action.disabled = false;
  action.hidden = false;
  reset.hidden = true;
}

action.addEventListener("click", advance);
reset.addEventListener("click", () => {
  restart();
  action.focus();
});
prEvent.addEventListener("click", () => showEvent(false));
queueEvent.addEventListener("click", () => showEvent(true));
try {
  source = await request("");
  renderBranches();
  byId("oppia-failed-detail").textContent = `A later CI run that included the broken base recorded ${source.failedJobs} failed Playwright acceptance jobs.`;
  byId("oppia-records").replaceChildren(link(`${source.upstream}/actions/runs/${source.failedRun}`, "Failed acceptance run ↗"),
    link(`${source.upstream}/pull/${source.fixed.pr}`, `Upstream fix PR #${source.fixed.pr} ↗`));
  restart();
} catch (failure) {
  status.textContent = "Upstream CI records are unavailable.";
  error.textContent = failure.message;
  error.hidden = false;
} finally {
  flow.setAttribute("aria-busy", "false");
}
