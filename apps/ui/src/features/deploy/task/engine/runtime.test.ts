import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";

import { DEPLOY_TASK_ENGINE_CADENCE } from "./constants";
import type { DeployTaskEngineContext } from "./context";
import {
  getActiveDeployTaskEncodedKubeconfig,
  getActiveDeployTaskKubeconfig,
  launchDeployTaskRun,
  refreshActiveDeployTaskKubeconfigForNamespace,
  seedActiveDeployTaskKubeconfig,
  stopDeployTaskEngineRuntimeForTests,
} from "./runtime";
import { insertTaskRow } from "./testing/fixtures";
import {
  createDeployTaskTestHarness,
  type DeployTaskTestHarness,
} from "./testing/harness";
import { transitionDeployTask } from "./transitions";

let harness: DeployTaskTestHarness;

function testCtx(): DeployTaskEngineContext {
  return {
    cadence: DEPLOY_TASK_ENGINE_CADENCE,
    db: harness.db as unknown as DeployTaskEngineContext["db"],
    devbox: {
      deleteDevbox: async () => "missing",
      pauseDevbox: async () => "missing",
    },
    notify: harness.notify,
    processId: "runtime-test-proc",
  };
}

before(async () => {
  harness = await createDeployTaskTestHarness();
});

after(async () => {
  await harness.close();
});

afterEach(() => {
  stopDeployTaskEngineRuntimeForTests();
});

test("refreshActiveDeployTaskKubeconfigForNamespace updates only matching active namespaces", async () => {
  const ctx = testCtx();
  const rowA = await insertTaskRow(harness.db, {
    namespace: "ns-alpha",
    status: "queued",
  });
  const rowB = await insertTaskRow(harness.db, {
    namespace: "ns-beta",
    status: "queued",
  });
  const claimA = await transitionDeployTask(ctx, {
    from: ["queued"],
    lease: "claim",
    taskId: rowA.id,
    to: "running",
  });
  const claimB = await transitionDeployTask(ctx, {
    from: ["queued"],
    lease: "claim",
    taskId: rowB.id,
    to: "running",
  });
  assert.ok(claimA && claimB);

  let releaseRuns!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseRuns = resolve;
  });

  const runA = launchDeployTaskRun(ctx, {
    claim: claimA,
    run: async (handle) => {
      await gate;
      await handle.complete({
        event: { kind: "deployment_task.completed", message: "done" },
      });
    },
  });
  const runB = launchDeployTaskRun(ctx, {
    claim: claimB,
    run: async (handle) => {
      await gate;
      await handle.complete({
        event: { kind: "deployment_task.completed", message: "done" },
      });
    },
  });

  seedActiveDeployTaskKubeconfig(rowA.id, {
    encodedKubeconfig: "encoded-a-1",
    kubeconfig: "kubeconfig-a-1",
  });
  seedActiveDeployTaskKubeconfig(rowB.id, {
    encodedKubeconfig: "encoded-b-1",
    kubeconfig: "kubeconfig-b-1",
  });

  assert.equal(
    getActiveDeployTaskKubeconfig(rowA.id, "fallback"),
    "kubeconfig-a-1"
  );
  assert.equal(
    getActiveDeployTaskEncodedKubeconfig(rowA.id, "fallback"),
    "encoded-a-1"
  );

  const updatedCount = refreshActiveDeployTaskKubeconfigForNamespace({
    encodedKubeconfig: "encoded-a-2",
    kubeconfig: "kubeconfig-a-2",
    namespace: "ns-alpha",
  });
  assert.equal(updatedCount, 1);

  assert.equal(
    getActiveDeployTaskKubeconfig(rowA.id, "fallback"),
    "kubeconfig-a-2"
  );
  assert.equal(
    getActiveDeployTaskEncodedKubeconfig(rowA.id, "fallback"),
    "encoded-a-2"
  );
  assert.equal(
    getActiveDeployTaskKubeconfig(rowB.id, "fallback"),
    "kubeconfig-b-1"
  );
  assert.equal(
    getActiveDeployTaskEncodedKubeconfig(rowB.id, "fallback"),
    "encoded-b-1"
  );

  // Subsequent initial seed must not overwrite fresher credentials.
  seedActiveDeployTaskKubeconfig(rowA.id, {
    encodedKubeconfig: "stale-encoded",
    kubeconfig: "stale-kubeconfig",
  });
  assert.equal(
    getActiveDeployTaskKubeconfig(rowA.id, "fallback"),
    "kubeconfig-a-2"
  );

  releaseRuns();
  await Promise.all([runA.done, runB.done]);
  assert.equal(getActiveDeployTaskKubeconfig(rowA.id, "fallback"), "fallback");
});
