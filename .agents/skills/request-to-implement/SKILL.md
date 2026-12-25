---
name: request-to-implement
description: Enforces the repository's AGENTS.md workflow before any implementation. Use at the start of any task that will edit code, when the user asks to follow AGENTS.md, or when a priming prompt requires a work item before edits.
---

# AGENTS.md Workflow Gate

This skill is a hard gate. Its purpose is to stop "jump straight to code" failures by making a written work item a precondition for any edit.

## When To Activate

- The user asks you to implement, fix, add, or change anything in this repository.
- The user provides a priming prompt referencing AGENTS.md or the workflow.
- You are about to call any edit, write, or shell tool that modifies files.

## Hard Gate (Mandatory)

You are NOT allowed to call any edit, write, or file-modifying shell tool until you have produced, in your response, a written work-item summary containing ALL of the following:

1. **Owner** — who is accountable (you, or a named agent).
2. **Scope** — the files, directories, or systems you will touch, and explicitly what you will NOT touch.
3. **Acceptance criteria** — concrete, testable conditions for "done".
4. **Merge gates** — exact checks that must pass before finishing (e.g. `pnpm tsc`, `pnpm test`, `pnpm check-format`, code review, and security review if security-sensitive).
5. **Reviewed ref** — the git ref/commit you are working from.

If any of these is missing, stop and ask the user instead of editing.

## Required First Step

Before any implementation:

1. Read `AGENTS.md` in full.
2. Load `.agents/skills/team-orchestration/SKILL.md`.
3. Shape the task as a work item using the schema in that skill (id, title, owner, state, branch, worktree, acceptance, merge_gate, handoff).
4. Output the work item in your response.
5. Only then begin implementation, staying strictly within the declared scope.

## During Implementation

- One owner per card; no overlapping writes without an integrator.
- Produce evidence (tests, logs) as you go, not just code.
- Do not expand scope silently; if scope must change, update the work item first.

## Before Finishing (Merge Gates)

Run and report results for every gate declared in the work item, at minimum:

- `pnpm tsc`
- `pnpm test`
- `pnpm check-format`
- Code review (use `code-review` skill)
- Security review (use `security-review` skill) when the change touches application code, auth, data handling, APIs, rendering, or deployment config.

Report: board/card changes, merged and pending branches, tests/evals/review evidence with reviewed ref, findings with owners/dispositions, blockers with owner and next action.

## Failure Modes To Avoid

- Agent soup: many agents without owners or gates.
- Invisible work: output exists only in chat.
- Board theater: cards with no acceptance or evidence.
- Overlapping writes without isolation.
- Skipped code review or security review.
- Unverified review ref.

## Output Standard

Every orchestration pass ends with: board/card changes, merged/pending branches, test/review evidence (with reviewed ref), findings and dispositions, blockers, and reusable-skill candidates.