import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, validate } from "../scripts/memory.mjs";

const ok = { kind: "gotcha", scope: "argocd", text: "PreSync hook chạy trước migrate" };

test("validate nhận bản ghi hợp lệ", () => {
  assert.equal(validate(ok), null);
});

test("validate từ chối kind, scope, độ dài, xuống dòng", () => {
  assert.ok(validate({ ...ok, kind: "todo" }));
  assert.ok(validate({ ...ok, scope: "Arg CD" }));
  assert.ok(validate({ ...ok, text: "x".repeat(301) }));
  assert.ok(validate({ ...ok, text: "a\nb" }));
  assert.ok(validate({ ...ok, text: "   " }));
});

test("validate từ chối thứ giống secret", () => {
  assert.ok(validate({ ...ok, text: "dùng password=hunter2 cho db" }));
  assert.ok(validate({ ...ok, text: "token ghp_abcdefghijklmnopqrstuvwxyz123456" }));
  assert.ok(validate({ ...ok, text: "AKIAABCDEFGHIJKLMNOP" }));
});

test("INDEX: security pin lên đầu, gotcha trước note, mới trước cũ, cắt 10 mục", () => {
  const entries = [
    { ts: "2026-11-01T00:00:00Z", kind: "note", scope: "ci", text: "note cũ" },
    { ts: "2026-11-02T00:00:00Z", kind: "gotcha", scope: "ci", text: "gotcha" },
    { ts: "2026-11-03T00:00:00Z", kind: "note", scope: "ci", text: "note mới" },
    { ts: "2026-11-04T00:00:00Z", kind: "security", scope: "k8s", text: "agent chỉ dùng context agent-ro" },
    ...Array.from({ length: 12 }, (_, i) => ({
      ts: `2026-10-${String(i + 10).padStart(2, "0")}T00:00:00Z`, kind: "note", scope: "shop", text: `n${i}`,
    })),
  ];
  const md = buildIndex(entries);
  assert.ok(md.indexOf("Security pins (1)") < md.indexOf("## ci"));
  assert.match(md, /\[k8s\] agent chỉ dùng context agent-ro/);
  const ci = md.slice(md.indexOf("## ci"), md.indexOf("## shop"));
  assert.ok(ci.indexOf("gotcha") < ci.indexOf("note mới"));
  assert.ok(ci.indexOf("note mới") < ci.indexOf("note cũ"));
  assert.match(md, /còn 2 mục cũ hơn/);
});

test("INDEX rỗng vẫn hợp lệ", () => {
  assert.match(buildIndex([]), /Security pins \(0\)/);
});
