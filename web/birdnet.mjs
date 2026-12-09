const byId = (id) => document.getElementById(id);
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
  workflows.replaceChildren(...cases.map(({ title, violations, status: result }, index) => {
    const button = element("button", "bn-workflow");
    button.type = "button";
    button.disabled = !activeReport;
    button.setAttribute("aria-pressed", String(Boolean(activeReport) && index === selected));
    button.append(element("strong", "", title));
    if (activeReport) {
      const count = violations.length;
      button.append(element("span", "", count ? `${count} ${count === 1 ? "path" : "paths"}`
        : result === "covered" ? "Clear" : "Unresolved"));
    }
    button.addEventListener("click", () => {
      selected = index;
      traceIndex = 0;
      renderWorkflows(report);
      renderTrace();
      workflows.children[index].focus();
    });
    return button;
  }));
}

async function run(showFixed) {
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
    original.disabled = false;
    fixed.disabled = !inspectedOriginal;
    board.setAttribute("aria-busy", "false");
  }
}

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
  original.disabled = false;
  status.textContent = "Choose Inspect original PR to run the graph check.";
} catch (failure) {
  status.textContent = "Could not load the upstream revisions.";
  error.textContent = failure.message;
  error.hidden = false;
} finally {
  board.setAttribute("aria-busy", "false");
}
