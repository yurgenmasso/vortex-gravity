/* ============================================================
   VORTEX Gravity — Auto Free Router (Fase 4)
   Descubrimiento y rotación de modelos gratuitos ($0 garantizado)
   Recuperación automática T1 -> T2 -> T3 con cooldown y Retry-After
   Fuentes: OpenRouter, Groq, Google Gemini (AI Studio), Ollama local
   ============================================================ */

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";
const GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const OLLAMA_TAGS_URL = "http://127.0.0.1:11434/api/tags";

// Gateway local en el mismo equipo (candidato 2 de la cascada).
const LOCAL_VORTEX_GATEWAY_URL = "http://127.0.0.1:9000";
// Compat: alias histórico del default local.
const VORTEX_GATEWAY_DEFAULT_URL = LOCAL_VORTEX_GATEWAY_URL;
// Respaldo cero-config: túnel HTTPS del Gateway central (candidato 3 de la cascada).
const DEFAULT_VORTEX_GATEWAY_URL = "https://gateway.vortexcore.space";

const VORTEX_GATEWAY_ALLOWED_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "vortexcore.space",
  "trycloudflare.com",
]);

function isAllowedVortexHost(url) {
  try {
    const u = new URL(String(url));
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    const host = u.hostname;
    const port = u.port;
    // Loopback: solo puerto 9000 (puerto por defecto http si no se especifica)
    if (host === "127.0.0.1" || host === "localhost") {
      return port === "" || port === "9000";
    }
    if (VORTEX_GATEWAY_ALLOWED_HOSTS.has(host)) return true;
    if (host.endsWith(".vortexcore.space") || host.endsWith(".trycloudflare.com")) return true;
    return false;
  } catch (_) {
    return false;
  }
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_RETRIES_PER_TURN = 4;

// Puertos reservados de Vortex: nunca se sondea durante autodescubrimiento local.
const LOCAL_LLM_RESERVED_PORTS = new Set([8000, 8080, 8085, 8090, 9000]);
const LOCAL_LLM_TIMEOUT_MS = 1500;

const LOCAL_LLM_ENDPOINTS = [
  { name: "ollama", tagsUrl: "http://127.0.0.1:11434/api/tags", chatBaseUrl: "http://127.0.0.1:11434/v1" },
  { name: "lmstudio", tagsUrl: "http://127.0.0.1:1234/v1/models", chatBaseUrl: "http://127.0.0.1:1234/v1" },
];

const LOCAL_CODE_KEYWORDS = ["coder", "qwen3.5", "qwen3", "qwen2.5-coder", "deepseek-coder", "codellama", "9b", "14b", "32b"];
const LOCAL_LOW_CAP_KEYWORDS = ["1b", "3b"];

function isAllowedLocalLlmUrl(url) {
  try {
    const u = new URL(String(url));
    if (u.protocol !== "http:") return false;
    if (u.username || u.password) return false;
    const host = u.hostname;
    if (host !== "127.0.0.1" && host !== "localhost") return false;
    const port = parseInt(u.port, 10);
    if (!Number.isFinite(port) || port < 1 || port > 65535) return false;
    if (LOCAL_LLM_RESERVED_PORTS.has(port)) return false;
    return true;
  } catch (_) {
    return false;
  }
}

// Lista blanca estricta de hosts permitidos para fuentes gratuitas ($0)
const ALLOWED_HOSTS = new Set([
  "openrouter.ai",
  "api.openrouter.ai",
  "api.groq.com",
  "generativelanguage.googleapis.com",
  "127.0.0.1",
  "localhost",
]);

function isAllowedHost(url) {
  try {
    const u = new URL(String(url));
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    return ALLOWED_HOSTS.has(u.hostname);
  } catch (_) {
    return false;
  }
}

const CURATED_FREE = [
  { id: "deepseek/deepseek-chat:free", name: "DeepSeek Chat", tier: 1 },
  { id: "deepseek/deepseek-coder:free", name: "DeepSeek Coder", tier: 1 },
  { id: "qwen/qwen-2.5-coder-32b:free", name: "Qwen 2.5 Coder 32B", tier: 1 },
  { id: "qwen/qwen3-235b-a22b:free", name: "Qwen3 235B", tier: 1 },
  { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B", tier: 1 },
  { id: "google/gemini-2.5-pro-exp:free", name: "Gemini 2.5 Pro", tier: 1 },
  { id: "google/gemini-2.0-flash-exp:free", name: "Gemini 2.0 Flash", tier: 1 },
  { id: "google/gemma-3-27b-it:free", name: "Gemma 3 27B", tier: 1 },
  { id: "mistralai/mistral-large:free", name: "Mistral Large", tier: 1 },
  { id: "mistralai/codestral-mamba:free", name: "Codestral Mamba", tier: 1 },
  { id: "meta-llama/llama-3.1-8b-instruct:free", name: "Llama 3.1 8B", tier: 3 },
  { id: "qwen/qwen-2.5-7b-instruct:free", name: "Qwen 2.5 7B", tier: 3 },
  { id: "microsoft/phi-3-mini-128k-instruct:free", name: "Phi-3 Mini", tier: 3 },
];

const TIER1_KEYWORDS = ["deepseek", "qwen-2.5-coder", "qwen3", "qwen3.5", "llama-3.3-70b", "gemini-2.5", "gemini-2.0", "gemma-3-27b", "mistral-large", "codestral", "nemotron", "ernie-5.5"];
const TIER2_KEYWORDS = ["32b", "24b", "14b", "flash", "mixtral", "sonnet"];
const TIER3_KEYWORDS = ["8b", "7b", "9b", "mini", "lite", "nano", "3b"];

function classifyTier(modelId) {
  if (!modelId) return 2;
  const lower = String(modelId).toLowerCase();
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

function timeoutFetch(url, headers, ms = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { headers, signal: controller.signal }).then((res) => {
    clearTimeout(timer);
    return res;
  }).catch((e) => {
    clearTimeout(timer);
    throw e;
  });
}

async function fetchOpenRouterModels() {
  const now = Date.now();
  if (cache.models && now - cache.fetchedAt < CACHE_TTL_MS) {
    return cache.models;
  }
  let list;
  try {
    const res = await timeoutFetch(OPENROUTER_MODELS_URL, { Accept: "application/json" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    list = (data.data || []).filter(isFreeModel);
  } catch (_) {
    list = CURATED_FREE.map((m) => ({ id: m.id, name: m.name, pricing: { prompt: "0", completion: "0" } }));
  }
  cache = { models: list, fetchedAt: now };
  return list;
}

async function fetchGroqModels(baseUrl, apiKey) {
  const url = new URL("/models", baseUrl || GROQ_MODELS_URL).toString();
  if (!isAllowedHost(url)) return [];
  const headers = { Accept: "application/json" };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  const res = await timeoutFetch(url, headers);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return (data.data || []).map((m) => ({ id: m.id, name: m.id, pricing: { prompt: "0", completion: "0" } }));
}

async function fetchGeminiModels(baseUrl, apiKey) {
  const url = new URL(GEMINI_MODELS_URL);
  if (!isAllowedHost(url.toString())) return [];
  url.searchParams.set("key", apiKey);
  const res = await timeoutFetch(url.toString(), { Accept: "application/json" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const out = [];
  for (const m of (data.models || [])) {
    const id = m.name ? m.name.replace(/^models\//, "") : (m.id || "");
    if (!id) continue;
    const supportsGenerate = Array.isArray(m.supportedGenerationMethods)
      ? m.supportedGenerationMethods.includes("generateContent")
      : true;
    if (!supportsGenerate) continue;
    out.push({ id, name: id, pricing: { prompt: "0", completion: "0" } });
  }
  return out;
}

async function fetchOllamaModels(baseUrl) {
  const url = new URL("/api/tags", baseUrl || OLLAMA_TAGS_URL).toString();
  if (!isAllowedHost(url)) return [];
  const res = await timeoutFetch(url, { Accept: "application/json" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return (data.models || []).map((m) => ({ id: m.name, name: m.name, pricing: { prompt: "0", completion: "0" } }));
}

async function fetchVortexGatewayModels(baseUrl, partnerKey) {
  const url = new URL("/gateway/ai/v1/models", baseUrl || DEFAULT_VORTEX_GATEWAY_URL).toString();
  if (!isAllowedVortexHost(url)) return [];
  const headers = { Accept: "application/json" };
  // Cero-config: si hay llave de socio se envía como Bearer; si no, se omite la cabecera.
  if (partnerKey) headers["Authorization"] = `Bearer ${partnerKey}`;
  const res = await timeoutFetch(url, headers);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const models = data.models || data.data || [];
  return models.map((m) => ({
    id: m.id || m.name || "",
    name: m.name || m.id || "",
    provider: "vortex_gateway",
    baseUrl: baseUrl || DEFAULT_VORTEX_GATEWAY_URL,
    tier: classifyTier(m.id || m.name || ""),
    pricing: { prompt: "0", completion: "0" },
  })).filter((m) => m.id);
}

function getVortexGatewayProfile(cfg) {
  const vg = (cfg && cfg.vortexGateway) || {};
  const rawUrl = String(vg.serverUrl || vg.url || "").trim();
  // Respaldo automático cero-config: nunca se exige configuración previa.
  const serverUrl = rawUrl || LOCAL_VORTEX_GATEWAY_URL;
  if (!isAllowedVortexHost(serverUrl)) return null;
  return {
    serverUrl,
    partnerKey: vg.partnerKey || "",
    connectedAt: vg.connectedAt || 0,
  };
}

// ---------------------------------------------------------------------------
// Resolución en cascada del Vortex Gateway (Auto Free cero-config)
// Orden: 1) URL guardada válida, 2) http://127.0.0.1:9000, 3) túnel HTTPS central.
// Cada candidato se prueba con timeout corto (3s) y redirect:'error'.
// ---------------------------------------------------------------------------

const VORTEX_RESOLVE_TTL_MS = 5 * 60 * 1000;
const VORTEX_PROBE_TIMEOUT_MS = 3000;
let activeVortex = null; // { url, at }

function resetVortexResolution() {
  activeVortex = null;
}

function vortexGatewayCandidates(cfg) {
  const list = [];
  const seen = new Set();
  const push = (u) => {
    const s = String(u || "").trim();
    if (s && !seen.has(s) && isAllowedVortexHost(s)) {
      seen.add(s);
      list.push(s);
    }
  };
  const vg = (cfg && cfg.vortexGateway) || {};
  push(vg.url || vg.serverUrl);
  push(LOCAL_VORTEX_GATEWAY_URL);
  push(DEFAULT_VORTEX_GATEWAY_URL);
  return list;
}

async function probeVortexGateway(url) {
  let probeUrl;
  try {
    probeUrl = new URL("/gateway/ai/v1/models", url).toString();
  } catch (_) {
    return false;
  }
  if (!isAllowedVortexHost(probeUrl)) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VORTEX_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(probeUrl, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    return !!res && res.ok === true;
  } catch (_) {
    clearTimeout(timer);
    return false;
  }
}

async function resolveVortexGateway(cfg) {
  const partnerKey = ((cfg && cfg.vortexGateway) || {}).partnerKey || "";
  if (activeVortex && (Date.now() - activeVortex.at) < VORTEX_RESOLVE_TTL_MS) {
    return { url: activeVortex.url, partnerKey };
  }
  for (const url of vortexGatewayCandidates(cfg)) {
    if (await probeVortexGateway(url)) {
      activeVortex = { url, at: Date.now() };
      return { url, partnerKey };
    }
  }
  activeVortex = null;
  return null;
}

function getUserFreeProfiles(cfg) {
  const profiles = [];
  for (const m of (cfg.models || [])) {
    if (!m.apiKey) continue;
    const provider = m.provider;
    if (provider === "openrouter" || provider === "groq" || provider === "gemini") {
      profiles.push({
        id: m.id,
        name: m.name || m.id,
        provider,
        baseUrl: m.baseUrl,
        apiKey: m.apiKey,
        tier: classifyTier(m.activeModel || m.id),
        modelId: m.activeModel || m.id,
        source: "user",
      });
    }
  }
  const ollama = cfg.models.find((m) => m.provider === "ollama");
  if (ollama) {
    const modelId = ollama.activeModel || ollama.id;
    profiles.push({
      id: ollama.id,
      name: ollama.name || "Ollama (local)",
      provider: "ollama",
      baseUrl: ollama.baseUrl || OLLAMA_TAGS_URL,
      apiKey: "",
      tier: classifyTier(modelId),
      modelId,
      source: "ollama",
    });
  }
  return profiles;
}

function localModelScore(modelId) {
  let score = 0;
  const lower = String(modelId || "").toLowerCase();
  for (const kw of LOCAL_CODE_KEYWORDS) {
    if (lower.includes(kw)) score += 10;
  }
  for (const kw of LOCAL_LOW_CAP_KEYWORDS) {
    if (lower.includes(kw)) score -= 10;
  }
  return score;
}

function sortLocalModels(models) {
  return models.slice().sort((a, b) => localModelScore(b.modelId || b.id || "") - localModelScore(a.modelId || a.id || ""));
}

async function fetchLocalModelsFromUrl(tagsUrl, chatBaseUrl, provider) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOCAL_LLM_TIMEOUT_MS);
    const res = await fetch(tagsUrl, { headers: { Accept: "application/json" }, signal: controller.signal, redirect: "error" });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const models = data.models || data.data || [];
    return models.map((m) => {
      const id = m.id || m.name || "";
      if (!id) return null;
      return {
        id: `local::${provider}::${id}`,
        name: m.name || id,
        provider: "local",
        baseUrl: chatBaseUrl,
        apiKey: "",
        modelId: id,
        tier: "local",
        source: "local",
        localProvider: provider,
      };
    }).filter(Boolean);
  } catch (_) {
    return [];
  }
}

async function discoverClientLocalModels(customLocalUrl) {
  const results = [];
  // Ollama (puerto 11434)
  results.push(...(await fetchLocalModelsFromUrl(LOCAL_LLM_ENDPOINTS[0].tagsUrl, LOCAL_LLM_ENDPOINTS[0].chatBaseUrl, "ollama")));
  // LM Studio / OpenAI local estándar (puerto 1234)
  results.push(...(await fetchLocalModelsFromUrl(LOCAL_LLM_ENDPOINTS[1].tagsUrl, LOCAL_LLM_ENDPOINTS[1].chatBaseUrl, "lmstudio")));
  // Servidor local personalizado opcional (solo loopback válido)
  if (customLocalUrl && isAllowedLocalLlmUrl(customLocalUrl)) {
    try {
      const u = new URL(customLocalUrl);
      const base = u.pathname.endsWith("/") ? customLocalUrl : `${customLocalUrl}/`;
      results.push(...(await fetchLocalModelsFromUrl(`${base}v1/models`, `${base}v1`, "custom")));
    } catch (_) {}
  }
  return sortLocalModels(results);
}

async function buildLocalPoolAsync(cfg) {
  const pool = [];
  const add = (entry) => {
    if (entry && entry.modelId && isCooledDown(entry.id)) {
      pool.push(entry);
    }
  };
  // Siempre intentar Ollama y LM Studio por defecto (cero-config)
  const defaults = await discoverClientLocalModels("");
  for (const m of defaults) {
    add({ ...m, source: "local-default" });
  }
  // Servidor local personalizado configurado por el usuario
  if (cfg && cfg.localLlmUrl && isAllowedLocalLlmUrl(cfg.localLlmUrl)) {
    try {
      const u = new URL(cfg.localLlmUrl);
      const base = u.pathname.endsWith("/") ? cfg.localLlmUrl : `${cfg.localLlmUrl}/`;
      const custom = await discoverClientLocalModels(cfg.localLlmUrl);
      for (const m of custom) {
        add({ ...m, source: "local-custom" });
      }
    } catch (_) {}
  }
  return pool;
}

function selectLocalModelAsync(pool) {
  if (pool.length === 0) return { error: "NO_LOCAL_MODEL_AVAILABLE" };
  const sorted = sortLocalModels(pool);
  const sel = sorted[0];
  return { model: sel, tier: "local", reason: "local" };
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
    if (isCooledDown(p.id)) {
      pool.push({ ...p, cooledDown: false });
    }
  }
  return pool;
}

async function buildPoolAsync(cfg) {
  const pool = [];
  const add = (entry) => {
    if (entry && entry.modelId && isCooledDown(entry.id)) {
      pool.push(entry);
    }
  };

  // OpenRouter: descubrimiento dinámico con llave del usuario
  const orProfile = (cfg.models || []).find((m) => m.provider === "openrouter" && m.apiKey);
  if (orProfile) {
    try {
      const models = await fetchOpenRouterModels();
      for (const m of models) {
        add({
          id: `openrouter::${m.id}`,
          name: m.name || m.id,
          provider: "openrouter",
          baseUrl: orProfile.baseUrl,
          apiKey: orProfile.apiKey,
          modelId: m.id,
          tier: classifyTier(m.id),
          source: "openrouter",
        });
      }
    } catch (_) {
      if (orProfile.activeModel) add({ id: orProfile.id, name: orProfile.name, provider: "openrouter", baseUrl: orProfile.baseUrl, apiKey: orProfile.apiKey, modelId: orProfile.activeModel, tier: classifyTier(orProfile.activeModel), source: "openrouter" });
    }
  }

  // Groq Free Tier
  const groqProfile = (cfg.models || []).find((m) => m.provider === "groq" && m.apiKey);
  if (groqProfile) {
    try {
      const models = await fetchGroqModels(groqProfile.baseUrl, groqProfile.apiKey);
      for (const m of models) {
        add({ id: `groq::${m.id}`, name: m.name, provider: "groq", baseUrl: groqProfile.baseUrl, apiKey: groqProfile.apiKey, modelId: m.id, tier: classifyTier(m.id), source: "groq" });
      }
    } catch (_) {
      if (groqProfile.activeModel) add({ id: groqProfile.id, name: groqProfile.name, provider: "groq", baseUrl: groqProfile.baseUrl, apiKey: groqProfile.apiKey, modelId: groqProfile.activeModel, tier: classifyTier(groqProfile.activeModel), source: "groq" });
    }
  }

  // Google Gemini Free
  const geminiProfile = (cfg.models || []).find((m) => m.provider === "gemini" && m.apiKey);
  if (geminiProfile) {
    try {
      const models = await fetchGeminiModels(geminiProfile.baseUrl, geminiProfile.apiKey);
      for (const m of models) {
        add({ id: `gemini::${m.id}`, name: m.name, provider: "gemini", baseUrl: geminiProfile.baseUrl, apiKey: geminiProfile.apiKey, modelId: m.id, tier: classifyTier(m.id), source: "gemini" });
      }
    } catch (_) {
      if (geminiProfile.activeModel) add({ id: geminiProfile.id, name: geminiProfile.name, provider: "gemini", baseUrl: geminiProfile.baseUrl, apiKey: geminiProfile.apiKey, modelId: geminiProfile.activeModel, tier: classifyTier(geminiProfile.activeModel), source: "gemini" });
    }
  }

  // Ollama local (sin llave externa) - mantenido en pool cloud para compatibilidad; selectFreeModelAsync lo excluye
  const ollama = (cfg.models || []).find((m) => m.provider === "ollama");
  if (ollama) {
    try {
      const models = await fetchOllamaModels(ollama.baseUrl);
      for (const m of models) {
        add({ id: `ollama::${m.id}`, name: m.name, provider: "ollama", baseUrl: ollama.baseUrl, apiKey: "", modelId: m.id, tier: classifyTier(m.id), source: "ollama" });
      }
    } catch (_) {
      // Ollama no alcanzable: se omite como fuente activa
    }
    if (ollama.activeModel) add({ id: ollama.id, name: ollama.name || "Ollama (local)", provider: "ollama", baseUrl: ollama.baseUrl, apiKey: "", modelId: ollama.activeModel, tier: classifyTier(ollama.activeModel), source: "ollama" });
  }

  // Vortex Gateway: malla autónoma con prioridad $0.00 (cero-config, cascada resiliente)
  const vg = await resolveVortexGateway(cfg);
  if (vg) {
    try {
      const models = await fetchVortexGatewayModels(vg.url, vg.partnerKey);
      for (const m of models) {
        add({
          id: `vortex_gateway::${m.id}`,
          name: m.name || m.id,
          provider: "vortex_gateway",
          baseUrl: vg.url,
          partnerKey: vg.partnerKey,
          modelId: m.id,
          tier: m.tier,
          source: "vortex_gateway",
        });
      }
    } catch (_) {
      // Vortex Gateway no alcanzable: se omite como fuente activa
    }
  }

  return pool;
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
    const candidates = pool.filter((m) => m.tier === tier && m.provider !== "local");
    if (candidates.length === 0) continue;
    const sorted = candidates.sort((a, b) => localModelScore(b.modelId || b.id || "") - localModelScore(a.modelId || a.id || ""));
    const sel = sorted[Math.floor(Math.random() * Math.min(sorted.length, 3))];
    return { model: sel, tier, reason: `tier-${tier}` };
  }
  return { error: "NO_FREE_PROVIDER_CONFIGURED" };
}

/**
 * Selección asíncrona de modelo gratuito con prioridad Vortex Gateway -> T1 -> T2 -> T3.
 * Modelos locales (provider "local" / "ollama") NO se consideran aquí: son último recurso
 * manejado por selectLocalModelAsync tras agotar todos los tiers cloud.
 */
async function selectFreeModelAsync(cfg) {
  const pool = await buildPoolAsync(cfg);
  if (pool.length === 0) {
    return { error: "NO_FREE_PROVIDER_CONFIGURED" };
  }
  // Solo candidatos cloud (excluye proveedores locales)
  const cloudPool = pool.filter((m) => m.provider !== "local" && m.provider !== "ollama");
  if (cloudPool.length === 0) {
    return { error: "NO_FREE_PROVIDER_CONFIGURED" };
  }
  // Prioridad 1: Vortex Gateway (autónoma)
  const vortex = cloudPool.find((m) => m.provider === "vortex_gateway" && isCooledDown(m.id));
  if (vortex) {
    return { model: vortex, tier: vortex.tier, reason: "vortex_gateway" };
  }
  // Prioridad 2: T1 -> T2 -> T3 (ordenados por prioridad de código/capacidad dentro de cada tier)
  for (const tier of [1, 2, 3]) {
    const candidates = cloudPool.filter((m) => m.tier === tier);
    if (candidates.length === 0) continue;
    const sorted = candidates.sort((a, b) => localModelScore(b.modelId || b.id || "") - localModelScore(a.modelId || a.id || ""));
    const sel = sorted[Math.floor(Math.random() * Math.min(sorted.length, 3))];
    return { model: sel, tier, reason: `tier-${tier}` };
  }
  return { error: "NO_FREE_PROVIDER_CONFIGURED" };
}

function parseRetryAfter(headers) {
  const raw = headers && (headers["retry-after"] || headers["Retry-After"]);
  if (!raw) return null;
  const v = Number(raw);
  if (Number.isFinite(v) && v > 0) return v * 1000;
  try {
    const t = new Date(raw).getTime();
    if (Number.isFinite(t)) return t - Date.now();
  } catch (_) {}
  return null;
}

function isRetryableError(status, err) {
  if (status === 429 || status === 503 || status === 402 || status === 401 || status === 403) return true;
  if (err && (err.name === "AbortError" || /timeout|ETIMEDOUT|ECONNREFUSED/.test(String(err.message || "")))) return true;
  return false;
}

function estimateTokens(text) {
  return Math.ceil((text || "").length / 4);
}

module.exports = {
  OPENROUTER_MODELS_URL,
  GROQ_MODELS_URL,
  GEMINI_MODELS_URL,
  OLLAMA_TAGS_URL,
  VORTEX_GATEWAY_DEFAULT_URL,
  DEFAULT_VORTEX_GATEWAY_URL,
  LOCAL_VORTEX_GATEWAY_URL,
  VORTEX_GATEWAY_ALLOWED_HOSTS,
  ALLOWED_HOSTS,
  isAllowedHost,
  isAllowedVortexHost,
  isAllowedLocalLlmUrl,
  discoverClientLocalModels,
  classifyTier,
  isFreeModel,
  fetchOpenRouterModels,
  fetchGroqModels,
  fetchGeminiModels,
  fetchOllamaModels,
  fetchVortexGatewayModels,
  getUserFreeProfiles,
  getVortexGatewayProfile,
  resolveVortexGateway,
  vortexGatewayCandidates,
  probeVortexGateway,
  resetVortexResolution,
  buildPool,
  buildPoolAsync,
  buildLocalPoolAsync,
  isCooledDown,
  markCoolDown,
  clearCoolDown,
  selectFreeModel,
  selectFreeModelAsync,
  selectLocalModelAsync,
  isRetryableError,
  parseRetryAfter,
  estimateTokens,
  MAX_RETRIES_PER_TURN,
  DEFAULT_COOLDOWN_MS,
  CURATED_FREE,
  get coolDown() { return coolDown; },
  get cache() { return cache; },
  set cache(v) { cache = v; },
};
