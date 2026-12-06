const byId = (id) => document.getElementById(id);
const board = byId("board");
const primary = byId("primary");
const reset = byId("reset");
const replay = byId("replay");
const control = byId("control");
const motion = matchMedia("(prefers-reduced-motion: reduce)");

const steps = [
  ["start", "Import", "Read report input"],
  ["fast", "Fast path", "Retry shortcut"],
  ["validate", "Validate", "Reject a negative total"],
  ["prepare", "Prepare", "Standard processing"],
  ["publish", "Publish", "Write report.json"],
];
const stages = {
  branches: { action: "merge", button: "Merge changes", hint: "Both branches passed their retry smoke tests." },
  merged: { action: "invalid", button: "Try invalid input", hint: "The merge passed both smoke tests. Relate found a missing check." },
  observed: { action: "repair", button: "Apply fix", hint: "The merged retry published an invalid report." },
  repaired: { action: null, button: "", hint: "The repaired retry validates first and still skips Prepare." },
};

let state;
let busy = false;
let playback = [];
let paused = false;
let showRejected = false;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

async function fetchJson(url, method = "GET") {
  const response = await fetch(url, { method });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The workflow could not run.");
  return data;
}

function makeLane(spec) {
  const { title, description, review, run, tone, branch } = spec;
  const lane = element("article", `lane ${tone}`);
  lane.dataset.lane = branch;
  const heading = element("div", "lane-heading");
  const name = element("div", "lane-name");
  name.append(element("span", "branch-dot"), element("h3", "", title));
  heading.append(name, element("p", "", description));
  lane.append(heading);
  if (!run) {
    const placeholder = element("div", "placeholder");
    placeholder.append(element("span", "merge-mark", "⋈"), element("strong", "", "Awaiting merge"),
      element("p", "", "Combine the branches to see which steps the merged retry executes."));
    lane.append(placeholder);
    return lane;
  }

  const bad = review.violations.some(({ run }) => run === "retry");
  const journal = new Map(run.journal.map(({ step, status }) => [step, status]));
  const route = review.paths.retry;
  const fast = route.some(({ step, kind }) => step === "fast" && kind === "call");
  const path = element("ol", "workflow-path");
  let order = 0;
  for (const [id, title, description] of steps) {
    const status = journal.get(id);
    const relevant = id === "start" || (id === "fast" && fast) || status;
    const violation = id === "validate" && bad && !status;
    const step = element("li", `step ${status === "rejected" ? "rejected" : relevant ? "executed" : violation ? "missing" : "skipped"}`);
    const source = route.find((event) => event.step === id);
    if (source) step.dataset.origin = source.origin;
    if (relevant) step.dataset.order = order++;
    const glyph = status === "rejected" ? "×" : violation ? "!" : relevant ? "✓" : "–";
    step.append(element("span", "step-marker", glyph));
    const label = element("div", "step-label");
    const detail = violation ? "Required step omitted"
      : status === "rejected" ? "Negative total rejected"
      : id === "publish" && run.amount !== null ? `Published total: ${run.amount}`
      : id === "fast" && !fast ? "Standard route used"
      : !relevant ? (run.status === "rejected" ? "Run stopped at validation" : "Skipped on this route")
      : description;
    label.append(element("strong", "", title), element("span", "", detail));
    step.append(label);
    path.append(step);
  }
  lane.append(path);
  const result = element("div", "lane-result");
  result.append(element("span", `badge ${run.status === "rejected" ? "neutral" : "good"}`,
    run.status === "rejected" ? "Input rejected" : "Smoke test passed"));
  result.append(element("span", `badge ${bad ? "warning" : "muted"}`, bad ? "Policy violated" : "Policy satisfied"));
  lane.append(result);
  return lane;
}

function drawEvidence() {
  const summary = byId("summary");
  const trace = byId("trace");
  const artifacts = byId("artifacts");
  trace.replaceChildren();
  artifacts.replaceChildren();
  if (!state.merged) {
    summary.textContent = "The smoke test checks that a report exists with a numeric total. The Relate query checks that the route to Publish passes through Validate.";
    return;
  }
  const violation = state.merged.violations.find(({ run }) => run === "retry");
  if (state.repaired) {
    summary.textContent = "The repaired retry published the valid report. The same path rejected the negative input at Validate and wrote no report.";
  } else if (state.invalid) {
    summary.textContent = `The merged retry wrote a report with a total of ${state.invalid.amount}. Both the smoke test and Git merge passed. Validation never ran.`;
  } else {
    summary.textContent = "The merge passed the normal and retry smoke tests. Relate found a reachable retry path to Publish without Validate.";
  }
  if (violation) {
    trace.append(element("h3", "", "What each branch changed"));
    for (const event of violation.trace.filter(({ origin }) => origin === "change-a" || origin === "change-b")) {
      const entry = element("div", `source ${event.origin}`);
      entry.append(element("span", "", event.origin === "change-a" ? "A" : "B"),
        element("code", "", event.source));
      trace.append(entry);
    }
  }
  for (const key of ["merged", "repaired"].filter((key) => state[key])) {
    const link = element("a", "", `Download ${key} Relate store ↓`);
    link.href = "/api/store/" + key;
    artifacts.append(link);
  }
}

function updateControls() {
  const stage = state && stages[state.phase];
  primary.hidden = Boolean(stage && !stage.action);
  primary.disabled = busy || !stage?.action;
  primary.replaceChildren(document.createTextNode(stage?.button || "Merge changes"));
  if (!primary.hidden) primary.append(element("span", "", "↗"));
  reset.disabled = busy;
  replay.disabled = busy || !state;
  control.hidden = !state?.repaired;
  control.disabled = busy;
  control.setAttribute("aria-pressed", String(showRejected));
  control.textContent = showRejected ? "Show valid run" : "Show rejected input";
  byId("toolbar-description").textContent = busy ? "Running the workflow…" : stage?.hint || "Start a fresh demo to retry.";
}

function draw() {
  const final = state.repaired ?? state.merged;
  board.replaceChildren(
    makeLane({ title: "Change A", description: "Route retries through fast processing", tone: "blue", branch: "a",
      review: state.branches[0], run: state.branches[0].run }),
    makeLane({ title: "Change B", description: "Publish directly from the fast task", tone: "violet", branch: "b",
      review: state.branches[1], run: state.branches[1].run }),
    makeLane({ title: state.repaired ? "Repaired" : "Merged", description: state.repaired ? "Validate before fast publishing" : "Both edits in the same workflow",
      tone: state.repaired ? "green" : "amber", branch: "merged", review: final,
      run: (showRejected ? state.repaired?.rejected : state.repaired?.run) ?? state.invalid ?? state.merged?.run }),
  );
  board.setAttribute("aria-busy", "false");
  drawEvidence();
  updateControls();
  byId("announcement").textContent = stages[state.phase].hint;
}

function play() {
  for (const animation of playback) animation.cancel();
  playback = [];
  paused = false;
  replay.textContent = "Replay";
  if (motion.matches || !state) return;
  const selector = state.merged ? '[data-lane="merged"] [data-order]' : "[data-order]";
  const active = [...board.querySelectorAll(selector)];
  const group = active.map((item) => item.animate([
    { opacity: .35, transform: "translateY(5px)" },
    { opacity: .35, transform: "translateY(5px)", offset: .24 },
    { opacity: 1, transform: "translateY(0)" },
  ], { duration: 440, delay: Number(item.dataset.order) * 135, easing: "ease-out", fill: "backwards" }));
  playback = group;
  if (group.length) {
    replay.textContent = "Pause";
    Promise.allSettled(group.map((animation) => animation.finished)).then(() => {
      if (playback === group) replay.textContent = "Replay";
    });
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  byId("error").hidden = true;
  board.setAttribute("aria-busy", "true");
  updateControls();
  try {
    state = await fetchJson("/api/" + action, "POST");
    showRejected = false;
    draw();
    play();
  } catch (error) {
    byId("error").textContent = error.message;
    byId("error").hidden = false;
  } finally {
    busy = false;
    board.setAttribute("aria-busy", "false");
    updateControls();
  }
}

primary.addEventListener("click", async () => {
  const action = stages[state.phase].action;
  await run(action);
  if (action === "repair" && primary.hidden) control.focus();
});
reset.addEventListener("click", () => run("session"));
control.addEventListener("click", () => {
  showRejected = !showRejected;
  draw();
  byId("announcement").textContent = showRejected ? "The repaired retry rejected the input at Validate." : "The repaired retry published the valid report.";
  play();
});
replay.addEventListener("click", () => {
  if (paused) {
    for (const animation of playback) animation.play();
    paused = false;
    replay.textContent = "Pause";
  } else if (playback.some(({ playState }) => playState === "running")) {
    for (const animation of playback) animation.pause();
    paused = true;
    replay.textContent = "Resume";
  } else play();
});
motion.addEventListener("change", () => play());
fetchJson("/api/engine").then(({ versions, policyQuery }) => {
  byId("engine").textContent = versions.relate;
  byId("query").textContent = policyQuery;
}).catch(() => { byId("engine").textContent = "Relate unavailable"; });
run("session");
