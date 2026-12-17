#!/usr/bin/env bash
# Initialize, unseal and configure OpenBao (clusters/local/openbao.yaml). Idempotent: run it once after
# the first sync, and again after every cluster restart (OpenBao starts sealed; nothing syncs until then).
#
# A HUMAN runs this script, not the agent: it uses the admin kubeconfig and handles the unseal key and
# root token. They are written to ~/.ngx-platform/openbao-init.json (mode 600), never to Git or the cluster.
# Lose that file and every secret in OpenBao is lost with it: back it up somewhere off this laptop.
#
#   ./scripts/openbao-init.sh
#   ADMIN_KUBECONFIG=~/.kube/config ADMIN_CONTEXT=k3d-ngx ./scripts/openbao-init.sh
#
# Configures: kv-v2 at kv/, kubernetes auth, and per app namespace (the stdout audit device is declared in
# the server config, clusters/local/openbao.yaml)
# a policy <ns>-read (read kv/data/<ns>/*) and a role <ns> bound to ServiceAccount openbao-reader in <ns>
# with audience "openbao". ESO's SecretStore in each namespace logs in with that role. Finally it copies the
# Secrets bootstrap.sh created (SEEDED_SECRETS) into kv/<ns>/<name>, only where that path is still empty, and
# generates the S3 keys of the shop-db backups once (kv/shop/backup-s3, kv/objstore/s3).
set -euo pipefail

ADMIN_KUBECONFIG="${ADMIN_KUBECONFIG:-$HOME/.kube/config}"
ADMIN_CONTEXT="${ADMIN_CONTEXT:-k3d-ngx}"
INIT_FILE="${OPENBAO_INIT_FILE:-$HOME/.ngx-platform/openbao-init.json}"
APP_NAMESPACES="shop monitoring objstore"
# <namespace>/<Secret>: synced by an ExternalSecret from kv/<namespace>/<Secret> (apps/shop, apps/monitoring-secrets).
SEEDED_SECRETS="shop/shop-secrets monitoring/grafana-admin"

for c in kubectl node; do command -v "$c" >/dev/null || { echo "missing command: $c" >&2; exit 1; }; done
k() { kubectl --kubeconfig "$ADMIN_KUBECONFIG" --context "$ADMIN_CONTEXT" "$@"; }
# Run bao in the pod. stdin carries the secret (unseal key or token), never a command-line argument.
bao_exec() { k -n openbao exec -i openbao-0 -c openbao -- sh -ec "$1"; }
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=process.argv[1].split(".").reduce((o,p)=>o?.[p],JSON.parse(s));process.stdout.write(String(v??""))})' "$1"; }

k -n openbao wait --for=jsonpath='{.status.phase}'=Running pod/openbao-0 --timeout=180s >/dev/null
# bao status exits 2 when sealed: read the JSON either way.
status="$(bao_exec 'bao status -format=json' || true)"
[ -n "$status" ] || { echo "could not read bao status" >&2; exit 1; }

if [ "$(printf '%s' "$status" | json initialized)" != "true" ]; then
  if [ -e "$INIT_FILE" ]; then
    echo "$INIT_FILE exists but OpenBao is not initialized (new cluster?). Move the old file away, then rerun." >&2; exit 1
  fi
  tmp="$INIT_FILE.tmp"
  # Never delete it automatically: after a half-failed init it may hold the only copy of the unseal key.
  if [ -e "$tmp" ]; then
    echo "$tmp is left from a failed run and may hold the only unseal key: check it, move it to $INIT_FILE or delete it, then rerun." >&2; exit 1
  fi
  umask 077
  mkdir -p "$(dirname "$INIT_FILE")"
  # shortcut: 1 key share for a single-operator laptop; use 5 shares / threshold 3 held by different people in a team.
  bao_exec 'bao operator init -key-shares=1 -key-threshold=1 -format=json' > "$tmp" \
    || { echo "init failed; output kept in $tmp" >&2; exit 1; }
  [ -n "$(json unseal_keys_b64.0 < "$tmp")" ] || { echo "init returned no unseal key; output kept in $tmp" >&2; exit 1; }
  mv -f "$tmp" "$INIT_FILE"
  echo "initialized; unseal key and root token saved to $INIT_FILE"
  status="$(bao_exec 'bao status -format=json' || true)"
fi

[ -r "$INIT_FILE" ] || { echo "OpenBao is initialized but $INIT_FILE is missing: restore it from your backup." >&2; exit 1; }
if [ "$(printf '%s' "$status" | json sealed)" = "true" ]; then
  # key=- reads the value from stdin, so the key never appears in a process command line.
  json unseal_keys_b64.0 < "$INIT_FILE" | bao_exec 'bao write sys/unseal key=- >/dev/null'
  echo "unsealed"
fi

# Configuration, idempotent. The root token arrives on stdin and lives only in this shell's environment
# inside the pod for the run (visible to root on the node, not in any command line).
# shortcut: the root token is kept in $INIT_FILE and never revoked; in a team, revoke it after setup and
# use "bao operator generate-root" with the unseal key holders when it is needed again.
{ json root_token < "$INIT_FILE"; echo; } | bao_exec '
read -r BAO_TOKEN; export BAO_TOKEN
bao secrets list -format=json | grep -q "\"kv/\"" || bao secrets enable -path=kv -version=2 kv
bao auth list -format=json | grep -q "\"kubernetes/\"" || bao auth enable kubernetes
# In-cluster: OpenBao uses its own ServiceAccount token (system:auth-delegator) to review ESO tokens.
bao write auth/kubernetes/config kubernetes_host=https://kubernetes.default.svc >/dev/null
for ns in '"$APP_NAMESPACES"'; do
  printf "path \"kv/data/%s/*\" {\n  capabilities = [\"read\"]\n}\n" "$ns" | bao policy write "$ns-read" - >/dev/null
  bao write "auth/kubernetes/role/$ns" \
    bound_service_account_names=openbao-reader bound_service_account_namespaces="$ns" \
    audience=openbao token_policies="$ns-read" token_ttl=15m token_max_ttl=1h >/dev/null
  echo "role $ns: reads kv/$ns/* only"
done
'

# Copy the Secrets that bootstrap.sh created into OpenBao, once per path: -cas=0 only writes a path that does
# not exist yet, so a value already in OpenBao (the source of truth) is never overwritten. Values travel on
# stdin as JSON, never as arguments.
# kv_put_once <path>: write the JSON object on stdin to kv/<path> unless the path exists. Exit 3 if it exists.
kv_put_once() {
  { json root_token < "$INIT_FILE"; echo; cat; } | bao_exec "
read -r BAO_TOKEN; export BAO_TOKEN
if out=\$(bao kv put -mount=kv -cas=0 $1 - 2>&1); then echo 'kv/$1: written'
elif printf '%s' \"\$out\" | grep -q 'check-and-set'; then echo 'kv/$1: already in OpenBao, left as is'; exit 3
else printf '%s\n' \"\$out\" >&2; exit 1; fi"
}
secret_data() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const d=JSON.parse(s).data||{};const o={};for(const k in d)o[k]=Buffer.from(d[k],"base64").toString();process.stdout.write(JSON.stringify(o))})'; }
has_data() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let n=0;try{n=Object.keys(JSON.parse(s).data||{}).length}catch{}process.exit(n?0:1)})'; }
for s in $SEEDED_SECRETS; do
  ns="${s%%/*}" name="${s#*/}"
  # An empty object in OpenBao would make ESO empty the live Secret: copy only a Secret that has keys.
  k -n "$ns" get secret "$name" -o json 2>/dev/null | has_data \
    || { echo "kv/$s: no Secret $s with data in the cluster, nothing to copy"; continue; }
  k -n "$ns" get secret "$name" -o json | secret_data | kv_put_once "$s" || [ $? -eq 3 ]
done

# S3 keys for the shop-db backups: random, generated here once, stored for both sides (the CNPG ObjectStore in
# shop, the SeaweedFS identity file in objstore). They never leave this pipe except into OpenBao.
creds="$(node -e '
const c = require("crypto");
const id = "cnpg" + c.randomBytes(8).toString("hex"), key = c.randomBytes(30).toString("base64url");
const identity = { name: "cnpg", credentials: [{ accessKey: id, secretKey: key }], actions: ["Admin", "Read", "List", "Write", "Tagging"].map((a) => a + ":shop-db") };
process.stdout.write(JSON.stringify({ shop: { ACCESS_KEY_ID: id, ACCESS_SECRET_KEY: key },
  objstore: { "s3.json": JSON.stringify({ identities: [identity] }) } }));')"
pick() { node -e 'process.stdout.write(JSON.stringify(JSON.parse(require("fs").readFileSync(0,"utf8"))[process.argv[1]]))' "$1"; }
rc=0; printf '%s' "$creds" | pick shop | kv_put_once shop/backup-s3 || rc=$?
case $rc in
  0) printf '%s' "$creds" | pick objstore | kv_put_once objstore/s3 \
       || { echo "kv/objstore/s3 not written: delete kv/shop/backup-s3 and kv/objstore/s3, then rerun so both get the same keys." >&2; exit 1; } ;;
  3) { json root_token < "$INIT_FILE"; echo; } | bao_exec 'read -r BAO_TOKEN; export BAO_TOKEN; bao kv metadata get -mount=kv objstore/s3 >/dev/null 2>&1' \
       || { echo "kv/shop/backup-s3 exists but kv/objstore/s3 does not: delete kv/shop/backup-s3, then rerun." >&2; exit 1; } ;;
  *) exit 1 ;;
esac
unset creds
echo "OpenBao ready. ESO syncs the Secrets within an hour (README, Secrets: how to change a value or force a sync)."
