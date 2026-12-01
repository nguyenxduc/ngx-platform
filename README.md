# ngx-platform

Nền tảng chạy ngx-e-commerce trên Kubernetes local (k3d) theo GitOps, kèm một harness multi-agent (Claude Code) vận hành nền tảng dưới các vòng kiểm soát.

## Trạng thái

| Phần | Trạng thái |
|---|---|
| Harness agent: hook chặn lệnh ghi, memory, prompt contract, 4 subagent | ✅ |
| k3d + ArgoCD (app-of-apps, tự quản lý) + deploy shop | ✅ |
| Pipeline DevSecOps (ở repo app) + promote có verify chữ ký | ✅ |
| Kyverno (verify chữ ký trong cluster, registry, tag, resources) + Prometheus/Grafana/Alertmanager | ✅ |
| Log tập trung (Loki + Alloy, datasource trong Grafana) | ✅ |
| RBAC `agent-ro`, k8s-investigator, verifier, Apply Gate (branch protection `main`: PR + 4 check CI bắt buộc, áp cả admin) | ✅ |

## Vòng kiểm soát agent

1. **Endpoint**: hook `PreToolUse` chặn lệnh ghi vào cluster, IaC, lịch sử Git và lệnh tự gỡ Apply Gate (`gh pr merge --admin`, sửa branch protection) ([.claude/hooks/guard.mjs](.claude/hooks/guard.mjs)). Hook chỉ là lưới sớm. Ranh giới thật phía cluster là RBAC read-only `agent-ro` (API server tự từ chối). Phía Git, branch protection chỉ bảo đảm commit merge đã qua CI của chính PR đó; chưa phải ranh giới với agent, vì agent đang dùng token owner (admin) và PR tự mang CI/policy của nó (điều kiện để thành ranh giới: [CLAUDE.md](CLAUDE.md)).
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

- Repo app **không có token ghi** vào repo này. [promote.yml](.github/workflows/promote.yml) tự kéo: tìm bản build xanh mới nhất trên `main`, `cosign verify` đúng danh tính `devsecops.yml@refs/heads/main`, `gh attestation verify` SLSA provenance (digest do đúng workflow đó build từ đúng commit), rồi mới bump tag và pin digest. Đây là đường ghi tự động duy nhất vào `main` và chỉ đổi tag image; nó cũng qua Apply Gate: mở PR `promote/<tag>`, gọi `ci.yml` bằng workflow_dispatch (PR/push bằng `GITHUB_TOKEN` không kích hoạt CI), chờ xanh rồi mới merge đúng commit đã verify. Hai job: `verify` chạy cosign (công cụ bên thứ ba) và không giữ token ghi; `promote` giữ token ghi, chỉ dùng git/gh/yq có sẵn trên runner, tự tính lại SHA, verify lại provenance (khớp đúng danh tính ký) và từ chối mọi thay đổi ngoài `.images`. Workflow chỉ chạy từ `main`.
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

## Quan sát

- API xuất `/metrics` (prom-client): histogram `http_request_duration_seconds{method,route,status}`; route là mẫu route đã giới hạn số lượng. `/metrics` không đi qua ingress.
- [apps/shop/monitoring.yaml](apps/shop/monitoring.yaml): ServiceMonitor, recording rule (rate, tỷ lệ 5xx, p95) và alert `ShopApiDown`, `ShopHighErrorRate` (>5%), `ShopHighLatencyP95` (>1s), `ShopPodRestarting`.
- Dashboard: [apps/shop/dashboards/shop-slo.json](apps/shop/dashboards/shop-slo.json).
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
.claude/
  settings.json        hook PreToolUse
  hooks/guard.mjs      chặn lệnh ghi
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
