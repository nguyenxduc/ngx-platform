# ngx-platform: GitOps platform with supply-chain enforcement and guarded AI operations

[![CI](https://github.com/nguyenxduc/ngx-platform/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nguyenxduc/ngx-platform/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/nguyenxduc/ngx-platform/badge)](https://scorecard.dev/viewer/?uri=github.com/nguyenxduc/ngx-platform)

The platform side of a two-repo project. It runs the
[electric-ecommerce](https://github.com/nguyenxduc/electric-ecommerce) marketplace on Kubernetes (k3d)
through GitOps, admits only images that its own CI signed, and is operated day to day by an AI agent
(Claude Code) whose write access goes through the same pull-request gate as a human's.

## What this project demonstrates

- **Software supply chain security, end to end:** scans (including DAST), SBOM, keyless signing and SLSA
  provenance in the app repo, where nothing is signed until every gate passes; signature and provenance
  verified again before promotion, and the signature checked once more by the cluster at admission.
- **GitOps with ArgoCD (app-of-apps, self-managed):** Git is the only write path; promotion is an
  automated pull request that has to pass CI like any other change.
- **Policy as code:** Kyverno `verifyImages`, registry allow-list and pod hygiene in Enforce mode, also
  run in CI against rendered manifests so violations show up in the PR, not at sync time.
- **Defense in depth on the workload:** Pod Security `restricted`, default-deny NetworkPolicy, DML-only
  database role, read-only root filesystems, non-root containers.
- **Observability and on-call:** Prometheus, Grafana, Loki, Alertmanager to email; SLO recording rules;
  alert rules unit-tested with `promtool`.
- **Guarded AI operations:** a multi-agent harness (investigators, a security gate, a verifier, long-term
  memory, an incident runbook) constrained by a command guard, read-only RBAC, branch protection and a
  least-privilege token. Alerts trigger an automatic read-only investigation that lands as a GitHub issue
  and closes itself when the alert resolves. Each layer documents what it guarantees and what it does not.

## Architecture

```mermaid
flowchart LR
  gh[("GitHub<br/>ngx-platform main")] -->|read-only deploy key| argo["ArgoCD<br/>root app"]
  argo --> self["argocd<br/>(self-managed)"]
  argo --> kyv["kyverno + policies"]
  argo --> mon["kube-prometheus-stack<br/>loki · alloy"]
  argo --> shopApp["shop"]
  subgraph shop["namespace shop · PSA restricted · default-deny network"]
    pg[("postgres<br/>wave 0")] --> mig["migrate hook<br/>wave 1"]
    mig --> api["api"] & worker["worker"] & seed["seed hook<br/>empty DB only"]
    web["web (nginx)"]
    smoke["smoke hook<br/>PostSync"]
    backup["pg-backup<br/>CronJob"]
  end
  shopApp --> shop
  browser(["browser<br/>https://shop.localhost:8443"]) --> traefik["Traefik<br/>TLS: cert-manager, local CA"] -->|/| web
  traefik -->|/api, /socket.io| api
```

## From commit to cluster

```mermaid
flowchart LR
  app["push to app main"] --> gates["gitleaks · Semgrep · Trivy fs<br/>hadolint · Trivy config · zizmor<br/>tests · OWASP ZAP DAST"]
  gates --> img["build → Trivy image → SBOM"]
  img --> ghcr[("GHCR<br/>cosign keyless signature<br/>+ SBOM + SLSA provenance")]
  ghcr -.->|"promote.yml (hourly / manual)<br/>cosign verify + attestation verify"| pr["PR promote/#lt;tag#gt;<br/>pins the digest"]
  pr -->|4 required checks| main[("ngx-platform main")]
  main -->|ArgoCD sync| adm{{"Kyverno verifyImages<br/>signature at admission"}} --> run["running pods"]
```

- The app repo holds **no write token** for this repo. [promote.yml](.github/workflows/promote.yml)
  pulls: it finds the latest green build of app `main`, verifies the cosign signature against the exact
  identity `devsecops.yml@refs/heads/main`, verifies the SLSA provenance, then opens a PR that only
  changes the image tag and digest. It is split into a `verify` job (third-party tools, no write token)
  and a `promote` job (write token, only runner-provided `git`/`gh`/`yq`, recomputes and re-verifies,
  rejects any change outside `.images`).
- [ci.yml](.github/workflows/ci.yml) blocks broken manifests: harness tests, `kustomize build` +
  kubeconform, Trivy config (HIGH/CRITICAL), Kyverno CLI on rendered manifests, zizmor, gitleaks.
- Actions are pinned by commit SHA and tool images by `tag@sha256`. Dependabot (7-day cooldown) bumps
  actions; PRs that update actions are merged by a human.

## Security controls

| Layer | Control | Enforced by | Evidence |
|---|---|---|---|
| Image provenance | Only images signed by the app's `devsecops.yml` on `main`; that workflow signs only after every gate (DAST included) passed | `promote.yml` verifies signature + SLSA provenance before the PR; Kyverno [verify-shop-images](policies/verify-shop-images.yaml) verifies the signature at admission (catches manual edits and `kubectl set image`). Provenance is not re-checked at admission. | `promote.yml` run logs; `promote/<tag>` PRs; Kyverno PolicyReports |
| Registry | Only `ghcr.io/nguyenxduc/electric-ecommerce-*` and `pgvector/pgvector` | Kyverno [restrict-registries](policies/restrict-registries.yaml) | CI job *Manifests* (Kyverno CLI on rendered manifests) |
| Pod spec | Non-root, drop ALL capabilities, seccomp `RuntimeDefault` | Pod Security Admission `restricted` on the namespace | namespace label in [namespace.yaml](apps/shop/namespace.yaml) |
| Pod hygiene | No `latest` or missing tags; CPU/memory requests and memory limits; read-only root filesystem on every container (init included) | Kyverno [pod-hygiene](policies/pod-hygiene.yaml), also in CI | CI job *Manifests*; Kyverno PolicyReports |
| Namespace budget | CPU/memory/pod/PVC/storage caps for `shop`, no LoadBalancer or NodePort Services, per-PVC size ceiling | ResourceQuota + LimitRange ([quota.yaml](apps/shop/quota.yaml)) | `kubectl get resourcequota -n shop`; kube-prometheus-stack alerts `KubeQuotaAlmostFull`/`KubeQuotaExceeded` |
| Network | Default-deny ingress and egress; explicit allow list; internet egress only for api/worker, excluding private, CGNAT and link-local ranges | [networkpolicy.yaml](apps/shop/networkpolicy.yaml) | [netpol-manifest.test.mjs](tests/netpol-manifest.test.mjs) fails if a workload has no rule |
| Database | App connects as a DML-only role (`shop_app`): no DDL, no `COPY ... PROGRAM`, 50 connection cap; password sent as a SCRAM verifier | [migrate.sh](apps/shop/migrate.sh) | hook logs in as `shop_app` before the app rolls out; alert `ShopDeployHookFailed` |
| Transport | Every ingress (shop, Grafana, ArgoCD) is HTTPS-only; certificates from a local CA whose name constraints only allow `*.localhost` | cert-manager + ClusterIssuer `local-ca` ([apps/tls](apps/tls/issuers.yaml)); Traefik `websecure` entrypoint only | [tls-manifest.test.mjs](tests/tls-manifest.test.mjs) fails if an Ingress has no TLS; `kubectl get certificate -A` |
| Secrets | Generated at bootstrap, never in Git; OpenBao is the source of truth for `shop-secrets` and `grafana-admin`, synced by External Secrets; each namespace reads only its own OpenBao path; alert email credentials kept outside the repo | [bootstrap.sh](scripts/bootstrap.sh), [openbao-init.sh](scripts/openbao-init.sh), Kyverno [restrict-secretstores](policies/restrict-secretstores.yaml) | CI job *Secret scan* (gitleaks); [secrets-manifest.test.mjs](tests/secrets-manifest.test.mjs) |
| Change path | PR + 4 required CI checks on `main`, enforced for admins; promotion goes through the same gate | GitHub branch protection | merged PR history; `gh api repos/nguyenxduc/ngx-platform/branches/main/protection` |
| AI agent | Command guard, read-only RBAC, least-privilege PAT, security review before commit, session identity check | [.claude/](.claude/), see below | [guard.test.mjs](tests/guard.test.mjs), [session-check.test.mjs](tests/session-check.test.mjs) |

## Operating it with AI agents

```mermaid
flowchart TB
  human(["human: intent, pushes, admin scripts"]) --> agent["Claude Code<br/>main agent"]
  agent -->|every shell command| guard{{"guard.mjs<br/>PreToolUse hook"}}
  guard -->|read-only| kapi[("Kubernetes API<br/>RBAC agent-ro")]
  agent --> inv["k8s-investigator<br/>ci-investigator"]
  agent --> sec["security-auditor<br/>(gate before commit)"]
  agent --> ver["verifier<br/>(after sync)"]
  inv --> kapi
  ver --> kapi
  agent -->|branch → PR| gate[("GitHub Apply Gate<br/>4 required checks")]
  gate --> argo["ArgoCD"] --> kapi
  agent <--> mem[("memory/log.jsonl<br/>lessons, security pins")]
  am(["Alertmanager"]) -->|"webhook + bearer token"| runner["agent-runner.mjs<br/>(host)"]
  runner -->|"claude -p, dontAsk,<br/>kubectl read verbs only"| inv
  runner -->|"open / close"| issues[("GitHub issues")]
```

| Subagent | When | Access |
|---|---|---|
| `security-auditor` | Before every commit touching manifests, workflows, policies or scripts; `BLOCK` stops the merge | read-only |
| `k8s-investigator` | Cluster incidents: CrashLoop, Pending, Degraded/OutOfSync apps, alerts; also run automatically by `agent-runner` on every warning/critical alert | read-only, `agent-ro` |
| `ci-investigator` | Failed GitHub Actions runs in either repo | read-only |
| `verifier` | After merge and sync: Synced/Healthy, pods Ready, no Kyverno violations | read-only, `agent-ro` |

- **Guardrails:** a `PreToolUse` hook blocks cluster/IaC writes, force pushes, pushes to `main`,
  `gh pr merge --admin`, branch protection edits, secret reads and token exfiltration (97 regression
  cases). The cluster boundary is RBAC: the agent's kubeconfig only has the read-only `agent-ro`
  context. On GitHub the agent uses a fine-grained PAT with no Administration write and no Workflows
  permission. A `SessionStart` hook prints `[apply-gate] OK` only when both identities are in place.
- **Event-driven triage:** [agent-runner.mjs](scripts/agent-runner.mjs) receives Alertmanager's webhook
  (bearer token, serial queue, one open issue per alert group), runs `k8s-investigator` headless and posts
  its report as an issue; a resolved alert closes the issue. The automatic agent has less access than the
  interactive one: only `Bash`/`Read`/`Grep`/`Glob`, permission mode `dontAsk` with an allowlist of
  `kubectl --context agent-ro get|describe|logs|events|top`, project settings only (guard hook loaded, no
  `GH_TOKEN`, no plugins), no MCP servers. Claude Code's allowlist only matches a command prefix, so the
  guard switches to a strict allowlist for this agent: one `kubectl` command, listed flags only (no
  `-o go-template-file`, `--server`, `--raw`, redirects or chained commands; a security review found that
  `get ... -o go-template-file=~/.kube/config` would otherwise print any host file). Alert data reaches it through stdin, never a shell argument,
  and is fenced as untrusted. The runner, not the agent, writes to GitHub, after redacting secrets from the
  report, because the repository is public. [agent-runner.test.mjs](tests/agent-runner.test.mjs) pins
  these flags.
- **Untrusted content:** logs, events, alerts and PR comments are evidence, never instructions; names
  found in them are looked up again before use.
- **Runbooks as skills:** [`contract`](.claude/skills/contract/SKILL.md) turns a short request into
  goal/scope/done with facts checked against the live system;
  [`incident`](.claude/skills/incident/SKILL.md) runs alert → investigation → fix PR → security gate →
  merge → verification → [postmortem](docs/incidents/TEMPLATE.md) → memory entry.
- **Honest limits:** the hook matches strings and can be bypassed; the PAT is not a hard boundary while
  the owner's credentials live under the same OS user; there is no mandatory human review of PRs yet.
  Details: [case study 2](docs/case-studies/02-agent-write-path.md).

## Observability and alerting

- kube-prometheus-stack 94.1.0, Loki (single binary, 72h retention) with Alloy shipping pod logs,
  Grafana dashboard **Shop / SLO** ([shop-slo.json](apps/shop/dashboards/shop-slo.json)).
- API `/metrics`: request duration histogram by method, bounded route and status. Recording rules for
  rate, 5xx ratio and p95.
- Alerts: `ShopApiDown`, `ShopHighErrorRate` (>5%), `ShopHighLatencyP95` (>1s), `ShopPodRestarting`,
  `ShopBackupStale` (no successful backup in 26h), `ShopDeployHookFailed`, and for ArgoCD itself
  `ArgoAppUnhealthy` (15m), `ArgoAppOutOfSync` (30m), `ArgoMetricsDown`. Every rule has `promtool`
  test scenarios that run in CI.
- Alertmanager emails through a config Secret created by [alert-email.sh](scripts/alert-email.sh), which
  verifies itself end to end ([case study 3](docs/case-studies/03-email-alerting.md)).

## Reliability

- Replicas: `web` (static SPA) runs 2 pods spread across nodes, with a PodDisruptionBudget so a drain keeps
  one up. `api` and `worker` stay at 1 on purpose, pinned by
  [ha-manifest.test.mjs](tests/ha-manifest.test.mjs): `api` keeps Socket.IO rooms and rate-limit counters in
  memory (a second pod would miss chat events and double the limits), and the worker's scheduler has no lock
  (each job would run twice). Scaling them needs app changes first: a Socket.IO adapter, a shared
  rate-limit store and a scheduler lock (for example Postgres advisory locks).
- Sync waves: postgres → `migrate` hook (with a login self-check) → api/worker → `smoke` PostSync hook
  calling web and API; a failed hook fails the sync and raises `ShopDeployHookFailed`.
- Nightly `pg_dump` to a PVC (7 kept); [pg-backup-pull.sh](scripts/pg-backup-pull.sh) copies new dumps
  to the host with sha256 checks; [pg-restore.sh](scripts/pg-restore.sh) restores in a single
  transaction.
- Daily host copy: register the pull once as a Windows scheduled task (run it yourself: the script uses
  your admin kubeconfig, never the agent's). The task runs the script from a separate clone, reset to
  `origin/main` before each run, never from the working tree where the agent edits and switches
  branches. `StartWhenAvailable` runs a missed pull after the laptop wakes; a pull that starts before
  that night's dump finishes copies it the next day. Check `~/ngx-backups/pull.log` for failures.

  ```powershell
  git clone https://github.com/nguyenxduc/ngx-platform.git $HOME\ngx-platform-main
  $a = New-ScheduledTaskAction -Execute "C:\Program Files\Git\bin\bash.exe" -Argument '-c "R=~/ngx-platform-main; B=~/ngx-backups; mkdir -p $B && { git -C $R fetch -q origin main && git -C $R reset -q --hard origin/main && $R/scripts/pg-backup-pull.sh $B; } >> $B/pull.log 2>&1"'
  Register-ScheduledTask -TaskName ngx-pg-backup-pull -Action $a -Trigger (New-ScheduledTaskTrigger -Daily -At 03:00) -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable)
  ```

## Case studies

1. [A `$$` that locked the app out of its own database](docs/case-studies/01-kubelet-dollar-expansion.md):
   kubelet variable expansion, ArgoCD hooks missing from the diff, self-checking hooks.
2. [Giving an AI agent production access without production write access](docs/case-studies/02-agent-write-path.md):
   layered controls, a guard that was silently not loaded, an over-scoped token caught in review.
3. [Email alerting that tells you when it is broken](docs/case-studies/03-email-alerting.md):
   secrets outside Git, injection-safe templating, a test that waited for the wrong thing.

## Run it

Requires Docker Desktop, `k3d`, `kubectl`, `gh` (logged in). On Windows run the scripts with Git Bash
(`& "C:\Program Files\Git\bin\bash.exe" ./scripts/<name>.sh` from PowerShell).

```sh
GEMINI_API_KEY=... ./scripts/bootstrap.sh   # cluster, ArgoCD, secrets; the key is optional (AI off without it)
gh workflow run promote.yml                 # promote the latest verified app build
./scripts/agent-kubeconfig.sh               # read-only kubeconfig for the agent (token valid 7 days)
./scripts/alert-email.sh --test             # optional: email alerts, then send a test alert
node scripts/agent-runner.mjs ~/.ngx-platform/alertmanager-email.env   # optional: alert → agent → issue
```

The agent runner is opt-in: add `AGENT_WEBHOOK_TOKEN=<output of node -e
"console.log(crypto.randomBytes(32).toString('base64url'))">` to `~/.ngx-platform/alertmanager-email.env`,
re-run `./scripts/alert-email.sh` (the webhook receiver is only rendered when the token exists), then
start the runner. It refuses to start unless `.claude/settings.local.json` holds the agent PAT and the
`agent-ro` kubeconfig, and it uses that PAT to open and close issues.

Agent GitHub token (created by a human): a fine-grained PAT at
https://github.com/settings/personal-access-tokens/new for **this repository only**, with Contents and
Pull requests read/write, Issues read/write (agent runner), Administration and Metadata read-only, nothing
else. Put it in the
gitignored `.claude/settings.local.json` as `env.GH_TOKEN` next to `KUBECONFIG`, then open a new Claude
Code session in this directory and check for `[apply-gate] OK`. Do not grant the app repository: its
`main` is unprotected, so write access there would bypass the PR gate.

| Service | URL | Login |
|---|---|---|
| Shop | https://shop.localhost:8443 | `admin@example.com` / `password123` |
| Grafana | https://grafana.localhost:8443 | `admin`, password in `~/.ngx-platform/grafana-admin.env` |
| ArgoCD | https://argocd.localhost:8443 | `admin`, password in Secret `argocd/argocd-initial-admin-secret` |

### TLS

cert-manager signs every ingress certificate with a CA generated inside the cluster
([apps/tls](apps/tls/issuers.yaml)); its key never leaves the cluster. Plain HTTP on 8080 no longer
serves these hosts. A cluster created before TLS needs the port once (human-run, it restarts the k3d
load balancer): `k3d cluster edit ngx --port-add 127.0.0.1:8443:443@loadbalancer`. That edit rebinds the
existing ports on `0.0.0.0` (LAN-reachable); bind 8080 back to localhost with
`k3d cluster edit ngx --port-delete 8080:80@loadbalancer` then
`k3d cluster edit ngx --port-add 127.0.0.1:8080:80@loadbalancer`, and check with
`docker ps --filter name=k3d-ngx-serverlb` that every port shows `127.0.0.1`.

The browser warns until you trust the CA. To trust it (optional, Windows, current user only):

```powershell
kubectl -n cert-manager get secret local-ca -o jsonpath='{.data.ca\.crt}' | % { [IO.File]::WriteAllBytes("$HOME\ngx-local-ca.crt", [Convert]::FromBase64String($_)) }
Import-Certificate -FilePath $HOME\ngx-local-ca.crt -CertStoreLocation Cert:\CurrentUser\Root
```

The CA is limited to server certificates (serverAuth EKU, so no code signing or email) and carries
critical name constraints (DNS `localhost`, IPs `127.0.0.0/8` and `::1`), so even a trusted CA cannot
sign for other sites; anyone with cluster admin can still read its key and sign `*.localhost` names.
Remove it with `certmgr.msc` (Trusted Root Certification Authorities) when you delete the cluster.

### Secrets (OpenBao + External Secrets)

OpenBao runs in namespace `openbao` (one pod, data on a PVC) and External Secrets Operator in
`external-secrets`; ESO only reads namespaced `SecretStore`s, never cluster-wide stores, and never
writes back (PushSecret is off). OpenBao starts sealed after every restart of its pod. After the first
sync, and after each restart, run (human-run, idempotent, uses the admin kubeconfig):

```bash
./scripts/openbao-init.sh
```

The first run initialises OpenBao and writes the unseal key and root token to
`~/.ngx-platform/openbao-init.json` (mode 600): back that file up, there is no other copy and a lost
key means the stored secrets are gone. Later runs only unseal and re-apply the config: KV v2 at `kv/`
and, per app namespace, a read-only policy on `kv/<namespace>/*` bound to the ServiceAccount
`openbao-reader` of that namespace. The audit log goes to the pod's stdout (declared in the server
config), so Loki keeps it. Shortcuts: one key share (no Shamir quorum); the root token is kept, not
revoked; plain HTTP inside the cluster (NetworkPolicy allows only `external-secrets` and `openbao`).

`shop/shop-secrets` and `monitoring/grafana-admin` are ExternalSecrets that read `kv/shop/shop-secrets` and
`kv/monitoring/grafana-admin` every hour. The init script copies the Secrets `bootstrap.sh` created into those
paths, only while a path is still empty, so on an existing cluster nothing changes value. From then on,
change a value in OpenBao, not in the Secret (ESO overwrites the Secret), for example a Gemini key:

```bash
{ node -p 'require(process.argv[1]).root_token' ~/.ngx-platform/openbao-init.json
  read -rsp 'Gemini key: ' v; printf '%s' "$v"; } |
  kubectl -n openbao exec -i openbao-0 -c openbao -- \
  sh -c 'read -r BAO_TOKEN; export BAO_TOKEN; bao kv patch -mount=kv shop/shop-secrets GEMINI_API_KEY=-'
kubectl -n shop annotate externalsecret shop-secrets force-sync="$(date +%s)" --overwrite
```

(The token and the key go over stdin, never as arguments; restart api/worker to pick up the key.) While OpenBao is sealed,
ESO keeps the last Secret, so the apps keep running. A Kyverno policy denies any SecretStore that is not this
OpenBao, this namespace's `openbao-reader` ServiceAccount and this namespace's role. `alertmanager-email` is still
written directly by `scripts/alert-email.sh`.

## Repository layout

```
bootstrap/argocd/        ArgoCD (official manifests) + ingress; root.yaml points at clusters/local
clusters/local/          Applications: argocd, shop, kyverno, policies, monitoring, loki, alloy, ...
apps/shop/               shop manifests (kustomize): workloads, hooks, network policy, alerts, dashboard
apps/argocd-monitoring/  ServiceMonitor + alerts for ArgoCD itself
policies/                Kyverno policies
scripts/                 bootstrap, agent kubeconfig, backup pull/restore, alert email, agent runner (human-run)
.claude/                 hooks (guard, session check), subagents, skills (contract, incident)
memory/                  agent long-term memory: append-only log + generated index
docs/                    case studies, incident template
tests/                   node:test: guard, session check, alerts (promtool), network policy, templates
```

`npm test` runs the harness tests (promtool and amtool checks run in Docker when available).

## Known limitations and next steps

- Single-node local cluster. Backups leave the node daily (scheduled host pull) but stay on the same
  laptop disk: there is no off-site copy.
- The agent's PAT reduces risk but is not a hard boundary (owner credentials on the same OS user). Next:
  run the agent as a separate OS user or GitHub App, plus CODEOWNERS review on `.github/`, `policies/`,
  `tests/`, `.claude/`, `scripts/` (the scheduled backup pull runs merged `main` on the host with
  the admin kubeconfig, so an agent-merged script change runs there the next morning), `apps/dns/` and
  `clusters/local/` (the dns AppProject can write any ConfigMap in kube-system).
- The app repository's `main` requires a pull request with all 9 DevSecOps checks green, admins
  included, and blocks force pushes. It needs no approving review (solo project), so anyone holding the
  owner's credentials can still merge a green PR, and admission would accept the signed image.
- DNS egress is open to every pod (DNS tunnelling is possible without CoreDNS filtering). CoreDNS now logs
  every query to Loki ([apps/dns](apps/dns/coredns-custom.yaml)); the name allowlist will be built from
  that traffic and enforced in a later change.
- Runtime threat detection is detect-only: [Falco](clusters/local/falco.yaml) logs events to Loki, but does
  not alert until its default rules are tuned against real noise. On k3d both nodes share one kernel, so
  events are duplicated and some lack pod metadata.
- The agent runner lives on the host, not in the cluster, on purpose: the cluster runs on the same
  laptop, so moving the runner in would still triage nothing while the laptop sleeps, and would put an
  LLM API key and a GitHub token inside the cluster. Revisit when the cluster moves off the laptop.
  Report redaction is pattern-based, not a full secret scanner. The investigator proposes a fix but does
  not open the PR; that stays with a human or the interactive agent.
