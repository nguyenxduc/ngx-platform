import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv, render } from "../scripts/alertmanager-config.mjs";

// Cung ban Alertmanager voi cluster (kube-prometheus-stack 94.1.0), pin digest.
const AM_IMAGE =
  "quay.io/prometheus/alertmanager:v0.35.1@sha256:03d4e362b9948eee910802ddac55f9175b320862a2de1fdef5206c3213875a09";
const hasDocker = spawnSync("docker", ["version"], { stdio: "ignore" }).status === 0;
const ENV = parseEnv(
  'SMTP_HOST=smtp.example.com:587\nSMTP_USER=alerts@example.com\nSMTP_PASSWORD=p"a:ss #1=\nALERT_EMAIL_TO=ops@example.com\n',
);

test("render thay het placeholder, gia tri la thanh chuoi YAML co quote", () => {
  const out = render(ENV);
  assert.doesNotMatch(out, /__[A-Z_]+__/);
  assert.match(out, /smtp_auth_password: "p\\"a:ss #1="/);
  assert.match(out, /to: "ops@example.com"/);
});

test("render tu choi gia tri thieu hoac sai dang", () => {
  assert.throws(() => render({ ...ENV, SMTP_PASSWORD: "" }), /thieu SMTP_PASSWORD/);
  assert.throws(() => render({ ...ENV, SMTP_HOST: "smtp.example.com" }), /host:port/);
  assert.throws(() => render({ ...ENV, ALERT_EMAIL_TO: "ops@example.com\nx: 1" }), /dia chi email/);
});

test("template khong chua dia chi email (repo public)", () => {
  assert.doesNotMatch(readFileSync(new URL("../scripts/alertmanager.yaml.tmpl", import.meta.url), "utf8"), /@/);
});

// Tren CI khong duoc lang le bo qua: thieu docker thi test fail.
test("config render qua amtool check-config", { skip: !hasDocker && !process.env.CI && "không có docker" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "amtool-"));
  try {
    chmodSync(dir, 0o755); // container chay user nobody: thu muc mkdtemp mac dinh 0700
    writeFileSync(join(dir, "alertmanager.yaml"), render(ENV));
    const r = spawnSync(
      "docker",
      ["run", "--rm", "--network", "none", "-v", `${dir}:/w:ro`, "-w", "/w", "--entrypoint", "amtool", AM_IMAGE, "check-config", "alertmanager.yaml"],
      { encoding: "utf8" },
    );
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
