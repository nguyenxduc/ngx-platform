import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Chay promtool tren PrometheusRule cua shop, cung ban Prometheus voi cluster (pin digest).
// May dev khong co docker thi bo qua; tren CI (bien CI) luon chay.
const PROMTOOL_IMAGE =
  "quay.io/prometheus/prometheus:v3.16.0@sha256:9332054523223e2ddc18d8101799d54a4a8d823b030c53216f063a6c117773cd";
const root = fileURLToPath(new URL("..", import.meta.url));
const hasDocker = spawnSync("docker", ["version"], { stdio: "ignore" }).status === 0;

// spec cua PrometheusRule chinh la file rules cua promtool, chi lui thut dong 2 cot.
function rulesFile() {
  const doc = readFileSync(join(root, "apps/shop/monitoring.yaml"), "utf8")
    .split(/^---$/m)
    .find((d) => /^kind: PrometheusRule$/m.test(d));
  const spec = doc.slice(doc.indexOf("\nspec:\n") + "\nspec:\n".length);
  return spec.split("\n").map((l) => l.replace(/^ {2}/, "")).join("\n");
}

// Tren CI khong duoc lang le bo qua: thieu docker thi test fail.
test("alert shop đúng kịch bản (promtool check + test rules)", { skip: !hasDocker && !process.env.CI && "không có docker" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "promtool-"));
  try {
    chmodSync(dir, 0o755); // container chay user nobody: thu muc mkdtemp mac dinh 0700
    writeFileSync(join(dir, "rules.yaml"), rulesFile());
    copyFileSync(join(root, "tests/shop-alerts.promtool.yaml"), join(dir, "test.yaml"));
    const run = (...args) =>
      // promtool khong can mang, chi doc file: tat mang, mount chi doc.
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
