import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv, render } from "../scripts/alertmanager-config.mjs";

// Same Alertmanager version as the cluster (kube-prometheus-stack 94.1.0), pinned digest.
const AM_IMAGE =
  "quay.io/prometheus/alertmanager:v0.35.1@sha256:03d4e362b9948eee910802ddac55f9175b320862a2de1fdef5206c3213875a09";
const hasDocker = spawnSync("docker", ["version"], { stdio: "ignore" }).status === 0;
const ENV = parseEnv(
  'SMTP_HOST=smtp.example.com:587\nSMTP_USER=alerts@example.com\nSMTP_PASSWORD=p"a:ss #1=\nALERT_EMAIL_TO=ops@example.com\n',
);

test("render replaces every placeholder, values become quoted YAML strings", () => {
  const out = render(ENV);
  assert.doesNotMatch(out, /__[A-Z_]+__/);
  assert.match(out, /smtp_auth_password: "p\\"a:ss #1="/);
  assert.match(out, /to: "ops@example.com"/);
});

test("render rejects missing or malformed values", () => {
  assert.throws(() => render({ ...ENV, SMTP_PASSWORD: "" }), /missing SMTP_PASSWORD/);
  assert.throws(() => render({ ...ENV, SMTP_HOST: "smtp.example.com" }), /host:port/);
  assert.throws(() => render({ ...ENV, ALERT_EMAIL_TO: "ops@example.com\nx: 1" }), /not an email address/);
});

const TOKEN = "t".repeat(43);

test("without AGENT_WEBHOOK_TOKEN the webhook block is dropped, email only", () => {
  const out = render(ENV);
  assert.doesNotMatch(out, /webhook_configs|agent-webhook/);
  assert.match(out, /email_configs/);
});

test("with AGENT_WEBHOOK_TOKEN the webhook to agent-runner carries the Bearer token", () => {
  const out = render({ ...ENV, AGENT_WEBHOOK_TOKEN: TOKEN });
  assert.match(out, /url: http:\/\/host\.k3d\.internal:9099\/alert/);
  assert.match(out, new RegExp(`credentials: "${TOKEN}"`));
  assert.throws(() => render({ ...ENV, AGENT_WEBHOOK_TOKEN: "short" }), /AGENT_WEBHOOK_TOKEN/);
  assert.throws(() => render({ ...ENV, AGENT_WEBHOOK_TOKEN: `${TOKEN}\nx: 1` }), /AGENT_WEBHOOK_TOKEN/);
});

test("template holds no email address (public repo)", () => {
  assert.doesNotMatch(readFileSync(new URL("../scripts/alertmanager.yaml.tmpl", import.meta.url), "utf8"), /@/);
});

// On CI never skip silently: without docker the test fails.
test("rendered config passes amtool check-config", { skip: !hasDocker && !process.env.CI && "no docker" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "amtool-"));
  try {
    chmodSync(dir, 0o755); // the container runs as nobody: mkdtemp directories default to 0700
    writeFileSync(join(dir, "email.yaml"), render(ENV));
    writeFileSync(join(dir, "agent.yaml"), render({ ...ENV, AGENT_WEBHOOK_TOKEN: TOKEN }));
    const r = spawnSync(
      "docker",
      ["run", "--rm", "--network", "none", "-v", `${dir}:/w:ro`, "-w", "/w", "--entrypoint", "amtool", AM_IMAGE, "check-config", "email.yaml", "agent.yaml"],
      { encoding: "utf8" },
    );
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
