import { cases, checks, groups } from "./case-evidence.mjs";

const page = document.querySelector("#page");
const groupLabel = (id) => groups.find(group => group.key === id).label;
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g,"-");
const casePath = (item) => "/evidence#" + slug(item.name);

function element(tag, content, css) {
  const node = document.createElement(tag);
  if (css) node.className = css;
  if (Array.isArray(content)) node.append(...content);
  else if (content !== undefined) node.textContent = content;
  return node;
}

const div = (css, ...content) => element("div", content, css);
const p = (text) => element("p", text);
const title = (text) => element("h2", text);
const h3 = (text) => element("h3", text);
const mono = (text) => element("code", text);

function link(label, url, css) {
  const item = element("a", label, css);
  item.href = url;
  return item;
}

function button(label, handler) {
  const control = element("button", label);
  control.type = "button";
  control.addEventListener("click", () => handler(control));
  return control;
}

const list = (items, kind = "ul", css) => element(kind, items.map(child => element("li", [child])), css);
const rowLinks = (item) => div("row-links", link("Play replay", "/?case=" + slug(item.name)), link("Original evidence", item.source), link("Upstream repair", item.upstream));
const repoLink = () => link("Set up Graph Merge", "/guide", "action-link");
const recordLink = (item) => link(item.name, casePath(item));
const caseList = (items = cases) => list(items.map(recordLink), "ul", "case-links");

function detail(item, css = "case-detail") {
  return element("article", [element("p", groupLabel(item.origin), "meta"), title(item.name),
    p(item.result), mono(item.file), h3("What we verified"), p(item.verified), h3("What changed in the repair"), p(item.repair), rowLinks(item)], css);
}
function details(label, ...children) {
  return element("details", [element("summary", label), ...children]);
}
function resultsHeading(section, description) {
  return element("header", [element("h1", section), p(description)], "page-head");
}
function table(headers, rows) {
  const head = element("thead", [element("tr", headers.map(value => {
    const header = element("th", typeof value === "string" ? value : [value]);
    header.scope = "col";
    return header;
  }))]);
  const body = element("tbody", rows.map(([name, ...columns]) => {
    const header = element("th", [name]);
    header.scope = "row";
    return element("tr", [header, ...columns.map(value => element("td", typeof value === "string" ? value : [value]))]);
  }));
  return div("table-scroll", element("table", [head, body]));
}
function switcher(items, target, label = item => item.name, render = item => detail(item)) {
  const controls = items.map((item, index) => {
    const control = button(label(item), () => select(index));
    control.setAttribute("aria-pressed", "false");
    return control;
  });
  function select(index) {
    controls.forEach((control, position) => control.setAttribute("aria-pressed", String(index === position)));
    target.replaceChildren(render(items[index]));
  }
  select(0);
  return controls;
}

function evidencePage() {
  const contents = groups.map(group => {
    const records = cases.filter(item => item.origin === group.key).map(item => {
      const record = detail(item);
      record.id = slug(item.name);
      return record;
    });
    return element("section", [title(group.label), p(group.detail), ...records], "evidence-group");
  });
  const validation = element("section", [
    title("Controls, additional checks, and benchmark limits"),
    list([
      div("", element("strong", "FerretDB and GoReleaser"), p("Two healthy upstream pairs passed their configured Taskfile checks on both heads and the combined trees. The checked order was compile before the YugabyteDB test in FerretDB, and go mod tidy before go build in GoReleaser."),
        link("FerretDB landed commit","https://github.com/FerretDB/FerretDB/commit/997c02f379eda306d4951f1a68dc264d0441b0d3"), " · ", link("GoReleaser landed commit","https://github.com/goreleaser/goreleaser/commit/928d14bce2e06d728c79534a9ba91f4958359bd8")),
      div("", element("strong", "Local regression fixtures"), p("The test suite covers modeled publication without validation, Go archive selection for Linux ARM64, internal task traversal, multiple merge bases, and missing jobs and cycles. Fixtures exercise the code and are kept apart from incident evidence.")),
      div("", element("strong", "BirdNET-Go installer probe"), p("When Go installation was required on Linux ARM64, the modeled setup-dev task selected go1.25.3.linux-amd64.tar.gz. The same selection was already present on one original branch, so this was not a new merge failure.")),
      div("", element("strong", "Shpiel and Dismech"), p("Shpiel’s incompatible pnpm and lockfile were already together on one PR head. Dismech’s duplicate YAML key was documented upstream and was outside the checked rules."),
        link("Shpiel repair","https://github.com/loewenthal-corp/shpiel/pull/26"), " · ", link("Dismech incident","https://github.com/monarch-initiative/dismech/issues/8623")),
      div("", element("strong", "Held-out candidates"), p("With the corrected checker, 40 of 42 candidates cleared their selected checks. Two inherited Buf pins were unresolved. Zero new regressions were confirmed in that sample, so it does not establish recall.")),
      div("", element("strong", "Independent failure screen"), p("At least 158 of 375 labeled failed jobs in an open-source Java sample were clearly outside the policies screened. The remaining labels did not establish coverage."),
        link("Public labeled dataset","https://github.com/zhengly1/workflow_failure")),
    ]),
  ], "validation-notes");
  page.replaceChildren(resultsHeading("What Graph Merge verified", "Eleven recorded upstream defects, their failure points, and the outcome of rerunning the check on the upstream repair."),
    div("evidence-top", caseList(), repoLink()), ...contents, validation);
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

const designs = [
  {
    id: "review-desk", name: "Review Desk", detail: "A repository tree opens a persistent evidence inspector.",
    render() {
      const pane = div("desk-pane");
      const controls = switcher(cases, pane);
      return div("review-desk", element("aside", [element("strong","Repositories"), ...controls]), pane);
    },
  },
  {
    id: "merge-atlas", name: "Merge Atlas", detail: "Start with how the defect entered, then navigate to the exact repository.",
    render() {
      const pane = div("atlas-record");
      const buttons = switcher(groups, pane, group => group.label, group =>
        element("section", [title(group.label), p(group.detail), caseList(cases.filter(item => item.origin === group.key))]));
      return div("atlas", div("atlas-spokes", ...buttons), div("atlas-hub", element("strong","How did it break?")), pane);
    },
  },
  {
    id: "release-board", name: "Release Board", detail: "A CI-style status board groups the proof at the point of introduction.",
    render() {
      return div("board", ...groups.map(group => element("section", [
        title(group.label), list(cases.filter(item => item.origin === group.key).map(item =>
          div("board-ticket", recordLink(item), mono(item.check), p(item.result), link("Replay",item.replay)))),
      ])));
    },
  },
  {
    id: "evidence-ledger", name: "Evidence Ledger", detail: "Filter a compact audit table by where the failure first appeared.",
    render() {
      const select = element("select", ["All incidents", ...groups.map(g => g.label)].map(label=>element("option",label)));
      select.setAttribute("aria-label","Filter by origin");
      const area = div("ledger-table");
      const show = () => area.replaceChildren(table(["Repository","Check","Source","Replay"],
        cases.filter(item => !select.selectedIndex || item.origin === groups[select.selectedIndex-1].key)
          .map(item => [recordLink(item),item.check,mono(item.file),link("Replay",item.replay)])));
      select.addEventListener("change", show);
      show();
      return div("ledger", element("label",["Filter by origin ",select]), area);
    },
  },
  {
    id: "incident-brief", name: "Incident Brief", detail: "Read a front-page account of a failed merge alongside a complete case index.",
    render() {
      const lead = cases[1];
      return div("brief", element("article", [element("blockquote", "The summary waited for a job that no longer existed."),
        title("Sergeant after the merge"), p(lead.verified), p(lead.repair), rowLinks(lead)]),
        element("aside", [title("Incident index"), caseList()]));
    },
  },
  {
    id: "command-finder", name: "Command Finder", detail: "Find an exact job, file, or symptom from a search-first home.",
    render() {
      const input = element("input");
      input.type = "search";
      input.placeholder = "Try smoke-e2e or Buf";
      input.setAttribute("aria-label","Search cases");
      const area = div("search-results");
      area.setAttribute("aria-live","polite");
      const show = () => {
        const matched = cases.filter(item => Object.values(item).join(" ").toLowerCase().includes(input.value.trim().toLowerCase()));
        area.replaceChildren(p(matched.length === 1 ? "1 incident" : matched.length+" incidents"), list(matched.map(item => div("search-row", recordLink(item), p(item.result)))));
      };
      input.addEventListener("input",show);
      show();
      return div("search-workspace",input,area);
    },
  },
  {
    id: "patch-reader", name: "Patch Reader", detail: "Put the broken reference and the maintainer’s correction on facing panes.",
    render() {
      const pane = div("patch-pane");
      const select = element("select",cases.map(item=>element("option",item.name)));
      select.setAttribute("aria-label","Select repository");
      function show() {
        const item=cases[select.selectedIndex];
        pane.replaceChildren(div("patch-before", title("Broken candidate"), mono(item.file), p(item.result), link("Open source",item.source)),
          div("patch-after", title("Upstream repair"), p(item.repair), link("Open patch",item.upstream), link("Replay",item.replay)));
      }
      select.addEventListener("change",show);
      show();
      return div("patch-reader",element("label",["Repository ",select]),pane);
    },
  },
  {
    id: "source-tree", name: "Source Tree", detail: "Browse all incidents by the kind of file where the evidence appears.",
    render() {
      const categories = [
        ["Actions workflows", item => item.file.startsWith(".github/workflows/")],
        ["Composite actions and Taskfiles", item => item.file.startsWith(".github/actions/")],
        ["Application and test source", item => !item.file.startsWith(".github/")],
      ];
      return div("source-tree",...categories.map(([label,match])=>details(label, list(cases.filter(match).map(item =>
        div("source-record", mono(item.file), recordLink(item), link("Open original",item.source)))))));
    },
  },
  {
    id: "case-notebook", name: "Case Notebook", detail: "Flip between labeled incident notes, with the exact evidence opened on the page.",
    render() {
      const pane = div("notebook-page");
      return div("notebook",div("notebook-tabs",...switcher(cases,pane)),pane);
    },
  },
  {
    id: "vertical-reel", name: "Incident Reel", detail: "Move through the evidence one full case at a time.",
    render() {
      let at=0;
      const pane = div("reel-frame");
      const prev = button("Previous case",()=>{at--;show();});
      const next = button("Next case",()=>{at++;show();});
      const counter = element("output");
      function show(){
        counter.textContent = (at+1)+" of "+cases.length;
        pane.replaceChildren(detail(cases[at]));
        prev.disabled=at===0;
        next.disabled=at===cases.length-1;
      }
      show();
      return div("reel",pane,div("reel-controls",prev,counter,next),details("Jump to any case",caseList()));
    },
  },
  {
    id: "check-manual", name: "Check Manual", detail: "Start from what you want to check and find the matching examples.",
    render() {
      return div("manual", ...checks.map(([name,description],index)=>{
        const examples=cases.filter(item=>item.check===name);
        return details((index+1)+". "+name,p(description),
          examples.length ? caseList(examples) : p("This policy is covered by local regression tests."),
          repoLink());
      }));
    },
  },
  {
    id: "comparison-bench", name: "Comparison Bench", detail: "Compare any two real incidents, with source and repair side by side.",
    render() {
      return div("bench",...[0,1].map(index=>{
        const select=element("select",cases.map(item=>element("option",item.name)));
        select.setAttribute("aria-label",index===0?"First case":"Second case");
        select.selectedIndex=index;
        const pane=div("bench-pick");
        const show=()=>pane.replaceChildren(detail(cases[select.selectedIndex]));
        select.addEventListener("change",show);
        show();
        return div("bench-column",select,pane);
      }));
    },
  },
  {
    id: "incident-register", name: "Incident Register", detail: "An expandable register lists every finding with its starting revision and repair.",
    render() {
      return div("register", ...cases.map((item,i)=>details((i+1)+". "+item.name+" · "+item.check, detail(item))));
    },
  },
  {
    id: "adoption-home", name: "Integration Home", detail: "Start with your own repo, then inspect concrete examples that justify the check.",
    render() {
      return div("adoption",element("article",[title("Try a check on your code"), list([
        div("",h3("Review local branches"), p("Compare two committed heads in a temporary Git repository."),link("Open local review","/report#local-review")),
        div("",h3("Choose a CI policy"), p("Use the committed candidate and the workflow you want to validate."),repoLink()),
        div("",h3("Inspect the evidence"),p("Read the result and source links before deciding whether to require the check."),link("Open the test results","/evidence")),
      ],"ol")]),element("aside",[title("Verified incidents"),caseList()]));
    },
  },
  {
    id: "replay-library", name: "Replay Library", detail: "Load any of the eleven real replays in place, with its evidence beside it.",
    render() {
      const frame=element("iframe");
      frame.title="Selected historical replay";
      const pane=div("library-pane",p("Choose a case to open its replay."));
      const pick=(item)=>{frame.src=item.replay;pane.replaceChildren(link("Open full screen",item.replay),link("Read the finding",casePath(item)),frame);};
      return div("replay-library",element("aside",[element("strong","Choose a replay"),...cases.map(item=>button(item.name,()=>pick(item)))]),pane);
    },
  },
];

function frontends() {
  const id=new URL(location.href).searchParams.get("view");
  const design=designs.find(item=>item.id===id);
  if (!design) {
    page.replaceChildren(resultsHeading("Choose the Graph Merge front end","Try 15 site layouts with the same verified cases, repository guide, and live replay links."),
      list(designs.map(item=>element("article",[link(item.name,"?view="+item.id),p(item.detail)])),"ol","design-list"));
    return;
  }
  document.body.dataset.frontend=design.id;
  document.title=design.name+" · Graph Merge front-end options";
  page.replaceChildren(resultsHeading(design.name,design.detail),design.render(),
    div("prototype-footer",link("Compare all 15 front ends","/frontends"),link("All 11 findings","/evidence"),repoLink()));
}

const visualDesigns = {
  archive: { name:"Editorial Archive", palette:"oxblood", colors:"Ivory & Oxblood", description:"A case brief leads. The replay follows the evidence, with a case index alongside." },
  workbench: { name:"Code Workbench", palette:"brass", colors:"Ink & Brass", description:"A case explorer, live replay, and source inspector share one workspace." },
  field: { name:"Field Guide", palette:"bottle", colors:"Bottle Green", description:"Three steps walk visitors through choosing a case, reading the finding, and running the replay." },
  screening: { name:"Screening Room", palette:"plum", colors:"Aubergine & Copper", description:"A large replay takes center stage. Browse the other cases by collection." },
};

function designIndex() {
  document.body.classList.add("library-home");
  document.title = "Visual designs · Graph Merge";
  const entries = Object.entries(visualDesigns).map(([id, design]) =>
    element("article", [h3(design.colors), title(design.name), p(design.description),
      link("Open " + design.name, "/?design=" + id + "&palette=" + design.palette, "action-link")], "visual-option"));
  page.replaceChildren(resultsHeading("Four visual designs", "See how the same 11 real cases work in four different layouts."), div("visual-options", ...entries));
}

function embeddedReplay(item) {
  const frame = element("iframe");
  frame.title = item.name + " interactive replay";
  const url = new URL(item.replay, location.origin);
  url.searchParams.set("embed", "1");
  const palette = new URLSearchParams(location.search).get("palette");
  if (palette) url.searchParams.set("palette", palette);
  frame.src = url.pathname + url.search;
  return frame;
}

function proofLinks(item) {
  return div("row-links", link("Test result", casePath(item)), link("Original evidence", item.source),
    link("Upstream repair", item.upstream), link("Full-screen replay", item.replay));
}

function visualReplay(id, preview = false) {
  const design = visualDesigns[id];
  document.body.classList.add("library-home");
  document.body.dataset.visualDesign = id;
  const heading = preview ? design.name : "Replay Library";
  document.title = heading + " · Graph Merge";
  document.querySelector('.site-nav nav a[href="/"]').setAttribute("aria-current", "page");

  const requested = new URLSearchParams(location.search).get("case");
  const active = cases.find((item) => slug(item.name) === requested) ?? cases[0];
  const href = (item) => {
    const url = new URL(location.href);
    url.searchParams.set("case", slug(item.name));
    return url.pathname + url.search;
  };
  const caseLink = (item, showCheck = false) => {
    const anchor = link(item.name, href(item));
    if (showCheck) anchor.append(element("small", item.check));
    if (item === active) anchor.setAttribute("aria-current", "true");
    return anchor;
  };
  const categoryIndex = (showCheck) => groups.map((group) =>
    element("section", [h3(group.label), ...cases.filter(item => item.origin === group.key).map(item => caseLink(item, showCheck))]));
  const header = element("header", [
    ...(preview ? [link("All visual designs", "/?design=gallery")] : []),
    element("h1", heading),
    p(preview ? design.description : "Explore 11 real CI failures. Read what broke, check the evidence, and replay the upstream fix."),
  ], "visual-heading");
  const frame = () => embeddedReplay(active);

  if (id === "archive") {
    const menu = element("select");
    menu.id = "archive-case";
    const label = element("label", "Choose a case");
    label.htmlFor = menu.id;
    for (const group of groups) {
      const options = element("optgroup");
      options.label = group.label;
      for (const item of cases.filter(record => record.origin === group.key)) {
        options.append(new Option(item.name, href(item), false, item === active));
      }
      menu.append(options);
    }
    menu.addEventListener("change", () => location.assign(menu.value));
    const index = element("aside", [title("Case index"), div("archive-picker", label, menu),
      div("archive-index", ...categoryIndex(false))], "visual-index");
    const story = element("article", [
      p(groupLabel(active.origin) + " · " + active.check), title(active.name),
      element("p", active.result, "story-lede"),
      div("story-evidence",
        element("section", [h3("What we verified"), p(active.verified)]),
        element("section", [h3("What the repair changed"), p(active.repair)])),
      proofLinks(active), frame(),
    ], "archive-story");
    page.replaceChildren(header, div("visual-archive", story, index));
    return;
  }

  if (id === "workbench") {
    const inspector = div("workbench-output", p(active.verified));
    const tabs = [
      button("Finding", () => selectTab(0)),
      button("Upstream fix", () => selectTab(1)),
    ];
    function selectTab(index) {
      tabs.forEach((tab, position) => tab.setAttribute("aria-pressed", String(index === position)));
      inspector.replaceChildren(p([active.verified, active.repair][index]));
    }
    selectTab(0);
    const explorer = element("aside", [title("Case explorer"), ...categoryIndex(true)], "visual-index");
    const workspace = element("section", [
      div("workbench-path", title(active.name), mono(active.file)),
      frame(),
      element("section", [div("workbench-controls", ...tabs), inspector, proofLinks(active)], "workbench-inspector"),
    ], "workbench-body");
    page.replaceChildren(header, div("visual-workbench", explorer, workspace));
    return;
  }

  if (id === "field") {
    const stage = element("section", [], "field-stage");
    const stages = [
      () => [title("Choose a real case"), div("field-cases", ...categoryIndex(true))],
      () => [title(active.name), p(active.result), mono(active.file), h3("What we verified"), p(active.verified),
        h3("Upstream fix"), p(active.repair), proofLinks(active)],
      () => [title(active.name), frame(), proofLinks(active)],
    ];
    const progress = ["Choose a case", "Read the finding", "Run the replay"].map((label, index) =>
      button(label, () => show(index)));
    function show(index) {
      progress.forEach((step, position) => step.setAttribute("aria-pressed", String(index === position)));
      stage.replaceChildren(...stages[index]());
    }
    show(requested ? 1 : 0);
    page.replaceChildren(header, div("field-steps", ...progress), stage);
    return;
  }

  const featured = element("section", [
    div("screening-caption", title(active.name), p(active.result), proofLinks(active)),
    frame(),
  ], "screening-feature");
  const collections = element("section", [title("Browse all 11 cases"), ...categoryIndex(true)], "screening-collections");
  page.replaceChildren(header, featured, collections);
}

if (location.pathname === "/evidence") evidencePage();
else if (location.pathname === "/") {
  const preview = new URLSearchParams(location.search).get("design");
  if (preview === "gallery") designIndex();
  else if (Object.hasOwn(visualDesigns, preview)) visualReplay(preview, true);
  else visualReplay("archive");
} else frontends();
