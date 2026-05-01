---
name: prd-to-issue
description: Convert a Product Requirements Document into actionable issues/stories/tickets. Breaks PRD requirements into dev-sized tasks with acceptance criteria.
---

# PRD to Issue

Convert a PRD into a set of **actionable, scoped issues/stories/tickets** that the Orchestrator can hand to agents.

## Input

- A PRD (from `/write-a-prd` or docs/)
- Project stack (`project_stack.md`)
- Ubiquitous language (`ubiquitous_language.md`)

## Issue Template

```markdown
## Issue: {{Story Title}}

**ID**: PRD-{{X}}
**PRD**: {{prd-reference}}
**Epic**: {{feature-name}}
**Priority**: High/Medium/Low
**Estimate**: S/M/L/XL

### User Story
As a {{role}}, I want {{action}}, so that {{benefit}}.

### Acceptance Criteria
- [ ] {{Criterion 1}}
- [ ] {{Criterion 2}}
- [ ] ...

### Technical Notes
- Relevant files/components
- API endpoints needed
- Database changes
- Dependencies on other issues

### Test Notes
- Key test scenarios to cover
- Edge cases to consider

### Definition of Done
- [ ] Tests written and passing
- [ ] Code reviewed
- [ ] Security implications considered
- [ ] Documented (if user-facing)
```

## Rules

- **One behavior per issue** — if an issue does multiple things, split it
- **Independent** — issues should be developable in parallel where possible
- **Testable** — every issue must have clear acceptance criteria
- **Right-sized** — each issue should be completable in one loop cycle (not days)
- **Dependency-ordered** — note what must be built first

## Process

1. Read PRD requirements
2. Identify natural boundaries (models, endpoints, UI components)
3. Create one issue per boundary
4. Add acceptance criteria drawn from PRD requirements
5. Note dependencies between issues
6. Output the full issue set

## Signal Log

Append to signal log:
```
[PRD→ISSUES] {{feature-name}} → N issues generated | IDs: PRD-1, PRD-2, ... | [[mempalace:issues/{{feature-name}}]]
```
