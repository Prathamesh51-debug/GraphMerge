import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setupRelate } from "./setup-relate.mjs";

const folder = new URL("../examples/birdnet/", import.meta.url);
const local = name => fileURLToPath(new URL(name, folder));
const expected = JSON.parse(await readFile(local("expected.json"), "utf8"));
const query = await readFile(local("paths.cypher"), "utf8");
const relate = process.env.RELATE_BIN || await setupRelate();
const { stdout } = await promisify(execFile)(relate, ["--database", local("birdnet.rl"), "--read-only", "--mode", "json", query],
  { cwd: local("."), encoding: "utf8", timeout: 15_000, windowsHide: true });
const { data: paths } = JSON.parse(stdout);
assert.deepEqual(paths, expected.paths);
assert.equal(paths.length, 7);
assert.equal(new Set(paths.map(({ workflow }) => workflow)).size, 5);
for (const { workflow, job, path } of paths) {
  console.log(workflow + " · " + job);
  console.log(path.map(({ name, file, line }) => "  " + name + " (" + file + ":" + (line ?? "?") + ")").join("\n"));
}
console.log("Verified 7 paths across 5 workflows.");
