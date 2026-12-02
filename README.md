# ngx-platform

Nền tảng chạy ngx-e-commerce trên Kubernetes local (k3d) theo GitOps, kèm một harness multi-agent (Claude Code) vận hành nền tảng dưới các vòng kiểm soát.

## Trạng thái

| Phần | Trạng thái |
|---|---|
| Harness agent: hook chặn lệnh ghi, memory, prompt contract, 4 subagent | ✅ |
| k3d + ArgoCD (app-of-apps, tự quản lý) + deploy shop | ✅ |
| Pipeline DevSecOps (ở repo app) + promote có verify chữ ký | ✅ |
| Kyverno (verify chữ ký trong cluster, registry, tag, resources) + Prometheus/Grafana/Alertmanager | ✅ |
| shop: NetworkPolicy default-deny, smoke test sau mỗi sync, backup Postgres hằng đêm + script restore | ✅ |
| Log tập trung (Loki + Alloy, datasource trong Grafana) | ✅ |
| RBAC `agent-ro`, k8s-investigator, verifier, Apply Gate (branch protection `main`: PR + 4 check CI bắt buộc, áp cả admin) | ✅ |

## Vòng kiểm soát agent

1. **Endpoint**: hook `PreToolUse` chặn lệnh ghi vào cluster, IaC, lịch sử Git và lệnh tự gỡ Apply Gate (`gh pr merge --admin`, sửa branch protection) ([.claude/hooks/guard.mjs](.claude/hooks/guard.mjs)). Hook chỉ là lưới sớm. Ranh giới thật phía cluster là RBAC read-only `agent-ro` (API server tự từ chối). Phía Git, gh của agent dùng PAT fine-grained chỉ cho repo này, không có quyền ghi Administration/Workflows, nên lệnh gh lọt guard cũng bị GitHub từ chối khi sửa protection. Chưa phải ranh giới cứng: token owner vẫn nằm trong keyring/Credential Manager của cùng user Windows; PR vẫn tự mang CI/policy của nó và chưa có owner review bắt buộc ([CLAUDE.md](CLAUDE.md)). Hook `SessionStart` ([session-check.mjs](.claude/hooks/session-check.mjs)) cảnh báo khi session thiếu PAT hoặc kubeconfig `agent-ro`.
2. **Nội dung không tin cậy**: log, alert, comment chỉ là bằng chứng.
3. **Apply Gate**: đường ghi duy nhất là PR. GitHub bắt 4 check của [ci.yml](.github/workflows/ci.yml) xanh trước khi merge (required status checks, chỉ nhận check từ GitHub Actions, áp cả admin); agent merge khi xanh và `security-auditor` không BLOCK.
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

- Image build bởi pipeline DevSecOps của repo app, nằm trên GHCR `ghcr.io/nguyenxduc/electric-ecommerce-{api,web}:<sha>@<digest>`. Tag + digest nằm ở [apps/shop/kustomization.yaml](apps/shop/kustomization.yaml), do promote.yml bump.
- Secret (`shop-secrets`, credential repo) do [scripts/bootstrap.sh](scripts/bootstrap.sh) sinh ngẫu nhiên, không nằm trong Git.
- api/worker nối DB bằng role `shop_app` (chỉ SELECT/INSERT/UPDATE/DELETE, không DDL, không đụng `_prisma_migrations`, không `COPY ... PROGRAM`), không bằng superuser: SQL injection không leo thành chạy lệnh trên container DB. Job `migrate` (superuser) tạo/cập nhật role sau mỗi `migrate deploy`, default privileges phủ bảng do migration sau tạo; gửi SCRAM verifier thay mật khẩu (câu lệnh lỗi bị in ra log/Loki), giới hạn 50 kết nối, PUBLIC mất `CONNECT`/`TEMPORARY` trên DB. Mật khẩu ở key `APP_DB_PASSWORD`/`APP_DATABASE_URL`; cluster cũ thiếu thì chạy lại `bootstrap.sh` (chỉ thêm 2 key, không đụng key khác). DDL của app phải nằm trong migration: api không còn tạo index lúc khởi động.
- Mọi container: non-root, `readOnlyRootFilesystem`, drop ALL capabilities, seccomp `RuntimeDefault`; namespace bật Pod Security `restricted` nên manifest vi phạm bị API server từ chối.

## Đường đi của một thay đổi

```mermaid
flowchart LR
  pr["push / PR<br/>ngx-e-commerce"] --> gates["gitleaks · semgrep · trivy fs<br/>hadolint · trivy config · zizmor<br/>test · DAST (ZAP baseline)"]
  gates --> img["build → trivy image<br/>→ SBOM CycloneDX"]
  img -->|main| ghcr[("GHCR<br/>ký cosign keyless<br/>+ attest SBOM + SLSA provenance")]
  ghcr -.->|"promote.yml (mỗi giờ / tay):<br/>cosign verify + provenance verify<br/>rồi bump digest"| plat[("ngx-platform<br/>apps/shop")]
  plat -->|ArgoCD sync| k3d["k3d"]
```

- Repo app **không có token ghi** vào repo này. [promote.yml](.github/workflows/promote.yml) tự kéo: tìm bản build xanh mới nhất trên `main`, `cosign verify` đúng danh tính `devsecops.yml@refs/heads/main`, `gh attestation verify` SLSA provenance (digest do đúng workflow đó build từ đúng commit), rồi mới bump tag và pin digest. Đây là đường ghi tự động duy nhất vào `main` và chỉ đổi tag image; nó cũng qua Apply Gate: mở PR `promote/<tag>`, chờ run `pull_request` của `ci.yml` xanh rồi mới merge đúng commit đã verify. Repo bắt duyệt run của first-time contributor và `github-actions[bot]` luôn bị tính là vậy, nên run CI của PR promote nằm ở `action_required`; job `promote` tự duyệt đúng run của commit vừa verify (check từ `workflow_dispatch` cùng commit không được tính cho required checks). Hai job: `verify` chạy cosign (công cụ bên thứ ba) và không giữ token ghi; `promote` giữ token ghi, chỉ dùng git/gh/yq có sẵn trên runner, tự tính lại SHA, verify lại provenance (khớp đúng danh tính ký) và từ chối mọi thay đổi ngoài `.images`. Workflow chỉ chạy từ `main`.
- Cron `17 * * * *` của GitHub không đúng giờ: thực tế khoảng 8–9 giờ mới chạy một lần. Cần lên cluster ngay thì chạy tay `gh workflow run promote.yml`.
- [ci.yml](.github/workflows/ci.yml) chặn manifest hỏng: test harness, `kustomize build` + kubeconform, trivy config (HIGH/CRITICAL), Kyverno CLI chạy `pod-hygiene` + `restrict-registries` trên manifest đã render (shift-left: lỗi admission hiện ở PR, không đợi ArgoCD sync), zizmor quét workflow, gitleaks.
- Action pin theo commit SHA; image công cụ trong `docker run` pin `tag@sha256` (bump tay, đổi cả hai). Dependabot (cooldown 7 ngày) bump action ở cả hai repo; repo app thêm npm và base image (Node major nâng tay cùng `node-version` của CI).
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
- [migrate.sh](apps/shop/migrate.sh): script của hook `migrate`, nằm trong ConfigMap `migrate-script` (tên có hash) thay vì `command` của Job: kubelet mở rộng `$(VAR)` và rút `$$` thành `$` trong `command`. ArgoCD không tính hook vào diff, nên sửa riêng Job hook thì app vẫn `Synced`, auto-sync không chạy (phải bấm Sync); sửa script thì tên ConfigMap đổi, app `OutOfSync`, hook tự chạy lại. Cuối script hook tự đăng nhập bằng `shop_app`: lỗi thì api/worker không rollout.
- [smoke-job.yaml](apps/shop/smoke-job.yaml): hook PostSync sau mỗi lần sync (kể cả promote tự động) gọi `web:8080/` và `api:3000/api/products`; lỗi → sync Failed trên ArgoCD.
- [pg-backup.yaml](apps/shop/pg-backup.yaml): CronJob 02:30 giờ VN, `pg_dump -Fc` vào PVC `pg-backups`, giữ 7 bản. PVC local-path chỉ bind khi có pod dùng; `argocd-cm` coi PVC Pending là Healthy để sync không chờ tới 02:30. Chống migration hỏng hay xoá nhầm; không chống mất cluster (PVC cùng node): chép ra máy host bằng `./scripts/pg-backup-pull.sh [thư-mục]` (người chạy, kubeconfig admin; mặc định `~/ngx-backups`, chỉ chép bản chưa có, kiểm sha256, từ chối thư mục nằm trong git repo vì dump chứa dữ liệu người dùng). Trên Windows giữ thư mục dưới `$HOME`: `umask` không có tác dụng trên NTFS, thư mục ở gốc ổ đĩa thừa hưởng quyền đọc của mọi tài khoản. Host không tự xoá bản cũ.
- Restore (người chạy, kubeconfig admin; agent-ro không tạo được pod): `./scripts/pg-restore.sh` liệt kê bản backup, `./scripts/pg-restore.sh ecommerce-<thời điểm>.dump` xoá sạch schema `public` rồi nạp bản dump trong một transaction (bảng do migration sau bản dump tạo cũng mất; `migrate deploy` lần sau chạy lại bình thường). Backup ngay: `kubectl -n shop create job --from=cronjob/pg-backup pg-backup-manual`.
- Dump mang theo thân hàm SQL lúc dump: chỉ restore được dump lấy **sau khi** image app có migration `20261130120000_immutable_unaccent_schema` đã lên cluster (hàm trong index phải ghi rõ schema vì `pg_restore` chạy với `search_path` rỗng). Restore lỗi thì `--single-transaction` rollback, DB không hỏng.

## Quan sát

- API xuất `/metrics` (prom-client): histogram `http_request_duration_seconds{method,route,status}`; route là mẫu route đã giới hạn số lượng. `/metrics` không đi qua ingress.
- [apps/shop/monitoring.yaml](apps/shop/monitoring.yaml): ServiceMonitor, recording rule (rate, tỷ lệ 5xx, p95) và alert `ShopApiDown`, `ShopHighErrorRate` (>5%), `ShopHighLatencyP95` (>1s), `ShopPodRestarting`; nhóm `shop.ops`: `ShopBackupStale` (26h không có backup thành công, kể cả CronJob chưa từng chạy xong), `ShopDeployHookFailed` (Job migrate/seed/smoke của lần sync thất bại, giữ 10 phút qua các lần ArgoCD retry). `npm test` chạy `promtool test rules` qua docker ([kịch bản](tests/shop-alerts.promtool.yaml)); máy không có docker thì bỏ qua, CI luôn chạy.
- Dashboard: [apps/shop/dashboards/shop-slo.json](apps/shop/dashboards/shop-slo.json).
- [apps/argocd-monitoring/monitoring.yaml](apps/argocd-monitoring/monitoring.yaml) (app `argocd-monitoring`, AppProject chỉ cho ServiceMonitor/PrometheusRule trong `argocd`): Prometheus scrape `argocd-metrics:8082`; alert `ArgoAppUnhealthy` (app không Healthy quá 15 phút: pod mới không Ready, hook lỗi), `ArgoAppOutOfSync` (lệch Git quá 30 phút: auto-sync hết retry hoặc bị admission chặn), `ArgoMetricsDown`. Kịch bản promtool: [argocd-alerts](tests/argocd-alerts.promtool.yaml).
- Gửi alert qua email: `./scripts/alert-email.sh` (người chạy, kubeconfig admin; trên PowerShell: `& "C:\Program Files\Git\bin\bash.exe" ./scripts/alert-email.sh`). Lần đầu hỏi SMTP (mặc định Gmail `smtp.gmail.com:587`: bật xác minh 2 bước, tạo App Password, không dùng mật khẩu đăng nhập), lưu ở `~/.ngx-platform/alertmanager-email.env`, rồi tạo Secret `monitoring/alertmanager-email` mà Alertmanager dùng làm config (`configSecret`). Địa chỉ và mật khẩu không vào Git (repo public). Route nằm ở [scripts/alertmanager.yaml.tmpl](scripts/alertmanager.yaml.tmpl): bỏ `Watchdog` và alert `severity=info`, nhắc lại sau 12h, gửi cả mail resolved; sửa template thì chạy lại script. `--test` chờ Alertmanager nạp config mới (mốc reload sau lần cuối Secret đổi nội dung) rồi gửi alert `NgxEmailTest`, sau 45s đọc log Alertmanager và báo lỗi SMTP nếu có (`535` = sai địa chỉ gửi hoặc App Password). Chưa chạy script thì alert chỉ hiện trên UI.
- Log: Alloy (1 Deployment, `loki.source.kubernetes` qua k8s API) gửi log pod vào Loki (single binary, filesystem 5Gi, giữ 72h). Grafana có datasource `Loki`; truy vấn ví dụ `{namespace="shop", service_name="api"}` (Loki đặt `service_name` từ label `app`).

## Dựng từ đầu

Cần Docker Desktop, `k3d`, `kubectl`, `gh` (đã đăng nhập).

```sh
GEMINI_API_KEY=... ./scripts/bootstrap.sh    # key tuỳ chọn; thiếu thì AI tắt
# ArgoCD kéo image GHCR theo digest đã pin trong apps/shop/kustomization.yaml
# (Kyverno chặn image ngoài GHCR hoặc không ký, nên không build image local nữa).
# Lấy bản build xanh mới nhất của repo app (verify chữ ký + provenance, qua PR + CI):
gh workflow run promote.yml
```

Kubeconfig chỉ đọc cho agent (token `agent-ro` hạn 7 ngày, ghi ra `~/.ngx-platform/agent-ro.kubeconfig`; `.claude/settings.local.json` đặt `env.KUBECONFIG` trỏ vào đó):

```sh
./scripts/agent-kubeconfig.sh
# tự làm mới hằng ngày (Windows):
schtasks /Create /SC DAILY /TN ngx-agent-token /TR "\"C:\Program Files\Git\bin\bash.exe\" -lc 'cd /d/ngx-platform && ./scripts/agent-kubeconfig.sh'"
```

Token gh cho agent (PAT fine-grained, người tạo): https://github.com/settings/personal-access-tokens/new

1. Tên `ngx-agent`, hạn 90 ngày, Repository access: Only select repositories → **chỉ `ngx-platform`**. Không chọn repo app: `main` của nó không có protection, quyền ghi ở đó là đường đưa code vào shop không qua PR (agent đọc repo app public không cần token).
2. Repository permissions: Contents và Pull requests = Read and write (merge, xoá nhánh, đóng/mở PR); Administration = Read-only (đọc protection để kiểm Apply Gate); Metadata = Read-only (bắt buộc). Không cấp gì khác, nhất là Workflows và Administration ghi.
3. Mở `.claude/settings.local.json` (đã gitignore), thêm `"GH_TOKEN": "github_pat_..."` vào khối `env` cạnh `KUBECONFIG`. Không dán token vào chat. File nằm trên ổ D: nên kế thừa ACL của ổ; máy một người dùng thì chấp nhận được.
4. Mở session Claude Code mới tại thư mục repo này: hook SessionStart phải in `[apply-gate] OK`. Không thấy dòng nào là hook không chạy; thấy cảnh báo là thiếu PAT hoặc kubeconfig. Hết hạn thì gh báo 401: tạo token mới, thay vào file.

Giới hạn: token owner vẫn nằm trong keyring của gh và Git Credential Manager của cùng user Windows, nên PAT là lớp giảm rủi ro (lệnh gh lọt guard vẫn bị GitHub từ chối), chưa phải ranh giới cứng. Ranh giới cứng cần chạy agent bằng user OS khác không có token owner.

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
scripts/pg-backup-pull.sh  chép backup Postgres của shop ra máy host (người chạy)
scripts/alert-email.sh     bật gửi alert qua email: Secret config Alertmanager (người chạy)
.claude/
  settings.json        hook PreToolUse
  hooks/guard.mjs      chặn lệnh ghi
  hooks/session-check.mjs  cảnh báo thiếu PAT / kubeconfig agent-ro
  agents/              security-auditor, ci-investigator, k8s-investigator, verifier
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
