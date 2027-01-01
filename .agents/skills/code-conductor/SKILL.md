---
name: code-conductor
description: 'Run Code Conductor-style parallel AI agent orchestration: GitHub issues as tasks, one agent per issue in an isolated git worktree/branch, coordinated PR delivery with safe merge gates and cleanup. Use when asked to parallelize a backlog, run multiple coding agents, or replicate Code Conductor workflow.'
---

# Code Conductor (Single-Skill Workflow)

Self-contained operating procedure for parallel AI coding agents. Replicates Code Conductor behavior with OpenCode agents and Git worktrees (no installer, no generated CI workflows, no auto-merge automation).

## Token Efficiency

- Prefix external shell commands with `rtk` (`rtk git status`, `rtk git worktree list`, `rtk gh issue list`, `rtk pnpm test`). Keep prefix inside chains. Do not prefix shell builtins/keywords (`cd`, `echo`, `export`, `test`, `[`, `read`, `printf`).
- Read/search only needed files/lines; batch independent tool calls.
- Keep chat/handoffs terse and factual; keep code, commands, paths, numbers, and errors verbatim.

## Goal

Ship independent tasks in parallel with zero write conflicts:

- GitHub Issues are the task queue.
- One worker agent owns one issue.
- Each worker uses one isolated git worktree and one branch.
- One integrator/coordinator owns verification, review gates, PR merge decisions, and cleanup.
- Nothing merges before required evidence and checks pass.

## Prerequisites

- Git repo with remote push access and GitHub issue/PR access.
- Auth available (`gh auth status` or equivalent API credentials). If blocked, report blocker and stop.
- Clean understanding of repo rules (read `AGENTS.md`/contributor docs before fan-out).
- For this repository: run app/package/test/build/format commands inside Docker Compose `app` service (`rtk docker compose up --build -d`, then `rtk docker compose exec app pnpm ...`). Do not run host Node/pnpm.
- A base branch/ref to branch from (default: `main`, or repo default).

## Task Model (GitHub Issues)

Use issues as the source of truth. Recommended labels (create if missing):

- `conductor:task` - eligible task
- `conductor:in-progress` - claimed by an agent
- `conductor:blocked` - blocked; needs owner/action
- `conductor:review` - implementation ready for review
- `conductor:done` - merged/complete (optional; issue close also suffices)

Task card (track in an artifact outside the repo or in the coordinator's notes):

```json
{
  "issue": 123,
  "title": "Short task title",
  "owner": "worker-a",
  "state": "Backlog|Ready|Running|Review|Blocked|Merged|Archived",
  "branch": "agent/123-short-slug",
  "worktree": "../wt-123-short-slug",
  "scope": ["allowed paths/files"],
  "acceptance": ["observable outcomes"],
  "checks": ["targeted + required checks"],
  "merge_gate": "required checks green, review complete, no unresolved blockers",
  "pr": "",
  "notes": ""
}
```

## Workflow

### 1. Shape the Backlog

1. List candidate issues (`rtk gh issue list --label "conductor:task" --state open` or API). If no label system exists, use the user-specified issue list.
2. Deduplicate: skip issues already in progress, already PR-linked, or semantically duplicated.
3. Split issues that are too large or not independently deliverable.
4. For each issue, record acceptance criteria, file scope, risk, dependencies, and merge gate. Clarify ambiguity before assigning.

### 2. Plan Waves

- Run only independent issues in parallel.
- Default max: 3 concurrent workers (plus coordinator). Use fewer for overlap/risk/machine limits.
- Wave by file overlap and dependency order, not by count.
- Never assign two workers the same issue or overlapping write scope without coordinator-owned serialization.

### 3. Claim and Isolate

For each selected issue:

1. Claim atomically: assign/self-assign and add `conductor:in-progress`; remove/avoid duplicate claims. If claim fails, do not start work.
2. Create a dedicated branch and worktree outside the repo:
   - `rtk git fetch origin`
   - `rtk git worktree add ../wt-<issue>-<slug> -b agent/<issue>-<slug> origin/main`
3. Install deps / prepare environment in that worktree as needed (inside Docker flow for this repo; do not run host pnpm).
4. Record owner, branch, worktree, and start state.

Isolation rules:

- One issue = one branch = one worktree = one PR.
- Never reuse another issue's branch/worktree.
- Never stack a second issue onto an existing issue branch.

### 4. Worker Agent Contract

Give each worker a self-contained prompt with:

- Issue number/title/body (verbatim) and acceptance criteria.
- Worktree absolute path; work only there.
- Allowed scope / forbidden areas.
- Repo conventions and required commands (Docker + `rtk` for this repo).
- Required report: state, summary, files changed, checks run with results, risks/follow-ups, exact commit SHA.

Worker rules:

- Implement only the assigned issue.
- Do not push, merge, change git config, or touch unrelated worktrees/branches.
- Do not claim/close unrelated issues.
- Run targeted checks relevant to the change; record exact commands and outcomes.
- Commit with a message referencing the issue (e.g. `Fix #123: ...`).
- If blocked, stop and report blocker + owner/next action.

### 5. Coordinator / Integrator Loop

Coordinator does not implement issue work. For each returned worker:

1. Confirm card state and exact reviewed ref (branch + SHA). Freeze ref for review.
2. Inspect changes (`rtk git status`, `rtk git diff --stat`, targeted diff). Reject if scope drifts or unrelated files changed.
3. Verify independently (do not trust worker claim): run targeted checks, then required checks for the change. For this repo, required checks are `rtk docker compose exec app pnpm tsc`, `rtk docker compose exec app pnpm check-format`, `rtk docker compose exec app pnpm test`, `rtk docker compose exec app pnpm build` as applicable to the change/risk.
4. Run one comprehensive integration review on the frozen ref: correctness, readability, architecture fit, security, performance, tests. For security-sensitive changes (app code, deps, auth, data handling, APIs, rendering, deploy/config), perform focused security review and record findings/disposition.
5. If ref changes after review, re-review changed hunks and rerun affected checks.
6. Resolve/disposition findings before merge. No unresolved Critical/High or required findings.
7. Push branch and open a PR referencing the issue (`Closes #123`). Include summary, evidence (commands/results), risks, and review notes.
8. Merge only after required checks pass and repo rules allow. Prefer squash merge. Never auto-merge blindly; never merge with failing/missing required gates.
9. Update card to Merged/Blocked with evidence.

### 6. Conflict Handling

- If merge/rebase conflicts: rebase issue branch onto latest base, resolve, re-run affected checks, force-push with lease only when necessary.
- Delegate large/confusing conflicts back to the owning worker with exact files/conflict context.
- If merge API/UI says "not allowed"/blocked, treat as checks pending, review required, or conflict; diagnose and retry only when appropriate.

### 7. Status / Visibility

Maintain a live board (table or JSON) showing:

- issue, owner, state, branch, worktree, PR, last update, blocker, next action.
- merge readiness by gate (checks, review, security review if applicable, approval/rules).

Status commands (examples):

- `rtk git worktree list`
- `rtk gh issue list --label "conductor:in-progress" --state open`
- `rtk gh pr list --search "head:agent/"`
- `rtk gh pr checks <pr>`

### 8. Cleanup (Safe)

After a PR is confirmed merged:

1. `rtk git status` in the worktree; preserve any uncommitted work that must be kept.
2. Remove the worktree: `rtk git worktree remove <path>` (only that worktree).
3. Delete local branch: `rtk git branch -d <branch>`.
4. Delete remote branch if it exists: `rtk git push origin --delete <branch>`.
5. Update card to Merged/Archived and close/update issue labels.

Never delete: primary checkout, unrelated worktrees/branches, unmerged work, or resources with unclear ownership. If ownership/disposability is unclear, stop and ask.

Uninstall/teardown equivalent (when stopping Code Conductor workflow):

- Stop active workers; record state.
- Remove only worktrees/branches created for completed/abandoned tasks after confirmation.
- Optionally remove `conductor:*` labels and local tracking artifacts you created.
- Do not remove unrelated GitHub workflows, project files, or user work.

## Guardrails

- No duplicate claims: one owner per issue at a time.
- No shared mutable worktree across workers.
- No destructive cleanup (`git reset --hard`, force-delete, volume/prune) unless explicitly requested and safe.
- No merge before required checks/reviews/gates pass.
- No silent fallback to host toolchains when Docker/required environment is unavailable.
- No "done" without evidence: commit SHA, PR link, checks, and review disposition.
- Preserve unrelated dirty changes; never revert user work you did not create.

## Done Criteria

- Every claimed issue is merged with evidence, or explicitly blocked/closed with reason and owner.
- All merged-task worktrees/branches cleaned up safely.
- Board/artifact reflects final state.
- Integrator has run final verification and recorded results.
