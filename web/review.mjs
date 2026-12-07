const repoForm = document.getElementById("repo-form");
const branchForm = document.getElementById("branch-form");
const message = document.getElementById("local-message");
const alert = document.getElementById("local-error");
const result = document.getElementById("local-result");
let repository;
let busy = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function post(path, data) {
  const response = await fetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

async function update(pending, work) {
  if (busy) return;
  busy = true;
  repoForm.querySelectorAll("input, button").forEach((control) => { control.disabled = true; });
  branchForm.querySelector("fieldset").disabled = true;
  alert.hidden = true;
  result.hidden = true;
  message.textContent = pending;
  try {
    await work();
  } catch (error) {
    message.textContent = "";
    alert.textContent = error.message;
    alert.hidden = false;
  } finally {
    busy = false;
    repoForm.querySelectorAll("input, button").forEach((control) => { control.disabled = false; });
    branchForm.querySelector("fieldset").disabled = false;
  }
}

repoForm.elements.repo.addEventListener("input", () => {
  repository = undefined;
  branchForm.hidden = true;
  result.hidden = true;
  message.textContent = "";
  alert.hidden = true;
});
branchForm.addEventListener("input", () => { result.hidden = true; message.textContent = ""; alert.hidden = true; });

repoForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const repo = repoForm.elements.repo.value.trim();
  await update("Reading local Git branches…", async () => {
    branchForm.hidden = true;
    const loaded = await post("/api/repositories", { repo });
    if (loaded.branches.length < 2) throw new Error("This repository needs two local branches to review a merge.");
    repository = loaded.repo;
    for (const [index, name] of ["left", "right"].entries()) {
      const select = branchForm.elements[name];
      select.replaceChildren(...loaded.branches.map((branch) => new Option(branch, branch)));
      select.selectedIndex = index;
    }
    branchForm.hidden = false;
    message.textContent = "Choose the branches and enter the exact commands to check.";
  });
});

branchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(branchForm));
  await update("Merging in a temporary repository and checking paths with Relate…", async () => {
    const report = await post("/api/review", { ...fields, repo: repository });
    render(report, fields);
    message.textContent = "Merge review complete.";
  });
});

const labels = { covered: "Validation precedes publish", violation: "Missing validation", "publish-unreachable": "No publish path",
  "entry-unavailable": "No entry task", inconclusive: "Inconclusive" };
function render(report, branches) {
  const merged = report.checks.merged;
  const title = report.mergeOnly ? "The merge introduces a path that skips validation"
    : merged.status === "violation" ? "The merged workflow can publish without validation"
    : merged.status === "covered" ? "Validation precedes publication"
    : merged.status === "inconclusive" ? "Templates or cached validation prevent a definite result"
    : merged.status === "entry-unavailable" ? "The merged Taskfile has no matching entry task"
    : "Publication is unreachable from this entry task";
  const comparisons = element("div", undefined, "review-comparisons");
  const baseChecks = report.bases.map((base) => ({
    title: report.bases.length === 1 ? "Merge base" : `Merge base ${base.revision.slice(0, 8)}`,
    check: base,
  }));
  const branchChecks = Object.entries({ left: branches.left, right: branches.right, merged: "Merged" })
    .map(([id, title]) => ({ title, check: report.checks[id] }));
  for (const { title: name, check } of [...baseChecks, ...branchChecks]) {
    const item = element("div");
    item.append(element("strong", name), element("span", labels[check.status], `badge ${check.status === "violation" ? "warning" : check.status === "covered" ? "good" : "muted"}`));
    comparisons.append(item);
  }
  result.replaceChildren(element("h3", title), comparisons);
  for (const violation of merged.violations) {
    const list = element("ol", undefined, "local-trace");
    for (const event of violation.trace) {
      const item = element("li");
      const owner = { "change-a": branches.left, "change-b": branches.right, combined: "Merged change",
        "base-ambiguous": "Present in some merge bases", "both-branches": "Both branches" }[event.origin];
      item.append(element("strong", event.kind === "entry" ? `Entry: ${event.step}` : event.step));
      if (event.source) item.append(element("code", event.source));
      if (owner) item.append(element("span", owner, "badge muted"));
      list.append(item);
    }
    result.append(element("p", `Required before publication: ${report.validate}`), list);
  }
  result.hidden = false;
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    [...result.querySelectorAll(".local-trace li")].forEach((step, index) =>
      step.animate([{ opacity: .4, transform: "translateY(5px)" }, { opacity: 1, transform: "translateY(0)" }],
        { duration: 270, delay: index * 95, fill: "backwards" }));
  }
}
