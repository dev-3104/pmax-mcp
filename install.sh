#!/usr/bin/env bash
# P-Max MCP — Universal Installer
# Usage: curl -fsSL https://raw.githubusercontent.com/YOUR_USERNAME/pmax-mcp/main/install.sh | bash
#
# Works on: macOS, Linux, Windows (Git Bash / WSL)
# Requires: Node.js 18+, git

set -e

# ── Colors ────────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'
YELLOW='\033[1;33m'; BOLD='\033[1m'; RESET='\033[0m'

ok()   { echo -e "${GREEN}✓${RESET} $1"; }
info() { echo -e "${CYAN}→${RESET} $1"; }
warn() { echo -e "${YELLOW}⚠${RESET} $1"; }
err()  { echo -e "${RED}✗${RESET} $1"; exit 1; }
head() { echo -e "\n${BOLD}${CYAN}$1${RESET}\n"; }

# ── Banner ────────────────────────────────────────────────────────────────────
echo -e "${BOLD}${CYAN}"
echo "  ╔══════════════════════════════════════════╗"
echo "  ║   P-Max MCP Installer                    ║"
echo "  ║   Google Ads Optimizer for Claude        ║"
echo "  ╚══════════════════════════════════════════╝"
echo -e "${RESET}"

# ── Check Node.js ─────────────────────────────────────────────────────────────
head "Checking requirements..."

if ! command -v node &>/dev/null; then
  err "Node.js not found. Install from https://nodejs.org (v18 or higher)"
fi

NODE_VER=$(node -e "process.stdout.write(process.versions.node)")
NODE_MAJOR=$(echo "$NODE_VER" | cut -d. -f1)
if [ "$NODE_MAJOR" -lt 18 ]; then
  err "Node.js v18+ required (you have v$NODE_VER). Upgrade at https://nodejs.org"
fi
ok "Node.js v$NODE_VER"

if ! command -v git &>/dev/null; then
  err "git not found. Install from https://git-scm.com"
fi
ok "git $(git --version | cut -d' ' -f3)"

# ── Install directory ─────────────────────────────────────────────────────────
INSTALL_DIR="$HOME/.pmax-mcp-server"

head "Installing P-Max MCP..."

if [ -d "$INSTALL_DIR" ]; then
  info "Updating existing installation..."
  cd "$INSTALL_DIR"
  git pull origin main --quiet
  ok "Updated to latest version"
else
  info "Cloning from GitHub..."
  git clone https://github.com/YOUR_USERNAME/pmax-mcp.git "$INSTALL_DIR" --quiet
  ok "Cloned to $INSTALL_DIR"
fi

cd "$INSTALL_DIR"

# ── Install npm dependencies ──────────────────────────────────────────────────
info "Installing dependencies..."
npm install --quiet --no-fund 2>/dev/null || npm install --no-fund
ok "Dependencies installed"

# ── Add to PATH ───────────────────────────────────────────────────────────────
head "Setting up PATH..."

BIN_LINK=""

# Try to create a global bin symlink
if [ -d "$HOME/.local/bin" ]; then
  BIN_LINK="$HOME/.local/bin/pmax-mcp"
elif [ -d "/usr/local/bin" ] && [ -w "/usr/local/bin" ]; then
  BIN_LINK="/usr/local/bin/pmax-mcp"
fi

if [ -n "$BIN_LINK" ]; then
  ln -sf "$INSTALL_DIR/bin/setup.js" "$BIN_LINK"
  chmod +x "$INSTALL_DIR/bin/setup.js"
  ok "Linked: pmax-mcp → $BIN_LINK"
else
  # Add npm-style script to ~/bin
  mkdir -p "$HOME/bin"
  cat > "$HOME/bin/pmax-mcp" << SCRIPT
#!/usr/bin/env bash
node "$INSTALL_DIR/bin/setup.js" "\$@"
SCRIPT
  chmod +x "$HOME/bin/pmax-mcp"

  # Add ~/bin to PATH if needed
  SHELL_RC=""
  if [ -f "$HOME/.zshrc" ]; then   SHELL_RC="$HOME/.zshrc";
  elif [ -f "$HOME/.bashrc" ]; then SHELL_RC="$HOME/.bashrc"; fi

  if [ -n "$SHELL_RC" ] && ! grep -q 'export PATH="$HOME/bin:$PATH"' "$SHELL_RC"; then
    echo 'export PATH="$HOME/bin:$PATH"' >> "$SHELL_RC"
    warn "Added ~/bin to PATH in $SHELL_RC — restart terminal or run: source $SHELL_RC"
  fi
  ok "Created: $HOME/bin/pmax-mcp"
fi

# ── Run setup wizard ──────────────────────────────────────────────────────────
echo ""
echo -e "${BOLD}${GREEN}═══════════════════════════════════════════${RESET}"
echo -e "${BOLD}${GREEN}  Installation complete! 🎉${RESET}"
echo -e "${BOLD}${GREEN}═══════════════════════════════════════════${RESET}"
echo ""
echo -e "Run the setup wizard now:"
echo -e "  ${CYAN}pmax-mcp${RESET}"
echo ""
echo -e "Or if PATH isn't updated yet:"
echo -e "  ${CYAN}node $INSTALL_DIR/bin/setup.js${RESET}"
echo ""

# Ask if they want to run setup now
read -r -p "Run setup wizard now? [Y/n] " response
if [[ "$response" =~ ^[Nn]$ ]]; then
  echo ""
  info "Run 'pmax-mcp' whenever you're ready."
else
  node "$INSTALL_DIR/bin/setup.js"
fi
