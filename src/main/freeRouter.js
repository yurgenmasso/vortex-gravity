/* ============================================================
   VORTEX Gravity — Auto Free Router (Fase 4)
   Descubrimiento y rotación de modelos gratuitos ($0 garantizado)
   ============================================================ */
const path = require("node:path");
const fs = require("node:fs");

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutos

const COOL_DOWN_MS = 5 * 60 * 1000; // 5 minutos de enfriamiento

const CURATED_FREE = [
  { id: "deepseek/deepseek-chat:free", name: "DeepSeek Chat (free)", tier: 1 },
  { id: "deepseek/deepseek-coder:free", name: "DeepSeek Coder (free)", tier: 1 },
  { id: "qwen/qwen-2.5-coder-32b:free", name: "Qwen 2.5 Coder 32B (free)", tier: 1 },
  { id: "qwen/qwen3-235b-a22b:free", name: "Qwen3 235B (free)", tier: 1 },
  { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B (free)", tier: 1 },
  { id: "google/gemini-2.5-pro-exp:free", name: "Gemini 2.5 Pro (free)", tier: 1 },
  { id: "google/gemini-2.0-flash-exp:free", name: "Gemini 2.0 Flash (free)", tier: 2 },
  { id: "google/gemma-3-27b-it:free", name: "Gemma 3 27B (free)", tier: 1 },
  { id: "mistralai/mistral-large:free", name: "Mistral Large (free)", tier: 1 },
  { id: "mistralai/codestral-mamba:free", name: "Codestral Mamba (free)", tier: 1 },
  { id: "meta-llama/llama-3.1-8b-instruct:free", name: "Llama 3.1 8B (free)", tier: 3 },
  { id: "qwen/qwen-2.5-7b-instruct:free", name: "Qwen 2.5 7B (free)", tier: 3 },
  { id: "microsoft/phi-3-mini-128k-instruct:free", name: "Phi-3 Mini (free)", tier: 3 },
];

const TIER1_KEYWORDS = ["deepseek", "qwen-2.5-coder", "qwen3", "llama-3.3-70b", "gemini-2.5", "gemini-2.0", "gemma-3-27b", "mistral-large", "codestral"];
const TIER2_KEYWORDS = ["32b", "24b", "14b", "flash", "mixtral", "sonnet"];
const TIER3_KEYWORDS = ["8b", "7b", "9b", "mini", "lite", "nano", "3b"];

let cache = { models: null, fetchedAt: 0 };
let coolDown = new Map(); // modelId -> expiry timestamp
let sessionTokenUsage = 0; // tokens usados en la sesión actual (estimado)
let sessionTokenLimit = 0; // límite estimado

function classifyTier(modelId) {
  const lower = modelId.toLowerCase();
  for (const kw of TIER1_KEYWORDS) if (lower.includes(kw)) return 1;
  for (const kw of TIER2_KEYWORDS) if (lower.includes(kw)) return 2;
  for (const kw of TIER3_KEYWORDS) if (lower.includes(kw)) return 3;
  return 2; // default balanceado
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
  } catch (e) {
    // Fallback a lista curada
    return CURATED_FREE.map((m) => ({ id: m.id, name: m.name, pricing: { prompt: "0", completion: "0" } }));
  }
}

function getUserFreeProfiles(cfg) {
  const profiles = [];
  for (const m of (cfg.models || [])) {
    if (!m.apiKey) continue;
    const provider = m.provider;
    if (provider === "openrouter" || provider === "groq" || provider === "gemini") {
      profiles.push({ id: m.id, name: m.name || m.id, provider, baseUrl: m.baseUrl, apiKey: m.apiKey, tier: classifyTier(m.id) });
    }
  }
  // Ollama local (sin llave, siempre disponible si está configurado)
  const ollama = cfg.models.find((m) => m.provider === "ollama");
  if (ollama) {
    profiles.push({ id: ollama.id, name: ollama.name || "Ollama (local)", provider: "ollama", baseUrl: ollama.baseUrl, apiKey: "", tier: 2 });
  }
  return profiles;
}

function buildPool(cfg) {
  const userProfiles = getUserFreeProfiles(cfg);
  const pool = [];
  for (const p of userProfiles) {
    if (coolDown.has(p.id) && Date.now() < coolDown.get(p.id)) continue;
    pool.push({ ...p, source: "user" });
  }
  return pool;
}

function selectModel(pool, tierPreference) {
  const candidates = pool.filter((m) => m.tier === tierPreference);
  if (candidates.length === 0) return null;
  // Aleatorio dentro del nivel
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function isRetryableError(status, err) {
  if (status === 429 || status === 503 || status === 402) return true;
  if (err && (err.name === "AbortError" || err.message.includes("timeout") || err.message.includes("ETIMEDOUT"))) return true;
  return false;
}

function markCoolDown(modelId) {
  coolDown.set(modelId, Date.now() + COOL_DOWN_MS);
}

function isCooledDown(modelId) {
  const exp = coolDown.get(modelId);
  if (!exp) return true;
  return Date.now() >= exp;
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
  selectModel,
  isRetryableError,
  markCoolDown,
  isCooledDown,
  estimateTokens,
  get cache() { return cache; },
  set cache(v) { cache = v; },
  get sessionTokenUsage() { return sessionTokenUsage; },
  set sessionTokenUsage(v) { sessionTokenUsage = v; },
  get sessionTokenLimit() { return sessionTokenLimit; },
  set sessionTokenLimit(v) { sessionTokenLimit = v; },
  coolDown,
};
