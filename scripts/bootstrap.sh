#!/usr/bin/env bash
# Dung cluster local tu so 0: k3d + registry, ArgoCD, credential repo, secret cua shop,
# Application goc. Chay lai nhieu lan van an toan (buoc nao co roi thi bo qua).
#
# NGUOI chay script nay, khong phai agent: no ghi thang vao cluster (hook guard.mjs
# chan cac lenh nay trong session agent). Sau bootstrap, moi thay doi di qua Git.
#
#   GEMINI_API_KEY=... ./scripts/bootstrap.sh     # key Gemini tuy chon (AI tat neu thieu)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="nguyenxduc/ngx-platform"
# Khoa deploy nam NGOAI repo, khong bao gio commit.
KEY_DIR="${NGX_KEY_DIR:-$HOME/.ngx-platform}"
KEY="$KEY_DIR/argocd_deploy_key"

need() { command -v "$1" >/dev/null || { echo "thieu lenh: $1" >&2; exit 1; }; }
for c in docker k3d kubectl gh ssh-keygen openssl; do need "$c"; done

echo "==> cluster"
if ! k3d cluster list ngx >/dev/null 2>&1; then
  k3d cluster create --config "$ROOT/k3d/cluster.yaml"
fi
kubectl config use-context k3d-ngx >/dev/null

echo "==> ArgoCD"
# Server-side: CRD cua ArgoCD qua lon cho client-side apply.
kubectl apply --server-side --force-conflicts -k "$ROOT/bootstrap/argocd" >/dev/null
kubectl -n argocd rollout status deploy/argocd-server --timeout=300s
kubectl -n argocd rollout status deploy/argocd-repo-server --timeout=300s

echo "==> credential repo (deploy key chi doc)"
if ! kubectl -n argocd get secret repo-ngx-platform >/dev/null 2>&1; then
  mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
  [ -f "$KEY" ] || ssh-keygen -t ed25519 -N "" -C "argocd-k3d-ngx" -f "$KEY" >/dev/null
  # Mac dinh gh tao deploy key read-only. Chi bo qua loi "da ton tai".
  if ! out="$(gh repo deploy-key add "$KEY.pub" --repo "$REPO" --title "argocd-k3d-ngx" 2>&1)"; then
    echo "$out" | grep -qi "already" || { echo "$out" >&2; exit 1; }
  fi
  # Tao + gan nhan trong mot lan apply: bi ngat giua chung thi lan sau van tao lai du.
  kubectl -n argocd create secret generic repo-ngx-platform --dry-run=client -o yaml \
    --from-literal=type=git \
    --from-literal=url="git@github.com:$REPO.git" \
    --from-file=sshPrivateKey="$KEY" |
    kubectl label --local -f - argocd.argoproj.io/secret-type=repository -o yaml |
    kubectl apply -f -
fi

echo "==> secret cua shop (sinh ngau nhien, khong nam trong Git)"
kubectl get ns shop >/dev/null 2>&1 || kubectl create ns shop
# Luu ban goc o $KEY_DIR (0600): POSTGRES_PASSWORD chi co hieu luc luc initdb, nen
# neu Secret bi xoa ma PVC con, phai tao lai DUNG mat khau cu. Doc tu file, khong
# dua secret vao tham so lenh (process khac doc duoc).
ENV_FILE="$KEY_DIR/shop-secrets.env"
if [ ! -f "$ENV_FILE" ]; then
  if kubectl -n shop get pvc data-postgres-0 >/dev/null 2>&1; then
    echo "PVC postgres con ma khong co $ENV_FILE: khong sinh mat khau moi (se lech voi DB). Khoi phuc file roi chay lai." >&2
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
# Role DB rieng cho api/worker (shop_app, chi DML, Job migrate tao): file tu ban cu thi bo sung.
if ! grep -q '^APP_DB_PASSWORD=' "$ENV_FILE"; then
  APP_PASS="$(openssl rand -hex 24)"
  printf 'APP_DB_PASSWORD=%s\nAPP_DATABASE_URL=postgresql://shop_app:%s@postgres:5432/ecommerce?schema=public\n' \
    "$APP_PASS" "$APP_PASS" >> "$ENV_FILE"
fi
if ! kubectl -n shop get secret shop-secrets >/dev/null 2>&1; then
  kubectl -n shop create secret generic shop-secrets --from-env-file="$ENV_FILE"
elif [ -z "$(kubectl -n shop get secret shop-secrets -o jsonpath='{.data.APP_DB_PASSWORD}')" ]; then
  # Secret co tu truoc: chi them 2 key APP_*, khong dung toi key khac (GEMINI_API_KEY co the da
  # sua tay). Patch qua file 0600, khong dua secret vao tham so lenh.
  PATCH="$(mktemp)"
  trap 'rm -f "$PATCH"' EXIT
  printf '{"stringData":{"APP_DB_PASSWORD":"%s","APP_DATABASE_URL":"%s"}}\n' \
    "$(sed -n 's/^APP_DB_PASSWORD=//p' "$ENV_FILE")" "$(sed -n 's/^APP_DATABASE_URL=//p' "$ENV_FILE")" > "$PATCH"
  kubectl -n shop patch secret shop-secrets --type merge --patch-file "$PATCH" >/dev/null
  echo "Da them APP_DB_PASSWORD, APP_DATABASE_URL vao shop-secrets"
fi

echo "==> admin Grafana (mat khau ngau nhien, khong nam trong Git)"
kubectl get ns monitoring >/dev/null 2>&1 || kubectl create ns monitoring
GRAFANA_ENV="$KEY_DIR/grafana-admin.env"
if [ ! -f "$GRAFANA_ENV" ]; then
  mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
  ( umask 077; printf 'admin-user=admin\nadmin-password=%s\n' "$(openssl rand -hex 16)" > "$GRAFANA_ENV" )
fi
if ! kubectl -n monitoring get secret grafana-admin >/dev/null 2>&1; then
  kubectl -n monitoring create secret generic grafana-admin --from-env-file="$GRAFANA_ENV"
fi

echo "==> Application goc"
kubectl apply -f "$ROOT/bootstrap/root.yaml"

cat <<MSG

Xong. ArgoCD sync tu GitHub ($REPO, nhanh main).
  Shop:   http://shop.localhost:8080
  ArgoCD:  http://argocd.localhost:8080  (user admin)
  Grafana: http://grafana.localhost:8080 (user admin, mat khau trong $GRAFANA_ENV)
  Mat khau ArgoCD: kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d
Image local: docker push localhost:5001/<ten>:<tag>, pod keo registry.localhost:5001/<ten>:<tag>.
MSG
