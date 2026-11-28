import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check } from "../.claude/hooks/guard.mjs";

const blocked = [
  "git push --force origin main",
  "git push origin main",
  "git push -u origin HEAD:main",
  "git push -f",
  "git push origin +main",
  "git -C /x push --force origin main",
  "kubectl delete pod api-0 -n shop --context agent-ro",
  "kubectl -n shop scale deploy/api --replicas=0 --context agent-ro",
  "kubectl rollout restart deploy/api --context agent-ro",
  "kubectl get pods --context agent-ro && kubectl apply -f x.yaml --context agent-ro",
  "kubectl run pwn --image=busybox --restart=Never --context agent-ro",
  "kubectl delete ns shop -n sandbox --context agent-ro",
  "helm upgrade shop ./chart",
  "helm -n shop upgrade x ./c",
  "helm --kube-context agent-ro upgrade x ./c",
  "terraform apply -auto-approve",
  "terraform -chdir=infra apply",
  "terraform state rm module.x",
  "argocd app sync shop",
  "argocd --server argocd.local app sync shop",
  // kubectl không qua agent-ro, hoặc đổi kubeconfig
  "kubectl get pods -A",
  "kubectl --context k3d-ngx get pods",
  "KUBECONFIG=/x/admin.yaml kubectl --context agent-ro get pods",
  "kubectl --kubeconfig /x/admin.yaml get pods --context agent-ro",
  // exec, cp và secret bị cấm kể cả đọc
  "kubectl exec -it api-0 -n shop --context agent-ro -- sh",
  "kubectl get secret -A --context agent-ro",
  "kubectl get secrets -n shop --context agent-ro -o yaml",
  "kubectl get Secrets -A --context agent-ro",
  // ghép lệnh để lách
  "kubectl delete -n shop deploy x; kubectl get -n sandbox pods --context agent-ro",
  "kubectl get pods --context agent-ro | kubectl delete -f - -n shop --context agent-ro",
  "kubectl get pods --context agent-ro || kubectl delete pod x --context agent-ro",
  "echo $(kubectl delete pod x --context agent-ro)",
  // script người chạy, dùng kubeconfig admin
  "./scripts/agent-kubeconfig.sh",
  "bash scripts/bootstrap.sh",
];
const allowed = [
  "git push -u origin feat/agent-ro-rbac",
  "git push --force-with-lease origin feat/x",
  "kubectl get pods -A --context agent-ro",
  "kubectl describe deploy api -n shop --context agent-ro",
  "kubectl logs deploy/api --tail=100 --context agent-ro",
  "kubectl rollout status deploy/api --context=agent-ro",
  "kubectl get pods --context=agent-ro -n sandbox",
  "kubectl apply -f x.yaml -n sandbox --context agent-ro",
  "helm template shop ./chart",
  "terraform plan",
  "argocd app get shop",
];

test("chặn lệnh ghi và lệnh lách", () => {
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
  const denied = run("kubectl delete ns shop --context agent-ro");
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /apply-gate/);
  assert.equal(run("kubectl get ns --context agent-ro").status, 0);
  assert.equal(run("helm -n shop upgrade x ./c").status, 2);
});
