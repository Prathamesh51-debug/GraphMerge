import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const step = process.argv[2];
const amount = process.env.DEMO_INPUT === "invalid" ? -7 : 7;
const report = "report.json";
const journal = "journal.jsonl";

function record(name, status) {
  appendFileSync(journal, JSON.stringify({ step: name, status }) + "\n");
}

switch (step) {
  case "reset":
    rmSync(report, { force: true });
    writeFileSync(journal, "");
    break;
  case "validate":
    record(step, amount < 0 ? "rejected" : "passed");
    assert.ok(amount >= 0, "Validation rejected the negative report total.");
    break;
  case "publish":
    writeFileSync(report, JSON.stringify({ amount }));
    record(step, "passed");
    break;
  case "smoke":
    assert.equal(typeof JSON.parse(readFileSync(report, "utf8")).amount, "number");
    record(step, "passed");
    break;
  case "prepare":
    record(step, "passed");
    break;
  default:
    throw new Error("Unrecognized report step");
}
