import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The shop NetworkPolicy fails closed: a new workload whose `app` label no policy selects is
// isolated as soon as ArgoCD syncs. Checked statically so this fails in the PR, not at deploy time.
const dir = fileURLToPath(new URL("../apps/shop/", import.meta.url));
const read = (f) => readFileSync(dir + f, "utf8");
const netpol = read("networkpolicy.yaml");
const manifests = readdirSync(dir).filter((f) => f.endsWith(".yaml") && f !== "networkpolicy.yaml");

// The app label of each pod template: only lines indented deeper than `template:` and before its `spec:`.
function templateApps(text) {
  const lines = text.split("\n");
  const apps = [];
  lines.forEach((line, i) => {
    const m = line.match(/^(\s*)template:\s*$/);
    if (!m) return;
    const base = m[1].length;
    let app = null;
    for (const l of lines.slice(i + 1)) {
      if (!l.trim()) continue;
      const indent = l.match(/^\s*/)[0].length;
      if (indent <= base || (indent === base + 2 && /^\s*spec:/.test(l))) break;
      app = l.match(/^\s*app: ([\w-]+)/)?.[1] ?? app;
      if (app) break;
    }
    apps.push(app);
  });
  return apps;
}

// Apps a policy's spec.podSelector selects by name (ignores the podSelector: {} of default-deny, DNS).
function selectedApps() {
  const set = new Set();
  for (const doc of netpol.split(/^---$/m)) {
    const sel = doc.match(/^spec:\n {2}podSelector:\n((?: {4}.*\n)+)/m);
    if (!sel) continue;
    // Only matchLabels and operator In count as "selecting"; NotIn/Exists do not.
    for (const m of sel[1].matchAll(/app: ([\w-]+)|operator: In, values: \[([^\]]*)\]/g)) {
      for (const v of (m[1] ?? m[2]).split(",")) set.add(v.trim());
    }
  }
  return set;
}

test("shop has default-deny for both ingress and egress", () => {
  assert.match(netpol, /name: default-deny\nspec:\n {2}podSelector: \{\}\n {2}policyTypes: \[Ingress, Egress\]/);
});

test("every pod template in apps/shop has an app label and is selected by a NetworkPolicy", () => {
  const selected = selectedApps();
  let count = 0;
  for (const f of manifests) {
    const text = read(f);
    const workloads = text.match(/^kind: (Deployment|StatefulSet|DaemonSet|Job|CronJob)$/gm)?.length ?? 0;
    const apps = templateApps(text);
    assert.equal(apps.length, workloads, `${f}: pod template count differs from workload count`);
    for (const app of apps) {
      assert.ok(app, `${f}: pod template has no app label`);
      assert.ok(selected.has(app), `${f}: no NetworkPolicy selects app=${app}`);
    }
    count += apps.length;
  }
  assert.ok(count >= 8, `only found ${count} workloads`);
});

test("the label scanner catches a template without app", () => {
  const bad = "kind: Deployment\nspec:\n  template:\n    metadata:\n      labels:\n        tier: x\n    spec:\n      containers: []\n---\nmetadata:\n  labels:\n    app: other\n";
  assert.deepEqual(templateApps(bad), [null]);
});
