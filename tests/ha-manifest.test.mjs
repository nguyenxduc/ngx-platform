import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Which shop workloads may run more than one replica. web is stateless; api keeps Socket.IO rooms and rate-limit
// counters in memory and the worker's scheduler has no lock, so scaling either breaks the app silently.
const dir = fileURLToPath(new URL("../apps/shop/", import.meta.url));
const docs = (f) => readFileSync(dir + f, "utf8").split(/^---$/m);
const replicas = (f) => Number(docs(f).find((d) => /^kind: Deployment$/m.test(d)).match(/^ {2}replicas: (\d+)$/m)[1]);

test("web runs at least 2 replicas behind a PodDisruptionBudget", () => {
  assert.ok(replicas("web.yaml") >= 2);
  const pdb = docs("web.yaml").find((d) => /^kind: PodDisruptionBudget$/m.test(d));
  assert.ok(pdb, "web.yaml has no PodDisruptionBudget");
  assert.match(pdb, /minAvailable: 1\n/);
  assert.match(pdb, /matchLabels:\n\s+app: web\n/);
});

test("api and worker stay at 1 replica until the app shares state across pods", () => {
  assert.equal(replicas("api.yaml"), 1, "api: add a Socket.IO adapter and a shared rate-limit store first");
  assert.equal(replicas("worker.yaml"), 1, "worker: add a scheduler lock first");
});
