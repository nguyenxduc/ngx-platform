import { test } from "node:test";
import assert from "node:assert/strict";
import { delimiter, join } from "node:path";
import { homedir } from "node:os";
import { warnings } from "../.claude/hooks/session-check.mjs";

const AGENT_KUBE = join(homedir(), ".ngx-platform", "agent-ro.kubeconfig");
const OK = { GH_TOKEN: "github_pat_x", KUBECONFIG: AGENT_KUBE };

test("đủ PAT fine-grained và kubeconfig agent-ro thì không cảnh báo", () => {
  assert.deepEqual(warnings(OK), []);
});

test("thiếu hoặc sai danh tính thì cảnh báo", () => {
  assert.match(warnings({ ...OK, GH_TOKEN: undefined }).join(), /GH_TOKEN/);
  assert.match(warnings({ ...OK, GH_TOKEN: "gho_owner" }).join(), /GH_TOKEN/); // token OAuth của owner
  assert.match(warnings({ ...OK, KUBECONFIG: join(homedir(), ".kube", "config") }).join(), /KUBECONFIG/);
  // nối thêm file admin phía trước: đuôi vẫn là agent-ro nhưng kubectl gộp cả admin
  const merged = [join(homedir(), ".kube", "config"), AGENT_KUBE].join(delimiter);
  assert.match(warnings({ ...OK, KUBECONFIG: merged }).join(), /KUBECONFIG/);
  assert.equal(warnings({}).length, 2);
});
