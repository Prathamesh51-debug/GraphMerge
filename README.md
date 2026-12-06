# Graph Merge

Graph Merge shows how two valid Taskfile changes can merge cleanly, pass smoke checks, and publish a report without running validation. Use the local demo to replay the combined workflow and verify a repair.

## Run locally

Install [Node.js 24](https://nodejs.org/), [Git](https://git-scm.com/), [Go Task 3.55.0](https://github.com/go-task/task/releases/tag/v3.55.0), and [Relate 1.5.0](https://github.com/relatedb/relate/releases/tag/v1.5.0). The demo uses these tools from your PATH and has no npm dependencies.

```sh
npm start
```

Open [the local demo](http://127.0.0.1:4173). If Task and Relate are in a different directory, supply their executable paths as arguments.

```powershell
npm start -- C:\tools\task.exe C:\tools\relate.exe
```

Set `GRAPH_MERGE_PORT` if port 4173 is occupied. The server listens on the loopback interface only.

## Review the merge

1. **Merge changes** combines the two Git branches and runs the normal and retry smoke checks. The checks pass, but Relate finds a retry route to Publish that omits Validate.
2. **Try invalid input** runs the merged retry with a negative total. Inspect the published amount and the Taskfile commands from both branches that contributed to the route.
3. **Apply fix** updates the fast task and reruns both positive and negative inputs. The valid report publishes after validation. The negative input stops at validation. Select **Show rejected input** to replay that run.
4. **Download Relate store** gives you the graph behind the merged or repaired review. The interface also shows the Cypher query used to find the missing step.

## How Relate is used

The Go Task runner executes manifests from a temporary Git repository. Graph Merge expands the fixture's ordered task calls into event nodes with source locations and branch provenance. It stores the events and their `NEXT` relationships in a persistent Relate file. A Cypher path query identifies executable publication traces in the modeled paths that contain no preceding validation event. Task's journal supplies the observed execution and publication results.

The analyzer supports the report example's literal ordered commands and local flattened Taskfile includes. It rejects unsupported commands and manifest fields. The example uses synthetic data and is intended as a merge review demonstration. Broader Task features such as templated conditions and parallel dependencies require additional execution semantics.

## Verify

```sh
npm test
```

If the tools are outside PATH, set `TASK_BIN` and `RELATE_BIN` to their executable paths before running tests. The integration test creates real Git branches, runs Go Task and Relate, verifies the invalid publication, then verifies the repair. The original checkout is independent of the temporary test and demo repositories.
