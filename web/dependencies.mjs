const byId = (id) => document.getElementById(id);
const id = new URL(location.href).searchParams.get("case") ?? "sergeant";
const path = "/api/dependency-replays/" + encodeURIComponent(id);
const action = byId("dependency-action");
const reset = byId("dependency-reset");
const status = byId("dependency-status");
const error = byId("dependency-error");
const board = byId("dependency-stages");
const phases = ["originals", "broken", "fixed"];
const steps = [];
let entry;
let phase = 0;
let labels;

function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function link(label, suffix) {
  const item = node("a", label);
  item.href = "https://github.com/" + entry.repo + "/" + suffix;
  item.target = "_blank";
  item.rel = "noopener";
  return item;
}

function facts(source) {
  return source.links.map(({ label, path: suffix }) => link(label, suffix));
}

function artifactLinks(source) {
  const item = node("div", undefined, "artifacts");
  item.append(link("Commit " + source.sha.slice(0, 8), "commit/" + source.sha), ...facts(source));
  return item;
}

function statusText(report) {
  if (report.status === "covered") return "Dependency check passes";
  if (report.status === "violation") return "Broken job dependency";
  return "Dependency check inconclusive";
}

function graph(report, source) {
  const list = node("ul", undefined, "dependency-findings");
  for (const { dependency } of report.violations) {
    const item = node("li");
    const reference = node("div", undefined, "dependency-path");
    dependency.jobs.forEach((job, index) => {
      if (index) reference.append(node("span", "→"));
      reference.append(node("code", job));
    });
    const place = dependency.file + (dependency.line ? ":" + dependency.line : "");
    item.append(reference, source
      ? link(place, "blob/" + source.sha + "/" + dependency.file + (dependency.line ? "#L" + dependency.line : ""))
      : node("code", place));
    list.append(item);
  }
  return list;
}

function result({ source, report }) {
  const item = node("article", undefined, "dependency-revision");
  const heading = node("div", undefined, "rp-result-heading");
  heading.append(node("h3", source.label),
    node("strong", statusText(report), report.status === "covered" ? "badge good" : "badge warning"));
  item.append(heading, artifactLinks(source));
  if (report.violations.length) item.append(graph(report, source));
  return item;
}

function stageSources(index) {
  return index === 0 ? entry.originals : [entry[phases[index]]];
}

function overview() {
  board.replaceChildren();
  steps.length = 0;
  for (const [index, key] of phases.entries()) {
    const part = node("li");
    const heading = node("h2", labels[index]);
    heading.tabIndex = -1;
    const content = node("div", undefined, "dependency-results");
    if (index === 0) {
      for (const source of stageSources(index)) {
        const row = node("article", undefined, "dependency-revision");
        row.append(node("h3", source.label), artifactLinks(source));
        content.append(row);
      }
    } else {
      content.append(artifactLinks(entry[key]));
    }
    part.append(heading, content);
    steps.push({ part, heading, content });
    board.append(part);
  }
  sync();
}

function sync() {
  steps.forEach(({ part }, index) => {
    part.dataset.state = index < phase ? "done" : index === phase ? "active" : "waiting";
    if (index === phase) part.setAttribute("aria-current", "step");
    else part.removeAttribute("aria-current");
  });
  const next = ["Check original revisions", entry.pairTree ? "Merge original PRs" :
    entry.category === "inherited" ? "Replay landed merge" : "Check broken revision", "Check upstream fix"];
  action.textContent = next[phase] ?? "Replay complete";
  action.disabled = phase >= phases.length;
  reset.hidden = phase === 0;
}

async function request(suffix = "", method = "GET") {
  const response = await fetch(path + suffix, { method });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

action.addEventListener("click", async () => {
  action.disabled = true;
  reset.disabled = true;
  error.hidden = true;
  board.setAttribute("aria-busy", "true");
  status.textContent = "Reading and checking the pinned Git revisions…";
  try {
    const { results, pair, changes } = await request("/" + phases[phase], "POST");
    const { heading, content } = steps[phase];
    content.replaceChildren(...results.map(result));
    if (pair) {
      const comparison = node("article", undefined, "dependency-revision");
      comparison.append(node("h3", "Direct merge of the original PR heads"),
        node("p", "Git merged cleanly into tree " + pair.tree.slice(0, 8) + ". " + statusText(pair) + "."));
      if (pair.violations.length) comparison.append(graph(pair));
      content.append(comparison);
    }
    if (changes?.length) {
      const repairs = node("article", undefined, "dependency-revision");
      repairs.append(node("h3", "Dependencies in the repaired workflow"));
      const list = node("ul", undefined, "dependency-findings");
      for (const change of changes) {
        const item = node("li");
        item.append(node("code", change.job), node("p", change.missing ? "The job was removed."
          : change.needs.length ? "Now waits for " + change.needs.join(", ") + "." : "Has no declared job dependencies."));
        if (change.line) item.append(link("View repaired source line", "blob/" + entry.fixed.sha + "/" + entry.workflow + "#L" + change.line));
        list.append(item);
      }
      repairs.append(list);
      content.append(repairs);
    }
    if (phase === 2 && entry.fixedNote) content.append(node("p", entry.fixedNote));
    status.textContent = ["Original revisions checked.", "Broken revision checked.", "Upstream repair checked."][phase];
    phase += 1;
    sync();
    heading.focus({ preventScroll: true });
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
    status.textContent = "Retry this replay step.";
  } finally {
    board.setAttribute("aria-busy", "false");
    action.disabled = phase >= phases.length;
    reset.disabled = false;
  }
});

reset.addEventListener("click", () => {
  phase = 0;
  error.hidden = true;
  status.textContent = "Choose Check original revisions to begin.";
  overview();
  action.focus();
});

try {
  entry = await request();
  labels = ["Original revisions", entry.category === "commit" ? "Broken commit" : "Landed merge", "Upstream repair"];
  const classes = { "merge-only": "Merge-only failure", inherited: "Failure inherited from a parent", commit: "Single-commit regression" };
  byId("dependency-kind").textContent = classes[entry.category];
  byId("dependency-headline").textContent = entry.name;
  byId("dependency-description").textContent = entry.description;
  if (entry.qualification) {
    byId("dependency-qualification").textContent = entry.qualification;
    byId("dependency-qualification").hidden = false;
  }
  document.title = entry.name + " dependency replay · Graph Merge";
  status.textContent = "Choose Check original revisions to begin.";
  overview();
} catch (failure) {
  error.textContent = failure.message;
  error.hidden = false;
  status.textContent = "The replay could not load.";
}
