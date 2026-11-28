#!/usr/bin/env bash
# Sinh lai kubeconfig chi doc cho agent (ServiceAccount agent-ro), token moi han 7 ngay.
# File nam NGOAI repo; .claude/settings.local.json tro KUBECONFIG cua agent vao day.
#
# NGUOI chay script nay (hoac Task Scheduler), khong phai agent: no dung kubeconfig admin
# de xin token. Chay lai bao nhieu lan cung duoc, moi lan thay token moi.
#
#   ./scripts/agent-kubeconfig.sh
#   ADMIN_KUBECONFIG=~/.kube/config DURATION=24h ./scripts/agent-kubeconfig.sh
set -euo pipefail

ADMIN_KUBECONFIG="${ADMIN_KUBECONFIG:-$HOME/.kube/config}"
ADMIN_CONTEXT="${ADMIN_CONTEXT:-k3d-ngx}"
DURATION="${DURATION:-168h}"
OUT="${AGENT_KUBECONFIG:-$HOME/.ngx-platform/agent-ro.kubeconfig}"

# Luon chi ro kubeconfig admin: KUBECONFIG trong moi truong co the dang tro vao file agent-ro.
k() { kubectl --kubeconfig "$ADMIN_KUBECONFIG" --context "$ADMIN_CONTEXT" "$@"; }

cluster="$(k config view --minify -o jsonpath='{.contexts[0].context.cluster}')"
server="$(k config view --raw --minify -o jsonpath='{.clusters[0].cluster.server}')"
ca="$(k config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')"
token="$(k -n platform-agent create token agent-ro --duration="$DURATION")"
[ -n "$server" ] && [ -n "$ca" ] && [ -n "$token" ] || { echo "khong lay duoc server/CA/token" >&2; exit 1; }

umask 077
mkdir -p "$(dirname "$OUT")"
# Ten tam khop *.kubeconfig trong .gitignore; trap xoa file tam (co token) khi loi giua chung.
tmp="$(mktemp "$(dirname "$OUT")/.tmp-XXXXXX.kubeconfig")"
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" <<EOF
apiVersion: v1
kind: Config
clusters:
- name: $cluster
  cluster:
    server: $server
    certificate-authority-data: $ca
users:
- name: agent-ro
  user:
    token: $token
contexts:
- name: agent-ro
  context:
    cluster: $cluster
    user: agent-ro
current-context: agent-ro
EOF
# Kiem tra truoc khi thay: token phai doc duoc, va khong co quyen nao vuot read-only.
kubectl --kubeconfig "$tmp" --context agent-ro get ns >/dev/null
set -f  # $perm tach thanh verb + resource; khong de "* *" bung thanh ten file
for perm in "get secrets" "create pods/exec" "delete pods" "* *"; do
  if kubectl --kubeconfig "$tmp" --context agent-ro auth can-i $perm -A >/dev/null 2>&1; then
    echo "agent-ro co quyen '$perm': RBAC sai, khong ghi file" >&2; exit 1
  fi
done
mv -f "$tmp" "$OUT"
trap - EXIT
echo "da ghi $OUT (token han $DURATION)"
