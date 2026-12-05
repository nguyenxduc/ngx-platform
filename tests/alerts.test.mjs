import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Runs promtool on the PrometheusRules (shop, ArgoCD), same Prometheus version as the cluster (pinned digest).
// Skipped on a dev machine without docker; always runs on CI (CI variable).
const PROMTOOL_IMAGE =
  "quay.io/prometheus/prometheus:v3.16.0@sha256:9332054523223e2ddc18d8101799d54a4a8d823b030c53216f063a6c117773cd";
const root = fileURLToPath(new URL("..", import.meta.url));
const hasDocker = spawnSync("docker", ["version"], { stdio: "ignore" }).status === 0;

// A PrometheusRule spec is a promtool rules file, only indented by 2 columns.
function rulesFile(path) {
  const doc = readFileSync(join(root, path), "utf8")
    .split(/^---$/m)
    .find((d) => /^kind: PrometheusRule$/m.test(d));
  const spec = doc.slice(doc.indexOf("\nspec:\n") + "\nspec:\n".length);
  return spec.split("\n").map((l) => l.replace(/^ {2}/, "")).join("\n");
}

const SUITES = [
  ["shop", "apps/shop/monitoring.yaml", "tests/shop-alerts.promtool.yaml"],
  ["argocd", "apps/argocd-monitoring/monitoring.yaml", "tests/argocd-alerts.promtool.yaml"],
];

// On CI never skip silently: without docker the test fails.
for (const [name, rules, cases] of SUITES)
test(`alert ${name} matches its scenarios (promtool check + test rules)`, { skip: !hasDocker && !process.env.CI && "no docker" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "promtool-"));
  try {
    chmodSync(dir, 0o755); // the container runs as nobody: mkdtemp directories default to 0700
    writeFileSync(join(dir, "rules.yaml"), rulesFile(rules));
    copyFileSync(join(root, cases), join(dir, "test.yaml"));
    const run = (...args) =>
      // promtool needs no network, only reads files: network off, read-only mount.
      spawnSync("docker", ["run", "--rm", "--network", "none", "-v", `${dir}:/w:ro`, "-w", "/w", "--entrypoint", "promtool", PROMTOOL_IMAGE, ...args], {
        encoding: "utf8",
      });
    const check = run("check", "rules", "rules.yaml");
    assert.equal(check.status, 0, check.stdout + check.stderr);
    const res = run("test", "rules", "test.yaml");
    assert.equal(res.status, 0, res.stdout + res.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
