# ngx-platform

Nền tảng chạy ngx-e-commerce trên Kubernetes local (k3d) theo GitOps, kèm một harness multi-agent (Claude Code) vận hành nền tảng dưới các vòng kiểm soát.

## Trạng thái

| Phần | Trạng thái |
|---|---|
| Harness agent: hook chặn lệnh ghi, memory, prompt contract, 2 subagent | ✅ |
| k3d + ArgoCD (app-of-apps, tự quản lý) + deploy shop | ✅ |
| Pipeline DevSecOps (ở repo app) + promote có verify chữ ký | ✅ |
| Kyverno (verify chữ ký trong cluster, registry, tag, resources) + Prometheus/Grafana/Alertmanager | ✅ |
| shop: NetworkPolicy default-deny, smoke test sau mỗi sync, backup Postgres hằng đêm + script restore | ✅ |
| Log tập trung (Loki + Alloy, datasource trong Grafana) | ✅ |
| RBAC `agent-ro`, k8s-investigator, verifier, Apply Gate qua PR (branch protection `main`) | ✅ |

## Vòng kiểm soát agent

1. **Endpoint**: hook `PreToolUse` chặn lệnh ghi vào cluster, IaC và lịch sử Git ([.claude/hooks/guard.mjs](.claude/hooks/guard.mjs)). Sau này thêm RBAC read-only `agent-ro` để API server tự từ chối.
2. **Nội dung không tin cậy**: log, alert, comment chỉ là bằng chứng.
3. **Apply Gate**: đường ghi duy nhất là PR; agent tự merge khi CI xanh và `security-auditor` không BLOCK.
4. **Prompt contract**: yêu cầu ngắn → goal/scope/done, kiểm fact trước khi làm ([.claude/skills/contract](.claude/skills/contract/SKILL.md)).

## Kiến trúc cluster

```mermaid
flowchart LR
  dev["git push main"] --> gh[("GitHub<br/>ngx-platform")]
  gh -->|deploy key chỉ đọc| argo["ArgoCD<br/>app root"]
  argo --> appArgo["app argocd<br/>(tự quản lý)"]
  argo --> appShop["app shop"]
  subgraph shop["namespace shop (PSA restricted)"]
    pg[("postgres<br/>wave 0")] --> mig["migrate Job<br/>Sync hook, wave 1"]
    mig --> api["api"] & worker["worker"] & seed["seed Job<br/>chỉ chạy khi DB rỗng"]
    web["web (nginx)"]
  end
  appShop --> shop
  user["Trình duyệt<br/>shop.localhost:8080"] --> traefik["Traefik"] -->|/| web
  traefik -->|/api, /socket.io| api
```

- Image build từ repo ngx-e-commerce, push vào registry local `localhost:5001`, pod kéo `registry.localhost:5001/shop-{api,web}:<sha>`. Tag nằm ở [apps/shop/kustomization.yaml](apps/shop/kustomization.yaml).
- Secret (`shop-secrets`, credential repo) do [scripts/bootstrap.sh](scripts/bootstrap.sh) sinh ngẫu nhiên, không nằm trong Git.
- Mọi container: non-root, `readOnlyRootFilesystem`, drop ALL capabilities, seccomp `RuntimeDefault`; namespace bật Pod Security `restricted` nên manifest vi phạm bị API server từ chối.

## Đường đi của một thay đổi

```mermaid
flowchart LR
  pr["push / PR<br/>ngx-e-commerce"] --> gates["gitleaks · semgrep · trivy fs<br/>hadolint · trivy config · test"]
  gates --> img["build → trivy image<br/>→ SBOM CycloneDX"]
  img -->|main| ghcr[("GHCR<br/>ký cosign keyless<br/>+ attest SBOM")]
  ghcr -.->|"promote.yml (mỗi giờ / tay):<br/>cosign verify rồi bump tag"| plat[("ngx-platform<br/>apps/shop")]
  plat -->|ArgoCD sync| k3d["k3d"]
```

- Repo app **không có token ghi** vào repo này. [promote.yml](.github/workflows/promote.yml) tự kéo: tìm bản build xanh mới nhất trên `main`, `cosign verify` đúng danh tính `devsecops.yml@refs/heads/main`, rồi mới bump tag. Đây là đường ghi tự động duy nhất vào `main` và chỉ đổi tag image; nó cũng đi qua PR (branch `promote/<tag>`, tự merge) vì `main` có branch protection.
- Cron `17 * * * *` của GitHub không đúng giờ: thực tế khoảng 8–9 giờ mới chạy một lần. Cần lên cluster ngay thì chạy tay `gh workflow run promote.yml`.
- [ci.yml](.github/workflows/ci.yml) chặn manifest hỏng: test harness, `kustomize build` + kubeconform, trivy config (HIGH/CRITICAL), gitleaks.
- Action pin theo commit SHA, công cụ chạy từ image pin version.
- Lần promote đầu đổi image từ registry local sang GHCR. Package GHCR phải public (hoặc thêm imagePullSecret) để cluster kéo được.

## Policy trong cluster (Kyverno)

Áp cho namespace `shop`, ở chế độ Enforce:

| Policy | Chặn |
|---|---|
| [verify-shop-images](policies/verify-shop-images.yaml) | Image app không được ký bởi `devsecops.yml@refs/heads/main` (cosign keyless, Rekor). Lớp thứ hai sau promote: sửa tay manifest hay `kubectl set image` cũng không lọt. |
| [restrict-registries](policies/restrict-registries.yaml) | Image ngoài `ghcr.io/nguyenxduc/electric-ecommerce-*` và `pgvector/pgvector` |
| [pod-hygiene](policies/pod-hygiene.yaml) | Tag `latest`/thiếu tag; container thiếu requests cpu/memory hoặc limits memory |

Pod Security `restricted` (non-root, drop ALL, seccomp) do chính Kubernetes thực thi; Kyverno bổ sung phần PSA không xét.

## Mạng, smoke test, backup (namespace shop)

- [networkpolicy.yaml](apps/shop/networkpolicy.yaml): chặn mọi ingress/egress, chỉ mở: DNS; Traefik → web/api; Prometheus → api:3000; smoke → web/api; api/worker/migrate/seed/pg-backup → postgres:5432; api/worker → internet (trừ dải private, CGNAT, link-local, dải đặc biệt). DNS mở cho mọi pod (còn kênh DNS tunnel; muốn chặn phải lọc ở CoreDNS). Workload mới phải có label `app` và rule trong file này; test [netpol-manifest](tests/netpol-manifest.test.mjs) chặn ở CI.
- Pod mới bị chặn khoảng 1s đầu (kube-router chưa nạp rule cho IP mới). Job nối DB ngay lúc khởi động phải chờ trước: migrate, seed, pg-backup, restore đã có vòng chờ. Lần đầu áp NetworkPolicy, traffic có thể rớt vài giây (default-deny có hiệu lực trước rule cho phép).
- [smoke-job.yaml](apps/shop/smoke-job.yaml): hook PostSync sau mỗi lần sync (kể cả promote tự động) gọi `web:8080/` và `api:3000/api/products`; lỗi → sync Failed trên ArgoCD.
- [pg-backup.yaml](apps/shop/pg-backup.yaml): CronJob 02:30 giờ VN, `pg_dump -Fc` vào PVC `pg-backups`, giữ 7 bản. PVC local-path chỉ bind khi có pod dùng; `argocd-cm` coi PVC Pending là Healthy để sync không chờ tới 02:30. Chống migration hỏng hay xoá nhầm; không chống mất cluster (PVC cùng node).
- Restore (người chạy, kubeconfig admin; agent-ro không tạo được pod): `./scripts/pg-restore.sh` liệt kê bản backup, `./scripts/pg-restore.sh ecommerce-<thời điểm>.dump` xoá sạch schema `public` rồi nạp bản dump trong một transaction (bảng do migration sau bản dump tạo cũng mất; `migrate deploy` lần sau chạy lại bình thường). Backup ngay: `kubectl -n shop create job --from=cronjob/pg-backup pg-backup-manual`.
- Dump mang theo thân hàm SQL lúc dump: chỉ restore được dump lấy **sau khi** image app có migration `20261130120000_immutable_unaccent_schema` đã lên cluster (hàm trong index phải ghi rõ schema vì `pg_restore` chạy với `search_path` rỗng). Restore lỗi thì `--single-transaction` rollback, DB không hỏng.

## Quan sát

- API xuất `/metrics` (prom-client): histogram `http_request_duration_seconds{method,route,status}`; route là mẫu route đã giới hạn số lượng. `/metrics` không đi qua ingress.
- [apps/shop/monitoring.yaml](apps/shop/monitoring.yaml): ServiceMonitor, recording rule (rate, tỷ lệ 5xx, p95) và alert `ShopApiDown`, `ShopHighErrorRate` (>5%), `ShopHighLatencyP95` (>1s), `ShopPodRestarting`.
- Dashboard: [apps/shop/dashboards/shop-slo.json](apps/shop/dashboards/shop-slo.json).
- Log: Alloy (1 Deployment, `loki.source.kubernetes` qua k8s API) gửi log pod vào Loki (single binary, filesystem 5Gi, giữ 72h). Grafana có datasource `Loki`; truy vấn ví dụ `{namespace="shop", service_name="api"}` (Loki đặt `service_name` từ label `app`).

## Dựng từ đầu

Cần Docker Desktop, `k3d`, `kubectl`, `gh` (đã đăng nhập).

```sh
GEMINI_API_KEY=... ./scripts/bootstrap.sh    # key tuỳ chọn; thiếu thì AI tắt

# build + push image từ repo app (tag = short SHA)
cd ../ngx-e-commerce && SHA=$(git rev-parse --short HEAD)
docker build -t localhost:5001/shop-api:$SHA backend  && docker push localhost:5001/shop-api:$SHA
docker build -t localhost:5001/shop-web:$SHA frontend && docker push localhost:5001/shop-web:$SHA
# sửa newTag trong apps/shop/kustomization.yaml, commit, push -> ArgoCD sync
```

Kubeconfig chỉ đọc cho agent (token `agent-ro` hạn 7 ngày, ghi ra `~/.ngx-platform/agent-ro.kubeconfig`; `.claude/settings.local.json` đặt `env.KUBECONFIG` trỏ vào đó):

```sh
./scripts/agent-kubeconfig.sh
# tự làm mới hằng ngày (Windows):
schtasks /Create /SC DAILY /TN ngx-agent-token /TR "\"C:\Program Files\Git\bin\bash.exe\" -lc 'cd /d/ngx-platform && ./scripts/agent-kubeconfig.sh'"
```

- Shop: http://shop.localhost:8080 (admin `admin@example.com` / `password123`)
- Grafana: http://grafana.localhost:8080, user `admin`, mật khẩu trong `~/.ngx-platform/grafana-admin.env`; dashboard "Shop / SLO"
- ArgoCD: http://argocd.localhost:8080, user `admin`, mật khẩu: `kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d`

## Cấu trúc

```
bootstrap/
  argocd/              ArgoCD v3.6.3 (manifest chính thức) + ingress
  root.yaml            Application gốc -> clusters/local
clusters/local/        Application con: argocd, shop
apps/shop/             manifest shop (kustomize)
k3d/cluster.yaml       cluster 1 server + 1 agent, registry local, ingress :8080
scripts/bootstrap.sh   dựng cluster, ArgoCD, secret (người chạy, không phải agent)
scripts/agent-kubeconfig.sh  làm mới kubeconfig agent-ro (người chạy / Task Scheduler)
scripts/pg-restore.sh  liệt kê / restore backup Postgres của shop (người chạy)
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
