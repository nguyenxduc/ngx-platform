import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check } from "../.claude/hooks/guard.mjs";

const blocked = [
  "git push --force origin main",
  "git push -f",
  "git push origin +main",
  "kubectl delete pod api-0 -n shop",
  "kubectl -n shop scale deploy/api --replicas=0",
  "kubectl rollout restart deploy/api",
  "kubectl get pods && kubectl apply -f x.yaml",
  "helm upgrade shop ./chart",
  "terraform apply -auto-approve",
  "terraform state rm module.x",
  "argocd app sync shop",
];
const allowed = [
  "git push origin main",
  "git push --force-with-lease origin feat/x",
  "kubectl get pods -A",
  "kubectl describe deploy api -n shop",
  "kubectl logs deploy/api --tail=100",
  "kubectl rollout status deploy/api",
  "kubectl apply -f x.yaml -n sandbox",
  "helm template shop ./chart",
  "terraform plan",
  "argocd app get shop",
];

test("chặn lệnh ghi", () => {
  for (const cmd of blocked) assert.ok(check(cmd), `phải chặn: ${cmd}`);
});

test("cho qua lệnh đọc", () => {
  for (const cmd of allowed) assert.equal(check(cmd), null, `không được chặn: ${cmd}`);
});

test("hook trả exit 2 và lý do qua stderr", () => {
  const hook = fileURLToPath(new URL("../.claude/hooks/guard.mjs", import.meta.url));
  const run = (command) =>
    spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
      encoding: "utf8",
    });
  const denied = run("kubectl delete ns shop");
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /apply-gate/);
  assert.equal(run("kubectl get ns").status, 0);
});
