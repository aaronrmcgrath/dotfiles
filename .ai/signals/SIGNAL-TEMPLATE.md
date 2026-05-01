# Signal Log: {{ticket-feature-name}}
# Created: {{YYYY-MM-DD}}
# Pipeline: {{feature-name}}

## Current State
_(AI-abbreviated — updated on each handoff)_
`[R{cycle}/{total}] {from}→{to} | +{files} | Tests: {N} | Coverage: {X}% | Status: {ready|block|needs-cleanup} | GlobalReviews: {N}/5 | Notes: {key-points}`

---

## Full History (Append-only)

### Round 1
_(AI-abbreviated header)_

**Human Summary**
_(expanded description for the human)_

---

## Handoff Rules

- Append only — never delete or edit previous entries
- AI-abbreviated version first (token-efficient), human summary second
- Include loop iteration count and cycle number
- List files changed as +Added, ~Modified, -Deleted
- Track test count, pass/fail, coverage %
- Note blockers, decisions, and next-agent instructions
- When PR is published/merged, this log is pruned (content archived in repo history)

## Mempalace Convention

When something should be stored in long-term memory:
```
[[mempalace:wing/room/topic]]
```
Agents can flag entries for mempalace write during/after their turn.
