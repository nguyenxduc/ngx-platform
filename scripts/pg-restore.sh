#!/usr/bin/env bash
# Restore the shop DB from a backup in PVC pg-backups (made by CronJob pg-backup).
# A HUMAN runs this with the admin kubeconfig; agent-ro cannot create pods (RBAC blocks it).
#   ./scripts/pg-restore.sh                                  # list the backups
#   ./scripts/pg-restore.sh ecommerce-20261201T193000Z.dump  # restore, OVERWRITES the current DB
set -euo pipefail
NS=shop
FILE="${1:-}"

if [ -z "$FILE" ]; then
  CMD='ls -lh /backups'
else
  # The file name goes into the sh command in the pod: only accept the exact name form the CronJob creates.
  [[ "$FILE" =~ ^ecommerce-[0-9]{8}T[0-9]{6}Z\.dump$ ]] || { echo "Invalid file name: $FILE" >&2; exit 1; }
  echo "Restore $FILE into DB ecommerce on context '$(kubectl config current-context)': OVERWRITES the current data. Type 'restore' to continue:"
  read -r ok
  [ "$ok" = restore ] || { echo "Cancelled."; exit 1; }
  # New pod: kube-router needs ~1s before it opens the NetworkPolicy to postgres. Single quotes: the pod's shell expands $(seq).
  # shellcheck disable=SC2016
  WAIT='for i in $(seq 1 30); do pg_isready -h postgres -q -t 2 && break; sleep 1; done'
  # Convert the archive to SQL first (a broken archive stops here, before the DB is touched). Then drop the schema and
  # reload in ONE transaction: tables/enums created by migrations after the dump disappear too
  # (--clean only drops objects that are in the dump). Any error -> rollback, the DB stays as it was.
  # Use -c/-f: the psql docs only guarantee that -1 wraps ONE transaction in this form (tested: SQL error -> rollback).
  CMD="umask 077; $WAIT; pg_restore --no-owner -f /tmp/restore.sql /backups/$FILE && psql -h postgres -U postgres -d ecommerce -1 -v ON_ERROR_STOP=1 -q -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;' -f /tmp/restore.sql"
fi

[[ "${RESTORE_TIMEOUT_MIN:-30}" =~ ^[1-9][0-9]*$ ]] || { echo "RESTORE_TIMEOUT_MIN must be a number of minutes" >&2; exit 1; }
POD="pg-restore-$(date +%s)"
trap 'kubectl -n "$NS" delete pod "$POD" --ignore-not-found --wait=false > /dev/null' EXIT
kubectl -n "$NS" apply -f - <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: $POD
  labels:
    app: pg-backup # NetworkPolicy: allowed to reach postgres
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
      # Same digest as apps/shop/pg-backup.yaml; keep >= 15.14 (psql \restrict blocks meta-commands in the dump).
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
      # The SQL copy of the whole DB lives here: limited so it cannot fill the node disk.
      emptyDir: { sizeLimit: 4Gi }
EOF

# A large DB restore can take a while: RESTORE_TIMEOUT_MIN (default 30 minutes).
phase=""
for _ in $(seq 1 $((${RESTORE_TIMEOUT_MIN:-30} * 12))); do
  phase=$(kubectl -n "$NS" get pod "$POD" -o jsonpath='{.status.phase}' || true)
  case "$phase" in Succeeded | Failed) break ;; esac
  sleep 5
done
kubectl -n "$NS" logs "$POD" || true
[ "$phase" = Succeeded ] || { echo "Pod ended in phase '$phase'" >&2; exit 1; }
if [ -n "$FILE" ]; then
  # A dump taken before the shop_app role existed carries no grants for it: api/worker get "permission denied".
  echo "Done. Sync the shop app in ArgoCD again: the migrate hook grants the shop_app role its permissions again."
fi
