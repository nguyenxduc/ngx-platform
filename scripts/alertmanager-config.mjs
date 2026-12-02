// Dung alertmanager.yaml tu scripts/alertmanager.yaml.tmpl va file env (scripts/alert-email.sh goi).
//   node scripts/alertmanager-config.mjs <file .env>   # in config ra stdout
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), "alertmanager.yaml.tmpl");
export const KEYS = ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "ALERT_EMAIL_TO"];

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
  return template.replace(/__([A-Z_]+)__/g, (m, k) => {
    if (!KEYS.includes(k)) throw new Error(`placeholder la: ${m}`);
    return JSON.stringify(env[k]);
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
