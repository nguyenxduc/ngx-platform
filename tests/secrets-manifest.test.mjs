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

test("ESO cannot mint tokens for arbitrary ServiceAccounts", () => {
  assert.match(eso, /rbac:\n\s+serviceAccountTokenCreate: false\n/);
});

// Each namespace's SecretStore must match what Kyverno restrict-secretstores admits, and its ESO token Role must
// name openbao-reader only. Orphan/Retain: the Secret must outlive its ExternalSecret.
for (const [ns, file] of [
  ["shop", "apps/shop/openbao.yaml"],
  ["monitoring", "apps/monitoring-secrets/openbao.yaml"],
  ["objstore", "apps/objstore/openbao.yaml"],
]) {
  test(`${ns}: SecretStore pinned to OpenBao role ${ns}, ExternalSecrets keep their Secret`, () => {
    const doc = read(file);
    assert.match(doc, /server: http:\/\/openbao\.openbao\.svc:8200\n/);
    assert.match(doc, new RegExp(`role: ${ns}\\n\\s+serviceAccountRef:\\n\\s+name: openbao-reader\\n`));
    assert.match(doc, /resourceNames: \[openbao-reader\]/);
    assert.doesNotMatch(doc, /kind: ClusterSecretStore/);
    // agent-ro reads these objects: no literal values in a template or in vault headers.
    assert.doesNotMatch(doc, /^\s+(template|templateFrom|headers):/m);
    const targets = [...doc.matchAll(/target:\n([\s\S]*?)\n {2}dataFrom:/g)].map((m) => m[1]);
    assert.ok(targets.length > 0, "needs an ExternalSecret");
    for (const t of targets) {
      assert.match(t, /creationPolicy: Orphan/);
      assert.match(t, /deletionPolicy: Retain/);
    }
    for (const m of doc.matchAll(/extract:\n\s+key: (\S+)/g)) assert.ok(m[1].startsWith(`${ns}/`), `key ${m[1]} must be under ${ns}/`);
  });
}

test("Kyverno restrict-secretstores denies and is deployed", () => {
  const pol = read("policies/restrict-secretstores.yaml");
  assert.match(pol, /validationActions: \[Deny\]/);
  assert.match(pol, /'openbao-reader'/);
  assert.match(pol, /== object\.metadata\.namespace/);
  assert.match(pol, /name: deny-eso-generators[\s\S]*apiGroups: \[generators\.external-secrets\.io\][\s\S]*expression: "false"/);
  assert.match(read("policies/kustomization.yaml"), /- restrict-secretstores\.yaml/);
});

test("both apps use their own AppProject and restricted Pod Security", () => {
  for (const [name, doc] of [["openbao", bao], ["external-secrets", eso]]) {
    assert.match(doc, new RegExp(`project: ${name}\\n`));
    assert.doesNotMatch(doc, /project: default/);
    assert.match(doc, /pod-security\.kubernetes\.io\/enforce: restricted/);
  }
});
