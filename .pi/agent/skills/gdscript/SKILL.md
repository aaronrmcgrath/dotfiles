---
name: gdscript
description: "GDScript 4 / Godot 4 rules: typing, tabs, headless validation, function-level edits. Load when editing .gd files or Godot projects."
---

# GDScript / Godot 4

## Version & Target

- **Godot 4.x** (4.7 in current projects). Never use Godot 3 APIs (`yield`, `onready`, `export var`, `connect("sig", obj, "method")`, `KinematicBody`, `instance()`).
- GDScript 2.0 syntax: `@onready`, `@export`, `await`, `signal.connect(callable)`, `PackedScene.instantiate()`.
- Typed GDScript: static types on vars, params, and return values (`var hp: int = 0`, `func f() -> void:`).

## Conventions

- **Indent with tabs** (GDScript default; match the existing files exactly).
- One responsibility per script. Compose with child nodes and small `RefCounted` helpers, not deep inheritance.
- Signals for upward communication; direct calls for downward.
- Use `class_name` only for scripts you reference by type across the project.
- Autoloads (singletons) are valid identifiers. Do not "fix" references to them.

## Tools (generic code_* tools cover .gd)

- Use **`code_list_symbols`** and **`code_read_symbol`** before editing a `.gd` file. Use **`code_write_symbol`** (local GPU coder) by default for a function. Use **`code_patch_symbol`** only for a small surgical edit (≤5 lines) or as a coder fallback. Use **`code_delete_symbol`** and **`code_move_symbol`** for removal and moves between scripts.
- Use **`code_new_file`** for a new `.gd` script. Use **`code_check`** to compile-check, with errors attributed per file.
- Use **`code_test`** to run `tests/test_*.gd` SceneTree tests. Scaffold one with **`code_new_test`**. A scaffolded test reports FAIL until it is written.
- Use **`code_run`** to run the project for a bounded number of frames, or a SceneTree script via `script`. It refuses a project with no `run/main_scene` and never opens Godot's error dialog.
- Use **`code_change_signature`** to change a function's parameters and every call site in one step. Pass `call_edits` for calls that do not fit. A compile failure reverts every touched file.
- Use **`code_env_keys`** for environment variable names. Never read secret files directly.
- Godot-only legacy `gd_*` tools still work for aeon-astra. Prefer the `code_*` names for new work.
- Other languages do not support `code_run` or `code_change_signature`. Those calls return "not supported (not implemented)" and should not be retried.

## Validation (do this after every edit)

- Parse-check changed scripts with **`code_check`**. Never run the game to test a syntax change.
- Run the project with **`code_run`**, not a bare `godot --headless --path .`. The bare command runs the main scene until killed and can open an error dialog when no main scene is set.
- `--check-only` does not see autoloads and rejects valid code. Avoid it for projects that use singletons.

## Editing Discipline (for agents)

- Edit at function granularity. Replace one whole `func` per change; do not rewrite whole files.
- Never generate or patch `.gd` files with Python, sed, or heredoc scripts. Escaping breaks GDScript indentation.
- Read the file (or list its functions) before editing it.
- Never `git checkout` / `git reset` a file that has uncommitted work.
- Do not leave scratch scripts, backup copies, or `*_fix*` files in the project. Use `/tmp`.

## Common Pitfalls

- `set_pause()` does not exist. Use `get_tree().paused = true` (a bool).
- `await` a signal or `get_tree().create_timer(t).timeout` instead of blocking loops or `OS.delay_*`.
- Scene changes: `get_tree().change_scene_to_file(path)` must run from a node that is in the tree.
- `_ready()` runs after children are ready. Node references in `_init()` are null.
