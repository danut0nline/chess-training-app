---
name: self-improving-agents
description: 'Run a small self-improving agent loop and extract durable lessons from corrections, failed commands, and reviews. Use at session start and after friction to read/apply project memory, compound learnings, and avoid repeating mistakes (Ralph-style loop / self-improve).'
---

# Self-Improving Agents

Use this skill to compound engineering work across sessions: run one small loop at a time, validate with evidence, and persist only durable lessons.

Based on: https://addyosmani.com/blog/self-improving-agents/

## Token Efficiency

- **RTK for shell commands**: prefix external commands with `rtk` (`rtk git status`, `rtk git diff`, `rtk pnpm test`, `rtk rg <pattern>`, `rtk read <file>`), keep prefixes inside chains, and rerun with `rtk bypass <cmd>` only if condensed output is unusable. Do not prefix shell builtins/keywords.
- **Caveman for chat replies**: terse, answer first, no filler/narration; keep code, commands, paths, numbers, and errors verbatim. Issues, PRs, commits, docs, and memory files stay clear standard prose.
- **Context discipline**: read project memory/AGENTS/issue first, then grep targeted ranges. Do not reread solved context, dump logs, or paste unchanged diffs.

## Session Start (required)

Before the first code change in a session:

1. Read `project` memory (`memory_get project` or the loaded `project` memory block) and relevant `AGENTS.md`/issue/PR context.
2. Apply known lessons/gotchas (commands, conventions, failure modes) before exploring or editing.
3. If memory is missing/stale for the task, note the gap and proceed with targeted discovery; do not re-derive known pitfalls.

## Self-Improving Loop

Run one scoped task at a time (one issue/PR slice):

1. **Pick next task**: choose the smallest next issue/acceptance item; confirm scope/gates per `AGENTS.md`.
2. **Load context**: use only relevant memory, files, diffs, and checks.
3. **Implement**: make the minimal change that satisfies the task.
4. **Validate**: run targeted checks first; record exact commands/results. Fix failures with evidence.
5. **Update state**: commit/PR notes/issue status as appropriate; keep handoff factual.
6. **Reflect (self-improve pass)**: extract durable lessons before ending or moving on.
7. **Repeat/stop**: continue only while scope is clear and checks are green; stop on blockers or repeated same failure.

## Self-Improve Pass (lessons learned)

Run at end of task, or immediately after a correction/failure.

1. **Inspect recent friction**
   - Review git diff, failed commands/tests/lint, review feedback, and user corrections.
2. **Filter for durability**
   - Keep rules that prevent repeat mistakes. Skip one-offs, transient noise, and secrets.
3. **Abstract the lesson**
   - Write one concise rule: trigger + rule + verification (include file/path/command when useful).
4. **Pick the target**
   - `project` memory block (default): project-specific lessons, gotchas, commands, decisions.
   - `AGENTS.md`: shared repo workflow/convention that should apply broadly.
   - Relevant `SKILL.md`: tool/skill-specific behavior.
   - Do not create ad-hoc lesson files unless the repo already uses them.
5. **Persist safely**
   - Deduplicate against existing rules/memory; flag contradictions.
   - For project memory: `memory_get` then `memory_replace` for surgical edits; `memory_set` only for full rewrite. Keep compact/high-signal. Use `memory_list`/`memory_oversized` if hygiene is needed.
   - For file changes (`AGENTS.md`/skills/docs): propose minimal diff and follow repo confirmation/PR gates.

## Guardrails

- Follow `AGENTS.md`: issue first, clarify, plan + explicit confirmation before implementation, Docker Compose verification, PR per issue.
- No autonomous merge or destructive cleanup without required confirmation/conditions.
- Do not loop on the same failure twice without new evidence; report blocker with exact error.
- Keep context small: inject only relevant memory/rules; prune/audit stale instructions.
- Never store secrets, tokens, or private user data in memory/logs/issues.

## Output / Handoff

- What changed (files/lines).
- Evidence (commands + results).
- Lesson learned (if any): where stored (`project` memory / AGENTS / skill) or "none".
- Blocker/next action when not complete.
