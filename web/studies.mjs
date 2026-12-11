const app = document.querySelector("#app");
const current = new URL(location.href).searchParams.get("view");

function el(tag, content = "", className) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (Array.isArray(content)) item.append(...content);
  else item.textContent = content;
  return item;
}

function link(label, href, className) {
  const item = el("a", label, className);
  item.href = href;
  return item;
}

function button(label, run) {
  const item = el("button", label);
  item.type = "button";
  item.addEventListener("click", () => run(item));
  return item;
}

function block(className, ...items) { return el("div", items, className); }
function fold(title, ...items) { return el("details", [el("summary", title), ...items]); }
function list(items, className) { return el("ol", items.map(item => el("li", [item])), className); }

async function request(path, method = "GET") {
  const response = await fetch(path, { method });
  if (!response.ok) throw new Error("The evidence could not load. Try again.");
  return response.json();
}

function live(label, run, output, show, once = false) {
  return button(label, async control => {
    let succeeded = false;
    control.disabled = true;
    output.setAttribute("aria-busy", "true");
    output.textContent = "Checking the original Git revisions…";
    try {
      output.replaceChildren(...await show(await run()));
      succeeded = true;
    }
    catch (error) { output.textContent = error.message; }
    finally { control.disabled = once && succeeded; output.setAttribute("aria-busy", "false"); }
  });
}

const red = { name: "Redpanda", href: "/redpanda" };
const bird = { name: "BirdNET-Go", href: "/birdnet" };
const sergeant = { name: "Sergeant", href: "/dependencies?case=sergeant" };
const oppia = { name: "Oppia", href: "/oppia" };
const opened = item => link("Open " + item.name + " replay", item.href, "primary");
const api = (suffix) => request("/api/" + suffix, "POST");
const outcome = () => {
  const result = el("div", "", "outcome");
  result.setAttribute("aria-live", "polite");
  return result;
};
const pathText = trace => trace.map(node => node.name).join(" → ");

const studios = [
  {
    id: "stage", name: "Merge Stage", detail: "Put the two PRs on stage. One action brings them together.", feature: "Primary recommendation",
    render() {
      const out = outcome();
      const merge = live("Merge original PRs", () => api("redpanda/merge"), out, data => {
        const checked = data.checks.merged;
        const fixed = outcome();
        return [el("h2", "Buf version mismatch"), el("p", checked.taskfile.version + " in Taskfile · " + checked.pins[0].version + " in CI"),
          el("ul", checked.violations.map(({ githubActions }) => el("li", githubActions.job + " · line " + githubActions.line))),
          live("Apply upstream fix", () => api("redpanda/repair"), fixed, report => [
            el("h3", report.repair.check.status === "covered" ? "Buf versions match" : "Check the repair result"),
            link("Continue to Trace Microscope", "?view=microscope", "primary"),
          ]), fixed];
      });
      return block("stage-set", block("cue-pair", block("cue", el("strong", "PR #2512"), el("p", "CI passed · sets the Actions pin")),
        block("cue", el("strong", "PR #2518"), el("p", "CI passed · upgrades the Taskfile"))),
        block("stage-command", merge, opened(red)), out);
    },
  },
  {
    id: "microscope", name: "Trace Microscope", detail: "Run a literal search, then inspect every caller that reaches the matching line.",
    render() {
      const grep = outcome();
      const graph = outcome();
      return block("microscope",
        block("specimen", el("h2", "Search result"), live("Run grep", () => api("birdnet/grep"), grep, data => [
          el("strong", data.matches.length + " matching line"), el("pre", data.matches.join("\n")),
          fold("Exact command", el("pre", data.search)),
        ]), grep),
        block("specimen", el("h2", "Caller paths"), live("Trace with Relate", () => api("birdnet/original"), graph, data => {
          const paths = data.workflows.flatMap(item => item.violations.map(({trace}) => [item.title, trace]));
          return [el("strong", paths.length + " paths across " + data.workflows.filter(item => item.violations.length).length + " workflows"),
            ...paths.map(([name, trace]) => fold(name + " · " + trace[0].name, list(trace.map(node => el("code", node.name))))), opened(bird)];
        }), graph));
    },
  },
  {
    id: "rail", name: "Incident Rail", detail: "Travel from the original changes to the broken merge and the repair.",
    render() {
      const view = outcome();
      const events = [["Original heads", "originals"], ["Historical merge", "broken"], ["Upstream repair", "fixed"]];
      const controls = events.map(([label, key]) => live(label, () => api("dependency-replays/sergeant/" + key), view, data =>
        data.results.map(({ source, report }) => block("station", el("h3", source.label), el("p", report.status),
          ...report.violations.map(({dependency}) => el("code", dependency.jobs.join(" → ") + " · line " + dependency.line))))));
      return block("rail-layout", list(controls, "rail-buttons"), block("rail-view", view, opened(sergeant)));
    },
  },
  {
    id: "ledger", name: "Evidence Ledger", detail: "Read the complete record and filter by where the bug first appeared.",
    render(cases) {
      const control = el("select");
      control.setAttribute("aria-label", "Filter by origin");
      control.append(el("option", "All cases"), ...[...new Set(cases.map(item => item.kind))].map(kind => el("option", kind)));
      const table = el("table");
      const rows = cases.map(item => el("tr", [el("th", [link(item.name, item.href)]), el("td", item.kind), el("td", item.policy)]));
      table.append(el("thead", [el("tr", ["Repository","Origin","Check"].map(name => el("th", name)))]), el("tbody", rows));
      control.addEventListener("change", () => rows.forEach((row, i) => {
        row.hidden = control.selectedIndex > 0 && cases[i].kind !== control.value;
      }));
      return block("ledger", el("label", [el("span","Origin"), control]), block("table-wrap", table));
    },
  },
  {
    id: "terminal", name: "Replay Shell", detail: "Enter an allowlisted replay command and read the result inline.",
    render() {
      const out = outcome();
      const input = el("input");
      input.setAttribute("aria-label", "Replay command");
      input.placeholder = "show merge";
      const form = el("form", [el("span","$"), input, el("button","Run")]);
      const commands = { "show heads":"originals", "show merge":"broken", "show fix":"fixed" };
      form.addEventListener("submit", async event => {
        event.preventDefault();
        const key = commands[input.value.trim()];
        if (!key || !Object.hasOwn(commands, input.value.trim())) { out.textContent = "Choose show heads, show merge, or show fix."; return; }
        const submit = form.querySelector("button");
        submit.disabled = true;
        out.textContent = "Reading commit…";
        try {
          const data = await api("dependency-replays/sergeant/" + key);
          out.replaceChildren(el("pre", data.results.map(({source,report}) =>
            source.sha.slice(0,8) + "  " + report.status + "\n" +
            report.violations.map(({dependency}) => dependency.file + ":" + dependency.line + "  " + dependency.jobs.join(" → ")).join("\n")).join("\n")));
        } catch(error) { out.textContent = error.message; }
        finally { submit.disabled = false; }
      });
      return block("shell", el("p","Available commands: show heads, show merge, show fix"), form, out, opened(sergeant));
    },
  },
  {
    id: "stack", name: "Repair Stack", detail: "Inspect the upstream correction for each original dependency bug.",
    render(cases) {
      return block("repair-stack", ...cases.filter(item => item.href.startsWith("/dependencies")).map(item => {
        const key = new URL(item.href, location.origin).searchParams.get("case");
        const result = outcome();
        return fold(item.name, el("p", item.description),
          live("Read upstream repair", () => api("dependency-replays/" + key + "/fixed"), result, data =>
            [el("strong", data.results[0].report.status === "covered" ? "Dependency check passes" : data.results[0].report.status),
              ...data.changes.map(change => el("p", change.job + " → " + (change.missing ? "removed" : change.needs.join(", ") || "no dependencies")))]),
          result, opened(item));
      }));
    },
  },
  {
    id: "triage", name: "Triage Inbox", detail: "Search evidence by project, symptom, or check and open the match that matters.",
    render(cases) {
      const search = el("input");
      search.type = "search";
      search.placeholder = "Try “Buf” or “Qt release”";
      search.setAttribute("aria-label","Search cases");
      const rows = outcome();
      const update = () => {
        const result = cases.filter(item => Object.values(item).join(" ").toLowerCase().includes(search.value.toLowerCase()));
        rows.replaceChildren(el("p", result.length + (result.length === 1 ? " case" : " cases")), list(result.map(item => block("inbox-row", link(item.name,item.href), el("span",item.description)))));
      };
      search.addEventListener("input", update);
      update();
      return block("inbox", search, rows);
    },
  },
  {
    id: "board", name: "Incident Board", detail: "Compare merge-only, inherited, and single-commit defects at a glance.",
    render(cases) {
      const detail = outcome();
      return block("incident-board", block("lanes", ...[...new Set(cases.map(item => item.kind))].map(kind =>
        block("origin-lane", el("h2",kind), ...cases.filter(item => item.kind === kind).map(item =>
          button(item.name, () => detail.replaceChildren(el("h3", item.name), el("p",item.description), opened(item))))))), detail);
    },
  },
  {
    id: "brief", name: "The Merge Brief", detail: "Read a short incident story with primary evidence in the margin.",
    render() {
      return block("brief", el("article", [el("h2","Two valid changes, one broken workflow."),
        el("p","Sergeant renamed the smoke test in one PR. A second PR added a timing report that still referenced the old name."),
        el("blockquote","Git combined the files. CI could no longer resolve the job the report needed."),
        el("p","The upstream repair points the report at the new job name."), opened(sergeant)]),
        el("aside", [el("h3","Public evidence"),
          list([link("Original CI run · smoke test split","https://github.com/Skords-01/Sergeant/actions/runs/24995077199"),
            link("Original CI run · timing report","https://github.com/Skords-01/Sergeant/actions/runs/24995511055"),
            link("Landed failure","https://github.com/Skords-01/Sergeant/actions/runs/24995822718")])]));
    },
  },
  {
    id: "cross-exam", name: "Cross-Examination", detail: "Make a prediction, then test it against the exact merged tree.",
    render() {
      const out = outcome();
      const question = el("fieldset", [el("legend","Both original Sergeant heads passed. Will the combined dependency check pass?")]);
      for (const guess of ["Pass","Fail"]) {
        question.append(live(guess, () => api("dependency-replays/sergeant/broken"), out, ({pair}) => {
          const detected = pair.status === "violation";
          return [el("strong", (guess === "Fail") === detected ? "Your prediction matches the replay." : "The replay disagrees."),
            ...pair.violations.map(({dependency}) => el("code", dependency.jobs.join(" → "))), opened(sergeant)];
        }));
      }
      return block("cross-exam", question, out);
    },
  },
  {
    id: "bench", name: "Side-by-Side Bench", detail: "Choose any two cases and compare their classification before replaying either.",
    render(cases) {
      return block("bench", ...[0,1].map(index => {
        const select = el("select");
        select.setAttribute("aria-label", index ? "Right case" : "Left case");
        select.append(...cases.map(caseInfo => el("option",caseInfo.name)));
        select.selectedIndex = index;
        const out = outcome();
        const update = () => {
          const item=cases[select.selectedIndex];
          out.replaceChildren(el("h2",item.kind),el("p",item.description),el("p",item.policy),opened(item));
        };
        select.addEventListener("change",update);
        update();
        return block("bench-pane",select,out);
      }));
    },
  },
  {
    id: "paths", name: "Caller Switchboard", detail: "Choose a workflow, then choose a job to read its ordered path.",
    render() {
      const out = outcome();
      return block("switchboard", live("Load original caller paths", () => api("birdnet/original"), out, data =>
        [el("nav", data.workflows.filter(item => item.violations.length).map(item => fold(item.title,
          ...item.violations.map(({trace}) => fold(trace[0].name, el("p",pathText(trace))))))), opened(bird)]), out);
    },
  },
  {
    id: "catalog", name: "Field Index", detail: "Browse by the rule Graph Merge checks and follow its evidence trail.",
    render(cases) {
      const policies = [...new Set(cases.map(item => item.policy))];
      return block("field-index", el("nav", policies.map((policy,i) => link(policy,"#policy-"+i))),
        block("field-entries", ...policies.map((policy,i) => {
          const section = el("section", [el("h2",policy), list(cases.filter(item => item.policy === policy).map(item => link(item.name,item.href)))]);
          section.id = "policy-"+i;
          return section;
        })));
    },
  },
  {
    id: "tour", name: "Judge’s Run of Show", detail: "Walk through three selected cases from problem to graph to adoption.",
    render() {
      const scenes = [[red,"Show two successful PRs and reproduce a real failure."],[bird,"Compare a text search with the connected callers."],
        [sergeant,"Verify what two green runs missed about the combined dependency graph."]];
      let at = 0;
      const out = outcome();
      const previous = button("Previous scene", () => { at -= 1; update(); });
      const next = button("Next scene", () => { at += 1; update(); });
      function update() {
        const [item, desc] = scenes[at];
        out.replaceChildren(el("p","Scene " + (at+1) + " of " + scenes.length),el("h2",item.name),el("p",desc),opened(item));
        previous.disabled = at===0;
        next.disabled = at===scenes.length-1;
      }
      update();
      return block("run-of-show",out,block("tour-buttons",previous,next));
    },
  },
  {
    id: "desk", name: "Reviewer’s Workbench", detail: "Pick a case from the file tree and replay it without leaving your place.",
    render(cases) {
      const frame = el("iframe");
      frame.title = "Selected Graph Merge replay";
      const out = outcome();
      out.append(el("p","Choose a case to load its live controls."));
      const pick = item => { frame.src = item.href; out.replaceChildren(link("Open full screen",item.href),frame); };
      return block("reviewer-desk", el("nav", cases.map(item => button(item.name,() => pick(item)))), out);
    },
  },
];

async function library() {
  const response = await fetch("/cases");
  if (!response.ok) throw new Error("Case library unavailable.");
  const document = new DOMParser().parseFromString(await response.text(), "text/html");
  return [...document.querySelectorAll(".case-group .case-index a")].map(item => ({
    href: item.getAttribute("href"), name: item.querySelector("strong").textContent,
    description: item.querySelector("span").textContent, policy: item.querySelector(".case-policy").textContent,
    kind: item.closest(".case-group").querySelector("h2").textContent,
  }));
}

function index() {
  const entries = studios.map(item => el("article", [link(item.name,"?view="+item.id), el("p",item.detail),
    ...(item.feature ? [el("small",item.feature)] : [])]));
  app.replaceChildren(el("h1","15 ways to replay a real failure"), el("p","Open a study to try its controls. Every study links back to the original case evidence."),
    block("design-index",...entries));
}

function demoMedia() {
  const player = el("video");
  player.controls = true;
  player.preload = "none";
  player.playsInline = true;
  player.setAttribute("aria-label", "Graph Merge walkthrough with narration and on-screen captions");
  const watch = fold("Watch the narrated walkthrough · 1:20", player,
    fold("Read the walkthrough summary",
      el("p", "Two Redpanda pull requests passed their original checks. Git combined them cleanly, but the Taskfile selected Buf 1.71.0 while three CI jobs still pinned 1.65.0. The upstream patch brings those versions back in sync."),
      el("p", "In BirdNET-Go, grep finds one call to an internal task. Relate traces seven paths through five workflows to that call. The upstream repair clears the check on all five.")));
  watch.addEventListener("toggle", () => {
    if (watch.open && !player.hasAttribute("src")) player.src = "/media/walkthrough.mp4";
    if (!watch.open) player.pause();
  });
  const evidence = link("Download judge evidence", "/media/judge-evidence.zip");
  evidence.download = "Graph Merge judge evidence.zip";
  const media = block("demo-media", watch, evidence);
  media.id = "watch-demo";
  return media;
}

function walkthrough(source, birdSource) {
  const failure = outcome();
  const repair = outcome();
  const grep = outcome();
  const traces = outcome();
  const birdRepair = outcome();
  const birdSection = el("section", "", "walk-scene");
  birdSection.hidden = true;
  const compare = block("microscope");
  const traceButton = live("Trace with Relate", () => api("birdnet/original"), traces, data => {
    const affected = data.workflows.filter(item => item.violations.length);
    const total = affected.reduce((sum, item) => sum + item.violations.length, 0);
    fixBird.hidden = false;
    return [el("h3", total + " paths across " + affected.length + " workflows"),
      ...affected.map(item => fold(item.title + " · " + item.violations.length,
        ...item.violations.map(({trace}) => fold(trace[0].name, list(trace.map(hop => link(hop.name,
          birdSource.upstream + "/blob/" + data.revision + "/" + hop.file + (hop.line ? "#L" + hop.line : "")))))))),
    ];
  }, true);
  traceButton.disabled = true;
  const fixBird = live("Check upstream fix", () => api("birdnet/fixed"), birdRepair, data => [
    el("h3", data.status === "covered" ? "All " + data.workflows.length + " workflows clear the check" : "Some workflow paths remain unresolved"),
    link("View maintainer’s patch", birdSource.upstream + "/commit/" + data.revision), link("Browse all 11 cases", "/cases", "primary"),
  ], true);
  fixBird.hidden = true;
  compare.append(block("specimen", el("h3", "Literal search"),
    live("Run grep", () => api("birdnet/grep"), grep, data => {
      traceButton.disabled = false;
      return [el("strong", data.matches.length + (data.matches.length === 1 ? " matching line" : " matching lines")),
        el("pre", data.matches.join("\n") || "No literal matches"), fold("Exact command", el("pre", data.search))];
    }, true), grep), block("specimen", el("h3", "Connected paths"), traceButton, traces));
  const birdTitle = el("h2", "One line. Which jobs call it?");
  birdTitle.tabIndex = -1;
  birdSection.append(el("p", "BirdNET-Go · Before the upstream repair", "scene-label"), birdTitle,
    el("p", "Run grep on the original revision, then follow its callers through the shared action."),
    compare, block("walk-repair", fixBird, birdRepair));

  const fix = live("Apply upstream fix", () => api("redpanda/repair"), repair, data => {
    const checked = data.repair.check;
    if (checked.status !== "covered") throw new Error("The upstream patch did not clear the Buf check.");
    const next = button("Continue to BirdNET-Go", () => {
      birdSection.hidden = false;
      birdTitle.focus();
    });
    return [el("h3", "Buf versions match"), el("p", "All " + checked.pins.length + " CI pins now match Buf " + checked.taskfile.version + "."),
      link("View Redpanda’s upstream patch", source.upstream + "/pull/" + source.fix.pr), next];
  }, true);
  fix.hidden = true;
  const merge = live("Merge original PRs", () => api("redpanda/merge"), failure, data => {
    const checked = data.checks.merged;
    if (checked.status !== "violation" || !data.mergeOnly) throw new Error("The expected merge-only mismatch could not be reproduced.");
    fix.hidden = false;
    return [el("h3", "Buf version mismatch"),
      block("version-readout", block("value", el("span", "Taskfile installer"), el("code", checked.taskfile.version)),
        el("span", "≠"), block("value", el("span", "GitHub Actions"), el("code", checked.pins[0].version))),
      list(checked.violations.map(({githubActions: job}) => link(job.job + " · line " + job.line,
        source.upstream + "/blob/" + source.failure.commit + "/" + job.file + "#L" + job.line)), "pin-list"),
      ...checked.impactSources.map(edge => el("p", edge.from + " → " + edge.to, "job-edge")),
      link("Open the recorded failed CI run", source.upstream + "/actions/runs/" + source.failure.run)];
  }, true);
  const originals = block("cue-pair", ...source.branches.map(branch => block("cue", el("strong", "PR #" + branch.pr),
    el("h3", branch.change), link("CI passed · view run", source.upstream + "/actions/runs/" + branch.run))));
  app.replaceChildren(el("p", "Redpanda Console · Historical merge replay", "scene-label"),
    el("h1", "Two green PRs. One broken merge."),
    el("p", "Recreate the original merge, apply the fix, then see what a graph reveals beyond a text search.", "intro"),
    block("watch-jump", link("Watch the 80-second demo", "#watch-demo")),
    block("stage-set", originals, block("stage-command", merge, fix), failure, block("walk-repair", repair)), birdSection, demoMedia());
}

try {
  const studio = studios.find(item => item.id === current);
  if (location.pathname === "/") {
    const [redpanda, birdnet] = await Promise.all([request("/api/redpanda"), request("/api/birdnet")]);
    document.title = "Graph Merge · Reproduce the failure";
    walkthrough(redpanda, birdnet);
  } else if (!studio) index();
  else {
    const cases = await library();
    document.title = studio.name + " · Graph Merge";
    document.body.dataset.studio = studio.id;
    app.replaceChildren(el("h1",studio.name),el("p",studio.detail,"intro"),studio.render(cases));
  }
} catch(error) {
  app.replaceChildren(el("p",error.message),link("Open the case library","/cases"));
}
