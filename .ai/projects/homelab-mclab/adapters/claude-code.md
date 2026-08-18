# Using McLab with Claude Code

Claude Code reads `CLAUDE.md` from the project root (or any ancestor).

## Per-project setup

```bash
mkdir -p ~/projects/mclab
cd ~/projects/mclab

# Symlink the bundle
ln -s /home/armcgrath/.ai/projects/homelab-mclab/AGENTS.md ./CLAUDE.md

# Or create a CLAUDE.md that imports
cat > CLAUDE.md <<'EOF'
# McLab Homelab Context

@/home/armcgrath/.ai/projects/homelab-mclab/AGENTS.md
EOF

# Now run claude from anywhere in the project tree
claude
```

## Global setup (all sessions see McLab context)

Add to `~/.claude/CLAUDE.md`:

```markdown
@/home/armcgrath/.ai/projects/homelab-mclab/AGENTS.md
```

## Note on the original Claude project

The McLab data originated in a Claude project (`019d4b5d...`).
Claude Code is a different tool — it does not auto-import Claude.ai project
files. This bundle is the portable equivalent.
