# Case study: email alerting that tells you when it is broken

**Goal:** route Alertmanager notifications to email without putting an address or SMTP password in a
public Git repository, and make the setup verify itself.

## Design

- Alertmanager reads its configuration from a Secret (`alertmanagerSpec.configSecret`) created by a
  human-run script, [`alert-email.sh`](../../scripts/alert-email.sh). The Helm values in Git only name
  the Secret.
- The route and receivers live in a template, [`alertmanager.yaml.tmpl`](../../scripts/alertmanager.yaml.tmpl).
  Values are substituted with `JSON.stringify`: a JSON string is a valid YAML double-quoted scalar, so an
  input like `x\nroute: ...` cannot inject keys. A test renders the template and runs
  `amtool check-config` in a container with no network.
- Credentials stay in `~/.ngx-platform/` (user-private ACL on Windows) and are written to the cluster with
  server-side apply, so no copy lands in the `last-applied` annotation.
- `Watchdog` and `severity=info` alerts are dropped; everything else is emailed, with a resolve
  notification and a 12-hour repeat.

## What went wrong on first use

1. **A typo was saved and reused silently.** The script wrote the env file first and validated it
   later, so a wrong `SMTP_HOST` was stored, and every later run reused it without asking again.
2. **The test email went out with the old password.** `--test` waited until the running config
   contained the `email` receiver. The *previous* config already did, so the test alert was sent before
   the new Secret had propagated (kubelet syncs Secret mounts after up to a minute or two).
3. **A wrong password looked like success.** SMTP errors only appear in the Alertmanager pod log. The
   script printed "sent", and the inbox stayed empty.

Diagnosis was done read-only from the agent's `agent-ro` context, from the Alertmanager log:

```
level=WARN msg="Notify attempt failed, will retry later" receiver=email
  aggrGroup="{}:{alertname=\"NgxEmailTest\"}" attempts=1
  err="*email.loginAuth auth: 535 \"5.7.8 Username and Password not accepted ..."
```

The same 535 before *and after* the config reload pointed to the credentials, not the pipeline: the
sender address did not match the account the Gmail App Password was created on.

## Fixes

- Input is normalized (whitespace stripped, port defaults to 587) and validated by rendering the
  template **before** the file is kept; a bad entry is deleted, so the next run asks again.
- `--test` now waits until Alertmanager's `alertmanager_config_last_reload_success_timestamp_seconds` is
  later than the Secret's last content change (`managedFields[manager=alert-email].time`). A no-op apply
  does not move that timestamp, so re-running the test with an unchanged Secret does not wait for
  nothing, and a run after a timeout still waits correctly.
- 45 seconds after sending (Alertmanager `group_wait` is 30s), the script reads the pod log for
  `NgxEmailTest` notify errors and prints them, for example `535 = wrong sender address or App Password`.

## Security notes

- A Gmail App Password can read the whole mailbox over IMAP, so the docs recommend a dedicated sender
  account.
- During setup an App Password was pasted into a chat transcript. It was treated as leaked: revoked and
  replaced, never reused.
- Alertmanager's own failures are alerting too: `AlertmanagerFailedToSendAlerts` fired during the 535
  period and resolved once the credentials were fixed.
