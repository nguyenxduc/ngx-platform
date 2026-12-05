import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// This repo is written in English only (code, comments, docs, alerts, memory). The letters below exist
// only in Vietnamese (a-breve, a/e/o-circumflex, d-stroke, o/u-horn, and the tone-marked vowels of
// Latin Extended Additional). Escaped so this file does not match itself. Vietnamese typed without
// diacritics is not caught.
const VIETNAMESE =
  /[\u0102\u0103\u00C2\u00E2\u0110\u0111\u00CA\u00EA\u00D4\u00F4\u01A0\u01A1\u01AF\u01B0\u1EA0-\u1EF9]/;

// shortcut: human-run scripts the agent's guard will not touch, still in Vietnamese. Delete each entry
// once its file is translated.
const PENDING = new Set([
  "scripts/agent-kubeconfig.sh",
  "scripts/alert-email.sh",
  "scripts/bootstrap.sh",
  "scripts/pg-backup-pull.sh",
  "scripts/pg-restore.sh",
]);

const root = fileURLToPath(new URL("..", import.meta.url));
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);

test("tracked files contain no Vietnamese text", () => {
  const hits = [];
  for (const file of tracked) {
    if (PENDING.has(file)) continue;
    const text = readFileSync(root + file, "utf8");
    if (text.includes("\0")) continue; // binary file
    text.split("\n").forEach((line, i) => {
      if (VIETNAMESE.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(hits, [], `Write in English. Vietnamese found:\n${hits.join("\n")}`);
});

test("the detector flags Vietnamese letters and passes English punctuation", () => {
  for (const s of ["\u0111\u01B0\u1EDDng", "L\u1EC7nh", "\u0110\u00C2\u01AF"]) assert.match(s, VIETNAMESE);
  assert.doesNotMatch("Café naïve — → ✓ ✗ … × [apply-gate] OK", VIETNAMESE);
});
