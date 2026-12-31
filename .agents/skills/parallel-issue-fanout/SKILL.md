---
name: parallel-issue-fanout
description: 'Run a backlog of issues to merged PRs with parallel agents: one agent per issue in its own worktree and branch, while an integrator independently verifies each branch, opens PRs and resolves conflicts by rebasing. Use when asked to fix many issues in parallel or when several agent branches must converge on one mainline.'
---

# Parallel Issue Fan-Out

## Token Efficiency

- **RTK for shell commands**: prefix external commands with `rtk` (`rtk git status`, `rtk git diff`, `rtk gh issue view <n>`, `rtk pnpm test`, `rtk read <file>`), keep prefixes inside chains, and rerun with `rtk bypass <cmd>` only if condensed output is unusable (empty when output was expected, garbled, or contradicts its exit code). Do not prefix shell builtins/keywords. The OpenCode RTK plugin also rewrites commands automatically; still prefer explicit `rtk` prefixes.
- **Caveman for chat replies**: terse, answer first, no filler or narration; keep code, commands, paths, numbers, and errors verbatim. Cards, handoffs, prompts, issues, PRs, commits, and memory files stay clear standard prose. Expand for security warnings, irreversible actions, and questions.
- **Be mindful of token usage**: use targeted reads and command output, batch independent calls, keep agent prompts concise, and avoid repeating full evidence in chat or artifacts.

Use one worker per independent issue and keep one coordinator/integrator accountable for the entire fan-out and every merge. The coordinator is not an issue worker and retains ownership of integration, verification, review gates, and merge decisions.

## Per-Task Orchestration

Run every issue through the `team-orchestration` skill: each issue is a card with an owner, file scope, acceptance criteria, and a merge gate. Track it on the agent Kanban (Backlog → Ready → Running → Review → Blocked → Merged → Archived), require code review for every change and a security review when the change touches application code, dependencies, auth, data handling, APIs, rendering, or deployment config, and merge only through the gate recorded on the card. The fan-out below is the execution mode; `team-orchestration` is the operating model for each task.

## When To Activate

- A backlog of independent issues should be fixed in parallel.
- Several agent branches must land on one mainline.

## Flow

1. **Preconditions**: read repo instructions; fetch open issues (the GitHub API works without `gh`); verify push and API credentials before fan-out.
2. **Board**: shape each issue into a `team-orchestration` card (owner, scope, acceptance, merge gate) and track its branch, PR and Kanban state in a file outside the repo. Assign one isolated worker, branch, and worktree per independent issue. Run no more than three issue workers concurrently, excluding the coordinator; use fewer when machine capacity, dependencies, file overlap, or risk call for it. Plan waves by file overlap, not fixed counts.
3. **Worktrees**: one worktree outside the repo per issue (`git worktree add <dir> -b <branch> main`), dependencies installed before the agent starts; record the worktree on the card. One issue means one branch, one worktree and one PR: never stack a second issue on an existing issue branch or reuse another issue's worktree.
4. **Agent contract** (self-contained prompt): worktree path and workdir rule; issue number, title and body verbatim from the same fetch (verify the title and body match the number before working); project conventions; the card's acceptance criteria and merge gate; verification commands; commit only (no push, branch or config changes); report format (state, summary, files, checks, risks).
5. **Integrator loop** - the coordinator/integrator retains single ownership and processes each issue as it returns, not per wave, following `team-orchestration`'s review sequence:
   - move the card to Review, freeze and identify the exact reviewed ref, then independently verify it: typecheck, full test suite (check the real exit code), and per-file format check
   - perform one comprehensive integration review for that issue and frozen ref. It covers the diff and the code-review quality axes in `team-orchestration`; do not run duplicate broad code-review and diff-review passes on an unchanged ref
   - keep the focused security review as a distinct gate when applicable, using the triggers and merge criteria in `team-orchestration`; it may run in parallel with the integration review against the same frozen ref
   - request extra focused or independent review only for elevated risk, unresolved or ambiguous findings, or a changed reviewed ref. On a changed ref, re-review changed hunks and their callers; repeat verification affected by the change
   - resolve or disposition findings with an owner before merging; push, open a PR with evidence, squash-merge
   - move the card to Merged and update the board
   - after confirming the PR is merged, remove every local worktree used for that issue, then delete its local feature branch and its remote feature branch if it still exists; check for uncommitted work first and preserve anything that must be kept
6. **Conflicts**: a failed merge means rebase onto main, combine both sides, re-verify, force-with-lease, retry. Delegate large rebases back to the owning agent.
7. **Close out**: verify main, audit every branch and worktree created during the fan-out (each merged, closed with a recorded reason, or blocked with an owner), remove all worktrees used for merged issues, and delete their local and remaining remote feature branches. Preserve the primary checkout, unrelated resources, uncommitted work that must be kept, and all resources for unmerged/active work. Consolidate architecture notes into project memory and report. A finished branch left unmerged fails close-out.

## Guardrails

- Never trust an agent's "all green": re-run the gate yourself.
- Always `git status` before pushing - uncommitted fixes are silently lost.
- Pull main before branching follow-ups.
- Never reuse another issue's branch or worktree, and never let a completed branch end without a PR or a recorded close reason.
- Do not clean up a branch or worktree until its PR is confirmed merged; never remove unrelated resources or work for an unmerged PR.
- Treat a merge API "method not allowed" as conflict-or-still-computing: retry, then rebase.
- On Windows/CRLF checkouts, check only changed files (`prettier --check <files> --end-of-line auto`) and read exit codes via `$LASTEXITCODE`, not pipelines.
- Use UTF-8-safe tooling when rewriting source files.
