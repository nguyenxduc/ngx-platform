---
name: contract
description: Turns a short request into a clear task (goal, input, output, scope, done, non-goals) and checks the facts in the request against the live state before starting. Use at the start of every ngx-platform task that touches the cluster, charts, pipelines or policies, or when the user types /contract.
---

# Prompt contract

Before planning or changing anything, write this contract in the chat (short, 1–2 lines per item):

```
GOAL:      the result the user wants, one sentence
INPUT:     what already exists (files, app, namespace, run id…)
OUTPUT:    what will be produced (changed files, PR, report)
SCOPE:     what may be touched
DONE:      a verifiable condition, with the command that checks it (e.g. `argocd app get shop` = Synced/Healthy)
NON-GOALS: what is deliberately not done this time
```

## Check facts before relying on them

Every proper name in the request (app, namespace, deployment, branch, run id, file) must be looked up with a read command, e.g. `kubectl get deploy -n <ns>`, `argocd app list`, `git ls-files`, `gh run view <id>`. Record the results under the contract:

```
FACTS: ns shop ✓ | deploy api ✓ | app "shop-staging" ✗ does not exist (found: shop)
```

If a fact is wrong, stop and ask the user; do not guess a replacement.

## Read memory

Read `memory/INDEX.md`: the "Security pins" section first, then the sections matching the task's scope. Name every pin that applies in SCOPE or NON-GOALS.

## Write path

Every change to the real system goes through Git: edit files → security-auditor → commit → PR. No direct `kubectl apply`, `helm upgrade`, `terraform apply` (the hook blocks them). The only exception: namespace `sandbox`.

## End of task

Run the DONE command and paste the result. If there is a lesson worth keeping (something that will save time next time), record it:

```
node scripts/memory.mjs add <security|gotcha|note> <scope> "<one line, ≤300 characters, no secrets>"
```
