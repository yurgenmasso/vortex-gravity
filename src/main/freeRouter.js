/* ============================================================
   VORTEX Gravity — Auto Free Router (Fase 4)
   Descubrimiento y rotación de modelos gratuitos ($0 garantizado)
   Recuperación automática T1 -> T2 -> T3 con cooldown y Retry-After
   ============================================================ */

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const CACHE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_RETRIES_PER_TURN = 4;

const CURATED_FREE = [
  { id: "deepseek/deepseek-chat:free", name: "DeepSeek Chat", tier: 1 },
  { id: "deepseek/deepseek-coder:free", name: "DeepSeek Coder", tier: 1 },
  { id: "qwen/qwen-2.5-coder-32b:free", name: "Qwen 2.5 Coder 32B", tier: 1 },
  { id: "qwen/qwen3-235b-a22b:free", name: "Qwen3 235B", tier: 1 },
  { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B", tier: 1 },
  { id: "google/gemini-2.5-pro-exp:free", name: "Gemini 2.5 Pro", tier: 1 },
  { id: "google/gemini-2.0-flash-exp:free", name: "Gemini 2.0 Flash", tier: 2 },
  { id: "google/gemma-3-27b-it:free", name: "Gemma 3 27B", tier: 1 },
  { id: "mistralai/mistral-large:free", name: "Mistral Large", tier: 1 },
  { id: "mistralai/codestral-mamba:free", name: "Codestral Mamba", tier: 1 },
  { id: "meta-llama/llama-3.1-8b-instruct:free", name: "Llama 3.1 8B", tier: 3 },
  { id: "qwen/qwen-2.5-7b-instruct:free", name: "Qwen 2.5 7B", tier: 3 },
  { id: "microsoft/phi-3-mini-128k-instruct:free", name: "Phi-3 Mini", tier: 3 },
];

const TIER1_KEYWORDS = ["deepseek", "qwen-2.5-coder", "qwen3", "llama-3.3-70b", "gemini-2.5", "gemini-2.0", "gemma-3-27b", "mistral-large", "codestral"];
const TIER2_KEYWORDS = ["32b", "24b", "14b", "flash", "mixtral", "sonnet"];
const TIER3_KEYWORDS = ["8b", "7b", "9b", "mini", "lite", "nano", "3b"];

function classifyTier(modelId) {
  const lower = modelId.toLowerCase();
  for (const kw of TIER1_KEYWORDS) if (lower.includes(kw)) return 1;
  for (const kw of TIER2_KEYWORDS) if (lower.includes(kw)) return 2;
  for (const kw of TIER3_KEYWORDS) if (lower.includes(kw)) return 3;
  return 2;
}

function isFreeModel(model) {
  const id = model.id || "";
  const pricing = model.pricing || {};
  const prompt = String(pricing.prompt || "").toLowerCase();
  const completion = String(pricing.completion || "").toLowerCase();
  const isZero = prompt === "0" && completion === "0";
  const hasFreeSuffix = id.endsWith(":free") || id.includes("/free");
  return isZero || hasFreeSuffix;
}

let cache = { models: null, fetchedAt: 0 };
let coolDown = new Map(); // modelId -> { until: timestamp, retryAfter?: number }

async function fetchOpenRouterModels() {
  const now = Date.now();
  if (cache.models && now - cache.fetchedAt < CACHE_TTL_MS) {
    return cache.models;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(OPENROUTER_MODELS_URL, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = (data.data || []).filter(isFreeModel);
    cache = { models: list, fetchedAt: now };
    return list;
  } catch (_) {
    return CURATED_FREE.map((m) => ({ id: m.id, name: m.name, pricing: { prompt: "0", completion: "0" } }));
  }
}

function getUserFreeProfiles(cfg) {
  const profiles = [];
  for (const m of (cfg.models || [])) {
    if (!m.apiKey) continue;
    const provider = m.provider;
    if (provider === "openrouter" || provider === "groq" || provider === "gemini") {
      profiles.push({ id: m.id, name: m.name || m.id, provider, baseUrl: m.baseUrl, apiKey: m.apiKey, tier: classifyTier(m.activeModel || m.id), modelId: m.activeModel || m.id });
    }
  }
  const ollama = cfg.models.find((m) => m.provider === "ollama");
  if (ollama) {
    const modelId = ollama.activeModel || ollama.id;
    profiles.push({ id: ollama.id, name: ollama.name || "Ollama (local)", provider: "ollama", baseUrl: ollama.baseUrl, apiKey: "", tier: classifyTier(modelId), modelId });
  }
  return profiles;
}

function isCooledDown(modelId) {
  const entry = coolDown.get(modelId);
  if (!entry) return true;
  return Date.now() >= entry.until;
}

function markCoolDown(modelId, retryAfterMs) {
  const until = Date.now() + (retryAfterMs || DEFAULT_COOLDOWN_MS);
  coolDown.set(modelId, { until, retryAfter: retryAfterMs || null });
}

function clearCoolDown(modelId) {
  coolDown.delete(modelId);
}

function buildPool(cfg) {
  const userProfiles = getUserFreeProfiles(cfg);
  const pool = [];
  for (const p of userProfiles) {
    if (!isCooledDown(p.id)) continue;
    pool.push({ ...p, source: "user" });
  }
  return pool;
}

function selectByTier(pool, tier) {
  const candidates = pool.filter((m) => m.tier === tier);
  if (candidates.length === 0) return null;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

/**
 * Selecciona el mejor modelo gratuito disponible siguiendo prioridad T1 -> T2 -> T3.
 * Devuelve { model, tier, reason } o { error: "NO_FREE_PROVIDER_CONFIGURED" }.
 */
function selectFreeModel(cfg) {
  const pool = buildPool(cfg);
  if (pool.length === 0) {
    return { error: "NO_FREE_PROVIDER_CONFIGURED" };
  }
  for (const tier of [1, 2, 3]) {
    const sel = selectByTier(pool, tier);
    if (sel) return { model: sel, tier, reason: `tier-${tier}` };
  }
  return { error: "NO_FREE_PROVIDER_CONFIGURED" };
}

function parseRetryAfter(headers) {
  const ra = headers && (headers["retry-after"] || headers["Retry-After"]);
  if (!ra) return null;
  const v = Number(ra);
  if (Number.isFinite(v) && v > 0) return v * 1000;
  // Fecha HTTP
  try { return new Date(ra).getTime() - Date.now(); } catch (_) { return null; }
}

function isRetryableError(status, err) {
  if (status === 429 || status === 503 || status === 402) return true;
  if (err && (err.name === "AbortError" || err.message.includes("timeout") || err.message.includes("ETIMEDOUT"))) return true;
  return false;
}

function estimateTokens(text) {
  return Math.ceil((text || "").length / 4);
}

module.exports = {
  OPENROUTER_MODELS_URL,
  classifyTier,
  isFreeModel,
  fetchOpenRouterModels,
  getUserFreeProfiles,
  buildPool,
  isCooledDown,
  markCoolDown,
  clearCoolDown,
  selectFreeModel,
  isRetryableError,
  parseRetryAfter,
  estimateTokens,
  MAX_RETRIES_PER_TURN,
  DEFAULT_COOLDOWN_MS,
  get coolDown() { return coolDown; },
  get cache() { return cache; },
  set cache(v) { cache = v; },
};
