#!/usr/bin/env node
/**
 * P-Max MCP Server
 * Exposes Google Ads P-Max tools to Claude via MCP stdio protocol
 */

import { Server }       from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync, appendFileSync, existsSync } from 'fs';
import { homedir }      from 'os';
import { join }         from 'path';

// ─── Config ───────────────────────────────────────────────────────────────────
const CONFIG_PATH = process.env.PMAX_CONFIG || join(homedir(), '.pmax-mcp', 'config.json');
const AUDIT_PATH  = join(homedir(), '.pmax-mcp', 'audit.log');

function loadConfig() {
  if (!existsSync(CONFIG_PATH)) {
    throw new Error(`Config not found at ${CONFIG_PATH}. Run: npx pmax-mcp`);
  }
  return JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
}

function audit(action, details) {
  const line = `[${new Date().toISOString()}] ${action}: ${JSON.stringify(details)}\n`;
  try { appendFileSync(AUDIT_PATH, line); } catch (_) {}
}

// ─── Google Ads REST API client (pure fetch, no native deps) ──────────────────
class GoogleAdsClient {
  constructor(config) {
    this.config        = config;
    this.accessToken   = null;
    this.tokenExpiry   = 0;
    this.customerId    = config.customerIds[0];
    this.apiVersion    = 'v17';
    this.baseUrl       = `https://googleads.googleapis.com/${this.apiVersion}`;
  }

  async getAccessToken() {
    if (this.accessToken && Date.now() < this.tokenExpiry - 60000) {
      return this.accessToken;
    }
    const resp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id:     this.config.oauth.clientId,
        client_secret: this.config.oauth.clientSecret,
        refresh_token: this.config.oauth.refreshToken,
        grant_type:    'refresh_token',
      }),
    });
    const data = await resp.json();
    if (data.error) throw new Error(`Auth error: ${data.error_description}`);
    this.accessToken = data.access_token;
    this.tokenExpiry = Date.now() + (data.expires_in * 1000);
    return this.accessToken;
  }

  async headers() {
    const token = await this.getAccessToken();
    return {
      'Authorization':          `Bearer ${token}`,
      'developer-token':        this.config.developerToken,
      'Content-Type':           'application/json',
      'x-gads-api-version':     this.apiVersion,
    };
  }

  /** Execute a GAQL search query */
  async search(gaql, customerId) {
    const cid = (customerId || this.customerId).replace(/-/g, '');
    const url  = `${this.baseUrl}/customers/${cid}/googleAds:searchStream`;
    const resp = await fetch(url, {
      method:  'POST',
      headers: await this.headers(),
      body:    JSON.stringify({ query: gaql }),
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Google Ads API error ${resp.status}: ${text}`);
    }
    const lines = (await resp.text()).split('\n').filter(Boolean);
    const results = [];
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (Array.isArray(parsed)) {
          for (const batch of parsed) {
            if (batch.results) results.push(...batch.results);
          }
        } else if (parsed.results) {
          results.push(...parsed.results);
        }
      } catch (_) {}
    }
    return results;
  }

  /** Execute a mutation */
  async mutate(operations, customerId) {
    if (!this.config.enableWrites) {
      throw new Error('Write operations are disabled. Set "enableWrites": true in config.');
    }
    const cid = (customerId || this.customerId).replace(/-/g, '');
    const url  = `${this.baseUrl}/customers/${cid}/googleAds:mutate`;
    const resp = await fetch(url, {
      method:  'POST',
      headers: await this.headers(),
      body:    JSON.stringify({ mutateOperations: operations }),
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Mutation error ${resp.status}: ${text}`);
    }
    return resp.json();
  }
}

// ─── Gemini AI client ─────────────────────────────────────────────────────────
class GeminiClient {
  constructor(apiKey) {
    this.apiKey  = apiKey;
    this.baseUrl = 'https://generativelanguage.googleapis.com/v1beta';
    this.model   = 'gemini-1.5-flash';
  }

  async analyze(prompt, imageBase64 = null) {
    if (!this.apiKey) return null;
    const parts = [{ text: prompt }];
    if (imageBase64) {
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: imageBase64 } });
    }
    const resp = await fetch(
      `${this.baseUrl}/models/${this.model}:generateContent?key=${this.apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }] }),
      }
    );
    const data = await resp.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || null;
  }
}

// ─── Tool definitions ─────────────────────────────────────────────────────────
const TOOLS = [
  {
    name: 'get_pmax_campaigns',
    description: 'List all Performance Max campaigns with status, budget, bidding strategy, and conversion goals.',
    inputSchema: {
      type: 'object',
      properties: {
        customer_id: { type: 'string', description: 'Google Ads Customer ID (optional, uses default)' },
        include_paused: { type: 'boolean', description: 'Include paused campaigns', default: false },
      },
    },
  },
  {
    name: 'get_campaign_performance',
    description: 'Get detailed performance metrics for P-Max campaigns: impressions, clicks, conversions, cost, ROAS, CPA.',
    inputSchema: {
      type: 'object',
      required: ['date_range'],
      properties: {
        campaign_id:  { type: 'string', description: 'Specific campaign ID (optional)' },
        date_range:   { type: 'string', enum: ['LAST_7_DAYS','LAST_14_DAYS','LAST_30_DAYS','THIS_MONTH','LAST_MONTH'], description: 'Date range for metrics' },
        customer_id:  { type: 'string' },
      },
    },
  },
  {
    name: 'get_asset_groups',
    description: 'List asset groups for a P-Max campaign including headlines, descriptions, images, and performance labels.',
    inputSchema: {
      type: 'object',
      required: ['campaign_id'],
      properties: {
        campaign_id: { type: 'string', description: 'Campaign resource name or ID' },
        customer_id: { type: 'string' },
      },
    },
  },
  {
    name: 'get_conversion_actions',
    description: 'List all conversion actions configured in the account with status and conversion counts.',
    inputSchema: {
      type: 'object',
      properties: { customer_id: { type: 'string' } },
    },
  },
  {
    name: 'get_search_themes',
    description: 'Get search themes (formerly audience signals) for a P-Max campaign.',
    inputSchema: {
      type: 'object',
      required: ['campaign_id'],
      properties: {
        campaign_id: { type: 'string' },
        customer_id: { type: 'string' },
      },
    },
  },
  {
    name: 'get_placement_performance',
    description: 'Analyze where P-Max ads are showing across Google channels (Search, Shopping, Display, YouTube, Gmail, Maps).',
    inputSchema: {
      type: 'object',
      required: ['campaign_id', 'date_range'],
      properties: {
        campaign_id: { type: 'string' },
        date_range:  { type: 'string', enum: ['LAST_7_DAYS','LAST_14_DAYS','LAST_30_DAYS'] },
        customer_id: { type: 'string' },
      },
    },
  },
  {
    name: 'get_audience_insights',
    description: 'Get demographic and audience performance data for P-Max campaigns.',
    inputSchema: {
      type: 'object',
      required: ['campaign_id', 'date_range'],
      properties: {
        campaign_id: { type: 'string' },
        date_range:  { type: 'string', enum: ['LAST_7_DAYS','LAST_14_DAYS','LAST_30_DAYS'] },
        customer_id: { type: 'string' },
      },
    },
  },
  {
    name: 'analyze_budget_optimization',
    description: 'Use Gemini AI to analyze campaign performance data and recommend budget reallocation across campaigns.',
    inputSchema: {
      type: 'object',
      required: ['date_range'],
      properties: {
        date_range:  { type: 'string', enum: ['LAST_7_DAYS','LAST_14_DAYS','LAST_30_DAYS'] },
        target_metric: { type: 'string', enum: ['conversions', 'conversion_value', 'roas', 'cpa'], default: 'conversions' },
        customer_id: { type: 'string' },
      },
    },
  },
  {
    name: 'score_ad_creative',
    description: 'Use Gemini AI to score and provide recommendations for ad copy (headlines, descriptions) or image assets.',
    inputSchema: {
      type: 'object',
      required: ['creative_type', 'content'],
      properties: {
        creative_type: { type: 'string', enum: ['headline', 'description', 'image', 'video_script'] },
        content:       { type: 'string', description: 'Text content to score, or base64 image data' },
        business_context: { type: 'string', description: 'Brief description of the business/offer' },
        landing_page:  { type: 'string', description: 'Landing page URL for context' },
      },
    },
  },
  {
    name: 'update_campaign_budget',
    description: '[WRITE] Update the daily budget for a P-Max campaign. Requires enableWrites: true in config.',
    inputSchema: {
      type: 'object',
      required: ['campaign_budget_id', 'new_daily_budget_micros'],
      properties: {
        campaign_budget_id:       { type: 'string', description: 'Budget resource name' },
        new_daily_budget_micros:  { type: 'number', description: 'New daily budget in micros (1,000,000 = $1)' },
        customer_id:              { type: 'string' },
      },
    },
  },
  {
    name: 'update_bidding_strategy',
    description: '[WRITE] Update target CPA or target ROAS for a P-Max campaign. Requires enableWrites: true.',
    inputSchema: {
      type: 'object',
      required: ['campaign_id', 'strategy_type'],
      properties: {
        campaign_id:       { type: 'string' },
        strategy_type:     { type: 'string', enum: ['TARGET_CPA', 'TARGET_ROAS', 'MAXIMIZE_CONVERSIONS', 'MAXIMIZE_CONVERSION_VALUE'] },
        target_cpa_micros: { type: 'number', description: 'Target CPA in micros (required for TARGET_CPA)' },
        target_roas:       { type: 'number', description: 'Target ROAS as decimal (e.g. 4.0 = 400%)' },
        customer_id:       { type: 'string' },
      },
    },
  },
  {
    name: 'get_account_summary',
    description: 'Get a top-level summary of the Google Ads account: total spend, conversions, and active campaigns.',
    inputSchema: {
      type: 'object',
      properties: {
        date_range:  { type: 'string', enum: ['LAST_7_DAYS','LAST_30_DAYS','THIS_MONTH'], default: 'LAST_30_DAYS' },
        customer_id: { type: 'string' },
      },
    },
  },
];

// ─── Tool handlers ────────────────────────────────────────────────────────────
async function handleTool(name, args, ads, gemini) {
  switch (name) {

    case 'get_pmax_campaigns': {
      const statusFilter = args.include_paused
        ? `AND campaign.status IN ('ENABLED','PAUSED')`
        : `AND campaign.status = 'ENABLED'`;
      const rows = await ads.search(`
        SELECT
          campaign.id,
          campaign.name,
          campaign.status,
          campaign.advertising_channel_type,
          campaign_budget.amount_micros,
          campaign_budget.resource_name,
          campaign.bidding_strategy_type,
          campaign.target_cpa.target_cpa_micros,
          campaign.target_roas.target_roas,
          campaign.maximize_conversions.target_cpa_micros,
          campaign.maximize_conversion_value.target_roas
        FROM campaign
        WHERE campaign.advertising_channel_type = 'PERFORMANCE_MAX'
        ${statusFilter}
        ORDER BY campaign.name
      `, args.customer_id);

      const campaigns = rows.map(r => ({
        id:             r.campaign?.id,
        name:           r.campaign?.name,
        status:         r.campaign?.status,
        daily_budget:   `$${((r.campaignBudget?.amountMicros || 0) / 1e6).toFixed(2)}`,
        budget_resource: r.campaignBudget?.resourceName,
        bidding:        r.campaign?.biddingStrategyType,
        target_cpa:     r.campaign?.targetCpa?.targetCpaMicros
                          ? `$${(r.campaign.targetCpa.targetCpaMicros / 1e6).toFixed(2)}`
                          : r.campaign?.maximizeConversions?.targetCpaMicros
                            ? `$${(r.campaign.maximizeConversions.targetCpaMicros / 1e6).toFixed(2)}`
                            : null,
        target_roas:    r.campaign?.targetRoas?.targetRoas || r.campaign?.maximizeConversionValue?.targetRoas || null,
      }));
      return { campaigns, count: campaigns.length };
    }

    case 'get_campaign_performance': {
      const campaignFilter = args.campaign_id
        ? `AND campaign.id = '${args.campaign_id}'`
        : '';
      const rows = await ads.search(`
        SELECT
          campaign.id,
          campaign.name,
          metrics.impressions,
          metrics.clicks,
          metrics.cost_micros,
          metrics.conversions,
          metrics.conversions_value,
          metrics.all_conversions,
          metrics.view_through_conversions,
          metrics.ctr,
          metrics.average_cpc,
          metrics.cost_per_conversion,
          metrics.value_per_conversion,
          metrics.conversion_rate
        FROM campaign
        WHERE campaign.advertising_channel_type = 'PERFORMANCE_MAX'
        ${campaignFilter}
        AND segments.date DURING ${args.date_range}
      `, args.customer_id);

      const campaigns = rows.map(r => {
        const cost = (r.metrics?.costMicros || 0) / 1e6;
        const conv = r.metrics?.conversions || 0;
        const val  = r.metrics?.conversionsValue || 0;
        return {
          id:           r.campaign?.id,
          name:         r.campaign?.name,
          impressions:  r.metrics?.impressions || 0,
          clicks:       r.metrics?.clicks || 0,
          cost:         `$${cost.toFixed(2)}`,
          conversions:  conv.toFixed(2),
          conv_value:   `$${val.toFixed(2)}`,
          ctr:          `${((r.metrics?.ctr || 0) * 100).toFixed(2)}%`,
          avg_cpc:      `$${((r.metrics?.averageCpc || 0) / 1e6).toFixed(2)}`,
          cpa:          conv > 0 ? `$${(cost / conv).toFixed(2)}` : 'N/A',
          roas:         cost > 0 ? `${(val / cost).toFixed(2)}x` : 'N/A',
          conv_rate:    `${((r.metrics?.conversionRate || 0) * 100).toFixed(2)}%`,
        };
      });
      return { performance: campaigns, date_range: args.date_range };
    }

    case 'get_asset_groups': {
      const rows = await ads.search(`
        SELECT
          asset_group.id,
          asset_group.name,
          asset_group.status,
          asset_group.primary_status,
          asset_group.ad_strength,
          asset_group.final_urls
        FROM asset_group
        WHERE campaign.id = '${args.campaign_id}'
      `, args.customer_id);

      // Also get assets per group
      const assetRows = await ads.search(`
        SELECT
          asset_group_asset.asset_group,
          asset_group_asset.field_type,
          asset.text_asset.text,
          asset.type,
          asset.name
        FROM asset_group_asset
        WHERE campaign.id = '${args.campaign_id}'
      `, args.customer_id);

      const assetsByGroup = {};
      for (const r of assetRows) {
        const gid = r.assetGroupAsset?.assetGroup;
        if (!assetsByGroup[gid]) assetsByGroup[gid] = [];
        assetsByGroup[gid].push({
          field_type: r.assetGroupAsset?.fieldType,
          text:       r.asset?.textAsset?.text,
          type:       r.asset?.type,
          name:       r.asset?.name,
        });
      }

      const groups = rows.map(r => ({
        id:         r.assetGroup?.id,
        name:       r.assetGroup?.name,
        status:     r.assetGroup?.status,
        ad_strength:r.assetGroup?.adStrength,
        final_urls: r.assetGroup?.finalUrls,
        assets:     assetsByGroup[`customers/${ads.customerId}/assetGroups/${r.assetGroup?.id}`] || [],
      }));
      return { asset_groups: groups };
    }

    case 'get_conversion_actions': {
      const rows = await ads.search(`
        SELECT
          conversion_action.id,
          conversion_action.name,
          conversion_action.status,
          conversion_action.type,
          conversion_action.category,
          conversion_action.counting_type,
          conversion_action.value_settings.default_value,
          metrics.all_conversions
        FROM conversion_action
        WHERE conversion_action.status = 'ENABLED'
      `, args.customer_id);

      return {
        conversions: rows.map(r => ({
          id:       r.conversionAction?.id,
          name:     r.conversionAction?.name,
          type:     r.conversionAction?.type,
          category: r.conversionAction?.category,
          counting: r.conversionAction?.countingType,
          value:    r.conversionAction?.valueSettings?.defaultValue,
          all_conversions: r.metrics?.allConversions,
        })),
      };
    }

    case 'get_search_themes': {
      const rows = await ads.search(`
        SELECT
          campaign_search_term_insight.category_label,
          metrics.clicks,
          metrics.impressions,
          metrics.conversions,
          metrics.cost_micros
        FROM campaign_search_term_insight
        WHERE campaign.id = '${args.campaign_id}'
      `, args.customer_id);

      return {
        themes: rows.map(r => ({
          label:       r.campaignSearchTermInsight?.categoryLabel,
          clicks:      r.metrics?.clicks,
          impressions: r.metrics?.impressions,
          conversions: r.metrics?.conversions,
          cost:        `$${((r.metrics?.costMicros || 0) / 1e6).toFixed(2)}`,
        })),
      };
    }

    case 'get_placement_performance': {
      const rows = await ads.search(`
        SELECT
          campaign.id,
          campaign.name,
          segments.ad_network_type,
          metrics.impressions,
          metrics.clicks,
          metrics.conversions,
          metrics.cost_micros,
          metrics.view_through_conversions
        FROM campaign
        WHERE campaign.id = '${args.campaign_id}'
        AND segments.date DURING ${args.date_range}
      `, args.customer_id);

      return {
        placements: rows.map(r => ({
          network:    r.segments?.adNetworkType,
          impressions:r.metrics?.impressions,
          clicks:     r.metrics?.clicks,
          conversions:r.metrics?.conversions,
          cost:       `$${((r.metrics?.costMicros || 0) / 1e6).toFixed(2)}`,
          vtc:        r.metrics?.viewThroughConversions,
        })),
      };
    }

    case 'get_audience_insights': {
      const rows = await ads.search(`
        SELECT
          segments.gender,
          segments.age_range,
          metrics.impressions,
          metrics.clicks,
          metrics.conversions,
          metrics.cost_micros
        FROM campaign
        WHERE campaign.id = '${args.campaign_id}'
        AND segments.date DURING ${args.date_range}
      `, args.customer_id);

      return {
        demographics: rows.map(r => ({
          gender:      r.segments?.gender,
          age_range:   r.segments?.ageRange,
          impressions: r.metrics?.impressions,
          clicks:      r.metrics?.clicks,
          conversions: r.metrics?.conversions,
          cost:        `$${((r.metrics?.costMicros || 0) / 1e6).toFixed(2)}`,
        })),
      };
    }

    case 'analyze_budget_optimization': {
      // Fetch all campaign performance first
      const rows = await ads.search(`
        SELECT
          campaign.id,
          campaign.name,
          campaign_budget.amount_micros,
          metrics.cost_micros,
          metrics.conversions,
          metrics.conversions_value,
          metrics.impressions
        FROM campaign
        WHERE campaign.advertising_channel_type = 'PERFORMANCE_MAX'
        AND campaign.status = 'ENABLED'
        AND segments.date DURING ${args.date_range}
      `, args.customer_id);

      const perfData = rows.map(r => ({
        name:    r.campaign?.name,
        id:      r.campaign?.id,
        budget:  (r.campaignBudget?.amountMicros || 0) / 1e6,
        spend:   (r.metrics?.costMicros || 0) / 1e6,
        conv:    r.metrics?.conversions || 0,
        value:   r.metrics?.conversionsValue || 0,
      }));

      const metric = args.target_metric || 'conversions';
      const analysisPrompt = `You are a Google Ads P-Max optimization expert.

Analyze this performance data and recommend budget reallocation to maximize ${metric}:

${JSON.stringify(perfData, null, 2)}

Date range: ${args.date_range}

Provide:
1. Current performance assessment for each campaign
2. Specific budget recommendations (exact $ amounts)
3. Reasoning based on efficiency metrics (CPA, ROAS, conversion rate)
4. Expected improvement in ${metric} after reallocation
5. Any campaigns that should be paused or budget significantly cut

Format as actionable, specific recommendations with numbers.`;

      const geminiAnalysis = await gemini.analyze(analysisPrompt);

      return {
        raw_data:        perfData,
        ai_analysis:     geminiAnalysis || 'Gemini API key not configured. Add it to ~/.pmax-mcp/config.json for AI analysis.',
        date_range:      args.date_range,
        optimization_target: metric,
      };
    }

    case 'score_ad_creative': {
      const isImage = args.creative_type === 'image';
      const prompt  = `You are a Google Ads P-Max creative expert.

Score this ${args.creative_type} on a 1-10 scale and provide specific improvements.
${args.business_context ? `Business context: ${args.business_context}` : ''}
${args.landing_page ? `Landing page: ${args.landing_page}` : ''}

${isImage ? 'Analyze the image for:' : `Content to score: "${args.content}"\n\nEvaluate for:`}
- Relevance and clarity (does it communicate value?)
- Emotional impact and urgency
- Call to action strength
- P-Max best practices compliance
- Character count efficiency (headlines: 30 chars, descriptions: 90 chars)
- Specificity vs. generic language

Provide:
1. Score: X/10
2. Top 3 strengths
3. Top 3 improvements with specific rewrites
4. P-Max ad strength impact (how this affects overall ad strength)`;

      const imageData = isImage ? args.content : null;
      const score = await gemini.analyze(prompt, imageData);

      return {
        creative_type: args.creative_type,
        content:       args.content?.substring(0, 100),
        ai_score:      score || 'Gemini API key required for creative scoring.',
      };
    }

    case 'update_campaign_budget': {
      audit('UPDATE_BUDGET', { budget_id: args.campaign_budget_id, new_micros: args.new_daily_budget_micros });
      const result = await ads.mutate([{
        campaignBudgetOperation: {
          update: {
            resourceName: args.campaign_budget_id,
            amountMicros: args.new_daily_budget_micros,
          },
          updateMask: 'amountMicros',
        },
      }], args.customer_id);
      return { success: true, result, new_budget: `$${(args.new_daily_budget_micros / 1e6).toFixed(2)}/day` };
    }

    case 'update_bidding_strategy': {
      audit('UPDATE_BIDDING', { campaign_id: args.campaign_id, strategy: args.strategy_type });
      const campaignUpdate = { resourceName: `customers/${ads.customerId}/campaigns/${args.campaign_id}` };
      let updateMask = 'biddingStrategyType';

      if (args.strategy_type === 'TARGET_CPA') {
        campaignUpdate.targetCpa = { targetCpaMicros: args.target_cpa_micros };
        updateMask = 'targetCpa.targetCpaMicros';
      } else if (args.strategy_type === 'TARGET_ROAS') {
        campaignUpdate.targetRoas = { targetRoas: args.target_roas };
        updateMask = 'targetRoas.targetRoas';
      } else if (args.strategy_type === 'MAXIMIZE_CONVERSIONS') {
        campaignUpdate.maximizeConversions = args.target_cpa_micros ? { targetCpaMicros: args.target_cpa_micros } : {};
        updateMask = args.target_cpa_micros ? 'maximizeConversions.targetCpaMicros' : 'maximizeConversions';
      } else if (args.strategy_type === 'MAXIMIZE_CONVERSION_VALUE') {
        campaignUpdate.maximizeConversionValue = args.target_roas ? { targetRoas: args.target_roas } : {};
        updateMask = args.target_roas ? 'maximizeConversionValue.targetRoas' : 'maximizeConversionValue';
      }

      const result = await ads.mutate([{
        campaignOperation: { update: campaignUpdate, updateMask },
      }], args.customer_id);
      return { success: true, result, strategy: args.strategy_type };
    }

    case 'get_account_summary': {
      const range = args.date_range || 'LAST_30_DAYS';
      const rows  = await ads.search(`
        SELECT
          customer.id,
          customer.descriptive_name,
          metrics.cost_micros,
          metrics.conversions,
          metrics.conversions_value,
          metrics.impressions,
          metrics.clicks
        FROM customer
        WHERE segments.date DURING ${range}
      `, args.customer_id);

      const totals = rows.reduce((acc, r) => ({
        cost:        acc.cost + (r.metrics?.costMicros || 0) / 1e6,
        conversions: acc.conversions + (r.metrics?.conversions || 0),
        value:       acc.value + (r.metrics?.conversionsValue || 0),
        impressions: acc.impressions + (r.metrics?.impressions || 0),
        clicks:      acc.clicks + (r.metrics?.clicks || 0),
      }), { cost: 0, conversions: 0, value: 0, impressions: 0, clicks: 0 });

      return {
        account:     rows[0]?.customer?.descriptiveName || 'Account',
        date_range:  range,
        total_spend: `$${totals.cost.toFixed(2)}`,
        conversions: totals.conversions.toFixed(1),
        conv_value:  `$${totals.value.toFixed(2)}`,
        roas:        totals.cost > 0 ? `${(totals.value / totals.cost).toFixed(2)}x` : 'N/A',
        impressions: totals.impressions.toLocaleString(),
        clicks:      totals.clicks.toLocaleString(),
        ctr:         totals.impressions > 0 ? `${((totals.clicks / totals.impressions) * 100).toFixed(2)}%` : 'N/A',
      };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ─── MCP Server bootstrap ─────────────────────────────────────────────────────
async function main() {
  const config = loadConfig();
  const ads    = new GoogleAdsClient(config);
  const gemini = new GeminiClient(config.geminiApiKey);

  const server = new Server(
    { name: 'pmax-optimizer', version: '1.0.0' },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      const result = await handleTool(name, args || {}, ads, gemini);
      return {
        content: [{
          type: 'text',
          text: JSON.stringify(result, null, 2),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error.message}` }],
        isError: true,
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Server is running — MCP communicates via stdio
}

main().catch((e) => {
  process.stderr.write(`Fatal: ${e.message}\n`);
  process.exit(1);
});
