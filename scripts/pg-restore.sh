#!/usr/bin/env bash
# Restore DB shop tu mot ban backup trong PVC pg-backups (do CronJob pg-backup tao).
# NGUOI chay bang kubeconfig admin; agent-ro khong tao duoc pod (RBAC chan).
#   ./scripts/pg-restore.sh                                  # liet ke cac ban backup
#   ./scripts/pg-restore.sh ecommerce-20261201T193000Z.dump  # restore, GHI DE DB hien tai
set -euo pipefail
NS=shop
FILE="${1:-}"

if [ -z "$FILE" ]; then
  CMD='ls -lh /backups'
else
  # Ten file di vao lenh sh trong pod: chi nhan dung dang ten CronJob tao ra.
  [[ "$FILE" =~ ^ecommerce-[0-9]{8}T[0-9]{6}Z\.dump$ ]] || { echo "Ten file khong hop le: $FILE" >&2; exit 1; }
  echo "Restore $FILE vao DB ecommerce tren context '$(kubectl config current-context)': GHI DE du lieu hien tai. Go 'restore' de tiep tuc:"
  read -r ok
  [ "$ok" = restore ] || { echo "Huy."; exit 1; }
  # Pod moi: kube-router can ~1s moi mo NetworkPolicy toi postgres. Nhay don: shell trong pod mo $(seq).
  # shellcheck disable=SC2016
  WAIT='for i in $(seq 1 30); do pg_isready -h postgres -q -t 2 && break; sleep 1; done'
  # Doi archive ra SQL truoc (archive hong thi dung, chua dung toi DB). Roi xoa sach schema va
  # nap lai trong MOT transaction: bang/enum do migration sau ban dump tao cung bien mat
  # (--clean chi xoa object co trong dump). Loi bat ky -> rollback, DB giu nguyen.
  # Dung -c/-f: tai lieu psql chi bao dam -1 boc MOT transaction voi dang nay (da thu: SQL loi -> rollback).
  CMD="umask 077; $WAIT; pg_restore --no-owner -f /tmp/restore.sql /backups/$FILE && psql -h postgres -U postgres -d ecommerce -1 -v ON_ERROR_STOP=1 -q -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;' -f /tmp/restore.sql"
fi

[[ "${RESTORE_TIMEOUT_MIN:-30}" =~ ^[1-9][0-9]*$ ]] || { echo "RESTORE_TIMEOUT_MIN phai la so phut" >&2; exit 1; }
POD="pg-restore-$(date +%s)"
trap 'kubectl -n "$NS" delete pod "$POD" --ignore-not-found --wait=false > /dev/null' EXIT
kubectl -n "$NS" apply -f - <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: $POD
  labels:
    app: pg-backup # NetworkPolicy: duoc noi postgres
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 999
    runAsGroup: 999
    fsGroup: 999
    seccompProfile: { type: RuntimeDefault }
  containers:
    - name: restore
      # Cung digest voi apps/shop/pg-backup.yaml; giu >= 15.14 (psql \restrict chan meta-command trong dump).
      image: pgvector/pgvector:pg15@sha256:e0b617fffc06dd37323ee99873c7a8683f19f1dce34633670262b0113ce32638
      command: ["sh", "-c", "$CMD"]
      env:
        - name: PGPASSWORD
          valueFrom: { secretKeyRef: { name: shop-secrets, key: POSTGRES_PASSWORD } }
      resources:
        requests: { cpu: 50m, memory: 64Mi }
        limits: { memory: 512Mi }
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: { drop: ["ALL"] }
      volumeMounts:
        - { name: backups, mountPath: /backups, readOnly: true }
        - { name: tmp, mountPath: /tmp }
  volumes:
    - name: backups
      persistentVolumeClaim: { claimName: pg-backups, readOnly: true }
    - name: tmp
      # Ban SQL cua ca DB nam o day: gioi han de khong day dia node.
      emptyDir: { sizeLimit: 4Gi }
EOF

# Restore DB lon co the lau: RESTORE_TIMEOUT_MIN (mac dinh 30 phut).
phase=""
for _ in $(seq 1 $((${RESTORE_TIMEOUT_MIN:-30} * 12))); do
  phase=$(kubectl -n "$NS" get pod "$POD" -o jsonpath='{.status.phase}' || true)
  case "$phase" in Succeeded | Failed) break ;; esac
  sleep 5
done
kubectl -n "$NS" logs "$POD" || true
[ "$phase" = Succeeded ] || { echo "Pod ket thuc o trang thai '$phase'" >&2; exit 1; }
if [ -n "$FILE" ]; then
  # Ban dump truoc khi co role shop_app khong mang quyen cua no: api/worker bi "permission denied".
  echo "Xong. Sync lai app shop trong ArgoCD: hook migrate cap lai quyen cho role shop_app."
fi
