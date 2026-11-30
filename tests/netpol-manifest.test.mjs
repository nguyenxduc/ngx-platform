import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// NetworkPolicy shop fail closed: workload moi khong co label `app` duoc policy nao chon thi bi
// co lap ngay khi ArgoCD sync. Kiem tinh de loi nay do o PR, khong phai luc deploy.
const dir = fileURLToPath(new URL("../apps/shop/", import.meta.url));
const read = (f) => readFileSync(dir + f, "utf8");
const netpol = read("networkpolicy.yaml");
const manifests = readdirSync(dir).filter((f) => f.endsWith(".yaml") && f !== "networkpolicy.yaml");

// Label app cua tung pod template: chi xet dong thut sau hon `template:` va truoc `spec:` cua no.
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

// App ma spec.podSelector cua policy chon dich danh (bo qua podSelector: {} cua default-deny, DNS).
function selectedApps() {
  const set = new Set();
  for (const doc of netpol.split(/^---$/m)) {
    const sel = doc.match(/^spec:\n {2}podSelector:\n((?: {4}.*\n)+)/m);
    if (!sel) continue;
    // Chi matchLabels va operator In la "chon"; NotIn/Exists khong tinh.
    for (const m of sel[1].matchAll(/app: ([\w-]+)|operator: In, values: \[([^\]]*)\]/g)) {
      for (const v of (m[1] ?? m[2]).split(",")) set.add(v.trim());
    }
  }
  return set;
}

test("shop có default-deny cả ingress lẫn egress", () => {
  assert.match(netpol, /name: default-deny\nspec:\n {2}podSelector: \{\}\n {2}policyTypes: \[Ingress, Egress\]/);
});

test("mọi pod template trong apps/shop có label app và được một NetworkPolicy chọn", () => {
  const selected = selectedApps();
  let count = 0;
  for (const f of manifests) {
    const text = read(f);
    const workloads = text.match(/^kind: (Deployment|StatefulSet|DaemonSet|Job|CronJob)$/gm)?.length ?? 0;
    const apps = templateApps(text);
    assert.equal(apps.length, workloads, `${f}: số pod template khác số workload`);
    for (const app of apps) {
      assert.ok(app, `${f}: pod template thiếu label app`);
      assert.ok(selected.has(app), `${f}: chưa NetworkPolicy nào chọn app=${app}`);
    }
    count += apps.length;
  }
  assert.ok(count >= 8, `chỉ thấy ${count} workload`);
});

test("bộ quét label bắt được template thiếu app", () => {
  const bad = "kind: Deployment\nspec:\n  template:\n    metadata:\n      labels:\n        tier: x\n    spec:\n      containers: []\n---\nmetadata:\n  labels:\n    app: other\n";
  assert.deepEqual(templateApps(bad), [null]);
});
