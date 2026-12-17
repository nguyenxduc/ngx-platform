#!/usr/bin/env bash
# Build the local cluster from scratch: k3d + registry, ArgoCD, repo credential, shop secrets,
# root Application. Safe to rerun (steps already done are skipped).
#
# A HUMAN runs this script, not the agent: it writes straight to the cluster (the guard.mjs hook
# blocks these commands in an agent session). After bootstrap, every change goes through Git.
#
#   GEMINI_API_KEY=... ./scripts/bootstrap.sh     # optional Gemini key (AI is off without it)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="nguyenxduc/ngx-platform"
# The deploy key lives OUTSIDE the repo, never committed.
KEY_DIR="${NGX_KEY_DIR:-$HOME/.ngx-platform}"
KEY="$KEY_DIR/argocd_deploy_key"

need() { command -v "$1" >/dev/null || { echo "missing command: $1" >&2; exit 1; }; }
for c in docker k3d kubectl gh ssh-keygen openssl; do need "$c"; done

echo "==> cluster"
if ! k3d cluster list ngx >/dev/null 2>&1; then
  k3d cluster create --config "$ROOT/k3d/cluster.yaml"
fi
kubectl config use-context k3d-ngx >/dev/null

echo "==> ArgoCD"
# Server-side: the ArgoCD CRDs are too large for client-side apply.
kubectl apply --server-side --force-conflicts -k "$ROOT/bootstrap/argocd" >/dev/null
kubectl -n argocd rollout status deploy/argocd-server --timeout=300s
kubectl -n argocd rollout status deploy/argocd-repo-server --timeout=300s

echo "==> repo credential (read-only deploy key)"
if ! kubectl -n argocd get secret repo-ngx-platform >/dev/null 2>&1; then
  mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
  [ -f "$KEY" ] || ssh-keygen -t ed25519 -N "" -C "argocd-k3d-ngx" -f "$KEY" >/dev/null
  # gh creates a read-only deploy key by default. Only ignore the "already exists" error.
  if ! out="$(gh repo deploy-key add "$KEY.pub" --repo "$REPO" --title "argocd-k3d-ngx" 2>&1)"; then
    echo "$out" | grep -qi "already" || { echo "$out" >&2; exit 1; }
  fi
  # Create + label in one apply: if it is interrupted midway, the next run still creates it in full.
  kubectl -n argocd create secret generic repo-ngx-platform --dry-run=client -o yaml \
    --from-literal=type=git \
    --from-literal=url="git@github.com:$REPO.git" \
    --from-file=sshPrivateKey="$KEY" |
    kubectl label --local -f - argocd.argoproj.io/secret-type=repository -o yaml |
    kubectl apply -f -
fi

echo "==> shop secrets (random, not in Git)"
kubectl get ns shop >/dev/null 2>&1 || kubectl create ns shop
# Keep the original in $KEY_DIR (0600): POSTGRES_PASSWORD only takes effect at initdb, so
# if the Secret is deleted but the PVC remains, it must be recreated with the SAME old password. Read
# from a file, never pass secrets as command arguments (other processes can read them).
ENV_FILE="$KEY_DIR/shop-secrets.env"
if [ ! -f "$ENV_FILE" ]; then
  if kubectl -n shop get pvc data-postgres-0 >/dev/null 2>&1; then
    echo "The postgres PVC exists but $ENV_FILE is missing: not generating a new password (it would not match the DB). Restore the file and rerun." >&2
    exit 1
  fi
  mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
  PG_PASS="$(openssl rand -hex 24)"
  ( umask 077; cat > "$ENV_FILE" <<ENV
POSTGRES_PASSWORD=$PG_PASS
DATABASE_URL=postgresql://postgres:$PG_PASS@postgres:5432/ecommerce?schema=public
ACCESS_TOKEN_SECRET=$(openssl rand -hex 32)
GEMINI_API_KEY=${GEMINI_API_KEY:-}
ENV
  )
fi
# Separate DB role for api/worker (shop_app, DML only, created by the migrate Job): add it to files from older versions.
if ! grep -q '^APP_DB_PASSWORD=' "$ENV_FILE"; then
  APP_PASS="$(openssl rand -hex 24)"
  printf 'APP_DB_PASSWORD=%s\nAPP_DATABASE_URL=postgresql://shop_app:%s@postgres:5432/ecommerce?schema=public\n' \
    "$APP_PASS" "$APP_PASS" >> "$ENV_FILE"
fi
if ! kubectl -n shop get secret shop-secrets >/dev/null 2>&1; then
  kubectl -n shop create secret generic shop-secrets --from-env-file="$ENV_FILE"
elif [ -z "$(kubectl -n shop get secret shop-secrets -o jsonpath='{.data.APP_DB_PASSWORD}')" ]; then
  # Once ESO syncs shop-secrets from OpenBao, a key patched into the Secret is removed at the next sync.
  if kubectl -n shop get externalsecret shop-secrets >/dev/null 2>&1; then
    echo "shop-secrets is synced from OpenBao: add APP_DB_PASSWORD and APP_DATABASE_URL from $ENV_FILE to kv/shop/shop-secrets (README, Secrets)." >&2
    exit 1
  fi
  # The Secret already exists: only add the 2 APP_* keys, do not touch other keys (GEMINI_API_KEY may have been
  # edited by hand). Patch through a 0600 file, never pass secrets as command arguments.
  PATCH="$(mktemp)"
  trap 'rm -f "$PATCH"' EXIT
  printf '{"stringData":{"APP_DB_PASSWORD":"%s","APP_DATABASE_URL":"%s"}}\n' \
    "$(sed -n 's/^APP_DB_PASSWORD=//p' "$ENV_FILE")" "$(sed -n 's/^APP_DATABASE_URL=//p' "$ENV_FILE")" > "$PATCH"
  kubectl -n shop patch secret shop-secrets --type merge --patch-file "$PATCH" >/dev/null
  echo "Added APP_DB_PASSWORD, APP_DATABASE_URL to shop-secrets"
fi

echo "==> Grafana admin (random password, not in Git)"
kubectl get ns monitoring >/dev/null 2>&1 || kubectl create ns monitoring
GRAFANA_ENV="$KEY_DIR/grafana-admin.env"
if [ ! -f "$GRAFANA_ENV" ]; then
  mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
  ( umask 077; printf 'admin-user=admin\nadmin-password=%s\n' "$(openssl rand -hex 16)" > "$GRAFANA_ENV" )
fi
if ! kubectl -n monitoring get secret grafana-admin >/dev/null 2>&1; then
  kubectl -n monitoring create secret generic grafana-admin --from-env-file="$GRAFANA_ENV"
fi

echo "==> root Application"
kubectl apply -f "$ROOT/bootstrap/root.yaml"

cat <<MSG

Done. ArgoCD syncs from GitHub ($REPO, branch main).
  Shop:    https://shop.localhost:8443
  ArgoCD:  https://argocd.localhost:8443  (user admin)
  Grafana: https://grafana.localhost:8443 (user admin, password in $GRAFANA_ENV)
  TLS: certificates come from the cluster's local CA; the browser warns until you trust it (README, section TLS).
  Secrets: once ArgoCD has synced openbao, run ./scripts/openbao-init.sh (README, section Secrets).
  ArgoCD password: kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d
Local images: docker push localhost:5001/<name>:<tag>, pods pull registry.localhost:5001/<name>:<tag>.
MSG
