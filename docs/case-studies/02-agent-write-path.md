# Case study: giving an AI agent production access without giving it production write access

The platform is operated with Claude Code: the agent reads cluster state, writes manifests, reviews
diffs, merges PRs once CI is green and verifies rollouts. This write-up covers how its write path is
constrained, what each layer actually guarantees, and two gaps found while testing the layers.

## The layers

| Layer | Mechanism | What it guarantees | What it does not |
|---|---|---|---|
| 1. Command guard | `PreToolUse` hook [`guard.mjs`](../../.claude/hooks/guard.mjs) | Blocks common write commands (`kubectl apply/delete/scale`, `helm upgrade`, `terraform apply`, `argocd app sync`, `git push main`, `gh pr merge --admin`, branch protection edits, reading secrets) before they run. 97 regression cases (76 must-block, 21 must-allow) in `tests/guard.test.mjs`. | It matches strings. An absolute path, an alias, or splitting a command across segments can get past it. It is an early net, not a boundary. |
| 2. Cluster RBAC | ServiceAccount `agent-ro`, kubeconfig with only that context, token valid 7 days | The API server refuses every write and every Secret read, whatever the command looks like. | Only holds if the agent's process uses that kubeconfig. |
| 3. Apply Gate | Branch protection on `main`: PR required, 4 CI checks required, enforced for admins | Nothing reaches the cluster without passing CI in a PR. ArgoCD only syncs `main`. | A PR carries its own CI and policies, so a PR could weaken them. No mandatory human review yet. |
| 4. Agent identity | Fine-grained PAT for `gh`: Contents and Pull requests RW, Administration read, no Workflows | GitHub itself refuses branch protection edits from the agent's `gh`, even if a command gets past the guard. | The owner's token is still in the OS keyring (see below). |
| 5. Review gate | `security-auditor` subagent before every commit touching manifests, workflows, policies or scripts | Independent read of the diff; `BLOCK` stops the merge. | It is a model, not a proof. |

## Gap 1: the guard was not loaded at all

Hooks load from the project directory the session was started in. During a long session that had been
started in the *application* repo, platform work was done in the platform repo. A probe
(`echo "kubectl get pods"`, which the guard blocks because there is no `--context agent-ro`) ran
without being blocked: the guard was not active, and neither was the agent-specific `KUBECONFIG`.

The rules were still followed by hand, but nothing enforced them. Fix:

- A `SessionStart` hook ([`session-check.mjs`](../../.claude/hooks/session-check.mjs)) **always prints one
  line**: `[apply-gate] OK` when the agent's PAT and the `agent-ro` kubeconfig are in place, otherwise a
  warning. No line at all means the hooks did not load. In both bad cases the agent must not merge.
- It also rejects a `KUBECONFIG` list (`admin.yaml;agent-ro.kubeconfig`), which would merge the admin
  context back in while still ending in the expected file name.

## Gap 2: a token scoped too widely

The first draft gave the PAT write access to both repositories. The `security-auditor` review blocked
it: the application repo's `main` has no branch protection, and every push to it is built, signed and
trusted by the cluster's admission policy. Write access there would let the agent ship code to
production without a PR. The PAT is now scoped to the platform repo only; the agent reads the public
app repo without a token.

The same review also caught an overstatement in the docs. The owner's OAuth token and Git Credential
Manager credentials still live under the same Windows user, so a determined process could reach them
(`env -i gh ...`, `git credential-manager get`). The guard now blocks those forms, and the docs say
plainly that the PAT **reduces risk** but is **not a hard boundary**. A hard boundary needs the agent
to run as a separate OS user without the owner's credentials.

## What a reviewer should take away

- Every layer states what it guarantees and what it does not, and the docs say the same.
- Hooks and regexes are treated as nets; the boundaries are RBAC and GitHub permissions.
- The controls are tested: guard cases and the session check are unit-tested in CI, and the review gate
  has blocked real changes (a monitoring manifest that would have broken a fresh bootstrap, the
  over-scoped token above).
