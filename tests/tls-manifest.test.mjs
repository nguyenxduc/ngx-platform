import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Every ingress is HTTPS-only with a certificate from the local CA (apps/tls). Checked statically so a new
// or edited ingress that drops TLS fails in the PR instead of silently serving plain HTTP.
const root = fileURLToPath(new URL("../", import.meta.url));
const read = (f) => readFileSync(root + f, "utf8");
const tracked = execFileSync("git", ["ls-files", "*.yaml"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);

// Both annotation sets: plain Ingress manifests and the Grafana chart values (clusters/local/monitoring.yaml).
const tlsSettings = [
  /cert-manager\.io\/cluster-issuer: local-ca/,
  /traefik\.ingress\.kubernetes\.io\/router\.entrypoints: websecure\n/,
  /traefik\.ingress\.kubernetes\.io\/router\.tls: "true"/,
  /\btls:\n\s+- (hosts|secretName):/,
];

test("every Ingress manifest is HTTPS-only with a local-ca certificate", () => {
  const ingresses = tracked.filter((f) => /^kind: Ingress$/m.test(read(f)));
  assert.ok(ingresses.length >= 2, `expected shop and argocd ingresses, found ${ingresses}`);
  for (const f of ingresses) {
    for (const re of tlsSettings) assert.match(read(f), re, `${f} is missing ${re}`);
  }
});

test("the Grafana ingress (chart values) is HTTPS-only with a local-ca certificate", () => {
  const grafana = read("clusters/local/monitoring.yaml").match(/^ {10}ingress:\n(?: {12}.*\n|\s*\n)+/m)?.[0];
  assert.ok(grafana, "grafana.ingress block not found");
  for (const re of tlsSettings) assert.match(grafana, re, `grafana ingress is missing ${re}`);
});

test("the shop's public URLs use https", () => {
  const urls = read("apps/shop/config.properties").match(/^(FRONTEND_URL|FRONTEND_BASE_URL|BACKEND_URL|CORS_ORIGIN)=.*$/gm);
  assert.equal(urls.length, 4);
  for (const line of urls) assert.match(line, /=https:\/\/[^,]+(,https:\/\/[^,]+)*$/, line);
});

// agent-ro can read Certificates and its reports go to public issues: a keystore password must come from a Secret.
test("no Certificate sets an inline keystore password", () => {
  for (const f of tracked) {
    for (const doc of read(f).split(/^---$/m)) {
      if (!/^kind: Certificate$/m.test(doc) || !/\bkeystores:/.test(doc)) continue;
      assert.doesNotMatch(doc, /^\s+password:/m, `${f}: use passwordSecretRef, not password`);
    }
  }
});

test("the local CA is name-constrained to localhost", () => {
  assert.match(read("apps/tls/issuers.yaml"), /nameConstraints:\n\s+critical: true\n\s+permitted:\n\s+dnsDomains:\n\s+- localhost\n/);
});
