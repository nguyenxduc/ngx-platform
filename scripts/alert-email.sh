#!/usr/bin/env bash
# Bat gui alert qua email: tao/cap nhat Secret monitoring/alertmanager-email, Alertmanager dung lam
# config (alertmanagerSpec.configSecret). NGUOI chay bang kubeconfig admin, khong phai agent.
# Dia chi email va mat khau SMTP chi nam o $KEY_DIR/alertmanager-email.env (0600) va trong Secret,
# khong vao Git (repo public). Route/receiver o scripts/alertmanager.yaml.tmpl: sua thi chay lai.
#   ./scripts/alert-email.sh          # lan dau hoi SMTP (Gmail: App Password), lan sau dung lai file env
#   ./scripts/alert-email.sh --test   # them: doi Alertmanager nap config roi gui mot alert thu
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEY_DIR="${NGX_KEY_DIR:-$HOME/.ngx-platform}"
ENV_FILE="$KEY_DIR/alertmanager-email.env"
NS=monitoring
for c in kubectl node; do command -v "$c" >/dev/null || { echo "thieu lenh: $c" >&2; exit 1; }; done
# NTFS bo qua umask/chmod: chi thu muc duoi $HOME moi co ACL rieng cua user (goc o dia thi khong).
case "$KEY_DIR/" in
  "$HOME"/*) ;;
  *) echo "NGX_KEY_DIR phai nam duoi \$HOME ($HOME): file nay chua mat khau SMTP." >&2; exit 1 ;;
esac

if [ ! -f "$ENV_FILE" ]; then
  read -rp "SMTP host:port [smtp.gmail.com:587]: " host
  read -rp "Dia chi gui (tai khoan SMTP): " user
  # Gmail: bat xac minh 2 buoc roi tao App Password (16 ky tu); khong dung mat khau dang nhap.
  read -rsp "Mat khau SMTP / App Password (khong hien khi go): " pass
  echo
  read -rp "Gui alert toi [$user]: " to
  # Bo khoang trang lot vao khi dan; go host khong kem port thi dung 587 (STARTTLS).
  host="${host//[[:space:]]/}" user="${user//[[:space:]]/}" to="${to//[[:space:]]/}"
  host="${host:-smtp.gmail.com:587}"
  case "$host" in *:*) ;; *) host="$host:587" ;; esac
  mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
  (
    umask 077
    printf 'SMTP_HOST=%s\nSMTP_USER=%s\nSMTP_PASSWORD=%s\nALERT_EMAIL_TO=%s\n' \
      "$host" "$user" "${pass// /}" "${to:-$user}" > "$ENV_FILE"
  )
  # Kiem tra ngay: nhap sai thi xoa file, khong de lai file hong ma lan sau dung lai.
  node "$ROOT/scripts/alertmanager-config.mjs" "$ENV_FILE" >/dev/null \
    || { rm -f "$ENV_FILE"; echo "Chua luu gi: chay lai script de nhap lai." >&2; exit 1; }
fi

CFG="$(mktemp)"
trap 'rm -f "$CFG"' EXIT
chmod 600 "$CFG"
node "$ROOT/scripts/alertmanager-config.mjs" "$ENV_FILE" > "$CFG" \
  || { echo "Sua hoac xoa $(cygpath -w "$ENV_FILE" 2>/dev/null || echo "$ENV_FILE") roi chay lai." >&2; exit 1; }
echo "Ghi Secret $NS/alertmanager-email tren context '$(kubectl config current-context)'"
# Doc config tu file, khong dua secret vao tham so lenh. Server-side apply: khong luu ban sao
# config trong annotation last-applied.
kubectl -n "$NS" create secret generic alertmanager-email --from-file=alertmanager.yaml="$CFG" \
  --dry-run=client -o yaml | kubectl apply --server-side --field-manager=alert-email -f -

if [ "${1:-}" = --test ]; then
  POD=alertmanager-monitoring-kube-prometheus-alertmanager-0
  EXEC=(kubectl -n "$NS" exec "$POD" -c alertmanager --)
  # Doi Alertmanager nap config sau lan cuoi Secret doi noi dung (apply khong doi gi thi moc nay
  # giu nguyen), khong thi alert thu di bang config cu, mat khau cu. Hai moc cung dong ho cluster.
  changed="$(kubectl -n "$NS" get secret alertmanager-email \
    -o jsonpath='{.metadata.managedFields[?(@.manager=="alert-email")].time}')"
  changed="$(date -d "${changed:?khong doc duoc managedFields cua Secret}" +%s)"
  reloaded() { "${EXEC[@]}" wget -qO- http://localhost:9093/metrics 2>/dev/null \
    | awk '/^alertmanager_config_last_reload_success_timestamp_seconds/ {printf "%d", $2}' || true; }
  # Kubelet cap nhat Secret mount sau toi ~1-2 phut, roi config-reloader moi nap lai.
  for _ in $(seq 1 36); do [ "$(reloaded)" -ge "$changed" ] 2>/dev/null && break; sleep 5; done
  [ "$(reloaded)" -ge "$changed" ] 2>/dev/null \
    || { echo "Sau 3 phut Alertmanager chua nap config moi: xem log pod alertmanager." >&2; exit 1; }
  AM=("${EXEC[@]}" amtool --alertmanager.url=http://localhost:9093)
  "${AM[@]}" config show | grep -q 'name: email' \
    || { echo "Config dang chay khong co receiver email." >&2; exit 1; }
  "${AM[@]}" alert add NgxEmailTest severity=warning \
    --annotation=summary="Thu email alert tu ngx-platform" \
    --end="$(date -u -d '+10 minutes' +%Y-%m-%dT%H:%M:%SZ)"
  # group_wait 30s: sau ~45s lan gui dau da xong; loi SMTP chi nam trong log Alertmanager.
  echo "Da gui alert NgxEmailTest, doi 45s xem Alertmanager gui mail co loi khong..."
  sleep 45
  err="$(kubectl -n "$NS" logs "$POD" -c alertmanager --since=60s | grep NgxEmailTest | grep -o 'err="[^"]*' | tail -1 || true)"
  if [ -n "$err" ]; then
    err="${err#err=\"}"
    echo "Gui mail loi: ${err%\\}" >&2
    echo "535 = sai dia chi gui hoac App Password: xoa $(cygpath -w "$ENV_FILE" 2>/dev/null || echo "$ENV_FILE") roi chay lai." >&2
    exit 1
  fi
  echo "Khong thay loi gui: xem hop thu (ca Spam). Mail 'resolved' sau 10 phut."
fi
