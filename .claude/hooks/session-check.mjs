#!/usr/bin/env node
// SessionStart: checks the agent's restricted identities (env in .claude/settings.local.json).
// Without GH_TOKEN, gh silently uses the owner's token from the keyring (which can edit branch protection);
// without the agent-ro KUBECONFIG, kubectl may use the admin context. The hook's stdout goes into the agent's context.
// Always prints one line: no line means the hook did not run (silence never counts as fine).
// shortcut: only checks the github_pat_ prefix, not the PAT's real permissions (that needs a write API call to test).
import { delimiter } from "node:path";
import { pathToFileURL } from "node:url";

export function warnings(env) {
  const out = [];
  if (!/^github_pat_/.test(env.GH_TOKEN ?? ""))
    out.push(
      "GH_TOKEN is not a fine-grained PAT: gh is using the owner's (admin) token. Do not merge PRs; tell the user to set env.GH_TOKEN in .claude/settings.local.json (README, section Run it).",
    );
  const kube = env.KUBECONFIG ?? "";
  // Several files joined by the delimiter make kubectl merge the admin context too: accept exactly one file.
  if (kube.includes(delimiter) || !/agent-ro\.kubeconfig$/.test(kube))
    out.push(
      "KUBECONFIG is not exactly one agent-ro.kubeconfig file: kubectl may use the admin context. Tell the user to run scripts/agent-kubeconfig.sh and set env.KUBECONFIG.",
    );
  return out;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const w = warnings(process.env);
  if (w.length) for (const x of w) console.log(`[apply-gate] ${x}`);
  else console.log("[apply-gate] OK: gh uses the agent's PAT, kubectl uses the agent-ro kubeconfig.");
}
