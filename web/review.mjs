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
branchForm.elements.policy.addEventListener("change", () => {
  const { value } = branchForm.elements.policy;
  const workflow = ["buf-version", "task-entry"].includes(value);
  for (const label of branchForm.querySelectorAll("[data-workflow], [data-publication]")) {
    const visible = label.hasAttribute("data-workflow") ? workflow : value === "publication";
    label.hidden = !visible;
    label.querySelector("input").disabled = !visible;
  }
  document.getElementById("entry-label").textContent = value === "buf-version" ? "Buf installer task"
    : value === "task-entry" ? "Root Taskfile task" : "Entry task";
  branchForm.elements.entry.placeholder = ({
    publication: "ci-retry", "buf-version": "proto:install-buf", "task-entry": "check-tensorflow", "go-archive": "setup-dev",
  })[value];
});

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
    message.textContent = "Choose two branches and a review policy.";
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
const policyLabels = {
  "buf-version": { covered: "Buf pins match", violation: "Buf pin mismatch", unpinned: "No explicit pin", "entry-unavailable": "Workflow or pin unavailable" },
  "task-entry": { covered: "Task call is public", violation: "Internal task called by CI", "entry-unavailable": "No matching call" },
  "go-archive": { covered: "ARM64 archive selected", violation: "Incorrect Go archive", "no-archive": "No archive found" },
};

function renderPolicyEvidence(report, check, branches) {
  function origin(index) {
    const finding = report.findings?.[index];
    if (!finding) return "";
    const { bases, left, right } = finding.foundIn;
    const names = [bases.length ? "merge base" : "", left ? branches.left : "", right ? branches.right : ""].filter(Boolean);
    return names.length ? `Also found in ${names.join(", ")}`
      : finding.status === "new" ? "Introduced by the merge" : "Earlier review was inconclusive";
  }
  if (report.policy === "buf-version") {
    for (const [index, { taskfile, githubActions }] of check.violations.entries()) {
      result.append(element("p", `${githubActions.job} pins ${githubActions.version} (${githubActions.file}:${githubActions.line}). `
        + `${taskfile.task} sets ${taskfile.version} (${taskfile.file}:${taskfile.line}).`));
      result.append(element("span", origin(index), "badge muted"));
    }
    for (const jobs of check.impact ?? []) result.append(element("p", `Downstream dependency — ${jobs.join(" → ")}`));
  }
  if (report.policy === "task-entry") {
    for (const [index, { trace }] of check.violations.entries()) {
      result.append(element("p", origin(index)));
      const list = element("ol", undefined, "local-trace");
      for (const { name, file, line } of trace) {
        const item = element("li");
        item.append(element("strong", name), element("code", line ? `${file}:${line}` : file));
        list.append(item);
      }
      result.append(list);
    }
  }
  if (report.policy === "go-archive") {
    for (const archive of check.archives ?? []) {
      result.append(element("p", archive.archive ? `Selected ${archive.archive} for Linux ARM64.`
        : "Could not resolve the Go archive from this script."));
    }
  }
}

function render(report, branches) {
  const merged = report.checks.merged;
  const selectedLabels = policyLabels[report.policy];
  const label = (status) => selectedLabels?.[status] ?? labels[status] ?? status;
  const title = selectedLabels ? (report.mergeOnly ? `Merge-only finding — ${label(merged.status)}`
    : report.findings?.length && report.findings.every(({ foundIn }) => foundIn.left || foundIn.right)
      ? `Finding already present on a branch — ${label(merged.status)}` : label(merged.status))
    : report.mergeOnly ? "The merge introduces a path that skips validation"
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
    item.append(element("strong", name), element("span", label(check.status), `badge ${check.status === "violation" ? "warning" : check.status === "covered" ? "good" : "muted"}`));
    comparisons.append(item);
  }
  result.replaceChildren(element("h3", title), comparisons);
  if (selectedLabels) renderPolicyEvidence(report, merged, branches);
  for (const violation of selectedLabels ? [] : merged.violations) {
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
