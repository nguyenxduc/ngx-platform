#!/usr/bin/env bash
# Turn on alert email: create/update Secret monitoring/alertmanager-email, which Alertmanager uses as
# its config (alertmanagerSpec.configSecret). A HUMAN runs this with the admin kubeconfig, not the agent.
# The email addresses and SMTP password live only in $KEY_DIR/alertmanager-email.env (0600) and in the Secret,
# never in Git (public repo). Route/receiver are in scripts/alertmanager.yaml.tmpl: rerun after editing it.
#   ./scripts/alert-email.sh          # first run asks for SMTP (Gmail: App Password), later runs reuse the env file
#   ./scripts/alert-email.sh --test   # also: wait for Alertmanager to load the config, then send a test alert
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEY_DIR="${NGX_KEY_DIR:-$HOME/.ngx-platform}"
ENV_FILE="$KEY_DIR/alertmanager-email.env"
NS=monitoring
for c in kubectl node; do command -v "$c" >/dev/null || { echo "missing command: $c" >&2; exit 1; }; done
# NTFS ignores umask/chmod: only folders under $HOME have a user-only ACL (a drive root does not).
case "$KEY_DIR/" in
  "$HOME"/*) ;;
  *) echo "NGX_KEY_DIR must be under \$HOME ($HOME): this file holds the SMTP password." >&2; exit 1 ;;
esac

if [ ! -f "$ENV_FILE" ]; then
  read -rp "SMTP host:port [smtp.gmail.com:587]: " host
  read -rp "Sender address (SMTP account): " user
  # Gmail: turn on 2-step verification, then create an App Password (16 characters); not the login password.
  read -rsp "SMTP password / App Password (hidden while typing): " pass
  echo
  read -rp "Send alerts to [$user]: " to
  # Strip whitespace picked up when pasting; a host typed without a port gets 587 (STARTTLS).
  host="${host//[[:space:]]/}" user="${user//[[:space:]]/}" to="${to//[[:space:]]/}"
  host="${host:-smtp.gmail.com:587}"
  case "$host" in *:*) ;; *) host="$host:587" ;; esac
  mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
  (
    umask 077
    printf 'SMTP_HOST=%s\nSMTP_USER=%s\nSMTP_PASSWORD=%s\nALERT_EMAIL_TO=%s\n' \
      "$host" "$user" "${pass// /}" "${to:-$user}" > "$ENV_FILE"
  )
  # Check right away: on bad input delete the file, so a broken file is not reused next time.
  node "$ROOT/scripts/alertmanager-config.mjs" "$ENV_FILE" >/dev/null \
    || { rm -f "$ENV_FILE"; echo "Nothing saved: rerun the script to enter it again." >&2; exit 1; }
fi

CFG="$(mktemp)"
trap 'rm -f "$CFG"' EXIT
chmod 600 "$CFG"
node "$ROOT/scripts/alertmanager-config.mjs" "$ENV_FILE" > "$CFG" \
  || { echo "Fix or delete $(cygpath -w "$ENV_FILE" 2>/dev/null || echo "$ENV_FILE") and rerun." >&2; exit 1; }
echo "Writing Secret $NS/alertmanager-email on context '$(kubectl config current-context)'"
# Read the config from a file, never pass the secret as a command argument. Server-side apply: no copy
# of the config is kept in the last-applied annotation.
kubectl -n "$NS" create secret generic alertmanager-email --from-file=alertmanager.yaml="$CFG" \
  --dry-run=client -o yaml | kubectl apply --server-side --field-manager=alert-email -f -

if [ "${1:-}" = --test ]; then
  POD=alertmanager-monitoring-kube-prometheus-alertmanager-0
  EXEC=(kubectl -n "$NS" exec "$POD" -c alertmanager --)
  # Wait until Alertmanager loads the config after the Secret's last content change (an apply that changes
  # nothing keeps this time), else the test alert goes out with the old config and old password. Both times use the cluster clock.
  changed="$(kubectl -n "$NS" get secret alertmanager-email \
    -o jsonpath='{.metadata.managedFields[?(@.manager=="alert-email")].time}')"
  changed="$(date -d "${changed:?could not read the Secret managedFields}" +%s)"
  reloaded() { "${EXEC[@]}" wget -qO- http://localhost:9093/metrics 2>/dev/null \
    | awk '/^alertmanager_config_last_reload_success_timestamp_seconds/ {printf "%d", $2}' || true; }
  # Kubelet updates a mounted Secret after up to ~1-2 minutes, then config-reloader reloads it.
  for _ in $(seq 1 36); do [ "$(reloaded)" -ge "$changed" ] 2>/dev/null && break; sleep 5; done
  [ "$(reloaded)" -ge "$changed" ] 2>/dev/null \
    || { echo "After 3 minutes Alertmanager has not loaded the new config: check the alertmanager pod log." >&2; exit 1; }
  AM=("${EXEC[@]}" amtool --alertmanager.url=http://localhost:9093)
  "${AM[@]}" config show | grep -q 'name: email' \
    || { echo "The running config has no email receiver." >&2; exit 1; }
  "${AM[@]}" alert add NgxEmailTest severity=warning \
    --annotation=summary="Test email alert from ngx-platform" \
    --end="$(date -u -d '+10 minutes' +%Y-%m-%dT%H:%M:%SZ)"
  # group_wait 30s: the first send is done after ~45s; SMTP errors only show in the Alertmanager log.
  echo "Sent alert NgxEmailTest, waiting 45s to see whether Alertmanager fails to send the mail..."
  sleep 45
  err="$(kubectl -n "$NS" logs "$POD" -c alertmanager --since=60s | grep NgxEmailTest | grep -o 'err="[^"]*' | tail -1 || true)"
  if [ -n "$err" ]; then
    err="${err#err=\"}"
    echo "Sending mail failed: ${err%\\}" >&2
    echo "535 = wrong sender address or App Password: delete $(cygpath -w "$ENV_FILE" 2>/dev/null || echo "$ENV_FILE") and rerun." >&2
    exit 1
  fi
  echo "No send error: check the inbox (Spam too). The 'resolved' mail arrives after 10 minutes."
fi
