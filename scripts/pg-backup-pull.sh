#!/usr/bin/env bash
# shellcheck disable=SC2016 # lenh sh -c chay trong pod: $ phai mo rong o do, khong phai tren host
# Chep cac ban backup trong PVC pg-backups (do CronJob pg-backup tao) ra may host. PVC
# local-path nam tren node k3d: `k3d cluster delete` hay hong node la mat ca DB lan backup.
# NGUOI chay bang kubeconfig admin; agent-ro khong tao duoc pod (RBAC chan).
#   ./scripts/pg-backup-pull.sh [thu-muc]   # mac dinh $HOME/ngx-backups; chi chep ban chua co
# Restore tu ban tren host: dua file vao lai PVC truoc (chua co script), roi pg-restore.sh.
set -euo pipefail
NS=shop
DEST="${1:-$HOME/ngx-backups}"
umask 077 # dump chua du lieu nguoi dung (email, hash mat khau): chi chu may doc duoc
mkdir -p "$DEST"
# Dump lot vao working tree cua repo nao thi rat de bi commit: tu choi. Fail closed: git loi
# (dubious ownership, .git hong, thieu git) cung tu choi; chi cho qua khi git noi khong co repo nao.
if out=$(LC_ALL=C git -C "$DEST" rev-parse --git-dir 2>&1) || [[ "$out" != *"not a git repository (or any"* ]]; then
  echo "$DEST nam trong (hoac khong kiem duoc) git repo, chon thu muc khac" >&2
  exit 1
fi
find "$DEST" -maxdepth 1 -name 'ecommerce-*.dump.part' -delete # do lan chay truoc bi ngat

echo "Chep backup tu context '$(kubectl config current-context)' vao $DEST"
POD="pg-backup-pull-$(date +%s)"
trap 'kubectl -n "$NS" delete pod "$POD" --ignore-not-found --wait=false > /dev/null' EXIT
kubectl -n "$NS" apply -f - > /dev/null <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: $POD
  labels:
    app: pg-backup-pull # khong can mang (default-deny giu nguyen): kubectl exec di qua kubelet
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
      # Cung digest voi apps/shop/pg-backup.yaml (co sha256sum, cat; Kyverno cho qua).
      image: pgvector/pgvector:pg15@sha256:e0b617fffc06dd37323ee99873c7a8683f19f1dce34633670262b0113ce32638
      command: ["sleep", "1800"] # tran thoi gian chep; trap xoa pod khi script ket thuc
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

# Checksum tinh trong pod; chep qua exec cat (khong can tar, tranh loi duong dan C:\ cua kubectl cp).
# Chi file thuong (FIFO/symlink toi /dev/zero se treo hoac lam day dia host).
SUMS=$(kubectl -n "$NS" exec "$POD" -- sh -c 'cd /backups && for f in ecommerce-*.dump; do [ -f "$f" ] && [ ! -L "$f" ] && sha256sum "$f"; done; true')
new=0
while read -r sum name; do
  [ -n "$name" ] || continue
  # Ten file ghep vao duong dan local: chi nhan dung dang CronJob tao ra.
  [[ "$name" =~ ^ecommerce-[0-9]{8}T[0-9]{6}Z\.dump$ ]] || { printf 'Bo qua ten la: %q\n' "$name" >&2; continue; }
  [ -e "$DEST/$name" ] && continue
  # Duong dan di trong sh -c: Git Bash doi tham so dang /x cho exe Windows thanh C:/Program Files/Git/x.
  kubectl -n "$NS" exec "$POD" -- sh -c 'f="/backups/$1"; [ -f "$f" ] && [ ! -L "$f" ] && exec cat "$f"' sh "$name" > "$DEST/$name.part"
  got=$(sha256sum < "$DEST/$name.part" | cut -d' ' -f1)
  [ "$got" = "$sum" ] || { rm -f "$DEST/$name.part"; echo "Sai checksum: $name" >&2; exit 1; }
  mv "$DEST/$name.part" "$DEST/$name"
  echo "Da chep $name"
  new=$((new + 1))
done <<< "$SUMS"
echo "Xong: $new ban moi, $DEST co $(find "$DEST" -maxdepth 1 -name 'ecommerce-*.dump' | wc -l) ban."
