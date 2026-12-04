#!/usr/bin/env node
// The agent's long-term memory: log.jsonl is append-only, INDEX.md is always regenerated from the log.
//   node scripts/memory.mjs add <security|gotcha|note> <scope> "<text>"
//   node scripts/memory.mjs index
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const KINDS = ["security", "gotcha", "note"];
const MAX_TEXT = 300;
const PER_SCOPE = 10;

// Memory is committed to Git: reject anything that looks like a secret.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i,
];

export function validate({ kind, scope, text }) {
  if (!KINDS.includes(kind)) return `kind must be one of: ${KINDS.join(", ")}`;
  if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(scope ?? "")) return "scope must be a lower-case slug, e.g. argocd, ci, shop";
  if (!text?.trim()) return "empty text";
  if (text.length > MAX_TEXT) return `text longer than ${MAX_TEXT} characters`;
  if (text.includes("\n")) return "text must be a single line";
  if (SECRET_PATTERNS.some((re) => re.test(text))) return "text looks like a secret, not saved";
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
    "<!-- Generated from log.jsonl by `node scripts/memory.mjs index`. Do not edit by hand. -->",
    "",
    `## Security pins (${pins.length}) — read before anything else`,
    "",
    ...(pins.length ? pins.map((e) => `- [${e.scope}] ${e.text}`) : ["_None yet._"]),
  ];
  for (const scope of [...byScope.keys()].sort()) {
    const items = byScope.get(scope);
    // Gotchas before notes; newest first within each group.
    items.sort((a, b) => (a.kind === b.kind ? b.ts.localeCompare(a.ts) : a.kind === "gotcha" ? -1 : 1));
    out.push("", `## ${scope}`, "", ...items.slice(0, PER_SCOPE).map(line));
    if (items.length > PER_SCOPE) out.push(`- … ${items.length - PER_SCOPE} older entries in log.jsonl`);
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
    console.error('usage: memory.mjs add <security|gotcha|note> <scope> "<text>" | memory.mjs index');
    process.exit(1);
  }
  writeFileSync(join(dir, "INDEX.md"), buildIndex(readLog(logFile)));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main(process.argv.slice(2));
