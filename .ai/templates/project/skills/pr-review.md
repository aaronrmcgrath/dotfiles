---
name: pr-review
description: Comprehensive PR review — checks code quality, security, scope adherence, test coverage, and style. Used standalone or as the final pipeline step.
---

# PR Review

Perform a thorough review of code before it's submitted to the human. This is the **last gate** before PR submission.

## Input

- A feature, branch, or set of changes ready for review
- The originating PRD or issue (scope reference)
- Project stack (`project_stack.md`)

## Review Checklist

### Scope
- [ ] Changes match the issue/PRD requirements
- [ ] No feature creep or scope additions without note
- [ ] All acceptance criteria are met

### Code Quality
- [ ] Follows project conventions (naming, structure, patterns)
- [ ] No dead code, commented-out code, or debug statements
- [ ] No abstractions beyond what's needed
- [ ] Error handling is appropriate (not over/under-engineered)
- [ ] No hardcoded values that should be config
- [ ] Logging is present where useful, absent where noisy

### Security (Basic)
- [ ] No SQL injection vectors (parameterized queries)
- [ ] No XSS vectors (proper escaping/sanitization)
- [ ] Auth checks present on protected routes/endpoints
- [ ] No secrets, keys, or tokens in code/config
- [ ] Input validation on all external data
- [ ] Rate limiting on sensitive endpoints (auth, payments, etc.)

### Tests
- [ ] Tests exist for new/changed behavior
- [ ] Tests actually test behavior (not just pass trivially)
- [ ] Coverage hasn't decreased significantly
- [ ] Edge cases and failure modes are covered

### Style & Consistency
- [ ] Matches existing project formatting (lint rules pass)
- [ ] Variable/function names are consistent with project conventions
- [ ] No mixed language/style patterns

## Process

1. Read the diff — understand every change
2. Check against scope (PRD/issue acceptance criteria)
3. Run the checklist above
4. Categorize findings:
   - **BLOCK** — must fix before submission
   - **SUGGEST** — should fix, but not blocking
   - **NOTE** — observation only, no action needed

5. Write the review summary

## Output Format

```
## PR Review: {{feature-name}}

### Verdict: PASS / NEEDS CHANGES

### BLOCK (Must Fix)
- {{finding}} → {{location}}

### SUGGEST (Should Fix)
- {{finding}} → {{location}}

### NOTE (FYI)
- {{finding}}

### Summary
{{Brief overall assessment}}
```

## Signal Log

Append to signal log:
```
[PR-REVIEW] {{feature-name}} → Verdict: {{PASS|NEEDS-CHANGES}} | Block: N | Suggest: N | [[mempalace:pr-reviews-if-pattern]]
```

If PR is being auto-drafted for submission, use the signal log content as PR description.
