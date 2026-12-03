# Memory INDEX

<!-- Sinh tự động từ log.jsonl bằng `node scripts/memory.mjs index`. Không sửa tay. -->

## Security pins (9) — đọc trước mọi việc

- [k8s] Agent chỉ dùng kube context read-only; mọi thay đổi cluster đi qua PR vào repo này, ArgoCD sync.
- [secrets] Không commit kubeconfig, .env, tfstate; secret của app lấy qua External Secrets, không đặt trong values.yaml.
- [ci] Action trong workflow pin theo commit SHA; không dùng pull_request_target kèm checkout code PR.
- [ci] Promote image chi sau khi cosign verify dung danh tinh devsecops.yml@refs/heads/main cua ngx-e-commerce; repo app khong co token ghi vao repo nay.
- [kyverno] Namespace shop: Kyverno Enforce verify chu ky image app (devsecops.yml@refs/heads/main). Image moi phai di qua pipeline; registry local khong con chay duoc trong shop.
- [ci] Image công cụ trong docker run/services/container pin tag@sha256 (index digest), bump tay cả hai. Không chạy action/binary bên thứ ba trong job giữ token ghi (promote tách job verify).
- [harness] ~/.ngx-platform chứa mật khẩu (env DB/SMTP/Grafana) và deploy key: settings.json deny Read(~/.ngx-platform/**), guard chặn lệnh nhắc .ngx-platform + .env. Guard xét từng đoạn lệnh (cd && cat lọt), chỉ là lưới; Gmail App Password mở được cả hộp thư nên dùng tài khoản gửi riêng.
- [harness] Agent chỉ an toàn khi session mở tại D:\ngx-platform: hook guard/session-check và env PAT gh (không ghi Administration/Workflows) + KUBECONFIG agent-ro nạp từ .claude của repo này. Session mở từ repo app không có. session-check không in OK thì không merge.
- [harness] Allowlist Bash(prefix:*) cua Claude Code chi khop tien to: co phia sau lot (-o go-template-file doc file host, --server gui token ra ngoai). Agent khong nguoi duyet phai qua strictReason cua guard.mjs (NGX_AGENT_RUNNER=1).

## agent

- 2026-11-29 [gotcha] Session mở ở repo app không nạp guard.mjs và bị deny gh pr create: việc platform làm từ session mở tại D:/ngx-platform.

## argocd

- 2026-12-02 [gotcha] Hook (Job migrate/seed/smoke) không vào diff: commit chỉ sửa hook thì app vẫn Synced, auto-sync không chạy, phải bấm Sync. Script hook nằm trong ConfigMap tên có hash (configMapGenerator) thì sửa script làm app OutOfSync và tự sync.
- 2026-12-01 [gotcha] PVC local-path (WaitForFirstConsumer) Pending tới khi có pod dùng; ArgoCD coi Pending là Progressing và chặn sync wave + PostSync. PVC chờ CronJob gắn annotation ngx-platform/wait-for-first-consumer=true (health Lua trong argocd-cm).
- 2026-11-26 [note] Thu tu sync: namespace wave -1, postgres wave 0, migrate (Sync hook) wave 1, api/worker/web/seed wave 2.

## ci

- 2026-12-01 [gotcha] Check từ workflow_dispatch KHÔNG thỏa required checks của PR (rollup PR rỗng, merge BLOCKED; thay note 2026-11-29). PR do github-actions[bot] mở có run pull_request ở action_required (approval_policy first_time_contributors); promote.yml tự POST runs/<id>/approve.
- 2026-11-26 [gotcha] Guardrail OMC chan lenh co chu 'git push' ca trong noi dung heredoc; ghi workflow bang Write thay vi cat <<EOF.
- 2026-11-29 [note] main bắt 4 check của ci.yml (chỉ nhận app GitHub Actions, id 15368) + enforce_admins. promote.yml gọi ci.yml bằng workflow_dispatch trên promote/<tag>, chờ xanh mới merge. Đổi tên job CI thì đổi cả branch protection.
- 2026-11-29 [note] Promote verify ca SLSA provenance (gh attestation verify --source-digest SHA). Commit app chi doi .github build ra cung digest nho cache; attestation moi van gan vao digest cu nen verify van khop SHA moi.

## github

- 2026-12-01 [gotcha] gh pr merge --delete-branch khi đang đứng trên nhánh của PR: tự switch sang main và xoá nhánh local, commit chưa push thành mồ côi (khôi phục bằng SHA + cherry-pick). Merge khi đứng ở nhánh khác.
- 2026-11-28 [gotcha] Branch protection main da hieu luc (repo public): push thang bi GH006, ke ca GITHUB_TOKEN cua promote.yml. Promote di qua PR promote/<tag> + tu merge; can bat 'Allow GitHub Actions to create and approve pull requests'.
- 2026-11-28 [gotcha] Da push thang main va kubectl apply Application truc tiep de verify, ca hai trai CLAUDE.md (PR-only). Tu nay chi push nhanh + PR; guard chan push main.
- 2026-11-28 [gotcha] Branch protection tren main tra 403 vi repo private goi mien phi; Apply Gate khong ep duoc bang GitHub settings. Muon ep phai nang goi hoac public repo.
- 2026-11-26 [gotcha] Repo GitHub cua app ten la nguyenxduc/electric-ecommerce (thu muc local ngx-e-commerce); nguyenxduc/ngx-e-commerce la repo KHAC. Kiem git remote -v truoc khi goi gh api.

## harness

- 2026-12-03 [gotcha] Guard xet ca commit message: backtick quanh chu kube, chu kubectl, ten bien token gh lam lenh commit bi chan. Viet message ra file roi commit -F.

## images

- 2026-11-26 [gotcha] nginxinc/nginx-unprivileged cham ban va (1.28.2 co CVE CRITICAL); web dung alpine + apk nginx, chay uid 101, ghi vao /tmp.

## k3d

- 2026-11-26 [gotcha] Image local: push localhost:5001/<ten>:<tag>, manifest dung registry.localhost:5001/<ten>:<tag> (mirror trong registries.yaml cua k3s).
- 2026-11-26 [gotcha] Windows: k3d mac dinh ghi kubeconfig tro host.docker.internal (IP LAN) va timeout; dat kubeAPI.hostIP 127.0.0.1 trong k3d/cluster.yaml.

## k8s

- 2026-12-01 [gotcha] kube-router (k3s) chặn pod mới ~1s trước khi nạp NetworkPolicy: Job nối DB ngay lúc start (pg_dump, pg_restore, prisma) phải có vòng chờ, retry Job không giúp vì pod mới lại dính.
- 2026-11-29 [gotcha] Session Claude mo tu ngx-e-commerce khong co guard.mjs va dung kubeconfig admin (da exec/doc ConfigMap ma khong bi chan). Da dat env.KUBECONFIG agent-ro trong .claude/settings.local.json cua repo app; ap dung tu session sau.

## kyverno

- 2026-11-26 [gotcha] Kyverno 1.20 khong con thuc thi kyverno.io/v1 ClusterPolicy (status Unsupported): dung policies.kyverno.io/v1 ValidatingPolicy/ImageValidatingPolicy (CEL).

## monitoring

- 2026-12-02 [gotcha] Alertmanager SMTP lỗi chỉ nằm trong log pod (WARN Notify attempt failed); 535 BadCredentials = địa chỉ gửi khác tài khoản tạo App Password hoặc gõ sai. alert-email.sh --test giờ chờ reload sau lần Secret đổi nội dung (managedFields time) rồi đọc log.
- 2026-11-26 [note] Grafana admin o ~/.ngx-platform/grafana-admin.env; Prometheus nhan moi ServiceMonitor/PrometheusRule (selectorNilUsesHelmValues=false).

## scripts

- 2026-12-01 [gotcha] Git Bash đổi tham số dạng /x truyền cho exe Windows (kubectl.exe exec ... cat /backups/f) thành C:/Program Files/Git/x. Đường dẫn trong pod đi qua sh -c '...$1' sh arg; không đặt MSYS_NO_PATHCONV cho cả script (git -C /d/... sẽ hỏng).

## shop

- 2026-12-02 [gotcha] Kubelet rút hai dấu dollar liền nhau thành một trong command/args container, kể cả JS lồng bên trong: verifier SCRAM hỏng, Postgres coi là mật khẩu thường, shop_app không login được. Job migrate giờ tự login thử trước wave 2. Script trong manifest phải test trên cluster scratch, sh tay không lộ.
- 2026-12-01 [gotcha] CREATE INDEX IF NOT EXISTS vẫn đòi quyền owner bảng (kiểm trước IF NOT EXISTS). App chạy DDL lúc khởi động thì api không dùng được role chỉ DML; DDL phải nằm trong migration (app 9b17b7f). Pod mới còn thua race kube-router ~1s nên startup task nối DB ngay có thể fail.
- 2026-12-01 [gotcha] pg_restore chạy search_path rỗng: hàm dùng trong index/generated column phải ghi rõ schema (public.unaccent), không thì mọi bản dump không restore được. Thử restore thật mới lộ.
- 2026-11-26 [gotcha] Job (migrate, seed) khong sua duoc spec: khi doi image phai xoa Job cu truoc khi kubectl apply; ArgoCD tu lam nho hook BeforeHookCreation.
- 2026-11-26 [gotcha] Seed xoa sach DB: seed Job tu bo qua khi bang user co du lieu. Khong bao gio chay node seed/index.js tay tren cluster.

## windows

- 2026-11-26 [gotcha] Git Bash doi path /etc/... thanh C:/Program Files/Git/...; dung MSYS_NO_PATHCONV=1 khi docker exec hoac kubectl exec voi path tuyet doi.
- 2026-11-26 [gotcha] Docker DB dev của ngx-e-commerce chạy port 55432 vì Postgres native chiếm 5432.
