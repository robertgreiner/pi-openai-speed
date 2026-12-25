# Pi OpenAI Speed: working notes

A Pi extension that adds Normal, Fast and Ultrafast speed controls, and a matching footer, for the OpenAI models listed in `README.md`.
In use. This repository is public.

## Delivery

- **Fast check:** `make check` installs the locked packages, then runs the tests and the typecheck.
- **Full check:** `make check-all` adds CI's syntax check of `benchmark.py`. Only CI runs Node 22, 24 and 26.
- **Review:** Cursor Bugbot.
- **Merge:** deploys nothing. Sessions keep the version their machine has installed.
- **Deploy:** on each machine, `pi update git:github.com/robertgreiner/pi-openai-speed`, then `/reload` in open sessions. Plain `pi update` updates Pi only. To roll back, revert on `main` and run the same command.

## Secrets

None. Tests and CI use no credentials; Pi supplies the provider login.

## Limits

- Never add a default that turns on Fast or Ultrafast without stating what it costs. Installing the extension must not turn on a paid tier.
- `benchmark.py` sends billable requests, three per repetition. State the cost before running it; no check runs it.
- The request hook runs on every model request in every session that loads the extension. It changes the service tier only, and only for the listed models.
- Nothing personal goes in: no credentials, session files or benchmark output.
