#!/usr/bin/env node
/**
 * pmax-mcp setup wizard
 * Run: npx pmax-mcp
 * Or after install: pmax-mcp
 */

import { createServer } from 'http';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { homedir, platform } from 'os';
import { join } from 'path';
import { execSync } from 'child_process';
import readline from 'readline';

// ─── ANSI colors (no deps needed for setup script) ───────────────────────────
const c = {
  reset: '\x1b[0m',
  bold:  '\x1b[1m',
  green: '\x1b[32m',
  blue:  '\x1b[34m',
  yellow:'\x1b[33m',
  red:   '\x1b[31m',
  cyan:  '\x1b[36m',
  dim:   '\x1b[2m',
};
const log  = (msg) => console.log(msg);
const ok   = (msg) => console.log(`${c.green}✓${c.reset} ${msg}`);
const info = (msg) => console.log(`${c.blue}ℹ${c.reset} ${msg}`);
const warn = (msg) => console.log(`${c.yellow}⚠${c.reset} ${msg}`);
const err  = (msg) => console.log(`${c.red}✗${c.reset} ${msg}`);
const head = (msg) => console.log(`\n${c.bold}${c.cyan}${msg}${c.reset}\n`);

// ─── Paths ────────────────────────────────────────────────────────────────────
const CONFIG_DIR  = join(homedir(), '.pmax-mcp');
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');
const AUDIT_FILE  = join(CONFIG_DIR, 'audit.log');
const SERVER_FILE = new URL('../src/server.js', import.meta.url).pathname;

function getClaudeConfigPath() {
  const p = platform();
  if (p === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (p === 'win32')  return join(process.env.APPDATA || '', 'Claude', 'claude_desktop_config.json');
  return join(homedir(), '.config', 'Claude', 'claude_desktop_config.json');
}

// ─── Simple prompt helper ─────────────────────────────────────────────────────
function prompt(question, defaultVal = '') {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const q  = defaultVal ? `${question} ${c.dim}[${defaultVal}]${c.reset}: ` : `${question}: `;
    rl.question(q, (ans) => { rl.close(); resolve(ans.trim() || defaultVal); });
  });
}

function promptSecret(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    process.stdout.write(`${question}: `);
    process.stdin.setRawMode?.(true);
    let input = '';
    process.stdin.on('data', function handler(ch) {
      ch = ch.toString();
      if (ch === '\n' || ch === '\r') {
        process.stdin.setRawMode?.(false);
        process.stdin.removeListener('data', handler);
        process.stdout.write('\n');
        rl.close();
        resolve(input);
      } else if (ch === '\u0003') {
        process.exit();
      } else if (ch === '\u007f') {
        input = input.slice(0, -1);
        process.stdout.clearLine(0);
        process.stdout.cursorTo(0);
        process.stdout.write(`${question}: ${'*'.repeat(input.length)}`);
      } else {
        input += ch;
        process.stdout.write('*');
      }
    });
  });
}

// ─── OAuth2 flow ──────────────────────────────────────────────────────────────
async function runOAuthFlow(clientId, clientSecret) {
  return new Promise((resolve, reject) => {
    const redirectUri = 'http://localhost:4242/oauth2callback';
    const scope = 'https://www.googleapis.com/auth/adwords';
    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?` +
      `client_id=${encodeURIComponent(clientId)}&` +
      `redirect_uri=${encodeURIComponent(redirectUri)}&` +
      `response_type=code&` +
      `scope=${encodeURIComponent(scope)}&` +
      `access_type=offline&` +
      `prompt=consent`;

    // Minimal HTTP server to catch OAuth callback
    const server = createServer(async (req, res) => {
      if (!req.url?.startsWith('/oauth2callback')) return;
      const code = new URL(req.url, 'http://localhost:4242').searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<html><body style="font-family:sans-serif;text-align:center;padding:60px">
        <h2 style="color:#22c55e">✓ Authentication successful!</h2>
        <p>You can close this tab and return to the terminal.</p>
      </body></html>`);
      server.close();

      if (!code) return reject(new Error('No code received'));

      // Exchange code for tokens
      try {
        const resp = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code, client_id: clientId, client_secret: clientSecret,
            redirect_uri: redirectUri, grant_type: 'authorization_code',
          }),
        });
        const tokens = await resp.json();
        if (tokens.error) return reject(new Error(tokens.error_description || tokens.error));
        resolve(tokens.refresh_token);
      } catch (e) { reject(e); }
    });

    server.listen(4242, () => {
      info('Opening browser for Google authentication...');
      info(`If browser does not open, visit:\n  ${c.cyan}${authUrl}${c.reset}\n`);
      // Try to open browser cross-platform
      try {
        const cmd = platform() === 'darwin' ? 'open' : platform() === 'win32' ? 'start' : 'xdg-open';
        execSync(`${cmd} "${authUrl}"`, { stdio: 'ignore' });
      } catch (_) { /* manual URL shown above */ }
    });

    server.on('error', reject);
    info('Waiting for Google OAuth callback on port 4242...\n');
  });
}

// ─── Write Claude Desktop config ─────────────────────────────────────────────
function updateClaudeConfig(serverPath) {
  const claudeConfigPath = getClaudeConfigPath();
  let claudeConfig = { mcpServers: {} };

  if (existsSync(claudeConfigPath)) {
    try { claudeConfig = JSON.parse(readFileSync(claudeConfigPath, 'utf8')); }
    catch (_) { warn('Could not parse existing Claude config — will create new one.'); }
    claudeConfig.mcpServers = claudeConfig.mcpServers || {};
  } else {
    const dir = join(claudeConfigPath, '..');
    mkdirSync(dir, { recursive: true });
  }

  claudeConfig.mcpServers['pmax-optimizer'] = {
    command: 'node',
    args: [serverPath],
    env: { PMAX_CONFIG: CONFIG_FILE },
  };

  writeFileSync(claudeConfigPath, JSON.stringify(claudeConfig, null, 2));
  return claudeConfigPath;
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.clear();
  log(`${c.bold}${c.cyan}
  ╔═══════════════════════════════════════════╗
  ║   P-Max MCP  ·  Google Ads Optimizer      ║
  ║   Powered by Claude + Gemini AI           ║
  ╚═══════════════════════════════════════════╝${c.reset}
`);

  // Check existing config
  if (existsSync(CONFIG_FILE)) {
    const existing = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
    warn(`Existing config found for account: ${c.cyan}${existing.customerIds?.[0] || '?'}${c.reset}`);
    const overwrite = await prompt('Reconfigure? (y/n)', 'n');
    if (overwrite.toLowerCase() !== 'y') {
      ok('Using existing config. Run Claude Desktop and start optimizing!\n');
      process.exit(0);
    }
  }

  head('Step 1 of 4 — Google Cloud OAuth2 Credentials');
  info('You need a Google Cloud project with the Google Ads API enabled.');
  info(`Guide: ${c.cyan}https://developers.google.com/google-ads/api/docs/get-started/oauth-cloud-project${c.reset}\n`);

  const clientId     = await prompt('OAuth2 Client ID');
  const clientSecret = await promptSecret('OAuth2 Client Secret');

  if (!clientId || !clientSecret) { err('Client ID and Secret are required.'); process.exit(1); }

  head('Step 2 of 4 — Google Ads Developer Token');
  info(`Get your token at: ${c.cyan}https://ads.google.com/aw/apicenter${c.reset}`);
  info('Basic access (test/dev) is free and instant.\n');

  const developerToken = await promptSecret('Developer Token');

  head('Step 3 of 4 — OAuth2 Authentication');
  let refreshToken;
  try {
    refreshToken = await runOAuthFlow(clientId, clientSecret);
    ok('OAuth2 authentication successful!');
  } catch (e) {
    err(`OAuth failed: ${e.message}`);
    process.exit(1);
  }

  head('Step 4 of 4 — Google Ads Account & Optional Gemini');
  info('Your Customer ID looks like: 123-456-7890 (find it in Google Ads top-right)\n');

  const customerIdRaw = await prompt('Google Ads Customer ID');
  const customerId    = customerIdRaw.replace(/-/g, '');

  info(`\nGemini API key (optional) — used for creative asset scoring.`);
  info(`Get one free at: ${c.cyan}https://aistudio.google.com/app/apikey${c.reset}\n`);
  const geminiKey = await promptSecret('Gemini API Key (press Enter to skip)');

  // ─── Save config ───────────────────────────────────────────────────────────
  mkdirSync(CONFIG_DIR, { recursive: true });
  const config = {
    oauth: { clientId, clientSecret, refreshToken },
    developerToken,
    customerIds: [customerId],
    geminiApiKey: geminiKey || null,
    enableWrites: false,  // safe default — user must opt-in
    createdAt: new Date().toISOString(),
  };
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), { mode: 0o600 });
  writeFileSync(AUDIT_FILE, `# P-Max MCP Audit Log — created ${new Date().toISOString()}\n`);
  ok(`Config saved to ${CONFIG_FILE}`);

  // ─── Update Claude Desktop config ─────────────────────────────────────────
  try {
    const claudePath = updateClaudeConfig(SERVER_FILE);
    ok(`Claude Desktop configured: ${claudePath}`);
  } catch (e) {
    warn(`Could not auto-configure Claude Desktop: ${e.message}`);
    info(`Add this to your claude_desktop_config.json manually:\n`);
    console.log(JSON.stringify({
      mcpServers: {
        'pmax-optimizer': {
          command: 'node',
          args: [SERVER_FILE],
          env: { PMAX_CONFIG: CONFIG_FILE },
        }
      }
    }, null, 2));
  }

  log(`
${c.bold}${c.green}═══════════════════════════════════════
  Setup complete! 🎉
═══════════════════════════════════════${c.reset}

${c.bold}Next steps:${c.reset}
  1. Restart Claude Desktop
  2. Open a new conversation
  3. Paste the system prompt from: ${c.cyan}docs/SYSTEM_PROMPT.md${c.reset}
  4. Ask Claude: ${c.cyan}"Analyze my P-Max campaigns"${c.reset}

${c.bold}Enable write operations (optional):${c.reset}
  Edit ${c.cyan}${CONFIG_FILE}${c.reset}
  Set ${c.cyan}"enableWrites": true${c.reset}

${c.dim}All API mutations are logged to: ${AUDIT_FILE}${c.reset}
`);
}

main().catch((e) => { err(e.message); process.exit(1); });
