# P-Max MCP — Google Ads Optimizer
### Powered by Claude + Gemini AI

> Connect Google P-Max campaigns to Claude. One command. No npm account needed.

---

## Install (choose your method)

### Option A — GitHub direct via npx ✅ Recommended
```bash
npx github:YOUR_USERNAME/pmax-mcp
```
Zero npm account, zero setup. Works everywhere Node.js is installed.

### Option B — curl installer (Mac / Linux)
```bash
curl -fsSL https://raw.githubusercontent.com/YOUR_USERNAME/pmax-mcp/main/install.sh | bash
```

### Option C — PowerShell installer (Windows)
```powershell
irm https://raw.githubusercontent.com/YOUR_USERNAME/pmax-mcp/main/install.ps1 | iex
```

### Option D — Git clone (manual)
```bash
git clone https://github.com/YOUR_USERNAME/pmax-mcp.git
cd pmax-mcp
npm install
node bin/setup.js
```

All methods end at the same setup wizard — you only need to choose once.

---

## What You Need Before Starting

| Requirement | Time | Where |
|------------|------|-------|
| Google Cloud OAuth2 credentials | ~5 min | [console.cloud.google.com](https://console.cloud.google.com) → APIs → Credentials → OAuth 2.0 Client ID (Desktop app) |
| Google Ads Developer Token | Instant | [ads.google.com/aw/apicenter](https://ads.google.com/aw/apicenter) |
| Gemini API Key (optional) | Instant | [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey) |

---

## Platform Support

| Platform | npx GitHub | curl installer | PowerShell |
|----------|-----------|----------------|------------|
| macOS    | ✅        | ✅             | —          |
| Linux    | ✅        | ✅             | —          |
| Windows  | ✅        | ✅ (Git Bash)  | ✅         |

Requires **Node.js 18+** — [nodejs.org](https://nodejs.org)

---

## How It Works

```
Claude Desktop
     │
     │  MCP stdio (JSON-RPC 2.0)
     ▼
pmax-mcp server (Node.js, runs locally)
     │
     ├── Google Ads API ──── your OAuth2 credentials
     │   └── campaigns, budgets, assets, conversions, reporting
     │
     └── Gemini 1.5 Flash ── your Gemini API key (optional)
         └── budget analysis, creative scoring
```

Everything runs **locally on your machine**. Credentials never leave your computer.

---

## 12 Available Tools

**Read (always available)**
| Tool | What it does |
|------|-------------|
| `get_account_summary` | Total spend, conversions, ROAS at a glance |
| `get_pmax_campaigns` | All campaigns with budgets + bidding config |
| `get_campaign_performance` | Clicks, conversions, CPA, ROAS for any date range |
| `get_asset_groups` | Creative audit — headlines, images, ad strength |
| `get_conversion_actions` | Conversion tracking health check |
| `get_search_themes` | What searches P-Max is targeting |
| `get_placement_performance` | Channel split: Search / YouTube / Display / Gmail |
| `get_audience_insights` | Demographics breakdown |

**AI Analysis (requires Gemini API key)**
| Tool | What it does |
|------|-------------|
| `analyze_budget_optimization` | Gemini recommends budget reallocation |
| `score_ad_creative` | Scores and rewrites headlines/descriptions/images |

**Write (require `"enableWrites": true` in config)**
| Tool | What it does |
|------|-------------|
| `update_campaign_budget` | Change daily budget |
| `update_bidding_strategy` | Change target CPA / ROAS / bidding mode |

---

## System Prompt

For best results, use the included system prompt in Claude Desktop.

**Project → Instructions → paste contents of `docs/SYSTEM_PROMPT.md`**

Or start any conversation with:
> *"You are a P-Max optimization agent. Use the pmax-optimizer MCP tools to analyze my campaigns and recommend optimizations."*

---

## Example Usage

```
You: "Run a full audit"

Claude: [fetches account summary, campaigns, conversion actions]

        🔴 Campaign "Brand" — CPA $87 vs target $50 (74% over)
        🟡 Campaign "Products" — Budget constrained (48% impression share lost)
        🟢 Campaign "Retargeting" — ROAS 6.2x ✓

        Top recommendations:
        1. Increase "Products" budget $150 → $300/day
        2. Add 8 more headlines to "Brand" asset group (currently POOR strength)
        3. Set target CPA on "Brand" — currently unconstrained
```

---

## Enabling Writes

Read-only by default for safety. To allow Claude to make changes:

```json
// ~/.pmax-mcp/config.json
{ "enableWrites": true }
```

Every write is logged to `~/.pmax-mcp/audit.log`.

---

## Updating

```bash
# If installed via git clone / curl installer:
cd ~/.pmax-mcp-server && git pull && npm install

# If using npx github: — always runs latest automatically
npx github:YOUR_USERNAME/pmax-mcp
```

---

## Troubleshooting

| Error | Fix |
|-------|-----|
| `Config not found` | Run setup again: `npx github:YOUR_USERNAME/pmax-mcp` |
| `invalid_grant` | Refresh token expired — re-run setup to re-authenticate |
| `403 Developer token` | Basic access works for test accounts. Production needs Standard access (free Google review) |
| `Write operations disabled` | Set `"enableWrites": true` in `~/.pmax-mcp/config.json` |
| Claude doesn't see tools | Restart Claude Desktop after setup |

---

## Security

- All credentials stored locally in `~/.pmax-mcp/config.json` (permissions: 600)
- OAuth refresh tokens never sent to any third party
- No telemetry, no analytics, no usage tracking
- All write operations logged to `~/.pmax-mcp/audit.log`

---

## License

MIT
