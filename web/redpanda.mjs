const byId = (id) => document.getElementById(id);
const flow = byId("redpanda-flow");
const result = byId("redpanda-result");
const action = byId("redpanda-action");
const reset = byId("redpanda-reset");
const download = byId("redpanda-download");
const downloadStatus = byId("redpanda-download-status");
const walkthrough = byId("redpanda-walkthrough");
const next = byId("redpanda-next");
const stages = [...document.querySelectorAll(".rp-sequence li")];
const evidence = byId("redpanda-evidence");
const initialResult = result.firstElementChild.cloneNode(true);
let source;
let phase = "branches";
let presenting = false;
let paused = false;
let cue;
let downloading = false;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function link(url, text) {
  const node = element("a", "", text);
  node.href = url;
  node.target = "_blank";
  node.rel = "noopener";
  return node;
}

function sourceLine(commit, { file, line }, label = file) {
  return link(`${source.upstream}/blob/${commit}/${file}${line ? `#L${line}` : ""}`,
    line ? `${label}:${line}` : label);
}

async function request(path, method = "GET") {
  const response = await fetch("/api/redpanda" + path, { method });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function renderBranches() {
  byId("redpanda-branches").replaceChildren(...source.branches.map((branch, index) => {
    const lane = element("article", `rp-branch ${index ? "violet" : "blue"}`);
    const metadata = element("div", "rp-branch-meta");
    metadata.append(link(`${source.upstream}/pull/${branch.pr}`, `PR #${branch.pr}`),
      element("code", "", branch.commit.slice(0, 8)));
    const record = element("div", "rp-record");
    record.append(element("span", "badge good", "✓ CI passed"),
      link(`${source.upstream}/actions/runs/${branch.run}`, "View original run ↗"));
    lane.append(metadata, element("h3", "", branch.change),
      element("code", "rp-branch-version", `Buf ${branch.version}`), record);
    return lane;
  }));
}

function showStage(active, finished = false) {
  stages.forEach((stage, index) => {
    stage.dataset.done = String(finished || index < active);
    if (index === active) stage.setAttribute("aria-current", "step");
    else stage.removeAttribute("aria-current");
  });
}

function runCue() {
  if (paused || !cue) return;
  cue.started = performance.now();
  cue.timer = setTimeout(() => {
    const { finish } = cue;
    cue = undefined;
    finish();
  }, cue.remaining);
}

function waitForCue(ms) {
  return new Promise((finish) => {
    cue = { remaining: ms, finish };
    runCue();
  });
}

function togglePause() {
  paused = !paused;
  flow.toggleAttribute("data-paused", paused);
  walkthrough.textContent = paused ? "Resume walkthrough" : "Pause walkthrough";
  if (paused && cue) {
    clearTimeout(cue.timer);
    cue.remaining = Math.max(0, cue.remaining - (performance.now() - cue.started));
  } else if (!paused) runCue();
}

function renderReview(report, repaired) {
  const merged = report.checks.merged;
  const current = repaired ? report.repair.check : merged;
  if (current.status !== (repaired ? "covered" : "violation")) {
    throw new Error("The Redpanda version check returned an unexpected result.");
  }
  const mismatch = current.violations.length > 0;
  const [pinBranch, installerBranch] = source.branches;
  const pinRevision = repaired ? source.fix.commit : pinBranch.commit;
  const compare = element("div", "rp-compare");
  const description = element("div", "rp-result-heading");
  const title = element("h3", "", mismatch ? "Buf version mismatch" : "Buf versions match");
  title.id = "redpanda-result-title";
  title.tabIndex = -1;
  description.append(title, element("span", `badge ${mismatch ? "warning" : "good"}`,
    mismatch && report.mergeOnly ? "Merge-only finding" : repaired ? "Patch applied" : "Merged"));
  const taskfile = element("div", "rp-version");
  taskfile.append(element("span", "", "Taskfile installer"), element("code", "", current.taskfile.version),
    sourceLine(installerBranch.commit, report.checks.right.taskfile),
    element("span", "rp-origin violet", `PR #${installerBranch.pr}`));
  const path = element("span", "rp-compare-mark", mismatch ? "≠" : "=");
  path.setAttribute("aria-label", mismatch ? "differs from" : "matches");
  const actions = element("div", "rp-version");
  const validation = current.pins.find(({ job }) => job === "validate");
  const previousPin = merged.pins.find(({ job }) => job === "validate").version;
  const actionsVersion = element("code", "", validation.version);
  actions.append(element("span", "", "GitHub Actions"), actionsVersion,
    element("span", "", `${current.pins.length} job pins`),
    element("span", "rp-origin blue", `PR #${repaired ? source.fix.pr : pinBranch.pr}`));
  if (repaired) {
    actions.classList.add("rp-patched");
    actions.append(element("span", "rp-old-pin", `Previously ${previousPin}`));
  }
  compare.append(taskfile, path, actions);
  const jobs = element("ul", "rp-jobs");
  for (const pin of current.pins) {
    const job = element("li", "");
    const location = repaired ? pin : report.checks.left.pins.find(({ job, step }) => job === pin.job && step === pin.step);
    job.append(sourceLine(pinRevision, location, pin.job), element("code", "", pin.version));
    if (pin.job === "validate") job.append(element("span", "", "Formatter check"));
    jobs.append(job);
  }
  result.replaceChildren(description, compare, jobs);
  if (current.impact?.length) {
    const paths = element("div", "rp-impact");
    paths.append(element("strong", "", "Relate traced a downstream dependency"));
    for (const edge of current.impactSources) {
      const trace = element("div", "rp-impact-path");
      trace.append(element("code", "", edge.from), element("span", "rp-impact-arrow", "→"),
        element("code", "", edge.to), sourceLine(source.failure.commit, edge, "needs"));
      paths.append(trace);
    }
    result.append(paths);
  }
  flow.dataset.phase = repaired ? "repaired" : "merged";
  showStage(repaired ? 2 : 1, repaired);
  evidence.hidden = false;
  byId("redpanda-tree").textContent = (repaired ? report.repair.tree : report.mergedTree);

  byId("redpanda-record-links").replaceChildren(
    link(`${source.upstream}/actions/runs/${source.failure.run}`, "Failed run on master ↗"),
    link(`${source.upstream}/pull/${source.fix.pr}`, `Fix PR #${source.fix.pr} ↗`),
  );
  if (repaired) {
    byId("redpanda-fix-detail").textContent =
      `Applied commit ${report.repair.upstreamCommit.slice(0, 8)} to the replay. Relate rechecked all ${current.pins.length} Actions pins and found zero mismatches.`;
    title.focus({ preventScroll: true });
  }
}

async function advance() {
  const repair = phase === "merged";
  action.disabled = true;
  reset.disabled = true;
  download.disabled = true;
  downloadStatus.textContent = "";
  if (!presenting) walkthrough.disabled = true;
  flow.dataset.operation = repair ? "repair" : "merge";
  showStage(repair ? 2 : 1);
  flow.setAttribute("aria-busy", "true");
  byId("redpanda-error").hidden = true;
  byId("replay-status").textContent = repair ? "Applying the upstream patch and rechecking the pins…"
    : "Loading the pinned revisions and running Git and Relate…";
  try {
    const report = await request(repair ? "/repair" : "/merge", "POST");
    if (presenting && paused) await waitForCue(0);
    renderReview(report, repair);
    phase = repair ? "repaired" : "merged";
    next.hidden = !repair;
    reset.hidden = false;
    action.hidden = repair;
    action.textContent = "Apply upstream fix";
    byId("replay-status").textContent = repair ? "Every Actions pin now matches the Taskfile."
      : "Git merged cleanly. Relate found three conflicting Buf pins.";
    return true;
  } catch (error) {
    byId("redpanda-error").textContent = error.message;
    byId("redpanda-error").hidden = false;
    byId("replay-status").textContent = "Retry the replay.";
    showStage(repair ? 1 : 0);
    return false;
  } finally {
    action.disabled = presenting;
    reset.disabled = presenting;
    download.disabled = downloading || presenting;
    walkthrough.disabled = false;
    delete flow.dataset.operation;
    flow.setAttribute("aria-busy", "false");
  }
}

async function downloadGraph() {
  const version = phase;
  downloading = true;
  download.disabled = true;
  action.disabled = true;
  reset.disabled = true;
  walkthrough.disabled = true;
  downloadStatus.textContent = "Building the Relate database…";
  try {
    const response = await fetch(`/api/redpanda/graph/${version}`, { method: "POST" });
    if (!response.ok) throw new Error((await response.json()).error);
    const url = URL.createObjectURL(await response.blob());
    const anchor = element("a");
    anchor.href = url;
    anchor.download = `redpanda-${version}.rl`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    downloadStatus.textContent = "Relate database downloaded.";
  } catch (error) {
    downloadStatus.textContent = error.message;
  } finally {
    downloading = false;
    download.disabled = false;
    action.disabled = false;
    reset.disabled = false;
    walkthrough.disabled = false;
  }
}

function restart() {
  phase = "branches";
  flow.dataset.phase = phase;
  showStage(0);
  result.replaceChildren(initialResult.cloneNode(true));
  evidence.hidden = true;
  next.hidden = true;
  downloadStatus.textContent = "";
  byId("redpanda-fix-detail").textContent =
    "Redpanda updated the three Actions pins to match the Taskfile. Apply that patch to the replay and rerun the version check.";
  byId("redpanda-error").hidden = true;
  byId("replay-status").textContent = "Both original PRs passed Buf CI.";
  action.textContent = "Merge original PRs";
  action.disabled = false;
  action.hidden = false;
  reset.hidden = true;
  walkthrough.textContent = "Play walkthrough";
  walkthrough.disabled = false;
}

async function playWalkthrough() {
  restart();
  presenting = true;
  walkthrough.textContent = "Pause walkthrough";
  action.disabled = true;
  const cards = byId("redpanda-branches").children;
  try {
    for (const [index, branch] of source.branches.entries()) {
      const card = cards[index];
      card.dataset.spotlight = "true";
      byId("replay-status").textContent = `PR #${branch.pr} passed Buf CI on GitHub.`;
      await waitForCue(1350);
      delete card.dataset.spotlight;
    }
    byId("replay-status").textContent = "Both original PRs passed Buf CI.";
    await waitForCue(850);
    if (await advance()) {
      await waitForCue(4200);
      await advance();
    }
  } finally {
    presenting = false;
    action.disabled = false;
    reset.disabled = false;
    download.disabled = downloading;
    walkthrough.textContent = phase === "repaired" ? "Replay walkthrough" : "Play walkthrough";
  }
}

action.addEventListener("click", advance);
walkthrough.addEventListener("click", () => {
  if (presenting) togglePause();
  else void playWalkthrough();
});
reset.addEventListener("click", () => {
  restart();
  action.focus();
});
download.addEventListener("click", downloadGraph);
try {
  source = await request("");
  byId("redpanda-mismatch-query").textContent = source.queries.mismatch;
  byId("redpanda-impact-query").textContent = source.queries.impact;
  renderBranches();
  restart();
} catch (error) {
  byId("redpanda-error").textContent = "Could not load the upstream CI records. Reload the page to retry.";
  byId("redpanda-error").hidden = false;
  byId("replay-status").textContent = "CI records unavailable.";
} finally {
  flow.setAttribute("aria-busy", "false");
}
