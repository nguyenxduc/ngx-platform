#!/usr/bin/env node
// Round 1 (thin version): blocks commands that write to the real system before Bash/PowerShell runs them.
// Exit 2 = blocked, stderr goes back to the agent. The real protection is the `agent-ro` RBAC on the cluster,
// and it only holds when kubectl uses the agent-ro token (the agent's kubeconfig has no admin).
// This hook is only an early safety net, not a security boundary.
import { pathToFileURL } from "node:url";

// The verb can follow global flags (e.g. `helm -n shop upgrade`, `git -C x push`), so it is not anchored to a position.
const RULES = [
  { re: /\bgit\b[^\n]*\bpush\b[^\n]*(\s--force(?!-with-lease)\b|\s-f\b|\s\+\S)/, why: "Force push is forbidden. Open a PR instead of rewriting history." },
  { re: /\bgit\b[^\n]*\bpush\b[^\n]*\s(HEAD:)?(refs\/heads\/)?main\b/, why: "Pushing directly to main is forbidden (CLAUDE.md: go through a PR). Push a branch and open a PR." },
  { re: /\bkubectl\b(?:\s+\S+)*?\s(apply|create|delete|edit|patch|replace|scale|drain|cordon|uncordon|taint|label|annotate|set|run|debug|cp|attach|expose|port-forward|rollout\s+(restart|undo))\b/, why: "Direct kubectl writes are forbidden. Edit the manifest in the repo and open a PR for ArgoCD to sync.", sandboxOk: /\b(apply|create)\b/ },
  { re: /\bhelm\b[^\n]*\s(install|upgrade|uninstall|delete|rollback)\b/, why: "Direct helm writes are forbidden. Releases are managed by ArgoCD." },
  { re: /\bterraform\b[^\n]*\s(apply|destroy|import|state\s+(rm|mv|push))\b/, why: "terraform state writes are forbidden. Plan only; a human runs apply." },
  { re: /\bargocd\b[^\n]*\sapp\s+(delete|sync|set|rollback|patch)\b/, why: "argocd write operations are forbidden. Change things through Git, not the CLI." },
  { re: /\b(bootstrap|agent-kubeconfig|pg-restore|pg-backup-pull|alert-email|openbao-init)\.sh\b/i, why: "This script uses the admin kubeconfig; a human runs it, not the agent." },
  // shortcut: checks each command segment on its own, so `cd ~/.ngx-platform && cat x.env` slips through; the real block is the deny
  // Read(~/.ngx-platform/**) in settings.json and the agent-ro RBAC (no Secret reads).
  { re: /\.ngx-platform\b[\s\S]*\.env\b|\.env\b[\s\S]*\.ngx-platform\b/i, why: "The .env files in ~/.ngx-platform hold passwords (DB, SMTP, Grafana): the agent does not read them." },
  { re: /\bgh\b[^\n]*\bpr\s+merge\b[^\n]*\s--admin\b/, why: "gh pr merge --admin bypasses branch protection (Apply Gate). Wait for green CI, then merge normally." },
  { re: /\bgh\b[^\n]*\brepo\s+edit\b[^\n]*\s--(visibility|default-branch)\b/, why: "Do not change visibility/default branch: a private repo on the Free plan loses branch protection." },
  { re: /\bgh\b[^\n]*\bauth\s+token\b|\bgh\b[^\n]*\bauth\s+status\b[^\n]*\s(-t|--show-token)\b|\bgit\b[^\n]*\bcredential\s+fill\b/, why: "Do not extract the gh token for another tool: call gh directly so the hook can still check the command." },
  { re: /\bgh\b[^\n]*\brepo\s+rename\b/, why: "Do not rename the repo: ArgoCD and the Apply Gate point at it by name; only a human renames it." },
  // shortcut: only prevents accidental leaks; `env`, `gci env:` and every child process still see GH_TOKEN
  // (the token only carries the agent's permissions). The deny on Read settings.local.json also only covers the Read tool.
  { re: /\bGH_TOKEN\b|settings\.local\.json/i, why: "GH_TOKEN (in .claude/settings.local.json) is the agent's gh token: do not read it, print it or pass it to another tool. Call gh directly." },
  // The owner's (admin) token still sits in the gh keyring and Git Credential Manager of the same OS user.
  { re: /\benv\s+(-[A-Za-z0-9]*[iu]|-(?=\s)|--ignore-environment|--unset)|\bcredential-manager\b|\bgh\b[^\n]*\bauth\s+(switch|login|logout|setup-git)\b/i, why: "Do not drop GH_TOKEN to fall back to the owner's token in the keyring/Credential Manager: the agent only uses its own PAT." },
];

// The Apply Gate lives in GitHub branch protection: the agent never edits it (REST, GraphQL, visibility,
// branch renames). Reading is fine. GitHub also refuses, because the agent's PAT has no Administration write;
// but the owner's token is still on the machine (keyring), so this is still a net, not a hard boundary.
// shortcut: also matches text inside a commit message (false positive: reword it); missing nothing comes first.
const GH_API = /\bgh(?:\.exe)?\s+api\b/i;
const GATE_REST = /\/(protection|rulesets|rename)\b/;
const REPO_SETTING = /\s(?:-[fF]|--field|--raw-field)[=\s]*["']?(visibility|private|default_branch)=/i;
const METHOD_WRITE = /\s(?:-X|--method)[=\s]*(PUT|POST|PATCH|DELETE)\b/i;
const FIELDS = /\s(?:-[fF]|--field|--raw-field|--input)/;
const METHOD_GET = /\s(?:-X|--method)[=\s]*GET\b/i;
const GATE_MUTATION = /\bmutation\b[\s\S]*(BranchProtectionRule|Ruleset)/i;
const GQL_FROM_FILE = /\bgraphql\b[\s\S]*(\s(?:-F|--field)[=\s]*["']?query=@|\s--input\b)/i;
// Writes to the repo itself (repos/<o>/<r>) can change visibility, name, default branch (also via --input).
const REPO_ROOT = /\brepos\/[^\s/]+\/[^\s/?"']+(?=$|[\s?"'])/;
const GATE_WHY = "Do not edit branch protection/rulesets/visibility: that is the Apply Gate, only a human changes it.";

// Every agent kubectl must go through context agent-ro (read-only RBAC). No exec, no secret reads, no kubeconfig changes.
const AGENT_CTX = /--context(?:=|\s+)agent-ro\b/;
const KUBECTL_EXEC = /\bkubectl\b(?:\s+\S+)*?\s(exec|cp)\b/;
// The Secret resource as a whole word; a hyphen next to it means a name (external-secrets, monitoring-secrets).
const SECRET = /(?<![\w-])secrets?(?![\w-])/i;
const KUBECONFIG_OVERRIDE = /\bKUBECONFIG=|--kubeconfig\b/;

// shortcut: only a literal namespace flag counts; commands are split on ; && || | and newlines, not fully shell-parsed.
const SANDBOX = /(?:-n|--namespace)[=\s]+sandbox\b/;
const SUBSHELL = /\$\(|`/;
const KUBE_TOOL = /\b(kubectl|helm|argocd|terraform)\b/;

function segmentReason(seg) {
  if (/\bkubectl\b/.test(seg)) {
    if (!AGENT_CTX.test(seg)) return "kubectl must use --context agent-ro. The agent uses no other kube context.";
    if (KUBECTL_EXEC.test(seg)) return "kubectl exec/cp is forbidden: the agent does not run commands inside pods.";
    if (SECRET.test(seg)) return "Do not read secrets: agent-ro has no permission, and this is the early net.";
  }
  if (KUBE_TOOL.test(seg) && KUBECONFIG_OVERRIDE.test(seg)) return "Do not override the kubeconfig in a command: the agent uses the one already configured.";
  if (GH_API.test(seg)) {
    // gh api with fields and no -X defaults to POST; with several -X, any writing one counts.
    const write = METHOD_WRITE.test(seg) || (FIELDS.test(seg) && !METHOD_GET.test(seg));
    if (write && (GATE_REST.test(seg) || REPO_SETTING.test(seg) || REPO_ROOT.test(seg))) return GATE_WHY;
  }
  for (const rule of RULES) {
    if (!rule.re.test(seg)) continue;
    if (rule.sandboxOk && SANDBOX.test(seg) && rule.sandboxOk.test(seg)) continue;
    return rule.why;
  }
  return null;
}

// The automatic agent of scripts/agent-runner.mjs (the runner sets env NGX_AGENT_RUNNER=1; the agent cannot change the
// hook's env). No human approves and the input is untrusted logs/alerts, so an allowlist replaces the blocklist:
// exactly one read-only kubectl command through agent-ro, listed flags only. Flags that read files (-o go-template-file,
// --template, -f, -k), change the target (--server, --token, --kubeconfig, --raw) and redirects/variables/newlines are all refused.
const STRICT_CHARS = /^[\w./:=, -]+$/;
const STRICT_VERBS = new Set(["get", "describe", "logs", "events", "top"]);
const NAME = /^[\w./:-]+$/;
// Values cannot start with "-": no reliance on how kubectl (pflag) consumes the token after a flag.
const VALUE = /^[\w./:=,][\w./:=,-]*$/;
const OUTPUT = /^(wide|yaml|json|name)$/;
const STRICT_FLAGS = {
  "-n": VALUE, "--namespace": VALUE, "-l": VALUE, "--selector": VALUE, "--field-selector": VALUE,
  "-c": VALUE, "--container": VALUE, "--for": VALUE, "--types": VALUE, "--sort-by": VALUE,
  "-o": OUTPUT, "--output": OUTPUT, "--tail": /^-?\d+$/, "--since": /^\d+[smh]$/,
  "-A": null, "--all-namespaces": null, "-p": null, "--previous": null, "--all-containers": null,
  "--timestamps": null, "--show-labels": null, "--containers": null,
};
const STRICT_WHY = "The automatic agent may only run one command: kubectl --context agent-ro get|describe|logs|events|top <resource> [allowlisted flags].";

export function strictReason(command) {
  const cmd = command.trim();
  if (!STRICT_CHARS.test(cmd)) return `${STRICT_WHY} No quotes, redirects, variables or multiple commands.`;
  const t = cmd.split(/ +/);
  if (t[0] !== "kubectl" || t[1] !== "--context" || t[2] !== "agent-ro" || !STRICT_VERBS.has(t[3])) return STRICT_WHY;
  for (let i = 4; i < t.length; i++) {
    if (!t[i].startsWith("-")) {
      if (!NAME.test(t[i])) return `${STRICT_WHY} Invalid resource name: ${t[i]}`;
      continue;
    }
    const eq = t[i].indexOf("=");
    const flag = eq < 0 ? t[i] : t[i].slice(0, eq);
    if (!Object.hasOwn(STRICT_FLAGS, flag)) return `${STRICT_WHY} Flag ${flag} is not in the allowlist.`;
    const re = STRICT_FLAGS[flag];
    if (re === null) {
      if (eq >= 0) return `${STRICT_WHY} Flag ${flag} takes no value.`;
      continue;
    }
    const v = eq < 0 ? t[++i] : t[i].slice(eq + 1);
    if (v === undefined || !re.test(v)) return `${STRICT_WHY} Invalid value for flag ${flag}.`;
  }
  return null;
}

export function check(command) {
  // Join continuation lines (bash `\`, PowerShell backtick) before splitting: otherwise a flag on the next line slips through.
  const flat = command.replace(/[\\`]\r?\n/g, " ");
  // Shell constructs that cannot be parsed are blocked outright: $(...) and backticks can build a kube command.
  if (SUBSHELL.test(flat) && KUBE_TOOL.test(flat)) return "Do not use $(...) or backticks around a kube command: it cannot be parsed.";
  // A GraphQL query can span several lines inside a string: check the whole command, not line by line.
  if (GH_API.test(flat) && GATE_MUTATION.test(flat)) return GATE_WHY;
  if (GH_API.test(flat) && (GQL_FROM_FILE.test(flat) || (/\bgraphql\b/i.test(flat) && SUBSHELL.test(flat))))
    return "GraphQL query read from a file or $(...): the hook cannot check it. Write the query inline.";
  for (const seg of flat.split(/;|&&|\|\||\||\n/)) {
    const why = segmentReason(seg);
    if (why) return why;
  }
  return null;
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let command = "";
  try {
    command = JSON.parse(raw)?.tool_input?.command ?? "";
  } catch {
    // unexpected input: do not block by mistake, leave it to other layers; except for the automatic agent, where the hook is the main block.
    if (process.env.NGX_AGENT_RUNNER === "1") {
      process.stderr.write("[apply-gate] Cannot read the hook input: the automatic agent is blocked.\n");
      process.exit(2);
    }
    return;
  }
  const why = (process.env.NGX_AGENT_RUNNER === "1" && strictReason(command)) || check(command);
  if (why) {
    process.stderr.write(`[apply-gate] ${why}\nA refused command is final: do not rewrite it, split it or switch tools. Tell the user.\n`);
    process.exit(2);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
