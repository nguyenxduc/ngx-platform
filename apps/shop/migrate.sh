#!/bin/sh
# Migrate Job (Sync hook, wave 1): runs migrate deploy, then sets up role shop_app for api/worker.
# Lives in ConfigMap migrate-script (hashed name) rather than in the Job's command:
# - kubelet expands $(VAR) and turns "$$" into "$" in command; a mounted file is left alone.
# - Changing only a hook leaves the app Synced in ArgoCD (hooks are not in the diff), so auto-sync does not run.
#   Changing this file renames the ConfigMap, the app goes OutOfSync and auto-sync reruns the hook.
set -e
# New pod: kube-router needs ~1s to open the NetworkPolicy to postgres; wait for a connection, then migrate.
for _ in $(seq 1 30); do
  node -e 'require("net").connect(5432, "postgres").on("connect", () => process.exit(0)).on("error", () => process.exit(1))' && break
  sleep 1
done
node_modules/.bin/prisma migrate deploy
# Role shop_app for api/worker: DML only, no DDL, no access to _prisma_migrations.
# Default privileges cover tables that later migrations create (owner postgres). Runs again on every
# sync (idempotent).
case "${APP_DB_PASSWORD:-}" in
  "" | *[!0-9a-f]*) echo "shop-secrets lacks APP_DB_PASSWORD (hex): a human must rerun scripts/bootstrap.sh" >&2; exit 1 ;;
esac
[ "${#APP_DB_PASSWORD}" -ge 32 ] || { echo "APP_DB_PASSWORD too short (needs >= 32 hex characters)" >&2; exit 1; }
# Send a SCRAM verifier, never the password: Postgres prints a failed statement in full to the log (Loki).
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
-- Clear per-role settings the role may have set on itself (SQL injection could ALTER ROLE itself).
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
# Self-check: the hook only finishes, and the sync only moves on to wave 2 (api/worker), once shop_app can log in.
DATABASE_URL="$APP_DATABASE_URL" node_modules/.bin/prisma db execute --stdin --schema prisma/schema.prisma <<'SQL'
SELECT 1;
SQL
