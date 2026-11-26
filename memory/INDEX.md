# Memory INDEX

<!-- Sinh tự động từ log.jsonl bằng `node scripts/memory.mjs index`. Không sửa tay. -->

## Security pins (3) — đọc trước mọi việc

- [k8s] Agent chỉ dùng kube context read-only; mọi thay đổi cluster đi qua PR vào repo này, ArgoCD sync.
- [secrets] Không commit kubeconfig, .env, tfstate; secret của app lấy qua External Secrets, không đặt trong values.yaml.
- [ci] Action trong workflow pin theo commit SHA; không dùng pull_request_target kèm checkout code PR.

## windows

- 2026-11-26 [gotcha] Docker DB dev của ngx-e-commerce chạy port 55432 vì Postgres native chiếm 5432.
