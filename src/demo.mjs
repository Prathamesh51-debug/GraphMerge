import { inspectRevision } from "./graph.mjs";
import { createWorkflow, runWorkflow } from "./workflow.mjs";

export async function createDemo(tools) {
  const workflow = await createWorkflow();
  try {
    const refs = await Promise.all(["base", "change-a", "change-b"].map((revision) => workflow.inspect(revision)));
    const branches = [];
    for (const revision of ["change-a", "change-b"]) {
      const run = await runWorkflow(workflow, tools.task, revision, "retry");
      const review = await inspectRevision(workflow, tools.relate, revision, refs);
      branches.push({ revision, run, ...review });
    }
    let phase = "branches";
    let merged;
    let invalid;
    let repaired;
    let inFlight = false;

    const visible = (review) => review && {
      revision: review.revision, paths: review.paths, violations: review.violations,
      run: review.run, normal: review.normal, rejected: review.rejected,
    };
    const state = () => ({
      phase, branches: branches.map(visible), merged: visible(merged),
      invalid, repaired: visible(repaired),
    });

    async function perform(action) {
      if (inFlight) throw new Error("A workflow run is in progress. Try again when it finishes.");
      inFlight = true;
      try {
        if (action === "merge" && phase === "branches") {
          await workflow.merge();
          const normal = await runWorkflow(workflow, tools.task, "merged", "normal");
          const run = await runWorkflow(workflow, tools.task, "merged", "retry");
          merged = { revision: "merged", normal, run, ...await inspectRevision(workflow, tools.relate, "merged", refs) };
          phase = "merged";
        } else if (action === "invalid" && phase === "merged") {
          invalid = await runWorkflow(workflow, tools.task, "merged", "invalid");
          phase = "observed";
        } else if (action === "repair" && phase === "observed") {
          await workflow.repair();
          const run = await runWorkflow(workflow, tools.task, "repaired", "retry");
          const rejected = await runWorkflow(workflow, tools.task, "repaired", "invalid");
          repaired = { revision: "repaired", run, rejected, ...await inspectRevision(workflow, tools.relate, "repaired", refs) };
          phase = "repaired";
        }
        return state();
      } finally {
        inFlight = false;
      }
    }

    return {
      state, perform, dispose: workflow.dispose,
      store(which) {
        return (which === "merged" ? merged : repaired)?.store;
      },
      get busy() { return inFlight; },
    };
  } catch (error) {
    await workflow.dispose();
    throw error;
  }
}
