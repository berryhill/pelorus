# Pelorus Autonomous Intake & Implementation Graph (100% Pure Aegis Primitives)

Zero custom loop scripts—composed strictly from built-in **Aegis v8** primitives (`github.issue.read.v1`, `github.issue.has_comment.v1`, `github.issue.comment.v1`, `repo.*`, `model.advice.v1`, `decision.rubric.v1`, `budget.remaining.v1`, `github.branch.push_pr.v1`, `github.ci.watch.v1`, `github.pr.merge.v1`), **Charter v2** least-privilege boundaries, and a closed **`github.poll.v1`** polling connector on `silas-workstation:8444`.

## GitHub Assignment + Label Routing

One shared polling connector (`cn-pelorus-github-poll`) polls open issues in `berryhill/pelorus` assigned to **`berryhill`** (`assignee_filter: "berryhill"`, `allow_operational_labels: true`) every 30s and feeds two deterministic Triggers:

| GitHub Issue State | Trigger Fired | Target | Behavior |
| :--- | :--- | :--- | :--- |
| Assigned to `berryhill` + label **`intake`** (`labels not_contains implement`) | `tr-pelorus-intake` | Standalone Loop `pelorus-issue-intake` | Checks `github.issue.has_comment.v1` for `<!-- aegis-intake:v1 -->`. If absent, inspects a read-only snapshot of `berryhill/pelorus@main`, drafts a codebase-grounded intake review, posts it via `github.issue.comment.v1`, and verifies baseline `pnpm typecheck`. If already present, skips drafting/posting with zero LLM tokens spent. |
| Assigned to `berryhill` + label **`implement`** (not yet intaked) | `tr-pelorus-implement` | 5-Node Graph `pelorus-implementation-v1` | Wave 0 (`intake`) runs the exact same `pelorus-issue-intake` Loop, posting the `<!-- aegis-intake:v1 -->` review comment and forwarding it in `RepoIssueContext.Comments` to `implement` -> `verify_tests` -> `review_audit` -> `deliver` (`protected_merge`, opening a PR, waiting for `.github/workflows/ci.yml` `Verify & Test`, squash-merging to `main`, closing the issue, and triggering LKE deploy). |
| Assigned to `berryhill` + label **`implement`** (already intaked) | `tr-pelorus-implement` | 5-Node Graph `pelorus-implementation-v1` | Wave 0 (`intake`) sees `<!-- aegis-intake:v1 -->` via `github.issue.has_comment.v1` (`present`), skips LLM drafting & comment posting, carries the existing intake review straight into `implement`, then verifies, audits, and auto-merges on green CI. |

## Least-Privilege Trust Boundaries (`Charter v2`)

1. **Wave 0 (`intake`, `ch-pelorus-intake`, `rt-antigravity` / `neon-medium`):** `read-only-snapshot`; caps `github.read`, `github.comment`, `repo.read`, `repo.check`, `repo.check.exec:pnpm`, `repo.allow:berryhill/pelorus`, `model.turn` — **zero repo write, zero branch push, zero PR merge**.
2. **Wave 1 (`implement`, `ch-pelorus-implementer`, `rt-antigravity` / `neon-high`):** `ephemeral-worktree-only`; up to 4 bounded edit/test/review/repair passes — **zero `github.*` capabilities**.
3. **Wave 2 (`verify_tests`, `ch-pelorus-verifier`, `rt-nokey-deterministic` / `default`):** `read-only-snapshot` (`0444`) — **zero write, zero LLM, zero GitHub**.
4. **Wave 3 (`review_audit`, `ch-pelorus-auditor`, `rt-antigravity` / `neon-medium`):** `read-only-snapshot` (`0444`) — **zero write, zero GitHub**.
5. **Wave 4 (`deliver`, `ch-pelorus-deliverer`, `rt-nokey-deterministic` / `default`):** `ephemeral-worktree-only`; `github.read`, `github.publish`, `github.merge`, `repo.check`, `repo.check.exec:pnpm` — **zero coding model turns**.

## Deployment & Activation on `silas-workstation:8444`

1. Update `aegis` on `silas-workstation` to include the native `github.issue.has_comment.v1`, `github.issue.comment.v1`, and `not_contains` primitives from `berryhill/aegis` `main`.
2. Ensure `pnpm` and `node` (v22+) are available in Aegis `check.path_dirs` and `gh` is authenticated on `silas-workstation`.
3. Authenticate and run the idempotent bootstrapper:

   ```bash
   # bash
   eval "$(/home/silas/.local/bin/aegis --config /home/silas/.aegis/aegis.yaml auth login)"
   python3 aegis/bootstrap.py --activate-triggers
   ```

   ```fish
   # fish
   set -gx AEGIS_PRINCIPAL_SESSION (/home/silas/.local/bin/aegis --config /home/silas/.aegis/aegis.yaml auth login | string replace -r '^export AEGIS_PRINCIPAL_SESSION=' '')
   python3 aegis/bootstrap.py --activate-triggers
   ```

   - `bootstrap.py` auto-discovers the existing `github.poll.v1` bbolt `secret_binding` from `aegis connectors list` (override with `--copy-secret-binding-from <id>` or `--poll-secret-scope <scope>`) and auto-detects `gh:<login>` (override with `--github-identity`).
   - Pass `--delivery-target no_merge` to narrow delivery to PR-only without auto-merge.
