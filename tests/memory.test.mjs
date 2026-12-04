import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, validate } from "../scripts/memory.mjs";

const ok = { kind: "gotcha", scope: "argocd", text: "PreSync hook runs before migrate" };

test("validate accepts a valid entry", () => {
  assert.equal(validate(ok), null);
});

test("validate rejects bad kind, scope, length, newlines", () => {
  assert.ok(validate({ ...ok, kind: "todo" }));
  assert.ok(validate({ ...ok, scope: "Arg CD" }));
  assert.ok(validate({ ...ok, text: "x".repeat(301) }));
  assert.ok(validate({ ...ok, text: "a\nb" }));
  assert.ok(validate({ ...ok, text: "   " }));
});

test("validate rejects secret-like text", () => {
  assert.ok(validate({ ...ok, text: "use password=hunter2 for db" }));
  assert.ok(validate({ ...ok, text: "token ghp_abcdefghijklmnopqrstuvwxyz123456" }));
  assert.ok(validate({ ...ok, text: "AKIAABCDEFGHIJKLMNOP" }));
});

test("INDEX: security pins first, gotchas before notes, newest first, capped at 10 entries", () => {
  const entries = [
    { ts: "2026-11-01T00:00:00Z", kind: "note", scope: "ci", text: "old note" },
    { ts: "2026-11-02T00:00:00Z", kind: "gotcha", scope: "ci", text: "gotcha" },
    { ts: "2026-11-03T00:00:00Z", kind: "note", scope: "ci", text: "new note" },
    { ts: "2026-11-04T00:00:00Z", kind: "security", scope: "k8s", text: "agent only uses context agent-ro" },
    ...Array.from({ length: 12 }, (_, i) => ({
      ts: `2026-10-${String(i + 10).padStart(2, "0")}T00:00:00Z`, kind: "note", scope: "shop", text: `n${i}`,
    })),
  ];
  const md = buildIndex(entries);
  assert.ok(md.indexOf("Security pins (1)") < md.indexOf("## ci"));
  assert.match(md, /\[k8s\] agent only uses context agent-ro/);
  const ci = md.slice(md.indexOf("## ci"), md.indexOf("## shop"));
  assert.ok(ci.indexOf("gotcha") < ci.indexOf("new note"));
  assert.ok(ci.indexOf("new note") < ci.indexOf("old note"));
  assert.match(md, /2 older entries/);
});

test("an empty INDEX is still valid", () => {
  assert.match(buildIndex([]), /Security pins \(0\)/);
});
