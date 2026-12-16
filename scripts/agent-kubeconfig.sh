#!/usr/bin/env bash
# Regenerate the read-only kubeconfig for the agent (ServiceAccount agent-ro); each new token is valid 7 days.
# The file lives OUTSIDE the repo; .claude/settings.local.json points the agent's KUBECONFIG here.
#
# A HUMAN runs this script (or Task Scheduler), not the agent: it uses the admin kubeconfig
# to request the token. Safe to rerun any number of times; each run replaces the token.
#
#   ./scripts/agent-kubeconfig.sh
#   ADMIN_KUBECONFIG=~/.kube/config DURATION=24h ./scripts/agent-kubeconfig.sh
set -euo pipefail

ADMIN_KUBECONFIG="${ADMIN_KUBECONFIG:-$HOME/.kube/config}"
ADMIN_CONTEXT="${ADMIN_CONTEXT:-k3d-ngx}"
DURATION="${DURATION:-168h}"
OUT="${AGENT_KUBECONFIG:-$HOME/.ngx-platform/agent-ro.kubeconfig}"

# Always name the admin kubeconfig: KUBECONFIG in the environment may point at the agent-ro file.
k() { kubectl --kubeconfig "$ADMIN_KUBECONFIG" --context "$ADMIN_CONTEXT" "$@"; }

cluster="$(k config view --minify -o jsonpath='{.contexts[0].context.cluster}')"
server="$(k config view --raw --minify -o jsonpath='{.clusters[0].cluster.server}')"
ca="$(k config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')"
token="$(k -n platform-agent create token agent-ro --duration="$DURATION")"
[ -n "$server" ] && [ -n "$ca" ] && [ -n "$token" ] || { echo "could not get server/CA/token" >&2; exit 1; }

umask 077
mkdir -p "$(dirname "$OUT")"
# Temp name matches *.kubeconfig in .gitignore; the trap deletes the temp file (it holds a token) if the script fails midway.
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
# Check before replacing: the token must be able to read, and must have no permission beyond read-only.
kubectl --kubeconfig "$tmp" --context agent-ro get ns >/dev/null
set -f  # $perm splits into verb + resource; do not let "* *" expand into file names
for perm in "get secrets" "create pods/exec" "delete pods" "* *"; do
  if kubectl --kubeconfig "$tmp" --context agent-ro auth can-i $perm -A >/dev/null 2>&1; then
    echo "agent-ro has permission '$perm': RBAC is wrong, not writing the file" >&2; exit 1
  fi
done
mv -f "$tmp" "$OUT"
trap - EXIT
echo "wrote $OUT (token valid for $DURATION)"
