---
name: request-issue
description: 'Gate every user request through the AGENTS.md workflow: find/create a GitHub issue, clarify requirements, produce an implementation plan, get explicit confirmation, then execute. Use when starting work on a user request or when asked to "follow AGENTS.md" / "request issue".'
---

# Request Issue

Run this before implementation for any user request.

## Token Efficiency

- Use `rtk`-prefixed shell commands (`rtk git status`, `rtk gh issue list`, `rtk pnpm test`, etc.). Keep prefix inside chains. Do not prefix shell builtins/keywords.
- Keep chat replies terse and factual; keep code/commands/paths/errors verbatim.
- Read/search only what is needed; batch independent tool calls.

## Workflow (required gate)

1. **Session start + issue first**
   - Use `self-improving-agents`: read `project` memory for lessons learned before work.
   - Search for an existing GitHub issue that matches the request (avoid duplicates).
   - If none exists, create one framed as a user story with context and acceptance criteria.
   - If issue creation/search is blocked (missing `gh` auth/tooling/access), report the blocker clearly and stop. Do not proceed silently.

2. **Clarify**
   - If requirements are unclear, use `grill-me` (or ask one focused clarifying question at a time) before planning.
   - Resolve scope/ambiguity that would change implementation.

3. **Plan + confirm (stop gate)**
   - Assess size/scope. If too large or independently deliverable, split into linked sub-issues with clear scope and acceptance criteria before implementation.
   - Present an implementation plan: files/areas, steps, dependencies/risks, and verification commands.
   - Ask the user to confirm the plan. **Do not start implementation until explicit confirmation.**

4. **Implement (after confirmation only)**
   - Follow `team-orchestration` / `parallel-issue-fanout` as AGENTS.md requires for the work shape.
   - Work in Docker Compose per AGENTS.md (`rtk docker compose ...`; checks via `rtk docker compose exec app pnpm ...`).
   - For each issue fix, use a dedicated PR referencing the issue (e.g. `Closes #123`); no unrelated fixes in the same PR.

5. **Verify and report**
   - Run targeted checks first; then required checks (`pnpm tsc`, `pnpm check-format`, `pnpm test`, `pnpm build` as applicable).
   - Report evidence (commands/results, key file refs). Do not claim done without evidence.
   - Capture durable lessons in `project` memory via `self-improving-agents` (no secrets/one-offs).
   - After PR is confirmed merged, clean up feature branch/worktree per AGENTS.md.

## Prompt template

Use this when asking an agent to follow the workflow:

```text
Follow AGENTS.md strictly. Use the request-issue skill.
- Find/create the GitHub issue first; stop and report if blocked.
- Clarify unclear requirements.
- Present an implementation plan and wait for my explicit confirmation before coding.
- After confirmation, implement per AGENTS (Docker Compose, rtk, targeted checks, PR per issue).
- Show evidence of verification.
```
