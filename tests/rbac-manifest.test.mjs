import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Static check of the agent's RBAC manifest: runs in CI so no write or secret-read permission gets added to agent-ro.
// Comment lines are dropped so the word "secrets" in an explanation does not count as a permission.
const rbac = readFileSync(fileURLToPath(new URL("../apps/platform-rbac/rbac.yaml", import.meta.url)), "utf8")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("#"))
  .join("\n");
const app = readFileSync(fileURLToPath(new URL("../clusters/local/platform-rbac.yaml", import.meta.url)), "utf8");

test("ClusterRole agent-ro has no wildcard, secret or exec", () => {
  assert.doesNotMatch(rbac, /resources:\s*\["\*"\]/, "must not use resources: [\"*\"]");
  assert.doesNotMatch(rbac, /verbs:\s*\[[^\]]*\*/, "must not use verbs *");
  // A hyphen next to it is a name (the external-secrets.io group), not the Secret resource.
  assert.doesNotMatch(rbac, /(?<![\w-])secrets?(?![\w-])/, "agent-ro must have no permission on secrets");
  assert.doesNotMatch(rbac, /pods\/exec/, "agent-ro must not exec");
  assert.doesNotMatch(rbac, /cluster-admin/, "must not bind cluster-admin");
  // Only flow lists are parsed, so a block list (verbs: then "- create") must fail rather than slip past.
  assert.doesNotMatch(rbac, /verbs:\s*\n/, "write verbs as [get, list, watch]");
  for (const [, verbs] of rbac.matchAll(/verbs:\s*\[([^\]]*)\]/g))
    for (const v of verbs.split(",")) assert.match(v.trim(), /^(get|list|watch)$/, `agent-ro is read-only, found verb ${v}`);
  assert.match(rbac, /apiGroups: \[postgresql\.cnpg\.io\]/, "agent-ro reads CloudNativePG status");
});

test("every roleRef in apps/platform-rbac points to agent-ro", () => {
  const roleRefs = [...rbac.matchAll(/roleRef:\s*\n(?:\s+.*\n)*?\s+name:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(roleRefs.length > 0, "needs at least one roleRef");
  for (const name of roleRefs) assert.equal(name, "agent-ro");
});

test("Application platform-rbac uses its own AppProject, not default", () => {
  assert.match(app, /kind: AppProject[\s\S]*name: platform-rbac/);
  assert.match(app, /project: platform-rbac/);
  assert.doesNotMatch(app, /project: default/);
});
