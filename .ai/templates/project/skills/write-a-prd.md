---
name: write-a-prd
description: Generate a Product Requirements Document (PRD) from ideas, specs, or grill-me session output. Structured, actionable, and ready for /prd-to-issue.
---

# Write a PRD

Create a **Product Requirements Document** that is clear enough for a dev team to execute without ambiguity.

## Input

- Ideas, specs, or `/grill-me` session output
- Project stack (`project_stack.md`)
- Ubiquitous language (`ubiquitous_language.md`)

## PRD Template

```markdown
# PRD: {{Feature Name}}

## Context
- **Why**: Problem this feature solves
- **Users**: Who benefits
- **Stakeholders**: Who cares/reviews

## Goals
- Primary goal (one sentence)
- Secondary goals (if any)

## Non-Goals
- What this explicitly does NOT cover

## Requirements

### Functional
1. {{Requirement}} — Must/Should/Could — Acceptance criteria
2. ...

### Technical
- Architecture notes
- API changes
- Data model changes
- Dependencies

### Non-Functional
- Performance targets
- Security requirements
- Accessibility
- Browser/device support

## Success Criteria
- Measurable outcomes (e.g., "Reduce checkout time by 30%")
- How we'll measure

## Risks & Mitigations
| Risk | Impact | Likelihood | Mitigation |
|------|--------|------------|------------|

## Rollout Plan
- Phases (if any)
- Feature flags
- Rollback plan

## Open Questions
- Items that need resolution before development
```

## Rules

- Use ubiquitous language from `ubiquitous_language.md`
- Be specific — no "make it fast" or "improve UX" without metrics
- Requirements are testable — each one maps to test cases later
- Non-goals are as important as goals — prevent scope creep
- Keep it concise — no prose walls, use tables and lists

## Output

1. Write the PRD to `docs/prds/{{YYYYMMDD}}_{{feature-name}}.md`
2. If mempalace topic identified, tag: `[[mempalace:prds/{{feature-name}}]]`
3. Signal: `[PRD] Written: {{feature-name}} → ready for /prd-to-issue`
