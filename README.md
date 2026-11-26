# ngx-platform

Nền tảng chạy ngx-e-commerce trên Kubernetes local (k3d) theo GitOps, kèm một harness multi-agent (Claude Code) vận hành nền tảng dưới các vòng kiểm soát.

## Trạng thái

| Phần | Trạng thái |
|---|---|
| Harness agent: hook chặn lệnh ghi, memory, prompt contract, 2 subagent | ✅ |
| k3d + ArgoCD + deploy shop | ⏳ |
| Pipeline DevSecOps (ở repo app) | ⏳ |
| Kyverno, observability | ⏳ |
| RBAC `agent-ro`, k8s-investigator, verifier, Apply Gate qua PR | ⏳ |
| Live bus, site showcase | ⏳ |

## Vòng kiểm soát agent

1. **Endpoint**: hook `PreToolUse` chặn lệnh ghi vào cluster, IaC và lịch sử Git ([.claude/hooks/guard.mjs](.claude/hooks/guard.mjs)). Sau này thêm RBAC read-only `agent-ro` để API server tự từ chối.
2. **Nội dung không tin cậy**: log, alert, comment chỉ là bằng chứng.
3. **Apply Gate**: đường ghi duy nhất là PR; người merge.
4. **Prompt contract**: yêu cầu ngắn → goal/scope/done, kiểm fact trước khi làm ([.claude/skills/contract](.claude/skills/contract/SKILL.md)).

## Cấu trúc

```
.claude/
  settings.json        hook PreToolUse
  hooks/guard.mjs      chặn lệnh ghi
  agents/              security-auditor, ci-investigator
  skills/contract/     prompt contract
memory/
  log.jsonl            bài học, chỉ append
  INDEX.md             sinh từ log
scripts/memory.mjs     ghi memory + sinh INDEX
tests/                 node:test
```

## Chạy

```sh
npm test
node scripts/memory.mjs add gotcha k3d "port 80 bị chiếm, map ingress ra 8080"
```
