#!/usr/bin/env bash
# shellcheck disable=SC2016 # the sh -c commands run in the pod: $ must expand there, not on the host
# Copy the backups in PVC pg-backups (made by CronJob pg-backup) to the host. The PVC is
# local-path on a k3d node: `k3d cluster delete` or a broken node loses both the DB and the backups.
# A HUMAN runs this with the admin kubeconfig; agent-ro cannot create pods (RBAC blocks it).
#   ./scripts/pg-backup-pull.sh [dir]   # default $HOME/ngx-backups; only copies backups not there yet
# Restore from a host copy: put the file back into the PVC first (no script yet), then pg-restore.sh.
set -euo pipefail
NS=shop
DEST="${1:-$HOME/ngx-backups}"
umask 077 # dumps hold user data (emails, password hashes): readable by the machine owner only
mkdir -p "$DEST"
# A dump that lands in some repo's working tree is easy to commit: refuse. Fail closed: a git error
# (dubious ownership, broken .git, no git) also refuses; only go on when git says there is no repo.
if out=$(LC_ALL=C git -C "$DEST" rev-parse --git-dir 2>&1) || [[ "$out" != *"not a git repository (or any"* ]]; then
  echo "$DEST is inside a git repo (or could not be checked), choose another folder" >&2
  exit 1
fi
find "$DEST" -maxdepth 1 -name 'ecommerce-*.dump.part' -delete # left over from an interrupted run

echo "Copying backups from context '$(kubectl config current-context)' to $DEST"
POD="pg-backup-pull-$(date +%s)"
trap 'kubectl -n "$NS" delete pod "$POD" --ignore-not-found --wait=false > /dev/null' EXIT
kubectl -n "$NS" apply -f - > /dev/null <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: $POD
  labels:
    app: pg-backup-pull # needs no network (default-deny stays): kubectl exec goes through the kubelet
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 999
    runAsGroup: 999
    seccompProfile: { type: RuntimeDefault }
  containers:
    - name: pull
      # Same digest as apps/shop/pg-backup.yaml (has sha256sum, cat; Kyverno admits it).
      image: pgvector/pgvector:pg15@sha256:e0b617fffc06dd37323ee99873c7a8683f19f1dce34633670262b0113ce32638
      command: ["sleep", "1800"] # caps the copy time; the trap deletes the pod when the script ends
      resources:
        requests: { cpu: 10m, memory: 16Mi }
        limits: { memory: 64Mi }
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: { drop: ["ALL"] }
      volumeMounts:
        - { name: backups, mountPath: /backups, readOnly: true }
  volumes:
    - name: backups
      persistentVolumeClaim: { claimName: pg-backups, readOnly: true }
EOF
kubectl -n "$NS" wait --for=condition=Ready "pod/$POD" --timeout=300s > /dev/null

# Checksums are computed in the pod; copy through exec cat (no tar needed, avoids kubectl cp's C:\ path bug).
# Regular files only (a FIFO or a symlink to /dev/zero would hang or fill the host disk).
SUMS=$(kubectl -n "$NS" exec "$POD" -- sh -c 'cd /backups && for f in ecommerce-*.dump; do [ -f "$f" ] && [ ! -L "$f" ] && sha256sum "$f"; done; true')
new=0
while read -r sum name; do
  [ -n "$name" ] || continue
  # The file name goes into a local path: only accept the exact form the CronJob creates.
  [[ "$name" =~ ^ecommerce-[0-9]{8}T[0-9]{6}Z\.dump$ ]] || { printf 'Skipping unexpected name: %q\n' "$name" >&2; continue; }
  [ -e "$DEST/$name" ] && continue
  # Path passed inside sh -c: Git Bash rewrites /x-style arguments to Windows exes into C:/Program Files/Git/x.
  kubectl -n "$NS" exec "$POD" -- sh -c 'f="/backups/$1"; [ -f "$f" ] && [ ! -L "$f" ] && exec cat "$f"' sh "$name" > "$DEST/$name.part"
  got=$(sha256sum < "$DEST/$name.part" | cut -d' ' -f1)
  [ "$got" = "$sum" ] || { rm -f "$DEST/$name.part"; echo "Checksum mismatch: $name" >&2; exit 1; }
  mv "$DEST/$name.part" "$DEST/$name"
  echo "Copied $name"
  new=$((new + 1))
done <<< "$SUMS"
echo "Done: $new new, $DEST has $(find "$DEST" -maxdepth 1 -name 'ecommerce-*.dump' | wc -l) backups."
