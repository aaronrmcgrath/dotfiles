---
name: pr-review
description: Review a PR for scope, correctness, security, tests, and style. Can be run standalone or as the final pipeline step.
---

Run a comprehensive PR review against the checklist in the pr-review skill.

Check:
1. Scope — matches the ticket/PRD requirements?
2. Code quality — follows project conventions, no dead code, proper error handling?
3. Security — OWASP basics (injection, XSS, auth, secrets)?
4. Tests — exist, meaningful, passing, coverage intact?
5. Style — lint/format clean, naming consistent?

Categorize findings: BLOCK / SUGGEST / NOTE

Write the review summary using the pr-review skill output format.
