# ─── 1. p10k instant prompt (macOS only) ─────────────────────────────────────
# Must source before oh-my-zsh.sh so the very first prompt renders correctly
if [[ "$OSTYPE" == "darwin"* ]]; then
  if [[ -r "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh" ]]; then
    source "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh"
  fi
fi

# ─── 2. PATH — base (lower priority, appended) ───────────────────────────────
export PATH="$HOME/bin:/usr/local/bin:$PATH:$HOME/.bin"
[[ -d /usr/local/go/bin ]] && export PATH="$PATH:/usr/local/go/bin"
[[ -d "$HOME/go/bin" ]] && export PATH="$PATH:$HOME/go/bin"
export PATH="$PATH:$HOME/.composer/vendor/bin"

# ─── 3. Oh-My-Zsh ────────────────────────────────────────────────────────────
export ZSH="$HOME/.oh-my-zsh"

# Theme: p10k on macOS, starship overrides on Linux (sourced below)
if [[ "$OSTYPE" == "darwin"* ]]; then
  ZSH_THEME="powerlevel10k/powerlevel10k"
else
  ZSH_THEME=""
fi

# Common plugins
plugins=(
  git
  vi-mode
  aliases
  battery
  fzf
)

# OS-specific: extra plugins + autosuggestions source
case "$OSTYPE" in
  darwin*)
    plugins+=(brew)
    [[ -f "$(brew --prefix)/share/zsh-autosuggestions/zsh-autosuggestions.zsh" ]] && \
      source "$(brew --prefix)/share/zsh-autosuggestions/zsh-autosuggestions.zsh"
    ;;
  *)
    [[ -f /usr/share/zsh-autosuggestions/zsh-autosuggestions.zsh ]] && \
      source /usr/share/zsh-autosuggestions/zsh-autosuggestions.zsh
    ;;
esac

DISABLE_FZF_AUTO_COMPLETION="false"
DISABLE_FZF_KEY_BINDINGS="false"

source $ZSH/oh-my-zsh.sh

# ─── 4. Prompt ───────────────────────────────────────────────────────────────
if [[ "$OSTYPE" == "darwin"* ]]; then
  [[ ! -f ~/.p10k.zsh ]] || source ~/.p10k.zsh
  typeset -g POWERLEVEL9K_INSTANT_PROMPT=quiet
else
  eval "$(starship init zsh)"
fi

# ─── 5. Tool config ──────────────────────────────────────────────────────────
command -v thefuck &>/dev/null && eval $(thefuck --alias)

[[ -d "$HOME/.fly/bin" ]] && export FLYCTL_INSTALL="$HOME/.fly" && export PATH="$FLYCTL_INSTALL/bin:$PATH"

export ANONYMIZED_TELEMETRY=False
export MEMPALACE_PALACE_PATH="$HOME/.mempalace/palace"

# NVM — unset prefix vars first so subshell-inherited env doesn't trigger warnings
export NVM_DIR="$HOME/.nvm"
unset NPM_CONFIG_PREFIX NPM_CONFIG_GLOBALCONFIG
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"
export NPM_CONFIG_PREFIX="$HOME/.npm-global"

# PATH — tool bins in priority order (each prepends; first line ends up front)
export PATH="$HOME/.local/bin:$PATH"
export PATH="$HOME/.npm-global/bin:$PATH"
export PATH="$HOME/.cargo/bin:$PATH"
export PATH="$HOME/.config/composer/vendor/bin:$PATH"
export PATH="$HOME/.opencode/bin:$PATH"

# ─── 6. Misc env ────────────────────────────────────────────────────────────
export EDITOR=nvim
export VISUAL=nvim
export GOTOOLCHAIN=auto
export OLLAMA_HOST=localhost:11434

# ─── 7. Cursor — block at idle, vi-mode keymap respected ─────────────────────
# Default oh-my-zsh vi-mode starts in command mode (bar cursor). Force insert
# at each line init so idle prompt shows steady block. Esc still toggles to
# bar (command mode) and `i` returns to block (insert mode).
function zle-line-init() { zle vi-insert }
zle -N zle-line-init

# Re-affirm block cursor on every prompt render (defensive belt-and-suspenders)
precmd() { print -rn -- $'\e[2 q' }

# ─── 8. fastfetch (only if installed) ────────────────────────────────────────
command -v fastfetch &>/dev/null && fastfetch

# ─── 9. Aliases ──────────────────────────────────────────────────────────────
alias v="nvim +Exp"
alias art="php artisan"
alias mls="ls -la"
alias ~="cd ~"
alias b="cd ../"
alias cl="clear"

# dotfiles (bare repo)
alias dotfiles='/usr/bin/git --git-dir=$HOME/.dotfiles/ --work-tree=$HOME'

# directory shortcuts
alias ez="nvim ~/.zshrc"
alias nvd="cd ~/.config/nvim/"

# ─── 10. Machine-local overrides (gitignored) ───────────────────────────────
[[ -f ~/.zshrc.local ]] && source ~/.zshrc.local
