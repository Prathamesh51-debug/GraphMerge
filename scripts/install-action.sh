if [[ "$RUNNER_OS" != Linux || "$RUNNER_ARCH" != X64 ]]; then
  echo "::error::Graph Merge requires a Linux x64 runner."
  exit 2
fi

npm ci --ignore-scripts --prefix "$GRAPH_MERGE_ACTION_PATH"
bin="$(mktemp -d "$RUNNER_TEMP/graph-merge-bin.XXXXXX")"
curl --fail --silent --show-error --location --retry 3 --max-time 120 \
  https://github.com/relatedb/relate/releases/download/v1.5.0/relate-linux-amd64 \
  --output "$bin/relate"
echo "fc4eec69a6bd1d6ece7a08fb058171d932aeee0ab4c53b6b8be194263a59dd1c  $bin/relate" | sha256sum --check
chmod +x "$bin/relate"
echo "RELATE_BIN=$bin/relate" >> "$GITHUB_ENV"
