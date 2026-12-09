# NEXUSFLOW — Phase 5.1 verification ledger

Append-only record of every verification command run during Phase 5.1
closure (resumed 2026-12-09 after the low-memory interruption). One row per
run. Interrupted runs are recorded as INTERRUPTED, never as passed.

Machine: Windows 11, 15.6 GB RAM (≈2 GB free at resume; no orphaned
mongod/node processes from the interrupted session were found). Node v24.20.0.
All suites run sequentially, one at a time.

| # | Date | Commit | Command | Result | Passed | Failed | Blocked | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | 2026-12-09 | 6dc5d74 | GitHub Actions `CI` (push) | success | — | — | — | Counts not available (job logs need auth) |
| 2 | 2026-12-09 | 6dc5d74 | GitHub Actions `Security` (push) | **failure** | — | — | — | gitleaks: 2 findings, `aws-access-token` = synthetic `AKIAABCDEFGHIJKLMNOP` in `server/tests/security/phase51.aiContext.test.js:72,80` (commit fdbf792) |
| 3 | 2026-12-09 | 6dc5d74 + allowlist | gitleaks 8.30.1 `git` full history, repo `.gitleaks.toml` | no leaks | — | 0 | — | After exact-value allowlist of the synthetic key. Note: the push-triggered action scans only the pushed range, so this local full-history scan is the evidence for the history fix |
