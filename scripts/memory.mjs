#!/usr/bin/env node
// Bộ nhớ dài hạn của agent: log.jsonl chỉ append, INDEX.md luôn sinh lại từ log.
//   node scripts/memory.mjs add <security|gotcha|note> <scope> "<nội dung>"
//   node scripts/memory.mjs index
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const KINDS = ["security", "gotcha", "note"];
const MAX_TEXT = 300;
const PER_SCOPE = 10;

// Bộ nhớ được commit vào Git: từ chối thứ trông giống secret.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i,
];

export function validate({ kind, scope, text }) {
  if (!KINDS.includes(kind)) return `kind phải là một trong: ${KINDS.join(", ")}`;
  if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(scope ?? "")) return "scope phải là slug chữ thường, ví dụ argocd, ci, shop";
  if (!text?.trim()) return "nội dung rỗng";
  if (text.length > MAX_TEXT) return `nội dung dài quá ${MAX_TEXT} ký tự`;
  if (text.includes("\n")) return "nội dung phải trên một dòng";
  if (SECRET_PATTERNS.some((re) => re.test(text))) return "nội dung trông giống secret, không lưu";
  return null;
}

export function readLog(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

export function buildIndex(entries) {
  const pins = entries.filter((e) => e.kind === "security");
  const byScope = new Map();
  for (const e of entries) {
    if (e.kind === "security") continue;
    if (!byScope.has(e.scope)) byScope.set(e.scope, []);
    byScope.get(e.scope).push(e);
  }
  const line = (e) => `- ${e.ts.slice(0, 10)} [${e.kind}] ${e.text}`;
  const out = [
    "# Memory INDEX",
    "",
    "<!-- Sinh tự động từ log.jsonl bằng `node scripts/memory.mjs index`. Không sửa tay. -->",
    "",
    `## Security pins (${pins.length}) — đọc trước mọi việc`,
    "",
    ...(pins.length ? pins.map((e) => `- [${e.scope}] ${e.text}`) : ["_Chưa có._"]),
  ];
  for (const scope of [...byScope.keys()].sort()) {
    const items = byScope.get(scope);
    // Gotcha xếp trước note; trong mỗi nhóm, mới nhất trước.
    items.sort((a, b) => (a.kind === b.kind ? b.ts.localeCompare(a.ts) : a.kind === "gotcha" ? -1 : 1));
    out.push("", `## ${scope}`, "", ...items.slice(0, PER_SCOPE).map(line));
    if (items.length > PER_SCOPE) out.push(`- … còn ${items.length - PER_SCOPE} mục cũ hơn trong log.jsonl`);
  }
  return out.join("\n") + "\n";
}

function main([cmd, ...args], dir = join(ROOT, "memory")) {
  const logFile = join(dir, "log.jsonl");
  if (cmd === "add") {
    const [kind, scope, ...rest] = args;
    const entry = { ts: new Date().toISOString(), kind, scope, text: rest.join(" ").trim() };
    const err = validate(entry);
    if (err) {
      console.error(`memory: ${err}`);
      process.exit(1);
    }
    appendFileSync(logFile, JSON.stringify(entry) + "\n");
  } else if (cmd !== "index") {
    console.error('dùng: memory.mjs add <security|gotcha|note> <scope> "<nội dung>" | memory.mjs index');
    process.exit(1);
  }
  writeFileSync(join(dir, "INDEX.md"), buildIndex(readLog(logFile)));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main(process.argv.slice(2));
