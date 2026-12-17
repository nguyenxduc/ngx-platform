import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Static checks of the CloudNativePG database and its backup target (SeaweedFS in objstore).
const read = (f) => readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), "utf8");
const db = read("apps/shop/cnpg.yaml");
const cnpgApp = read("clusters/local/cnpg.yaml");
const objApp = read("clusters/local/objstore.yaml");
const seaweed = read("apps/objstore/seaweedfs.yaml");
const objNetpol = read("apps/objstore/networkpolicy.yaml");

test("shop-db: pinned CNPG image, no superuser Secret, WAL archiving through the Barman plugin", () => {
  assert.match(db, /imageName: ghcr\.io\/cloudnative-pg\/postgresql:[\w.-]+@sha256:[a-f0-9]{64}\n/);
  assert.match(db, /enableSuperuserAccess: false/);
  assert.match(db, /name: barman-cloud\.cloudnative-pg\.io\n\s+isWALArchiver: true/);
  assert.match(db, /kind: ScheduledBackup[\s\S]*method: plugin/);
  assert.match(read("apps/shop/kustomization.yaml"), /- cnpg\.yaml/);
});

test("backups go to the in-cluster store with keys from the backup-s3 Secret", () => {
  assert.match(db, /endpointURL: http:\/\/seaweedfs\.objstore\.svc:8333\n/);
  assert.match(db, /retentionPolicy: \d+d/);
  assert.equal([...db.matchAll(/name: backup-s3\n/g)].length, 2, "both S3 keys come from backup-s3");
});

test("shop-db and its ObjectStore hold no literal values agent-ro could read", () => {
  // agent-ro reads these objects (apps/platform-rbac); comments are dropped so explanations do not count.
  const spec = db.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
  assert.doesNotMatch(spec, /^\s+(-\s+)?value:/m, "env values come from a Secret, not inline");
  assert.doesNotMatch(spec, /postInit\w*SQL|connectionParameters|password/i);
});

test("Kyverno admits only the three CNPG images in shop, not the whole org", () => {
  const pol = read("policies/restrict-registries.yaml");
  for (const img of ["postgresql", "cloudnative-pg", "plugin-barman-cloud-sidecar"]) {
    assert.match(pol, new RegExp(`startsWith\\('ghcr\\.io/cloudnative-pg/${img}:'\\)`));
  }
  assert.doesNotMatch(pol, /startsWith\('ghcr\.io\/cloudnative-pg\/'\)/);
});

test("the operator watches shop and its own namespace only, and the images running in shop-db are digest-pinned", () => {
  // cnpg-system is needed to discover the barman-cloud plugin Service; nothing wider.
  assert.match(cnpgApp, /clusterWide: false\n\s+data:\n\s+WATCH_NAMESPACE: shop,cnpg-system\n/);
  assert.equal([...cnpgApp.matchAll(/tag: v?[\d.]+@sha256:[a-f0-9]{64}\n/g)].length, 3);
});

test("SeaweedFS: pinned image, non-root, read-only root filesystem", () => {
  assert.match(seaweed, /image: chrislusf\/seaweedfs:[\w.]+@sha256:[a-f0-9]{64}\n/);
  assert.match(seaweed, /runAsNonRoot: true/);
  assert.match(seaweed, /readOnlyRootFilesystem: true/);
  assert.match(seaweed, /drop: \[ALL\]/);
});

test("objstore accepts S3 only from the shop-db pods", () => {
  assert.match(objNetpol, /name: default-deny\nspec:\n {2}podSelector: \{\}\n {2}policyTypes: \[Ingress, Egress\]/);
  const ingress = objNetpol.match(/name: s3-ingress[\s\S]*/)[0];
  assert.match(ingress, /kubernetes\.io\/metadata\.name: shop \}\n\s+podSelector:\n\s+matchLabels: \{ cnpg\.io\/cluster: shop-db \}/);
  assert.equal([...ingress.matchAll(/- port: (\d+)/g)].map((m) => m[1]).join(), "8333");
});

test("cnpg and objstore use their own AppProjects, pinned charts and restricted Pod Security", () => {
  for (const [name, doc] of [["cnpg", cnpgApp], ["objstore", objApp]]) {
    assert.match(doc, new RegExp(`project: ${name}\\n`));
    assert.doesNotMatch(doc, /project: default/);
    assert.match(doc, /pod-security\.kubernetes\.io\/enforce: restricted/);
  }
  for (const m of cnpgApp.matchAll(/targetRevision: (\S+)/g)) assert.match(m[1], /^\d+\.\d+\.\d+$/);
});
