import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Kiểm tĩnh manifest RBAC của agent: chạy trong CI để không thêm quyền ghi/đọc secret vào agent-ro.
// Bỏ dòng comment để chữ "secrets" trong lời giải thích không bị tính là quyền.
const rbac = readFileSync(fileURLToPath(new URL("../apps/platform-rbac/rbac.yaml", import.meta.url)), "utf8")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("#"))
  .join("\n");
const app = readFileSync(fileURLToPath(new URL("../clusters/local/platform-rbac.yaml", import.meta.url)), "utf8");

test("ClusterRole agent-ro không có wildcard, secret, exec", () => {
  assert.doesNotMatch(rbac, /resources:\s*\["\*"\]/, "không được dùng resources: [\"*\"]");
  assert.doesNotMatch(rbac, /verbs:\s*\[[^\]]*\*/, "không được dùng verbs *");
  assert.doesNotMatch(rbac, /\bsecrets?\b/, "agent-ro không được có quyền trên secret");
  assert.doesNotMatch(rbac, /pods\/exec/, "agent-ro không được exec");
  assert.doesNotMatch(rbac, /cluster-admin/, "không được bind cluster-admin");
});

test("mọi roleRef trong apps/platform-rbac trỏ tới agent-ro", () => {
  const roleRefs = [...rbac.matchAll(/roleRef:\s*\n(?:\s+.*\n)*?\s+name:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(roleRefs.length > 0, "phải có ít nhất một roleRef");
  for (const name of roleRefs) assert.equal(name, "agent-ro");
});

test("Application platform-rbac dùng AppProject riêng, không dùng default", () => {
  assert.match(app, /kind: AppProject[\s\S]*name: platform-rbac/);
  assert.match(app, /project: platform-rbac/);
  assert.doesNotMatch(app, /project: default/);
});
