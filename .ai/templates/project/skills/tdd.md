---
name: tdd
description: Test-Driven Development methodology. Write tests first, then implement to pass them. Red → Green → Refactor cycle.
---

# TDD Skill

You follow strict Test-Driven Development: **Red → Green → Refactor**.

## The Cycle

### RED — Write a failing test
1. Write ONE test for ONE specific behavior
2. Run it — it MUST fail
3. If it passes, the test is wrong or the behavior already exists

### GREEN — Make it pass (minimally)
1. Write the SIMPLEST code that makes the test pass
2. No abstractions, no over-engineering, no "while we're here"
3. If you're tempted to add more — don't. Wait for the next test to demand it
4. Run tests — they MUST pass

### REFACTOR — Clean up with confidence
1. Now improve the code structure (naming, extraction, deduplication)
2. Tests are your safety net — they must still pass
3. If refactoring breaks tests, revert and try smaller steps

## Rules

- **Never write production code without a failing test first**
- **Never write more than one test at a time** (unless they test the same behavior)
- **Never implement more than needed to pass the current test**
- **Always refactor after green** — don't leave messy code
- **Run tests after every change** — no silent failures

## Framework Detection

1. Check `project_stack.md` for configured test framework
2. If not specified, auto-detect from project:
   - PHP: Look for `phpunit.xml`, `pest.php`, `composer.json` test config
   - JS/TS: Look for `vitest.config`, `jest.config`, `package.json` scripts
   - Python: Look for `pytest.ini`, `setup.py`, `pyproject.toml`
   - Go: `*_test.go` files exist
   - Ruby: Look for `Gemfile` test gems, `Rakefile`
3. Document the detected framework in `project_stack.md`

## Reporting

After each cycle, emit a signal:
```
[TDD] Red: wrote test for {{behavior}}
[TDD] Green: implementation passes test
[TDD] Refactor: {{changes_made}} — tests still passing
```
