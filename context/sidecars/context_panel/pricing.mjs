/**
 * Pricing configuration loader and hypothetical API cost calculator.
 *
 * Reads USD per-1M-token rates from `pricing.json` (with optional user override
 * in `<sidecarDataDir>/pricing.json`) and resolves exact/suffixed/aliased slugs.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUNDLED_PRICING_PATH = join(__dirname, 'pricing.json');
const ONE_MILLION = 1_000_000;
const SUFFIX_RE = /(?:-(?:extra-low|low|medium|high|xhigh|tiered|thinking|preview))+$/;

const FALLBACK_CONFIG = {
  currency: 'USD',
  unit: 'per_1m_tokens',
  source: 'Google Gemini Developer API (Paid Tier Standard)',
  updatedAt: '2026-12-03',
  plans: {
    free: { label: 'Free', windowLabel: 'weekly', windowBudgetUsd: 35, weeklyBudgetUsd: 35 },
    pro: { label: 'AI Pro', windowLabel: '5h', windowBudgetUsd: 55, weeklyBudgetUsd: 275 },
    ultra: { label: 'AI Ultra 5x', windowLabel: '5h', windowBudgetUsd: 275, weeklyBudgetUsd: 1375 },
    ultra20: { label: 'AI Ultra 20x', windowLabel: '5h', windowBudgetUsd: 1100, weeklyBudgetUsd: 5500 },
  },
  default: {
    label: 'Default (Gemini Pro tier)',
    input: 2.0,
    cachedInput: 0.2,
    output: 12.0,
    longContextThreshold: 200000,
    longContext: { input: 4.0, cachedInput: 0.4, output: 18.0 },
  },
  models: {},
};

let cachedPricing = { path: '', mtimeMs: -1, size: -1, config: null };

export function getSidecarDataDir() {
  return (
    process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR ||
    join(homedir(), '.gemini', 'antigravity', 'sidecar_data', 'context', 'context_panel')
  );
}

function getActivePricingPath() {
  const overridePath = join(getSidecarDataDir(), 'pricing.json');
  if (existsSync(overridePath)) return overridePath;
  return BUNDLED_PRICING_PATH;
}

/**
 * Load and cache `pricing.json` based on file mtime and size.
 */
export function loadPricingConfig() {
  const path = getActivePricingPath();
  try {
    const st = statSync(path);
    if (
      cachedPricing.config &&
      cachedPricing.path === path &&
      cachedPricing.mtimeMs === st.mtimeMs &&
      cachedPricing.size === st.size
    ) {
      return cachedPricing.config;
    }
    const parsed = JSON.parse(readFileSync(path, 'utf-8'));
    const config = {
      currency: parsed.currency || 'USD',
      unit: parsed.unit || 'per_1m_tokens',
      source: parsed.source || FALLBACK_CONFIG.source,
      updatedAt: parsed.updatedAt || '2026-12-03',
      version: `${parsed.updatedAt || 'unknown'}:${Math.round(st.mtimeMs)}`,
      path,
      plans: parsed.plans && typeof parsed.plans === 'object' ? parsed.plans : FALLBACK_CONFIG.plans,
      default: parsed.default || FALLBACK_CONFIG.default,
      models: parsed.models && typeof parsed.models === 'object' ? parsed.models : {},
    };
    cachedPricing = { path, mtimeMs: st.mtimeMs, size: st.size, config };
    return config;
  } catch {
    return { ...FALLBACK_CONFIG, version: 'fallback', path };
  }
}

/**
 * Resolve a normalized model slug to its rate entry via exact match,
 * variant suffix stripping, longest prefix match, alias chain, or default.
 */
export function resolveModelPricing(modelSlug, config = loadPricingConfig()) {
  const models = config?.models || {};
  const def = config?.default || FALLBACK_CONFIG.default;
  const raw = typeof modelSlug === 'string' ? modelSlug.trim().toLowerCase() : '';

  if (!raw || raw === 'unknown') {
    return { pricingKey: 'default', isFallback: true, rate: def };
  }

  let matchedKey = null;
  if (models[raw]) {
    matchedKey = raw;
  } else {
    const stripped = raw.replace(SUFFIX_RE, '');
    if (stripped && models[stripped]) {
      matchedKey = stripped;
    } else {
      const candidateKeys = Object.keys(models).sort((a, b) => b.length - a.length);
      for (const key of candidateKeys) {
        if (
          raw === key ||
          raw.startsWith(`${key}-`) ||
          (stripped && (stripped === key || stripped.startsWith(`${key}-`)))
        ) {
          matchedKey = key;
          break;
        }
      }
    }
  }

  if (!matchedKey) {
    return { pricingKey: 'default', isFallback: true, rate: def };
  }

  let currentKey = matchedKey;
  let entry = models[currentKey];
  for (let depth = 0; depth < 5 && entry?.alias; depth++) {
    const nextKey = String(entry.alias).trim().toLowerCase();
    if (!models[nextKey]) break;
    currentKey = nextKey;
    entry = models[currentKey];
  }

  if (!entry || typeof entry.input !== 'number') {
    return { pricingKey: 'default', isFallback: true, rate: def };
  }

  return { pricingKey: currentKey, isFallback: false, rate: entry };
}

function selectRatesForPrompt(rate, promptTokens) {
  const threshold = Number(rate.longContextThreshold) || 0;
  if (threshold > 0 && promptTokens > threshold && rate.longContext) {
    return rate.longContext;
  }
  return rate;
}

/**
 * Compute USD cost for a single inference turn.
 */
export function computeTurnCost(modelSlug, inputTokens, cachedTokens, outputTokens, config = loadPricingConfig()) {
  const inp = Math.max(0, Number(inputTokens) || 0);
  const cache = Math.max(0, Number(cachedTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const { pricingKey, isFallback, rate } = resolveModelPricing(modelSlug, config);
  const activeRates = selectRatesForPrompt(rate, inp + cache);

  const inputRate = Number(activeRates.input) || 0;
  const cachedRate = Number(activeRates.cachedInput) || 0;
  const outputRate = Number(activeRates.output) || 0;

  const inputCostUsd = (inp / ONE_MILLION) * inputRate;
  const cachedCostUsd = (cache / ONE_MILLION) * cachedRate;
  const outputCostUsd = (out / ONE_MILLION) * outputRate;
  const costUsd = inputCostUsd + cachedCostUsd + outputCostUsd;
  const cacheSavingsUsd = (cache / ONE_MILLION) * Math.max(0, inputRate - cachedRate);

  return {
    pricingKey,
    isFallback,
    inputCostUsd,
    cachedCostUsd,
    outputCostUsd,
    costUsd,
    cacheSavingsUsd,
    rates: {
      input: inputRate,
      cachedInput: cachedRate,
      output: outputRate,
    },
  };
}

/**
 * Compute USD cost for aggregated subagent usage using average prompt size per turn.
 */
export function computeAggregateCost(modelSlug, inputTokens, cachedTokens, outputTokens, turns, config = loadPricingConfig()) {
  const inp = Math.max(0, Number(inputTokens) || 0);
  const cache = Math.max(0, Number(cachedTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const turnCount = Math.max(1, Number(turns) || 1);
  const avgPromptTokens = (inp + cache) / turnCount;

  const { pricingKey, isFallback, rate } = resolveModelPricing(modelSlug, config);
  const activeRates = selectRatesForPrompt(rate, avgPromptTokens);

  const inputRate = Number(activeRates.input) || 0;
  const cachedRate = Number(activeRates.cachedInput) || 0;
  const outputRate = Number(activeRates.output) || 0;

  const inputCostUsd = (inp / ONE_MILLION) * inputRate;
  const cachedCostUsd = (cache / ONE_MILLION) * cachedRate;
  const outputCostUsd = (out / ONE_MILLION) * outputRate;
  const costUsd = inputCostUsd + cachedCostUsd + outputCostUsd;
  const cacheSavingsUsd = (cache / ONE_MILLION) * Math.max(0, inputRate - cachedRate);

  return {
    pricingKey,
    isFallback,
    inputCostUsd,
    cachedCostUsd,
    outputCostUsd,
    costUsd,
    cacheSavingsUsd,
    rates: {
      input: inputRate,
      cachedInput: cachedRate,
      output: outputRate,
    },
  };
}
