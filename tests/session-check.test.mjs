import { test } from "node:test";
import assert from "node:assert/strict";
import { delimiter, join } from "node:path";
import { homedir } from "node:os";
import { warnings } from "../.claude/hooks/session-check.mjs";

const AGENT_KUBE = join(homedir(), ".ngx-platform", "agent-ro.kubeconfig");
const OK = { GH_TOKEN: "github_pat_x", KUBECONFIG: AGENT_KUBE };

test("no warning with a fine-grained PAT and the agent-ro kubeconfig", () => {
  assert.deepEqual(warnings(OK), []);
});

test("warns when an identity is missing or wrong", () => {
  assert.match(warnings({ ...OK, GH_TOKEN: undefined }).join(), /GH_TOKEN/);
  assert.match(warnings({ ...OK, GH_TOKEN: "gho_owner" }).join(), /GH_TOKEN/); // the owner's OAuth token
  assert.match(warnings({ ...OK, KUBECONFIG: join(homedir(), ".kube", "config") }).join(), /KUBECONFIG/);
  // an admin file prepended: the path still ends in agent-ro but kubectl merges the admin context too
  const merged = [join(homedir(), ".kube", "config"), AGENT_KUBE].join(delimiter);
  assert.match(warnings({ ...OK, KUBECONFIG: merged }).join(), /KUBECONFIG/);
  assert.equal(warnings({}).length, 2);
});
