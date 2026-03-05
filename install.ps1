# P-Max MCP — Windows Installer
# Usage: irm https://raw.githubusercontent.com/YOUR_USERNAME/pmax-mcp/main/install.ps1 | iex
#
# Works on: Windows 10/11 with PowerShell 5+
# Requires: Node.js 18+, Git for Windows

$ErrorActionPreference = "Stop"

# ── Colors ────────────────────────────────────────────────────────────────────
function ok($msg)   { Write-Host "  [OK] $msg"   -ForegroundColor Green }
function info($msg) { Write-Host "   --> $msg"   -ForegroundColor Cyan }
function warn($msg) { Write-Host "  [!] $msg"    -ForegroundColor Yellow }
function err($msg)  { Write-Host "  [X] $msg"    -ForegroundColor Red; exit 1 }

# ── Banner ────────────────────────────────────────────────────────────────────
Write-Host ""
Write-Host "  ╔══════════════════════════════════════════╗" -ForegroundColor Cyan
Write-Host "  ║   P-Max MCP Installer                    ║" -ForegroundColor Cyan
Write-Host "  ║   Google Ads Optimizer for Claude        ║" -ForegroundColor Cyan
Write-Host "  ╚══════════════════════════════════════════╝" -ForegroundColor Cyan
Write-Host ""

# ── Check Node.js ─────────────────────────────────────────────────────────────
Write-Host "Checking requirements..." -ForegroundColor White

try {
    $nodeVer = (node --version 2>&1).ToString().TrimStart('v')
    $nodeMajor = [int]($nodeVer.Split('.')[0])
    if ($nodeMajor -lt 18) { err "Node.js v18+ required (you have v$nodeVer). Upgrade at https://nodejs.org" }
    ok "Node.js v$nodeVer"
} catch { err "Node.js not found. Install from https://nodejs.org (v18 or higher)" }

try {
    $gitVer = (git --version 2>&1).ToString().Split(' ')[2]
    ok "git $gitVer"
} catch { err "Git not found. Install from https://git-scm.com" }

# ── Install directory ─────────────────────────────────────────────────────────
$InstallDir = "$env:USERPROFILE\.pmax-mcp-server"

Write-Host "`nInstalling P-Max MCP..." -ForegroundColor White

if (Test-Path $InstallDir) {
    info "Updating existing installation..."
    Set-Location $InstallDir
    git pull origin main --quiet
    ok "Updated to latest version"
} else {
    info "Cloning from GitHub..."
    git clone https://github.com/YOUR_USERNAME/pmax-mcp.git $InstallDir --quiet
    ok "Cloned to $InstallDir"
}

Set-Location $InstallDir

# ── Install dependencies ──────────────────────────────────────────────────────
info "Installing dependencies..."
npm install --no-fund --silent
ok "Dependencies installed"

# ── Add to PATH ───────────────────────────────────────────────────────────────
Write-Host "`nSetting up PATH..." -ForegroundColor White

$UserBin = "$env:USERPROFILE\AppData\Local\Programs\pmax-mcp"
New-Item -ItemType Directory -Force -Path $UserBin | Out-Null

# Create a wrapper .cmd file
$wrapper = "@echo off`nnode `"$InstallDir\bin\setup.js`" %*"
Set-Content -Path "$UserBin\pmax-mcp.cmd" -Value $wrapper

# Add to user PATH if not already there
$currentPath = [Environment]::GetEnvironmentVariable("PATH", "User")
if ($currentPath -notlike "*$UserBin*") {
    [Environment]::SetEnvironmentVariable("PATH", "$currentPath;$UserBin", "User")
    warn "Added to PATH — restart your terminal for 'pmax-mcp' command to work"
}
ok "Created: $UserBin\pmax-mcp.cmd"

# ── Done ──────────────────────────────────────────────────────────────────────
Write-Host ""
Write-Host "  Installation complete!" -ForegroundColor Green
Write-Host ""
Write-Host "  Run setup wizard (restart terminal first for PATH):" -ForegroundColor White
Write-Host "    pmax-mcp" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Or run directly now:" -ForegroundColor White
Write-Host "    node $InstallDir\bin\setup.js" -ForegroundColor Cyan
Write-Host ""

$answer = Read-Host "Run setup wizard now? [Y/n]"
if ($answer -notmatch '^[Nn]') {
    node "$InstallDir\bin\setup.js"
}
