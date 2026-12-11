const byId = (id) => document.getElementById(id);
const grep = byId("birdnet-grep");
const original = byId("birdnet-original");
const fixed = byId("birdnet-fixed");
const status = byId("birdnet-status");
const error = byId("birdnet-error");
const coverage = byId("birdnet-coverage");
const board = byId("birdnet-board");
const workflows = byId("birdnet-workflows");
const inspector = byId("birdnet-inspector");
let evidence;
let inspectedOriginal = false;
let report;
let selected = 0;
let traceIndex = 0;

const labels = {
  job: "Workflow job", "reusable-job": "Reusable workflow job", action: "Composite action",
  call: "Task CLI invocation", task: "Taskfile definition",
};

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

async function request(path = "", method = "GET") {
  const response = await fetch("/api/birdnet" + path, { method });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function renderTrace() {
  const workflow = report.workflows[selected];
  const { violations, status: result } = workflow;
  const heading = element("div", "rp-result-heading");
  heading.append(element("h3", "", workflow.title),
    element("span", `badge ${result === "covered" ? "good" : "warning"}`,
      result === "covered" ? "Checks pass" : result === "violation" ? "Internal task" : "Unresolved"));
  inspector.replaceChildren(heading);
  if (!violations.length) {
    const text = result === "covered" ? "The exact upstream revision clears the internal-task check."
      : "The checker could not establish whether this workflow can invoke the task.";
    inspector.append(element("p", "intro-copy", text),
      link(`${evidence.upstream}/commit/${report.revision}`, `Inspect upstream commit ${report.revision.slice(0, 8)} ↗`));
    return;
  }
  if (violations.length > 1) {
    const options = element("div", "bn-options");
    violations.forEach(({ trace }, index) => {
      const button = element("button", "button secondary", trace[0].name);
      button.setAttribute("aria-pressed", String(index === traceIndex));
      button.addEventListener("click", () => {
        traceIndex = index;
        renderTrace();
        inspector.querySelectorAll(".bn-options button")[index].focus();
      });
      options.append(button);
    });
    inspector.append(options);
  }
  const path = element("ol", "bn-trace");
  violations[traceIndex].trace.forEach(({ kind, name, file, line }, index) => {
    const node = element("li", kind === "task" ? "bn-private" : "");
    node.style.setProperty("--hop", index);
    node.append(element("span", "bn-kind", labels[kind]), element("code", "", kind === "task" ? `${name} · internal: true` : name),
      link(`${evidence.upstream}/blob/${report.revision}/${file}${line ? `#L${line}` : ""}`, `${file}${line ? `:${line}` : ""}`));
    path.append(node);
  });
  inspector.append(path);
}

function renderWorkflows(activeReport) {
  const cases = activeReport?.workflows ?? evidence.workflows;
  let pathIndex = 0;
  workflows.replaceChildren(...cases.map(({ title, violations, status: result }, index) => {
    const button = element("button", "bn-workflow");
    button.type = "button";
    button.disabled = !activeReport;
    button.setAttribute("aria-pressed", String(Boolean(activeReport) && index === selected));
    button.append(element("strong", "", title));
    if (activeReport) {
      const count = violations.length;
      const markers = element("i", "bn-path-markers");
      markers.setAttribute("aria-hidden", "true");
      for (const violation of violations) {
        const marker = element("i", "bn-path-marker");
        marker.title = violation.trace[0].name;
        marker.style.setProperty("--path-order", pathIndex++);
        markers.append(marker);
      }
      button.append(markers);
      button.append(element("span", "", count ? `${count} ${count === 1 ? "path" : "paths"}`
        : result === "covered" ? "Clear" : "Unresolved"));
    }
    button.addEventListener("click", () => {
      workflows.children[selected].setAttribute("aria-pressed", "false");
      selected = index;
      traceIndex = 0;
      button.setAttribute("aria-pressed", "true");
      renderTrace();
    });
    return button;
  }));
}

async function run(showFixed) {
  grep.disabled = true;
  original.disabled = true;
  fixed.disabled = true;
  board.setAttribute("aria-busy", "true");
  error.hidden = true;
  status.textContent = showFixed ? "Checking the exact upstream fix…" : "Reading the original commit and tracing CI relationships…";
  try {
    const next = await request(showFixed ? "/fixed" : "/original", "POST");
    if (!showFixed) inspectedOriginal = true;
    report = next;
    traceIndex = 0;
    renderWorkflows(report);
    renderTrace();
    const count = report.workflows.reduce((sum, workflow) => sum + workflow.violations.length, 0);
    const allClear = report.status === "covered";
    if (!showFixed) {
      const affected = report.workflows.filter(({ violations }) => violations.length).length;
      byId("birdnet-graph-count").textContent =
        `${count} ${count === 1 ? "path" : "paths"} across ${affected} ${affected === 1 ? "workflow" : "workflows"}`;
      byId("birdnet-graph-summary").hidden = false;
    }
    status.textContent = count ? `Relate found ${count} paths to the internal task.`
      : allClear ? `All ${report.workflows.length} workflows clear the check at the fixed commit.`
        : "Some workflows could not be resolved.";
    coverage.textContent = `Scanned ${report.checkedWorkflows} workflows in this commit.`;
    coverage.hidden = false;
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
    status.textContent = "Retry the replay.";
  } finally {
    grep.disabled = false;
    original.disabled = false;
    fixed.disabled = !inspectedOriginal;
    board.setAttribute("aria-busy", "false");
  }
}

grep.addEventListener("click", async () => {
  grep.disabled = true;
  original.disabled = true;
  fixed.disabled = true;
  error.hidden = true;
  try {
    const { search, matches } = await request("/grep", "POST");
    byId("birdnet-grep-count").textContent = `${matches.length} matching ${matches.length === 1 ? "line" : "lines"}`;
    byId("birdnet-grep-output").textContent = matches.join("\n") || "No literal matches.";
    byId("birdnet-grep-command").textContent = search;
    byId("birdnet-grep-result").hidden = false;
    grep.classList.replace("primary", "secondary");
    if (!inspectedOriginal) {
      original.classList.replace("secondary", "primary");
      status.textContent = "Choose Trace with Relate to see which CI jobs reach the task.";
    }
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    grep.disabled = false;
    original.disabled = false;
    fixed.disabled = !inspectedOriginal;
  }
});

original.addEventListener("click", () => run(false));
fixed.addEventListener("click", () => run(true));
try {
  evidence = await request();
  byId("birdnet-records").replaceChildren(
    link(`${evidence.upstream}/pull/${evidence.pullRequest}`, `Original PR #${evidence.pullRequest} ↗`),
    link(`${evidence.upstream}/actions/runs/${evidence.passingRun}`, "Recorded passing PR check ↗"),
    link(`${evidence.upstream}/commit/${evidence.revisions.fixed}`, "Maintainer’s fix ↗"),
  );
  renderWorkflows();
  grep.disabled = false;
  original.disabled = false;
  status.textContent = "Run grep first, then trace the callers with Relate.";
} catch (failure) {
  status.textContent = "Could not load the upstream revisions.";
  error.textContent = failure.message;
  error.hidden = false;
} finally {
  board.setAttribute("aria-busy", "false");
}
