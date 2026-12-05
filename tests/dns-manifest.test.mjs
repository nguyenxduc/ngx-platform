import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// AppProject dns may write any ConfigMap in kube-system (ArgoCD whitelists by kind, not name). Writing `coredns`
// reroutes cluster DNS; `local-path-config` runs scripts as root on the node. Keep apps/dns to coredns-custom only.
const dir = fileURLToPath(new URL("../apps/dns/", import.meta.url));

test("apps/dns holds exactly one ConfigMap, coredns-custom in kube-system", () => {
  assert.deepEqual(readdirSync(dir), ["coredns-custom.yaml"]);
  // No YAML parser in deps: forbid anything that could hide a second object or a second name, then match the shape.
  const text = readFileSync(dir + "coredns-custom.yaml", "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  assert.doesNotMatch(text, /^---/m, "one document only");
  assert.doesNotMatch(text, /[{}]/, "no flow-style mappings");
  assert.equal(text.match(/\bkind\s*:/g)?.length, 1, "one kind");
  assert.equal(text.match(/\bname\s*:/g)?.length, 1, "one name");
  assert.match(text, /^kind: ConfigMap\r?$/m);
  assert.match(text, /^metadata:\r?\n  name: coredns-custom\r?\n  namespace: kube-system\r?\n/m);
});
