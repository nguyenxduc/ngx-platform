import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Static checks of the tracing path: shop -> Alloy (OTLP/HTTP 4318, headers dropped) -> Tempo (gRPC 4317) -> Grafana.
const read = (f) => readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), "utf8");
const tempo = read("clusters/local/tempo.yaml");
const alloy = read("clusters/local/alloy.yaml");

test("Tempo: pinned chart and image, no usage reporting, NetworkPolicy shipped with it", () => {
  assert.match(tempo, /targetRevision: \d+\.\d+\.\d+\n/);
  assert.match(tempo, /tag: [\w.-]+@sha256:[a-f0-9]{64}\n/);
  assert.match(tempo, /reportingEnabled: false/);
  assert.match(tempo, /path: apps\/tempo\n/);
});

test("Tempo has no auth: only Alloy pushes on 4317, only Grafana and Prometheus read 3200", () => {
  const np = read("apps/tempo/networkpolicy.yaml");
  assert.match(np, /policyTypes: \[Ingress\]/);
  assert.match(np, /app\.kubernetes\.io\/name: alloy\n\s+ports:\n\s+- port: 4317/);
  assert.match(np, /name: grafana\n[\s\S]*name: prometheus\n\s+ports:\n\s+- port: 3200/);
  assert.equal([...np.matchAll(/- port: /g)].length, 2, "no other port is opened");
});

test("Tempo: own AppProject, no service account token, read-only root", () => {
  assert.match(tempo, /kind: AppProject\nmetadata:\n\s+name: tempo\n/);
  assert.match(tempo, /project: tempo\n/);
  assert.match(tempo, /serviceAccount:\n\s+automountServiceAccountToken: false/);
  assert.match(tempo, /readOnlyRootFilesystem: true/);
});

test("Alloy drops HTTP headers and URL query strings before spans reach Tempo; only shop api/worker may send", () => {
  assert.match(alloy, /otelcol\.receiver\.otlp "default"[\s\S]*traces = \[otelcol\.processor\.transform\.scrub\.input\]/);
  for (const s of [
    'delete_matching_keys(attributes, "^http\\\\.(request|response)\\\\.header\\\\..*")',
    'delete_key(attributes, "url.query")',
    'replace_pattern(attributes["url.full"], "\\\\?.*", "")',
    'replace_pattern(attributes["http.url"], "\\\\?.*", "")',
    'replace_pattern(attributes["http.target"], "\\\\?.*", "")',
  ])
    assert.ok(alloy.includes(s), `scrub statement: ${s}`);
  assert.match(alloy, /otelcol\.processor\.transform "scrub"[\s\S]*traces = \[otelcol\.processor\.batch\.default\.input\]/);
  assert.match(alloy, /path: apps\/alloy\n/);
  const np = read("apps/alloy/networkpolicy.yaml");
  assert.match(np, /kubernetes\.io\/metadata\.name: shop[\s\S]*values: \[api, worker\][\s\S]*- port: 4318/);
  assert.equal([...np.matchAll(/- port: /g)].length, 1, "no other port is opened");
  assert.match(alloy, /endpoint = "tempo\.monitoring\.svc\.cluster\.local:4317"/);
  assert.match(alloy, /name: otlp-http\n\s+port: 4318/);
});

test("Grafana has the Tempo datasource; shop api/worker may reach Alloy on 4318 only", () => {
  assert.match(read("clusters/local/monitoring.yaml"), /type: tempo\n\s+url: http:\/\/tempo\.monitoring\.svc\.cluster\.local:3200/);
  const np = read("apps/shop/networkpolicy.yaml");
  assert.match(np, /name: otlp-egress[\s\S]*?values: \[api, worker\][\s\S]*?name: alloy \}\n\s+ports:\n\s+- port: 4318\n/);
  assert.match(read("apps/shop/config.properties"), /^OTEL_EXPORTER_OTLP_ENDPOINT=http:\/\/alloy\.monitoring\.svc\.cluster\.local:4318$/m);
  assert.match(read("apps/shop/api.yaml"), /name: OTEL_SERVICE_NAME\n\s+value: shop-api/);
  assert.match(read("apps/shop/worker.yaml"), /name: OTEL_SERVICE_NAME\n\s+value: shop-worker/);
});
