# Graph Merge

**Catch workflow breakage in a merge candidate and point reviewers to the lines that caused it.**

Two green pull requests can produce a broken workflow when they land together. Graph Merge checks the combined Git tree for supported problems and traces affected jobs back to the configuration that caused them. The interactive Replay Library lets you review the evidence and apply the real upstream repairs.

[Download the 1:58 demo](https://raw.githubusercontent.com/Prathamesh51-debug/GraphMerge/main/web/media/walkthrough.mp4) · [Run locally](#run-locally) · [Verify the bundled graph](#verify-the-birdnet-go-graph-in-one-command) · [Add to GitHub Actions](#run-as-a-github-check)

![Replay Library with the Redpanda case selected and the other upstream cases indexed alongside](docs/screenshots/replay-library.webp)

## What the demo proves

| Case | What Graph Merge found | Upstream evidence |
| --- | --- | --- |
| Redpanda Console | Both original Buf checks passed. The combined code paired a Buf 1.71.0 installer with three Buf 1.65.0 CI pins. The replay applies the upstream fix and confirms the pins match. | [Failed run](https://github.com/redpanda-data/console/actions/runs/28034072486) · [Fix](https://github.com/redpanda-data/console/pull/2529) |
| BirdNET-Go | Grep finds one literal call. Relate follows seven paths across five workflows to the internal task. The issue already existed on the original PR. | [Original PR](https://github.com/tphakala/birdnet-go/pull/3192) · [Fix](https://github.com/tphakala/birdnet-go/commit/1147ed54614f9ebcd43fde771f145d80c89b51fd) |
| Sergeant | The affected workflow passed on both original PR heads. The merge combined a renamed job with a stale `needs` entry. Graph Merge and Actionlint both flag the break. | [Failed run](https://github.com/Skords-01/Sergeant/actions/runs/24995822718) |

| Redpanda merge replay | BirdNET-Go trace |
| --- | --- |
| ![Taskfile uses Buf 1.71.0 while three GitHub Actions jobs pin 1.65.0](docs/screenshots/redpanda-buf-mismatch.webp) | ![Grep returns one line and Relate returns seven paths across five workflows](docs/screenshots/birdnet-relate-trace.webp) |

The library includes **11 incidents**, each with a replay and source links. Test Results distinguishes merge-introduced, inherited, and single-commit failures. The rules cover Buf version pins, internal Taskfile calls, selected module syntax, GitHub Actions job dependencies, validation before publication, and Go archives on Linux ARM64. Unsupported configurations can return an inconclusive result.

## Verify the BirdNET-Go graph in one command

From this repository with Node.js 24, run:

```sh
npm run verify:birdnet-graph
```

Expect **7 paths across 5 workflows**. The command opens the included Relate database read-only and verifies every path against the expected source filenames and line numbers. It needs no upstream checkout, npm install, API key, or hosted CI. The first run downloads and checksum-verifies Relate 1.5.0. Set `RELATE_BIN` to use an existing executable offline. [Graph, query, and provenance](examples/birdnet/README.md)

## Run locally

With [Node.js 24](https://nodejs.org/) and [Git](https://git-scm.com/), run:

```sh
npm ci
npm run demo
```

Open [the local demo](http://127.0.0.1:4173). The first run downloads the [Relate 1.5.0 release binary](https://github.com/relatedb/relate/releases/tag/v1.5.0), verifies its SHA-256 digest, and keeps it in the checkout’s ignored `.relate/` directory. The launcher supports macOS and Linux x64 and ARM64, and Windows x64. To use an existing Relate installation, set `RELATE_BIN` or run `npm start` with Relate on PATH.

Install [Go Task 3.55.0](https://github.com/go-task/task/releases/tag/v3.55.0) for the report workflow and its tests. If Task and Relate are in a different directory, supply their executable paths as arguments.

```powershell
npm start -- C:\tools\task.exe C:\tools\relate.exe
```

Set `GRAPH_MERGE_PORT` if port 4173 is occupied. The server listens on the loopback interface only.

## Replay public CI failures

The [Replay Library](http://127.0.0.1:4173/) opens with Redpanda and provides an index of all eleven incidents. [Test Results](http://127.0.0.1:4173/evidence) records the CI evidence, inherited defects, and single-commit regressions. [Repository Setup](http://127.0.0.1:4173/guide) explains how to review your own branches locally and add a check to GitHub Actions. Redpanda, Sergeant, Oppia, and darwin-nix reproduce failures introduced by the combined code. Each job-dependency replay checks the original revisions, the broken revision, and the upstream repair. The first run fetches pinned public Git revisions. The replay does not run the upstream workflow. The [earlier walkthrough](http://127.0.0.1:4173/studies) includes the narrated capture and the downloadable judge evidence.

For an offline dependency replay, set `GRAPH_MERGE_DEPENDENCY_REPOS` to a JSON object mapping the case IDs in the library links to absolute paths of local Git repositories that already have the required revisions.

## Replay the Redpanda Console regression

The [standalone Redpanda replay](http://127.0.0.1:4173/redpanda) provides **Play walkthrough** for automatically stepping through the two passing CI records, the merge, and PR #2529’s workflow patch. Use **Merge original PRs** and **Apply upstream fix** to step through manually on either the standalone page or the default demo. The demo links to recorded GitHub Actions runs and performs the two version checks locally.

The first merge fetches the original revisions from GitHub into a temporary bare repository. To replay offline, set `GRAPH_MERGE_REDPANDA_REPO` to the absolute path of a local Git repository containing the original PR heads and fix commit.

The mismatch links each pin and the Taskfile version to its original PR head. The downstream path links to the registry job’s `needs` declaration in the historical landed workflow. The replay shows its Git tree ID so you can distinguish the reconstructed merge from the historical commit.

Open **Inspect the Relate graph** after merging or after applying the fix. Download that step’s `.rl` database, then copy either displayed query into `relate --database redpanda-merged.rl --read-only --mode json "<query>"`. The merge database returns three version mismatches and one downstream path. Both queries return no findings on the repaired database.

The [merged database](examples/redpanda/merged.rl) and [repaired database](examples/redpanda/repaired.rl) are also in the checkout. To see the three stored pins without starting the server or fetching upstream revisions, run:

```sh
relate --database examples/redpanda/merged.rl --read-only --mode json 'MATCH (job:ActionsJob)-[:USES_BUF]->(action:BufAction) RETURN job.name AS job, action.version AS version ORDER BY job'
```

The bundled databases came from the same original PR merge and upstream patch used in the browser. `npm run verify:upstream` verifies their source locations, version pins and dependency results against a fresh replay.

## Replay the report workflow

Open [Report workflow](http://127.0.0.1:4173/report) for the walkthrough with synthetic report data.

1. **Merge changes** combines the two Git branches and runs the normal and retry smoke checks. The checks pass, but Relate finds a retry route to Publish that omits Validate.
2. **Try invalid input** runs the merged retry with a negative total. Inspect the published amount and the Taskfile commands from both branches that contributed to the route.
3. **Apply fix** updates the fast task and reruns both positive and negative inputs. The valid report publishes after validation. The negative input stops at validation. Select **Show rejected input** to replay that run.
4. **Download Relate store** gives you the graph behind the merged or repaired review. The interface also shows the Cypher query used to find the missing step.

## How Relate is used

Graph Merge uses **single-file Relate databases** so reviewers and judges can inspect the same graph without starting a database server. The graph connects workflows and jobs to Actions, commands, and Taskfile declarations. Cypher traces callers through shared Actions, compares conflicting version pins, and follows declared dependencies to affected downstream jobs. The bundled stores live in [examples/birdnet](examples/birdnet/) and [examples/redpanda](examples/redpanda/).

The Go Task runner executes manifests from a temporary Git repository. Graph Merge expands the fixture's ordered task calls into event nodes with source locations and branch provenance. It stores the events and their `NEXT` relationships in a persistent Relate file. A Cypher path query identifies executable publication traces in the modeled paths that contain no preceding validation event. Task's journal supplies the observed execution and publication results.

The report example uses synthetic data and illustrates a merge-only failure. The local review below also works on supported external Taskfiles.

## Review a local merge

In the live demo, select **Review local branches**, enter the absolute path to a local Git working tree, and load its branches. Choose two branches and a policy. The form supports validation order, Buf version alignment, CI calls to internal tasks, and Linux ARM64 Go installer selection. For the two CI policies, enter the Taskfile task and the Actions workflow path. Findings show whether the same mismatch or dependency path appeared on either original branch or the merge base.

Use the command below to compare a common base and two local Git branches. Substitute a repository path, the actual branch names, the entry task name, and the full literal commands that your workflow uses for validation and publication.

```sh
npm run review -- ../inventory auto cache export-only inventory "check-inventory" "export-inventory"
```

This review reads committed `Taskfile.yml` and `Taskfile.yaml` manifests in standard YAML or JSON. It supports ordered commands and task calls, including calls to internal tasks, parallel `deps`, literal task working directories, flattened local includes, and source/output cache declarations. It records explicitly passed variables, supports simple `ref: .NAME` bindings, and shows substitutions for known variables while matching policy commands against their source text. Complex expressions and dynamic shell variables stay unresolved. A potential violation that depends on template output or cached validation is inconclusive. Conditional task execution and repeated run-once invocations remain outside the model.

Use `auto` to let Git consolidate multiple common ancestors when it calculates the merged tree. Graph Merge reports each real base separately, including when the selected entry task was absent from an older base. You can name the base explicitly when the branches have exactly one merge base.

The review merges in a temporary bare repository without executing workflow commands. It compares the base, each branch and the merge, and reports Taskfile locations for the selected commands. A covered validation-order result establishes that the literal, non-cacheable validation command is an ancestor of publication in the execution graph. Sibling dependencies can run in either order. The parent task waits for all of them.

The merge exits with code 0 when publication is covered, 1 when validation is missing, and 2 when the result is inconclusive, publication is unreachable, or review cannot finish. Set `RELATE_BIN` if Relate is outside PATH.

### Go installer archive review

```sh
npm run review -- ../project auto main setup-branch setup-dev --go-archive linux-arm64
```

This policy traces the entry task to downloads from `go.dev/dl` and checks the archive selected on Linux ARM64 when installation is required. It recognizes direct archive URLs and simple `case "$(uname -m)"` mappings in a guarded Go install block. It reads shell text without running the installer. The review exits with code 1 for an architecture mismatch, 0 for a resolved ARM64 selection, and 2 when the selection is inconclusive, no recognized archive is reachable, or review cannot finish. A finding on an original branch also appears on that branch's result so it can be distinguished from a merge-only violation.

### Buf version review

```sh
npm run review -- ../project auto ci-pin proto-upgrade --buf-version proto:install-buf .github/workflows/buf.yml
```

This policy resolves the specified task through local namespaced Taskfile includes and compares its literal `vars.BUF_VERSION` with the `with.version` inputs on direct `bufbuild/buf-action` steps in the specified workflow. The report includes each pin's file, line, and job. An omitted pin is reported as unpinned, and version expressions are inconclusive. Exit code 1 means an explicit pin differs, 0 means every detected pin matches, and 2 means review could not establish a match.

## Run as a GitHub check

Add the following job to a workflow in the repository you want to review. Use the full commit SHA of the Graph Merge revision you have verified in place of `GRAPH_MERGE_COMMIT_SHA`.

```yaml
name: Graph Merge
on:
  pull_request:
  merge_group:
    types: [checks_requested]
permissions:
  contents: read
jobs:
  graph-merge:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6
        with:
          persist-credentials: false
      - uses: Prathamesh51-debug/GraphMerge@GRAPH_MERGE_COMMIT_SHA
        with:
          task: proto:install-buf
          workflow: .github/workflows/buf.yml
```

Use the default checkout associated with the event so the check reads GitHub’s candidate SHA. The Action reads committed YAML without executing the candidate’s Taskfile. It reports mismatches as file annotations and lists the conflicting source locations and downstream paths in the job summary. It fails the check when pins are missing or cannot be evaluated. Relate traces declared `needs` relationships, which can be subject to runtime conditions. The Action installs the checksum-pinned Relate 1.5.0 release on Linux x64. Configure the job as a required check in GitHub to enforce it.

### Check GitHub Actions job dependencies locally

The `workflow-needs` policy reads one committed GitHub Actions workflow and follows its declared `needs` links. It finds references to missing jobs and reports a path when a dependency chain loops back on itself. It works without a Taskfile or a Relate installation and does not run the workflow.

```sh
node src/check.mjs /path/to/repo CANDIDATE_COMMIT_SHA "" .github/workflows/build.yml workflow-needs
```

Replace `CANDIDATE_COMMIT_SHA` with the full commit SHA and use the workflow file from that commit. The command exits 0 for a valid dependency graph, 1 when it detects a missing job or a cycle, and 2 when it cannot verify the workflow. The composite Action accepts the same policy with a `workflow` input if you later want to enable it in GitHub.

### Check a CI task through local composite actions

Open the [BirdNET-Go browser replay](http://127.0.0.1:4173/birdnet), inspect the original PR, select a workflow and follow the source links. In **Go tests**, select the `golangci` path to see the extra hop through the reusable lint workflow. **Check upstream fix** repeats the same analysis on the maintainer’s fixed commit.

Set the Action’s `policy` input to `task-entry` and give it the root Taskfile task. Omit `workflow` to scan every committed Actions workflow, or set it to one workflow path. Graph Merge follows local reusable workflows and composite actions to standalone calls such as `task check-tensorflow` from the repository root. It resolves simple task names from literal, include-only job matrices. A path ending at an `internal: true` task is a violation. A definitively public root task clears this policy even when some possible calls cannot be traced. The report counts only resolved calls in its workflow coverage. Dynamic shell and external actions are outside this trace.

To replay BirdNET-Go [PR #3192](https://github.com/tphakala/birdnet-go/pull/3192) and the [follow-up fix](https://github.com/tphakala/birdnet-go/commit/1147ed54614f9ebcd43fde771f145d80c89b51fd), run from Graph Merge with Relate on PATH:

```sh
git init --bare ../birdnet-replay
git -C ../birdnet-replay fetch --depth=14 --no-tags https://github.com/tphakala/birdnet-go.git refs/pull/3192/head 1147ed54614f9ebcd43fde771f145d80c89b51fd
node src/check.mjs ../birdnet-replay 60018d4ea78cc5a97a2414ee2511d69a5cc31094 check-tensorflow "" task-entry
node src/check.mjs ../birdnet-replay 1147ed54614f9ebcd43fde771f145d80c89b51fd check-tensorflow "" task-entry
```

The whole-repository check scans 19 workflows. The PR head exits 1 with seven paths across five workflows. The fixed revision exits 0. This regression was present on the original PR head. Redpanda remains the example of a regression that appears only when two otherwise passing changes are combined.

## Verify

The **Verify merge check** workflow exercises the composite Action’s review step on three upstream cases. For Redpanda it verifies the original PRs, reconstructed merge, landed commit and upstream fix. One original PR passed upstream CI without a Buf pin, so Graph Merge returns 2 for that head. The combined tree returns 1 and reports three mismatches, and the fix returns 0. For BirdNET-Go it verifies the seven path annotations and the 19-workflow count. For Oppia it checks the original PRs, the exact landed candidate, the duplicate-declaration annotation and the upstream fix. All three replays verify the job summary and exit codes.

Run the same verification locally with Node.js, Git, Relate and Bash:

```sh
npm run --silent verify:action
```

Set `GRAPH_MERGE_BASH` if Bash is outside PATH or PATH points to WSL instead of Git Bash on Windows. To use existing Git repositories or a local Relate binary, set `GRAPH_MERGE_REDPANDA_REPO`, `GRAPH_MERGE_BIRDNET_REPO`, `GRAPH_MERGE_OPPIA_REPO`, or `RELATE_BIN` as appropriate.

### Replay the formatter itself

With Git, `tar` and `diff` on PATH, pass the original [Buf 1.65.0](https://github.com/bufbuild/buf/releases/tag/v1.65.0) and [Buf 1.71.0](https://github.com/bufbuild/buf/releases/tag/v1.71.0) executables to:

```sh
npm run --silent verify:formatter -- /path/to/buf-1.65.0 /path/to/buf-1.71.0
```

In Git Bash on Windows, Git supplies `diff`. The verifier archives only the 61 committed proto files into temporary directories, runs both formatters, and prints the files that differ after normalizing line endings. Each original PR is clean with its corresponding formatter. The combined tree and historical landed commit each have 37 changes with the old CI pin. The combined tree has zero with Buf 1.71.0, as does the upstream fix. The command can use `GRAPH_MERGE_REDPANDA_REPO` for offline verification.

### Replay both upstream cases

Run both historical replays with the pinned upstream commits:

```sh
npm run --silent verify:upstream
```

The command checks the original Redpanda branches, the candidate merge, the landed revision and the upstream patch. For BirdNET-Go it checks five workflows before the regression, on the PR, after landing, and after the fix. It also checks whether the literal call appears directly in each affected GitHub job, so you can see what checking only the workflow file would miss. These paths describe configuration reachability. They do not establish that all affected jobs ran or failed upstream. The JSON output includes source paths and assertions over the exact expected findings. Set `RELATE_BIN` if Relate is outside PATH. For offline use, set `GRAPH_MERGE_REDPANDA_REPO` and `GRAPH_MERGE_BIRDNET_REPO` to absolute paths containing those commits.

`npm run --silent verify:controls` replays two PR pairs under their configured Taskfile policies. FerretDB’s pair preserves integration compilation before the YugabyteDB test invocation. GoReleaser’s pair preserves `go mod tidy` before `go build` in its unchanged `ci` task. Both original heads and both combined trees pass these specific policies. The verifier prints the exact heads, merge bases and tree hashes. Set `GRAPH_MERGE_FERRETDB_REPO` and `GRAPH_MERGE_GORELEASER_REPO` to absolute paths for offline use.

### Verify Oppia’s merge-queue regression

Open the [Oppia queue replay](http://127.0.0.1:4173/oppia) and select **Replay queue merge**. Switch between **Pull request** and **Merge queue** to see which status steps run in each event. Select **Check upstream fix** to verify the repaired source.

To check a module on a live PR or merge queue candidate, use the GitHub job above with these Action inputs:

```yaml
with:
  policy: source-syntax
  source: core/tests/playwright-acceptance-tests/utilities/user/logged-out-user.ts
  workflow: .github/workflows/full_stack_tests.yml
```

Replace the source and workflow paths with your own. The syntax policy uses the exact event SHA and annotates the failure location. Omit `workflow` to run only the source check. Queue status bypasses are advisory and appear in the job summary when a workflow is supplied.

`npm run --silent verify:oppia` reproduces the exact landed tree of Oppia [PR #27505](https://github.com/oppia/oppia/pull/27505) by merging its original head into the first landed squash, [PR #27597](https://github.com/oppia/oppia/pull/27597). Both original PR heads pass the syntax check. The combined tree redeclares `blogUrl` at line 216, and [the upstream fix](https://github.com/oppia/oppia/pull/27811) clears it. This uses syntax-only validation of committed source without executing or type-checking it. The maintainers recorded the acceptance failures in [issue #27814](https://github.com/oppia/oppia/issues/27814).

Relate separately traces a declared job dependency to the workflow’s aggregate status check. Oppia’s queue executes a success step while skipping its ordinary failure propagation. The workflow was already identical on both original heads. The replay reports the line where its YAML parser lost coverage in a later job, and traces only complete jobs parsed before that line.

To run the same comparison on another committed ECMAScript module:

```sh
npm run review:syntax -- REPO LEFT_SHA RIGHT_SHA CANDIDATE_SHA SOURCE_FILE [WORKFLOW_FILE] [FIX_SHA]
```

Use full Git object IDs and a repository-relative `.mjs`, `.ts`, or `.mts` path. The candidate may be a commit or a Git tree. The check uses Node’s module parser and falls back to the pinned TypeScript compiler for syntax that needs TypeScript parsing, including enums and parameter properties. The fallback checks module syntax and local declaration collisions without loading imports or type-checking the project. It exits 1 for a syntax failure and 2 when it cannot verify the candidate. The optional workflow analysis recognizes the specific queue guard pattern above, with a dependency, an aggregate running `always()`, a status read and failure step disabled for `merge_group`, and an unconditional success within that event. For offline Oppia verification, set `GRAPH_MERGE_OPPIA_REPO` to an absolute repository path.

```sh
npm test
```

If the tools are outside PATH, set `TASK_BIN` and `RELATE_BIN` to their executable paths before running tests. The integration test creates real Git branches, runs Go Task and Relate, verifies the invalid publication, then verifies the repair. The original checkout is independent of the temporary test and demo repositories.
