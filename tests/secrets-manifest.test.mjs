import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The secrets platform's hardening lives in Helm values, which no schema checks. Pinned here so a values edit
// that re-enables dev mode, the injector, PushSecret or cluster-wide stores fails in the PR.
const read = (f) => readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), "utf8");
const bao = read("clusters/local/openbao.yaml");
const eso = read("clusters/local/external-secrets.yaml");

test("OpenBao runs standalone, without dev mode, injector or UI", () => {
  assert.doesNotMatch(bao, /\bdev:\s*\n\s+enabled: true/);
  assert.match(bao, /injector:\n\s+enabled: false\n/);
  assert.match(bao, /ui:\n\s+enabled: false\n/);
  assert.match(bao, /standalone:\n\s+enabled: true\n/);
  assert.match(bao, /\bui = false\b/);
});

test("OpenBao is reachable only from external-secrets and its own namespace", () => {
  const np = bao.match(/networkPolicy:\n\s+enabled: true\n([\s\S]*?)\n {2}destination:/)?.[1];
  assert.ok(np, "networkPolicy must be enabled");
  const namespaces = [...np.matchAll(/kubernetes\.io\/metadata\.name: (\S+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(namespaces, ["external-secrets", "openbao"]);
});

test("OpenBao container: read-only root filesystem, no capabilities", () => {
  assert.match(bao, /readOnlyRootFilesystem: true/);
  assert.match(bao, /drop: \["ALL"\]/);
});

test("ESO processes only namespaced stores and never writes back to OpenBao", () => {
  for (const key of ["processClusterStore", "processClusterExternalSecret", "processClusterPushSecret", "processPushSecret", "processClusterGenerator"]) {
    assert.match(eso, new RegExp(`${key}: false\\n`), `${key} must be false`);
  }
});

test("both apps use their own AppProject and restricted Pod Security", () => {
  for (const [name, doc] of [["openbao", bao], ["external-secrets", eso]]) {
    assert.match(doc, new RegExp(`project: ${name}\\n`));
    assert.doesNotMatch(doc, /project: default/);
    assert.match(doc, /pod-security\.kubernetes\.io\/enforce: restricted/);
  }
});
