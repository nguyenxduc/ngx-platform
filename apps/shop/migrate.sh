#!/bin/sh
# Job migrate (Sync hook, wave 1): migrate deploy roi cap role shop_app cho api/worker.
# Nam trong ConfigMap migrate-script (ten co hash), khong viet trong command cua Job:
# - kubelet mo rong $(VAR) va rut "$$" thanh "$" trong command; file mount thi khong.
# - Sua rieng hook thi ArgoCD van coi app la Synced (hook khong vao diff), auto-sync khong chay.
#   Sua file nay thi ten ConfigMap doi, app OutOfSync, auto-sync chay lai hook.
set -e
# Pod moi: kube-router can ~1s moi mo NetworkPolicy toi postgres; cho noi duoc roi migrate.
for _ in $(seq 1 30); do
  node -e 'require("net").connect(5432, "postgres").on("connect", () => process.exit(0)).on("error", () => process.exit(1))' && break
  sleep 1
done
node_modules/.bin/prisma migrate deploy
# Role shop_app cho api/worker: chi DML, khong DDL, khong dong vao _prisma_migrations.
# Default privileges phu bang do migration sau nay tao (owner postgres). Chay lai moi
# lan sync (idempotent).
case "${APP_DB_PASSWORD:-}" in
  "" | *[!0-9a-f]*) echo "shop-secrets thieu APP_DB_PASSWORD (hex): nguoi chay lai scripts/bootstrap.sh" >&2; exit 1 ;;
esac
[ "${#APP_DB_PASSWORD}" -ge 32 ] || { echo "APP_DB_PASSWORD qua ngan (can >= 32 ky tu hex)" >&2; exit 1; }
# Gui SCRAM verifier, khong gui mat khau: Postgres in ca cau lenh loi ra log (Loki).
VERIFIER=$(node -e '
  const c = require("crypto"), i = 4096, s = c.randomBytes(16);
  const k = c.pbkdf2Sync(process.env.APP_DB_PASSWORD, s, i, 32, "sha256");
  const h = (m) => c.createHmac("sha256", k).update(m).digest();
  const b = (x) => x.toString("base64");
  console.log("SCRAM-SHA-256$" + i + ":" + b(s) + "$" + b(c.createHash("sha256").update(h("Client Key")).digest()) + ":" + b(h("Server Key")));
')
node_modules/.bin/prisma db execute --stdin --schema prisma/schema.prisma <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'shop_app') THEN
    CREATE ROLE shop_app;
  END IF;
END
\$\$;
ALTER ROLE shop_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 50 PASSWORD '$VERIFIER';
-- Xoa setting rieng ma role tu dat (SQL injection co the ALTER ROLE chinh no).
ALTER ROLE shop_app RESET ALL;
REVOKE TEMPORARY, CONNECT ON DATABASE ecommerce FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
GRANT CONNECT ON DATABASE ecommerce TO shop_app;
GRANT USAGE ON SCHEMA public TO shop_app;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO shop_app;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO shop_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO shop_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO shop_app;
REVOKE ALL ON TABLE _prisma_migrations FROM shop_app;
SQL
# Tu kiem: shop_app dang nhap duoc thi hook moi xong, sync moi sang wave 2 (api/worker).
DATABASE_URL="$APP_DATABASE_URL" node_modules/.bin/prisma db execute --stdin --schema prisma/schema.prisma <<'SQL'
SELECT 1;
SQL
