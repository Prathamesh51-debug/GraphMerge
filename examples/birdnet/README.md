# BirdNET-Go caller evidence

`birdnet.rl` is a native Relate database generated from [BirdNET-Go’s original PR head](https://github.com/tphakala/birdnet-go/commit/60018d4ea78cc5a97a2414ee2511d69a5cc31094), using Graph Merge’s workflow and Taskfile parser. Graph Merge scanned 19 workflows. The export retains the parsed graphs of the five workflows with findings. It includes job, reusable job, action, call, and task nodes with their source locations.

From the Graph Merge repository, run `npm run verify:birdnet-graph` with Node.js 24. The expected result is **seven paths across five workflows**, including the Go tests path through a reusable workflow. The verifier compares the entire query result with `expected.json` and prints each path.

With Relate 1.5.0 installed and on your PATH, you can also query this package directly:

```sh
relate --database birdnet.rl --read-only --mode json "$(cat paths.cypher)"
```

In PowerShell, pass `(Get-Content -Raw paths.cypher)` as the query argument.

The source call is in [the setup action at line 27](https://github.com/tphakala/birdnet-go/blob/60018d4ea78cc5a97a2414ee2511d69a5cc31094/.github/actions/setup-tensorflow/action.yml#L27). The [upstream patch](https://github.com/tphakala/birdnet-go/commit/1147ed54614f9ebcd43fde771f145d80c89b51fd) removes `internal: true` from the task. The issue was already present on one PR head. This graph demonstrates caller discovery.

To regenerate the graph from a local BirdNET-Go repository containing that revision, run `node scripts/export-birdnet-graph.mjs /path/to/birdnet-go examples/birdnet` from Graph Merge.
