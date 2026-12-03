// Dung alertmanager.yaml tu scripts/alertmanager.yaml.tmpl va file env (scripts/alert-email.sh goi).
//   node scripts/alertmanager-config.mjs <file .env>   # in config ra stdout
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), "alertmanager.yaml.tmpl");
export const KEYS = ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "ALERT_EMAIL_TO"];
// Tuy chon: token Bearer cho webhook toi scripts/agent-runner.mjs. Khong co thi render bo khoi webhook, chi gui email.
// Tao: node -e "console.log(crypto.randomBytes(32).toString('base64url'))"
export const TOKEN_RE = /^[\w-]{32,}$/;
const WEBHOOK = /^ *# agent-webhook start[\s\S]*?^ *# agent-webhook end.*\n/m;

export function parseEnv(text) {
  return Object.fromEntries(
    text
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}

// Gia tri thay vao bang JSON.stringify: chuoi JSON la scalar YAML hop le, khong chen duoc key moi.
export function render(env, template = readFileSync(TEMPLATE, "utf8")) {
  for (const k of KEYS) if (!env[k]) throw new Error(`thieu ${k}`);
  if (!/^[\w.-]+:\d+$/.test(env.SMTP_HOST)) throw new Error("SMTP_HOST phai dang host:port (vd smtp.gmail.com:587)");
  for (const k of ["SMTP_USER", "ALERT_EMAIL_TO"])
    if (!/^[^\s@]+@[^\s@]+$/.test(env[k])) throw new Error(`${k} khong phai dia chi email`);
  const token = env.AGENT_WEBHOOK_TOKEN;
  if (token && !TOKEN_RE.test(token)) throw new Error("AGENT_WEBHOOK_TOKEN phai >= 32 ky tu [A-Za-z0-9_-]");
  const values = Object.fromEntries(KEYS.map((k) => [k, env[k]]));
  if (token) values.AGENT_WEBHOOK_TOKEN = token;
  else template = template.replace(WEBHOOK, "");
  return template.replace(/__([A-Z_]+)__/g, (m, k) => {
    if (!(k in values)) throw new Error(`placeholder la: ${m}`);
    return JSON.stringify(values[k]);
  });
}

function main([file]) {
  if (!file) {
    console.error("dung: node scripts/alertmanager-config.mjs <file .env>");
    process.exit(2);
  }
  try {
    process.stdout.write(render(parseEnv(readFileSync(file, "utf8"))));
  } catch (e) {
    console.error(`alertmanager-config: ${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main(process.argv.slice(2));
