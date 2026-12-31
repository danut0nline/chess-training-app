---
name: team-orchestration
description: 'Run team-based orchestration for agent squads: work items with owners and scope, agent Kanban state, branch isolation, control pane visibility, code and security reviews, and merge gates. Use when coordinating multiple agents in parallel across branches or worktrees — multi-agent fan-out, agent Kanban, squad coordination, or merging agent output into one product.'
metadata:
  origin: ECC
---

# Team Agent Orchestration

## Token Efficiency

- **RTK for shell commands**: prefix external commands with `rtk` (`rtk git status`, `rtk git diff`, `rtk gh pr view <n>`, `rtk pnpm test`, `rtk read <file>`), keep prefixes inside chains, and rerun with `rtk bypass <cmd>` only if condensed output is unusable (empty when output was expected, garbled, or contradicts its exit code). Do not prefix shell builtins/keywords. The OpenCode RTK plugin also rewrites commands automatically; still prefer explicit `rtk` prefixes.
- **Caveman for chat replies**: terse, answer first, no filler or narration; keep code, commands, paths, numbers, and errors verbatim. Cards, handoffs, prompts, issues, PRs, commits, reviews, and memory files stay clear standard prose. Expand for security warnings, irreversible actions, and questions.
- **Be mindful of token usage**: use targeted reads and evidence, batch independent calls, keep prompts and handoffs concise, and do not restate full diffs or outputs.

Use this skill when agents are managed like a team rather than a single assistant. Make team-based work reliable through clear work items, explicit ownership, visible state, branch isolation, code and security review, evidence, and merge gates.

## When To Activate

- The task spans multiple agents, tools, harnesses, branches, or worktrees.
- The user mentions team orchestration, agent Kanban, squad, conductor, control pane, manager, desktop app, Zellij, tmux, Hermes, Devin, Codex, Claude Code, or multi-agent work.
- A project needs shared workflow state across people and agents.
- Existing agent fan-out produces output but not mergeable product.

## Operating Model

Treat every agent as a teammate with a narrow contract:

- **Owner**: person or agent accountable for the work item.
- **Scope**: files, branch, tool surface, and forbidden areas.
- **State**: backlog, ready, running, review, blocked, merged, or archived.
- **Evidence**: tests, screenshots, logs, security findings, or eval reports.
- **Merge gate**: exact conditions required for integration.

## Agent Kanban

Use agent Kanban when work must be visible across sessions.

| Column   | Meaning                             | Exit Criteria                                                       |
| -------- | ----------------------------------- | ------------------------------------------------------------------- |
| Backlog  | Candidate work item, not yet shaped | Acceptance criteria written                                         |
| Ready    | Shaped and assignable               | Owner and branch/worktree assigned                                  |
| Running  | Agent is actively working           | Handoff artifact and changed files exist                            |
| Review   | Work is complete but not merged     | Required tests, one integration review, applicable security review, and risk check pass |
| Blocked  | Needs external input or failed gate | Blocker has owner and next action                                   |
| Merged   | Integrated into mainline            | PR merged or local main updated                                     |
| Archived | No longer relevant                  | Reason recorded                                                     |

Each card should fit this schema:

```json
{
  "id": "agent-card-001",
  "title": "Build workflow feature",
  "owner": "agent-name",
  "state": "running",
  "branch": "product/workflow-feature",
  "worktree": ".",
  "acceptance": [
    "Feature meets the stated requirements",
    "Focused tests pass",
    "Integration review completed",
    "Security review completed if the change affects application code or configuration"
  ],
  "merge_gate": "required tests, integration review, applicable security review, and catalog check pass",
  "handoff": "path/to/handoff.md"
}
```

## Security Review

Include a security review before merge when work changes application code, dependencies, authentication, authorization, data handling, APIs, frontend rendering, or deployment configuration. For documentation-only changes, record that a code security review was not applicable.

Use the `security-review` skill (named `security-review-scan`) where available. Otherwise, perform a read-only, repository-specific review:

- Discover the actual stack and trace relevant routes and data flows.
- Check authentication, authorization, user-data ownership, input validation, injection, secrets, browser risks, dependencies, and deployment controls relevant to the change.
- Use Checkmarx-inspired static analysis: trace untrusted sources through transformations and sanitizers to sensitive sinks; include the source-to-sink path and code locations.
- Assess reachability, attacker control, impact, existing mitigations, and confidence. Map findings to CWE/OWASP where useful.
- Do not edit files during the review, probe live systems, expose secrets, or claim a Checkmarx scan unless Checkmarx was actually run.
- Record findings, tools/commands used, and limitations in the handoff or review artifact.

**Security merge gate:**

- No unresolved Critical or High findings.
- Medium findings have an owner and documented disposition; Low findings are recorded when relevant.
- The review covers the changed security-sensitive paths, not just a generic repository scan.
- If a finding requires a fix, create or assign a follow-up work item and re-review the fix before merge.

## Code Review

Every code change must receive one comprehensive integration review before merge. This review includes the diff and the code-review quality axes below; it replaces separate broad code-review and diff-review passes on the same unchanged ref. Use the `code-review-and-quality` skill where available. Otherwise, review the change across five axes:

- **Correctness**: requirements, edge cases, error paths, state consistency, and regression tests.
- **Readability**: clear names and control flow; avoid unnecessary complexity and dead code.
- **Architecture**: fit with existing patterns, boundaries, dependencies, and abstractions; prefer changes that reduce complexity.
- **Security**: input handling, authorization, secrets, injection, output encoding, and untrusted external data. Use the dedicated Security Review section for focused analysis when applicable.
- **Performance**: unbounded work, N+1 queries, unnecessary I/O or rendering, and missing pagination or limits.

Review tests and context, then inspect the implementation. Verify findings against callers, guards, and tests; distinguish defects introduced by the change from pre-existing issues. Zero findings is valid. Label findings by required action and severity, and provide a concrete remedy for structural problems.

Before relying on verification, identify the exact reviewed ref and ensure evidence comes from that ref, not uncommitted changes in another session or worktree. Record the ref and checks in the handoff. Request additional focused or independent reviews when risk is elevated, findings remain unresolved or ambiguous, or the reviewed ref changes. On a changed ref, review the new hunks and their callers rather than repeating the broad review.

Give the integration reviewer, and the security reviewer when applicable, a worktree at the exact reviewed ref or a binary patch, rather than a shared worktree parked on the base commit. Reviewers may run focused tests, typecheck, and format checks on that ref, and must record the ref, the commands they ran with their results, and any verification they could not perform. Run the integration review and any applicable focused security review concurrently on the same ref. Security review remains a distinct gate under the Security Review section; it is not replaced by the integration review.

**Code-review merge gate:**

- No unresolved Critical or required findings.
- Optional suggestions and nits are clearly distinguished from merge blockers.
- Tests/build results and any verification limitations are recorded.
- Large or mixed-purpose changes are split or have a documented reason to remain together.

## Team-Based Orchestration Flow

1. **Shape the board**: turn fuzzy goals into work items with owners, scope, acceptance criteria, and merge gates.
2. **Pick execution mode**: single-agent, dynamic workflow mode, dmux/tmux, worktree fan-out, or external desktop orchestrator.
3. **Assign boundaries**: one worker per issue/card, clear file scope, isolated branches/worktrees, and no overlapping writes without the single coordinator/integrator, who owns integration and every merge gate.
4. **Run agents**: each agent produces evidence and handoff notes, not just code.
5. **Review on one ref**: verify required tests/build, then run one comprehensive integration review and the applicable focused security review in parallel against the same frozen ref. Avoid duplicate broad reviews on an unchanged ref. Add focused or independent review for elevated risk or unresolved/ambiguous findings; when the ref changes, re-review changed hunks and their callers. Resolve or disposition findings, then complete risk and content/product checks.
6. **Merge deliberately**: one integrator resolves conflicts and updates the control pane or status artifact.
7. **Clean up after merge**: once the PR is confirmed merged, remove every local worktree used for that PR, then delete its local feature branch and its remote feature branch if it still exists. Check worktrees for uncommitted changes first and preserve anything that must be kept. Never remove the primary checkout, unrelated branches/worktrees, or resources for unmerged work.
8. **Extract reusable skill**: if the card pattern repeats, promote it into `skills/`.

## Control Pane Requirements

A useful control pane should show:

- Active work items and their Kanban state.
- Owner, harness, branch, worktree, and last heartbeat.
- Links to handoffs, tests, code and security reviews, screenshots, and PRs.
- Blockers grouped by owner and unblock action.
- Merge readiness by gate, not intuition.
- Reusable workflow candidates that could become shared skills.

Do not add automation until the operator can answer: who owns this, what changed, what gate failed, what security review applies, and what can safely merge?

## Dynamic Workflow Compatibility

When a card needs dynamic workflow mode:

- Put the task-local harness under the card owner.
- Store inputs and outputs on the card.
- Require an eval before moving from Running to Review.
- Include code review before merge and security review when the workflow changes security-sensitive behavior.
- Promote the harness to a shared skill only after repeat use.

## Failure Modes To Watch

- **Agent soup**: many agents running without owners or merge gates.
- **Invisible work**: useful output exists only in a chat transcript.
- **Board theater**: cards have no acceptance criteria or evidence.
- **Overlapping writes**: parallel agents edit the same files without isolation.
- **Skipped code review**: changes merge without review evidence or a clear disposition of required findings.
- **Skipped security review**: security-sensitive changes merge without review evidence.
- **Unverified review ref**: review or test evidence comes from a dirty or different checkout.
- **Serial review of a moving target**: each review round runs against a new ref instead of one frozen ref, so findings chase each other.
- **Mixed-issue branch**: two issues' changes share one branch, so neither can merge independently.
- **Unmerged finished work**: a branch with completed changes never reaches a PR or merge, then rots or is lost.
- **Unowned findings**: security issues are reported but have no disposition or owner.
- **No product artifact**: the process produces docs but no runnable or publishable surface.

## Output Standard

Finish each orchestration pass with:

- Board/card changes.
- Merged and pending branches.
- Tests, evals, code-review and applicable security-review evidence, including the reviewed ref.
- Code and security findings with their owners or dispositions.
- Blockers with owner and next action.
- New shared skill candidates.
