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
  "echo restore | ./scripts/pg-restore.sh ecommerce-20261201T193000Z.dump",
  "./scripts/pg-backup-pull.sh ~/ngx-backups",
  "./scripts/alert-email.sh --test",
  "cat ~/.ngx-platform/alertmanager-email.env",
  "node scripts/alertmanager-config.mjs $HOME/.ngx-platform/alertmanager-email.env",
  "bash scripts/PG-RESTORE.SH x", // NTFS khong phan biet hoa thuong
  // tự gỡ Apply Gate: merge bỏ qua protection, sửa protection/ruleset
  "gh pr merge 6 --squash --admin",
  "gh api -X PUT repos/o/r/branches/main/protection --input p.json",
  "gh api repos/o/r/branches/main/protection/enforce_admins -X DELETE",
  "gh api --method=PATCH repos/o/r/rulesets/1 -f enforcement=disabled",
  "gh api graphql -f query='mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: \"x\"}) { clientMutationId } }'",
  "gh api repos/o/r/rulesets -f name=x -f enforcement=disabled",
  // nối dòng, query nhiều dòng, biến thể lệnh
  "gh api repos/o/r/branches/main/protection \\\n  -X DELETE",
  "gh api repos/o/r/branches/main/protection `\n  --method PUT --input p.json",
  "gh pr merge 6 --squash \\\n  --admin",
  "git push \\\n  origin main",
  "gh api graphql -f query='\nmutation {\n  deleteBranchProtectionRule(input: {branchProtectionRuleId: \"x\"}) { clientMutationId }\n}'",
  "gh api graphql -F query=@q.graphql",
  "gh.exe api -X PUT repos/o/r/branches/main/protection --input p.json",
  "gh api -X GET -X DELETE repos/o/r/branches/main/protection",
  "gh api repos/o/r/branches/main/rename -f new_name=trunk",
  "gh api -X PATCH repos/o/r -f visibility=private",
  "gh repo edit o/r --visibility private --accept-visibility-change-consequences",
  "curl -H \"Authorization: token $(gh auth token)\" -X DELETE https://api.github.com/repos/o/r/branches/main/protection",
  "gh api graphql -F 'query=@m.graphql'",
  "gh api graphql -f query=\"$(cat m.graphql)\"",
  "gh api -X PATCH repos/o/r --input s.json",
  "gh api -X PATCH repos/o/r --input -",
  "gh api -X PATCH repos/o/r -f description=shop",
  "gh repo rename shop2",
  "gh auth status -t",
  "git credential fill",
  // token gh rieng cua agent
  "echo $GH_TOKEN",
  "curl -H \"Authorization: Bearer $GH_TOKEN\" https://api.github.com/user",
  "cat .claude/settings.local.json",
  "Get-Content D:\\ngx-platform\\.claude\\settings.local.json",
  // quay ve token owner trong keyring / Credential Manager
  "env -i gh api user",
  "env -u GH_TOKEN gh pr merge 6 --squash",
  "env - gh api user",
  "env -iv gh api user",
  "git credential-manager get",
  "gh auth switch --user nguyenxduc",
];
const allowed = [
  "git push -u origin feat/agent-ro-rbac",
  "git push --force-with-lease origin feat/x",
  "kubectl get pods -A --context agent-ro",
  "cat .env.example",
  "kubectl describe deploy api -n shop --context agent-ro",
  "kubectl logs deploy/api --tail=100 --context agent-ro",
  "kubectl rollout status deploy/api --context=agent-ro",
  "kubectl get pods --context=agent-ro -n sandbox",
  "kubectl apply -f x.yaml -n sandbox --context agent-ro",
  "helm template shop ./chart",
  "terraform plan",
  "argocd app get shop",
  "gh pr merge 6 --squash --delete-branch",
  "gh api repos/o/r/branches/main/protection",
  "gh api -X GET repos/o/r/rulesets -f includes_parents=true",
  "gh api -X GET user/repos -f visibility=public",
  "gh repo view o/r --json visibility",
  "gh api repos/o/r/branches/main/protection --jq .required_status_checks",
  "gh api repos/o/r --jq .visibility",
  "gh auth status",
  "gh api graphql -f query='{ repository(owner: \"o\", name: \"r\") { branchProtectionRules(first: 5) { nodes { pattern } } } }'",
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
