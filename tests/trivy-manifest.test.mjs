import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Static checks of trivy-operator (clusters/local/trivy-operator.yaml) and what agent-ro may read of its reports.
const read = (f) => readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), "utf8");
const app = read("clusters/local/trivy-operator.yaml");
const rbac = read("apps/platform-rbac/rbac.yaml")
  .split("\n")
  .filter((l) => !l.trimStart().startsWith("#"))
  .join("\n");

test("trivy-operator: own AppProject, pinned chart and images, Pod Security restricted", () => {
  assert.match(app, /kind: AppProject[\s\S]*name: trivy-operator/);
  assert.match(app, /project: trivy-operator/);
  assert.match(app, /targetRevision: \d+\.\d+\.\d+\n/);
  assert.equal([...app.matchAll(/tag: [\w.-]+@sha256:[a-f0-9]{64}\n/g)].length, 2, "operator and trivy images digest-pinned");
  assert.match(app, /pod-security\.kubernetes\.io\/enforce: restricted/);
});

test("trivy-operator: no cluster-wide Secret access, no exposed-secret reports", () => {
  assert.match(app, /accessGlobalSecretsAndServiceAccount: false/);
  assert.match(app, /exposedSecretScannerEnabled: false/);
  assert.match(app, /infraAssessmentScannerEnabled: false/);
  assert.match(app, /compliance:\n\s+specs: \[\]/);
});

test("scan pods get a restricted pod security context under the key the chart reads", () => {
  // Chart 0.39.0 reads .Values.trivyOperator.scanJobPodTemplatePodSecurityContext (templates/configmaps/operator.yaml).
  assert.match(app, /\n {8}trivyOperator:\n(?: {10}#.*\n)* {10}scanJobPodTemplatePodSecurityContext:\n {12}runAsNonRoot: true\n/);
  assert.match(app, /scanJobPodTemplatePodSecurityContext:[\s\S]*?seccompProfile:\n\s+type: RuntimeDefault/);
});

test("the operator's cluster-wide Job create is fenced by Kyverno, the Trivy server by a NetworkPolicy", () => {
  const pol = read("policies/restrict-trivy-jobs.yaml");
  assert.match(pol, /system:serviceaccount:trivy-system:trivy-operator/);
  assert.match(pol, /request\.namespace == 'trivy-system'/);
  assert.match(read("policies/kustomization.yaml"), /- restrict-trivy-jobs\.yaml/);
  const np = read("apps/trivy-system/networkpolicy.yaml");
  assert.match(np, /app\.kubernetes\.io\/name: trivy-server/);
  assert.match(np, /from:\n\s+- podSelector: \{\}\n\s+ports:\n\s+- port: 4954/);
  assert.match(app, /path: apps\/trivy-system/);
});

test("agent-ro reads trivy CVE and config reports only", () => {
  assert.match(rbac, /apiGroups: \[aquasecurity\.github\.io\]/);
  assert.match(rbac, /vulnerabilityreports/);
  assert.doesNotMatch(rbac, /exposedsecretreports|sbomreports|rbacassessmentreports/);
});
