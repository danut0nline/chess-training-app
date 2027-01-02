---
name: front-load-merge-scope
description: 'Front-load issue scope and permissions at kickoff: one explicit confirmation covers implementation start, merge-if-checks-pass, and post-merge cleanup. Use for single-issue requests to reduce run fragmentation while preserving AGENTS gates.'
---

# Front-Load Merge Scope

Use for one issue/feature thread. Goal: fewer confirmation round-trips, no safety-gate bypass.

## Token Efficiency

- Prefix external shell commands with `rtk`; keep prefix inside chains. Do not prefix shell builtins/keywords.
- Keep replies terse and factual; keep code/commands/paths/errors verbatim.
- Read/search only needed files/lines; batch independent tool calls.

## Workflow

### 1) Issue gate (first)

- Search for an existing GitHub issue; avoid duplicates.
- If none, create one (user story + context + acceptance criteria).
- If search/create is blocked (auth/tooling/access), report blocker and stop. No code changes.

### 2) Clarify

- If requirements are unclear, use `grill-me` or ask one focused clarifying question at a time.
- Resolve scope/ambiguity that changes implementation before planning.

### 3) Plan + single confirmation (stop gate)

- Assess size/scope. If too large or independently deliverable, split into linked sub-issues before implementation.
- Present a compact plan:
  - scope (in/out), files/areas, steps
  - risks/dependencies
  - verification (targeted first; required checks as applicable)
  - PR plan (one PR, `Closes #<issue>`)
  - merge/cleanup plan
- Ask for **one explicit confirmation** that covers:
  - start implementation now on this scope
  - permission to merge the PR if required checks pass and repo rules allow
  - permission to delete the feature branch/worktree after confirmed merge (safe cleanup)
- **Do not start implementation until that explicit confirmation.** If confirmation omits merge/cleanup permission, proceed only with implementation after confirmation and ask for merge permission later (never merge without explicit permission).

### 4) Execute (after confirmation)

- Work in an isolated worktree/branch for the issue; one issue = one branch/worktree = one PR.
- Follow AGENTS: Docker Compose `app` for app commands (`rtk docker compose ...`, checks via `rtk docker compose exec app pnpm ...`); no host Node/pnpm.
- Keep scope to the confirmed issue. If scope changes materially, stop and re-confirm.

### 5) Verify and report

- Run targeted checks first, then required checks as applicable (`pnpm tsc`, `pnpm check-format`, `pnpm test`, `pnpm build`).
- Report evidence: changed files, commands/results, PR URL, commit/SHA, merge status.
- If PR is not merged, state "not merged" and why.

### 6) Merge / cleanup (only with explicit permission)

- Merge only with explicit user permission and only when required checks pass and repo rules allow.
- After confirmed merge: ensure no uncommitted work to preserve, then remove worktree, delete local/remote feature branch, prune refs. Never delete primary checkout, unrelated worktrees/branches, or unmerged work.

## Stop conditions (must stop and report)

- Issue missing/blocked; auth/tooling/access missing.
- Requirements unclear or scope materially changed.
- Checks failing, required rules block merge, or merge state unknown.
- Merge/cleanup permission not explicitly granted.
- Risky/destructive action or ownership/disposability unclear.

## Prompt template

```text
Follow AGENTS.md strictly. Use the front-load-merge-scope skill for issue #<n>.
- Confirm issue exists; clarify ambiguity.
- Present plan and ask for ONE explicit confirmation covering: implement now + merge if checks/rules pass + cleanup after merge.
- Do not start coding before that confirmation.
- After confirmation: isolated worktree/branch, Docker+rtk checks, PR with Closes #<n>, evidence, merge/cleanup only if permitted.
```
