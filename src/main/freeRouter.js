/* ============================================================
   VORTEX Gravity — Auto-Free Cloud Router (Determinista)
   Rotación determinista exclusiva sobre 6 proveedores Cloud Free:
   cerebras -> gemini -> openrouter -> mistral -> groq -> sambanova
   Circuit Breaker por proveedor/modelo, Retry-After y telemetría real.
   (Sin proveedores locales ni Vortex Gateway en la cascada Auto-Free.)
   ============================================================ */

const {
  PROVIDER_PRIORITY,
  CLOUD_FREE_PROVIDERS,
  CLOUD_ALLOWED_HOSTS,
  isAllowedCloudHost,
  joinApiUrl,
  stripModelPrefix,
  getProviderMeta,
  buildProviderHeaders,
  filterGroqChatModels,
  sanitizePayloadForProvider,
  redactSecrets,
} = require("./providerAdapter");

const OPENROUTER_MODELS_URL = joinApiUrl(CLOUD_FREE_PROVIDERS.openrouter.baseUrl, "models");
const GROQ_MODELS_URL = joinApiUrl(CLOUD_FREE_PROVIDERS.groq.baseUrl, "models");
const GEMINI_MODELS_URL = joinApiUrl(CLOUD_FREE_PROVIDERS.gemini.baseUrl, "models");

// Lista blanca estricta anti-SSRF (exclusivamente los 6 hosts HTTPS cloud free)
const ALLOWED_HOSTS = new Set(CLOUD_ALLOWED_HOSTS);

function isAllowedHost(url) {
  return isAllowedCloudHost(url);
}

// Helpers legados mantenidos aislados (no participan en Auto-Free)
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

const LOCAL_LLM_RESERVED_PORTS = new Set([8000, 8080, 8085, 8090, 9000]);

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

// Constantes de Circuit Breaker y caché
const CACHE_TTL_MS = 30 * 60 * 1000;
const RATE_LIMIT_BACKOFF_MS = Object.freeze([60_000, 180_000, 600_000]);
const DEFAULT_COOLDOWN_MS = 60_000;
const MODEL_ERROR_COOLDOWN_MS = 120_000;
const FIRST_BYTE_TIMEOUT_MS = 30_000;
const DISCOVERY_TIMEOUT_MS = 8_000;
const MAX_RETRIES_PER_TURN = 12;

const CURATED_FREE = [
  { id: "openrouter/free", name: "OpenRouter Free Auto", tier: 1 },
  { id: "deepseek/deepseek-chat:free", name: "DeepSeek Chat", tier: 1 },
  { id: "qwen/qwen-2.5-coder-32b:free", name: "Qwen 2.5 Coder 32B", tier: 1 },
  { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B", tier: 1 },
  { id: "mistralai/mistral-small-3.1-24b-instruct:free", name: "Mistral Small 3.1", tier: 2 },
];

const TIER1_KEYWORDS = ["cerebras", "qwen-3.8", "gpt-oss-120b", "gemini-helium", "gemini-4", "deepseek", "qwen3", "llama-3.3-70b", "openrouter/free", "glm-5"];
const TIER2_KEYWORDS = ["gemini-3.8", "mistral-small", "31b", "27b", "24b", "20b", "flash"];
const TIER3_KEYWORDS = ["lite", "8b", "7b", "mini", "nano", "3b"];

function classifyTier(modelId) {
  if (!modelId) return 2;
  const lower = String(modelId).toLowerCase();
  for (const kw of TIER1_KEYWORDS) if (lower.includes(kw)) return 1;
  for (const kw of TIER2_KEYWORDS) if (lower.includes(kw)) return 2;
  for (const kw of TIER3_KEYWORDS) if (lower.includes(kw)) return 3;
  return 2;
}

function isFreeModel(model) {
  const id = String((model && model.id) || "");
  const pricing = (model && model.pricing) || {};
  const prompt = String(pricing.prompt || "").toLowerCase();
  const completion = String(pricing.completion || "").toLowerCase();
  const isZero = prompt === "0" && completion === "0";
  const hasFreeSuffix = id.endsWith(":free") || id === "openrouter/free" || id.includes("/free");
  return isZero || hasFreeSuffix;
}

// Estado determinista del Circuit Breaker en memoria
let cache = { models: null, fetchedAt: 0 };
let providerModelsCache = new Map(); // providerId -> { models: string[], fetchedAt: number }
let coolDown = new Map(); // key (provider o provider::model) -> { until, strikes, reason, retryAfter }
let authErrors = new Map(); // provider -> { status, at, message }
let activeProviderInfo = { provider: null, model: null, at: 0 };

function resetCircuitBreaker() {
  coolDown.clear();
  authErrors.clear();
  providerModelsCache.clear();
  cache = { models: null, fetchedAt: 0 };
  activeProviderInfo = { provider: null, model: null, at: 0 };
}

function isCooledDown(key) {
  const entry = coolDown.get(key);
  if (!entry) return true;
  if (Date.now() >= entry.until) {
    coolDown.delete(key);
    return true;
  }
  return false;
}

function getCooldownRemainingMs(key) {
  const entry = coolDown.get(key);
  if (!entry) return 0;
  const rem = entry.until - Date.now();
  if (rem <= 0) {
    coolDown.delete(key);
    return 0;
  }
  return rem;
}

function markCoolDown(key, retryAfterMs, reason = "RATE_LIMIT") {
  const prev = coolDown.get(key);
  const nextStrikes = prev ? Math.min(prev.strikes + 1, RATE_LIMIT_BACKOFF_MS.length) : 1;
  const backoff = RATE_LIMIT_BACKOFF_MS[Math.min(nextStrikes - 1, RATE_LIMIT_BACKOFF_MS.length - 1)];
  const duration = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : backoff;
  coolDown.set(key, {
    until: Date.now() + duration,
    strikes: nextStrikes,
    reason,
    retryAfter: retryAfterMs || null,
  });
  return duration;
}

function clearCoolDown(key) {
  coolDown.delete(key);
}

function isAuthBlocked(providerId) {
  return authErrors.has(String(providerId || "").toLowerCase());
}

function markAuthError(providerId, status = 401, message = "Credenciales rechazadas") {
  const key = String(providerId || "").toLowerCase();
  authErrors.set(key, {
    status,
    at: Date.now(),
    message: redactSecrets(message).slice(0, 200),
  });
}

function clearAuthError(providerId) {
  const key = String(providerId || "").toLowerCase();
  authErrors.delete(key);
  coolDown.delete(key);
}

function parseRetryAfter(headers) {
  if (!headers) return null;
  let raw = null;
  if (typeof headers.get === "function") {
    raw = headers.get("retry-after") || headers.get("Retry-After");
  } else {
    raw = headers["retry-after"] || headers["Retry-After"];
  }
  if (Array.isArray(raw)) raw = raw[0];
  if (!raw) return null;
  const v = Number(raw);
  if (Number.isFinite(v) && v > 0) return Math.round(v * 1000);
  try {
    const t = new Date(raw).getTime();
    if (Number.isFinite(t)) {
      const diff = t - Date.now();
      return diff > 0 ? diff : null;
    }
  } catch (_) {}
  return null;
}

function isRetryableError(status, err) {
  if (status === 429 || status === 401 || status === 403 || status === 400 || status === 404 || status === 402 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (err && (err.name === "AbortError" || /timeout|ETIMEDOUT|ECONNREFUSED|ECONNRESET|fetch failed/i.test(String(err.message || "")))) {
    return true;
  }
  return false;
}

function estimateTokens(text) {
  return Math.ceil((String(text || "")).length / 4);
}

async function timeoutFetch(url, options = {}, ms = DISCOVERY_TIMEOUT_MS, fetchImpl = globalThis.fetch) {
  const controller = new AbortController();
  const extSignal = options.signal;
  const onExtAbort = () => controller.abort();
  if (extSignal) {
    if (extSignal.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    extSignal.addEventListener("abort", onExtAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);

  try {
    const res = await fetchImpl(url, {
      ...options,
      redirect: "error",
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (extSignal) extSignal.removeEventListener("abort", onExtAbort);
    return res;
  } catch (e) {
    clearTimeout(timer);
    if (extSignal) extSignal.removeEventListener("abort", onExtAbort);
    if (timedOut) {
      const te = new Error(`Timeout tras ${ms}ms esperando respuesta`);
      te.name = "TimeoutError";
      te.isTimeout = true;
      throw te;
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Descubrimiento de modelos por proveedor (siempre preservando path completo)
// ---------------------------------------------------------------------------

async function fetchOpenRouterModels(apiKey = "", fetchImpl = globalThis.fetch) {
  const now = Date.now();
  if (cache.models && now - cache.fetchedAt < CACHE_TTL_MS) {
    return cache.models;
  }
  const url = joinApiUrl(CLOUD_FREE_PROVIDERS.openrouter.baseUrl, "models");
  if (!isAllowedHost(url)) return [];
  const headers = buildProviderHeaders("openrouter", apiKey);
  let list;
  try {
    const res = await timeoutFetch(url, { method: "GET", headers }, DISCOVERY_TIMEOUT_MS, fetchImpl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const freeList = (data.data || []).filter(isFreeModel);
    const hasAuto = freeList.some((m) => m.id === "openrouter/free");
    list = hasAuto
      ? freeList
      : [{ id: "openrouter/free", name: "OpenRouter Free Auto", pricing: { prompt: "0", completion: "0" } }, ...freeList];
  } catch (_) {
    list = CURATED_FREE.map((m) => ({ id: m.id, name: m.name, pricing: { prompt: "0", completion: "0" } }));
  }
  cache = { models: list, fetchedAt: now };
  return list;
}

async function fetchGroqModels(baseUrl, apiKey, fetchImpl = globalThis.fetch) {
  const url = joinApiUrl(baseUrl || CLOUD_FREE_PROVIDERS.groq.baseUrl, "models");
  if (!isAllowedHost(url)) return [];
  const headers = buildProviderHeaders("groq", apiKey);
  const res = await timeoutFetch(url, { method: "GET", headers }, DISCOVERY_TIMEOUT_MS, fetchImpl);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const chatIds = filterGroqChatModels(data.data || []);
  return chatIds.map((id) => ({ id, name: id, pricing: { prompt: "0", completion: "0" } }));
}

async function fetchGeminiModels(baseUrl, apiKey, fetchImpl = globalThis.fetch) {
  const url = joinApiUrl(baseUrl || CLOUD_FREE_PROVIDERS.gemini.baseUrl, "models");
  if (!isAllowedHost(url)) return [];
  const headers = buildProviderHeaders("gemini", apiKey);
  const res = await timeoutFetch(url, { method: "GET", headers }, DISCOVERY_TIMEOUT_MS, fetchImpl);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const raw = data.data || data.models || [];
  const out = [];
  for (const m of raw) {
    const id = String((m && (m.id || m.name)) || "").replace(/^models\//, "").trim();
    if (!id) continue;
    out.push({ id, name: id, pricing: { prompt: "0", completion: "0" } });
  }
  return out;
}

async function fetchGenericProviderModels(providerId, baseUrl, apiKey, fetchImpl = globalThis.fetch) {
  const meta = getProviderMeta(providerId);
  if (!meta) return [];
  const url = joinApiUrl(baseUrl || meta.baseUrl, "models");
  if (!isAllowedHost(url)) return [];
  const headers = buildProviderHeaders(providerId, apiKey);
  const res = await timeoutFetch(url, { method: "GET", headers }, DISCOVERY_TIMEOUT_MS, fetchImpl);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const raw = data.data || data.models || [];
  return raw
    .map((m) => {
      const id = String((m && (m.id || m.name)) || "").trim();
      return id ? { id, name: id, pricing: { prompt: "0", completion: "0" } } : null;
    })
    .filter(Boolean);
}

async function discoverModelsForProvider(providerId, baseUrl, apiKey, fetchImpl = globalThis.fetch) {
  const key = String(providerId || "").toLowerCase();
  const cached = providerModelsCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.models;
  }
  let discovered = [];
  try {
    if (key === "openrouter") {
      discovered = (await fetchOpenRouterModels(apiKey, fetchImpl)).map((m) => m.id);
    } else if (key === "groq") {
      discovered = (await fetchGroqModels(baseUrl, apiKey, fetchImpl)).map((m) => m.id);
    } else if (key === "gemini") {
      discovered = (await fetchGeminiModels(baseUrl, apiKey, fetchImpl)).map((m) => m.id);
    } else {
      discovered = (await fetchGenericProviderModels(key, baseUrl, apiKey, fetchImpl)).map((m) => m.id);
    }
  } catch (_) {
    discovered = [];
  }
  if (discovered.length > 0) {
    providerModelsCache.set(key, { models: discovered, fetchedAt: Date.now() });
  }
  return discovered;
}

// ---------------------------------------------------------------------------
// Perfiles configurados y cola determinista Auto-Free (SOLO Cloud Free)
// ---------------------------------------------------------------------------

function getConfiguredCloudProviders(cfg) {
  const models = Array.isArray(cfg && cfg.models) ? cfg.models : [];
  const byProvider = new Map();
  for (const m of models) {
    if (!m || !m.provider) continue;
    const prov = String(m.provider).toLowerCase().trim();
    if (!CLOUD_FREE_PROVIDERS[prov]) continue;
    const apiKey = String(m.apiKey || "").trim();
    if (!apiKey) continue;
    if (!byProvider.has(prov)) {
      const meta = CLOUD_FREE_PROVIDERS[prov];
      const baseUrl = isAllowedHost(m.baseUrl) ? m.baseUrl : meta.baseUrl;
      byProvider.set(prov, {
        id: m.id || prov,
        provider: prov,
        name: m.name || meta.name,
        baseUrl,
        apiKey,
        activeModel: stripModelPrefix(m.activeModel || ""),
      });
    }
  }

  const ordered = [];
  for (const prov of PROVIDER_PRIORITY) {
    if (byProvider.has(prov)) ordered.push(byProvider.get(prov));
  }
  return ordered;
}

function getUserFreeProfiles(cfg) {
  return getConfiguredCloudProviders(cfg).map((p) => {
    const meta = CLOUD_FREE_PROVIDERS[p.provider];
    const modelId = p.activeModel || meta.defaultModels[0];
    return {
      id: p.id,
      name: p.name,
      provider: p.provider,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      modelId,
      tier: classifyTier(modelId),
      source: "cloud-free",
    };
  });
}

function buildModelsListForProvider(profile, discovered = []) {
  const meta = CLOUD_FREE_PROVIDERS[profile.provider];
  const ordered = [];
  const seen = new Set();
  const push = (id) => {
    const clean = stripModelPrefix(id);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    ordered.push(clean);
  };

  if (profile.activeModel) push(profile.activeModel);

  if (profile.provider === "groq" && discovered.length > 0) {
    for (const id of discovered) push(id);
    for (const id of meta.defaultModels) push(id);
  } else {
    for (const id of meta.defaultModels) push(id);
    for (const id of discovered.slice(0, 6)) push(id);
  }
  return ordered;
}

function buildPool(cfg) {
  const configured = getConfiguredCloudProviders(cfg);
  const pool = [];
  for (const p of configured) {
    if (isAuthBlocked(p.provider)) continue;
    if (!isCooledDown(p.provider)) continue;
    const modelIds = buildModelsListForProvider(p, []);
    for (const modelId of modelIds) {
      const key = `${p.provider}::${modelId}`;
      if (!isCooledDown(key)) continue;
      pool.push({
        id: key,
        provider: p.provider,
        name: p.name,
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        modelId,
        tier: classifyTier(modelId),
        source: p.provider,
      });
    }
  }
  return pool;
}

async function buildPoolAsync(cfg, { discover = false, fetchImpl = globalThis.fetch } = {}) {
  const configured = getConfiguredCloudProviders(cfg);
  const pool = [];
  for (const p of configured) {
    if (isAuthBlocked(p.provider)) continue;
    if (!isCooledDown(p.provider)) continue;
    const discovered = discover
      ? await discoverModelsForProvider(p.provider, p.baseUrl, p.apiKey, fetchImpl)
      : [];
    const modelIds = buildModelsListForProvider(p, discovered);
    for (const modelId of modelIds) {
      const key = `${p.provider}::${modelId}`;
      if (!isCooledDown(key)) continue;
      pool.push({
        id: key,
        provider: p.provider,
        name: p.name,
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        modelId,
        tier: classifyTier(modelId),
        source: p.provider,
      });
    }
  }
  return pool;
}

function selectFreeModel(cfg) {
  const configured = getConfiguredCloudProviders(cfg);
  if (configured.length === 0) {
    return {
      error: "NO_FREE_KEYS_CONFIGURED",
      message: "No hay ninguna clave API gratuita configurada. Ingresa al menos una clave gratuita (OpenRouter, Google AI Studio o Cerebras) en Configuración → Proveedores de IA.",
    };
  }
  const pool = buildPool(cfg);
  if (pool.length === 0) {
    return {
      error: "ALL_PROVIDERS_IN_COOLDOWN",
      message: "Todos los proveedores gratuitos configurados están en enfriamiento o con error de autenticación.",
    };
  }
  const sel = pool[0];
  return { model: sel, tier: sel.tier, reason: `priority-${sel.provider}` };
}

async function selectFreeModelAsync(cfg, opts = {}) {
  const configured = getConfiguredCloudProviders(cfg);
  if (configured.length === 0) {
    return {
      error: "NO_FREE_KEYS_CONFIGURED",
      message: "No hay ninguna clave API gratuita configurada. Ingresa al menos una clave gratuita (OpenRouter, Google AI Studio o Cerebras) en Configuración → Proveedores de IA.",
    };
  }
  const pool = await buildPoolAsync(cfg, opts);
  if (pool.length === 0) {
    return {
      error: "ALL_PROVIDERS_IN_COOLDOWN",
      message: "Todos los proveedores gratuitos configurados están en enfriamiento o con error de autenticación.",
    };
  }
  const sel = pool[0];
  return { model: sel, tier: sel.tier, reason: `priority-${sel.provider}` };
}

// ---------------------------------------------------------------------------
// Parseo de respuesta (Streaming SSE y JSON estándar) con soporte tool_calls
// ---------------------------------------------------------------------------

function mergeStreamingToolCalls(accMap, deltaToolCalls) {
  if (!Array.isArray(deltaToolCalls)) return;
  for (const tc of deltaToolCalls) {
    const idx = Number.isFinite(tc.index) ? tc.index : 0;
    let entry = accMap.get(idx);
    if (!entry) {
      entry = {
        id: tc.id || `call_${idx}`,
        type: tc.type || "function",
        function: { name: "", arguments: "" },
      };
      accMap.set(idx, entry);
    }
    if (tc.id) entry.id = tc.id;
    if (tc.function) {
      if (tc.function.name) entry.function.name += tc.function.name;
      if (tc.function.arguments) entry.function.arguments += tc.function.arguments;
    }
  }
}

async function readCompletionResponse(res, { stream, signal, onChunk }) {
  const contentType = res.headers && typeof res.headers.get === "function"
    ? String(res.headers.get("content-type") || "").toLowerCase()
    : "";

  const isSSE = stream && (contentType.includes("text/event-stream") || (res.body && typeof res.body.getReader === "function" && !contentType.includes("application/json")));

  if (!isSSE) {
    const json = await res.json();
    const choice = json && json.choices && json.choices[0];
    const msg = (choice && choice.message) || {};
    const content = typeof msg.content === "string" ? msg.content : "";
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const usage = json && json.usage ? {
      prompt: Number(json.usage.prompt_tokens || 0),
      completion: Number(json.usage.completion_tokens || 0),
      total: Number(json.usage.total_tokens || 0),
    } : null;
    if (content && typeof onChunk === "function") {
      onChunk({ content, role: msg.role || "assistant", done: false });
    }
    return {
      content,
      role: msg.role || "assistant",
      toolCalls,
      tokens: usage || { prompt: 0, completion: estimateTokens(content), total: estimateTokens(content) },
      aborted: false,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullContent = "";
  let fullRole = "assistant";
  const toolCallsMap = new Map();
  let usage = null;

  while (true) {
    if (signal && signal.aborted) {
      try { await reader.cancel(); } catch (_) {}
      return { content: fullContent, role: fullRole, toolCalls: [], tokens: usage, aborted: true };
    }
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const json = JSON.parse(payload);
        if (json.usage) {
          usage = {
            prompt: Number(json.usage.prompt_tokens || 0),
            completion: Number(json.usage.completion_tokens || 0),
            total: Number(json.usage.total_tokens || 0),
          };
        }
        const choice = json.choices && json.choices[0];
        if (!choice) continue;
        const delta = choice.delta || choice.message || {};
        if (delta.role) fullRole = delta.role;
        if (typeof delta.content === "string" && delta.content.length > 0) {
          fullContent += delta.content;
          if (typeof onChunk === "function") {
            onChunk({ content: delta.content, role: fullRole, done: false });
          }
        }
        if (Array.isArray(delta.tool_calls)) {
          mergeStreamingToolCalls(toolCallsMap, delta.tool_calls);
        }
      } catch (_) {}
    }
  }

  const toolCalls = Array.from(toolCallsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc);

  return {
    content: fullContent,
    role: fullRole,
    toolCalls,
    tokens: usage || { prompt: 0, completion: estimateTokens(fullContent), total: estimateTokens(fullContent) },
    aborted: false,
  };
}

// ---------------------------------------------------------------------------
// Motor de ejecución en cascada Auto-Free (Cero fallos silenciosos)
// ---------------------------------------------------------------------------

async function executeAutoFreeTurn(cfg, opts = {}) {
  const startedAll = Date.now();
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : FIRST_BYTE_TIMEOUT_MS;
  const signal = opts.signal;
  const stream = Boolean(opts.stream);
  const onChunk = typeof opts.onChunk === "function" ? opts.onChunk : null;
  const skipProviders = new Set((opts.excludeProviders || []).map((p) => String(p).toLowerCase()));

  const configured = getConfiguredCloudProviders(cfg);
  const allSecrets = configured.map((p) => p.apiKey);

  if (configured.length === 0) {
    return {
      ok: false,
      errorCode: "NO_FREE_KEYS_CONFIGURED",
      error: "NO_FREE_KEYS_CONFIGURED: No hay claves API gratuitas configuradas. Ingresa al menos una clave gratuita (recomendado: OpenRouter, Google AI Studio o Cerebras) en Configuración → Proveedores de IA.",
      providerUsed: null,
      modelUsed: null,
      latencyMs: 0,
      tokens: null,
      failoverTrace: [],
    };
  }

  const failoverTrace = [];
  const activeProviders = configured.filter((p) => {
    if (skipProviders.has(p.provider)) return false;
    if (isAuthBlocked(p.provider)) {
      failoverTrace.push({
        provider: p.provider,
        model: p.activeModel || CLOUD_FREE_PROVIDERS[p.provider].defaultModels[0],
        status: 401,
        reason: "AUTH_ERROR_CACHED",
        latencyMs: 0,
      });
      return false;
    }
    if (!isCooledDown(p.provider)) {
      failoverTrace.push({
        provider: p.provider,
        model: p.activeModel || CLOUD_FREE_PROVIDERS[p.provider].defaultModels[0],
        status: 429,
        reason: "COOLDOWN_ACTIVE",
        retryAfterMs: getCooldownRemainingMs(p.provider),
        latencyMs: 0,
      });
      return false;
    }
    return true;
  });

  if (activeProviders.length === 0) {
    return {
      ok: false,
      errorCode: "ALL_PROVIDERS_UNAVAILABLE",
      error: "Todos los proveedores gratuitos configurados están en enfriamiento (429) o con error de autenticación (401/403). Verifica tus claves o espera a que expire el enfriamiento.",
      providerUsed: null,
      modelUsed: null,
      latencyMs: Date.now() - startedAll,
      tokens: null,
      failoverTrace,
    };
  }

  for (const profile of activeProviders) {
    if (signal && signal.aborted) {
      return {
        ok: false,
        aborted: true,
        errorCode: "ABORTED",
        error: "Solicitud cancelada por el usuario.",
        providerUsed: null,
        modelUsed: null,
        latencyMs: Date.now() - startedAll,
        tokens: null,
        failoverTrace,
      };
    }

    const discovered = opts.discover
      ? await discoverModelsForProvider(profile.provider, profile.baseUrl, profile.apiKey, fetchImpl)
      : [];
    const modelCandidates = buildModelsListForProvider(profile, discovered);

    let skipRestOfProvider = false;

    for (const modelId of modelCandidates) {
      if (skipRestOfProvider) break;
      if (signal && signal.aborted) {
        return {
          ok: false,
          aborted: true,
          errorCode: "ABORTED",
          error: "Solicitud cancelada por el usuario.",
          providerUsed: null,
          modelUsed: null,
          latencyMs: Date.now() - startedAll,
          tokens: null,
          failoverTrace,
        };
      }

      const modelKey = `${profile.provider}::${modelId}`;
      if (!isCooledDown(modelKey)) continue;

      let url;
      try {
        url = joinApiUrl(profile.baseUrl, "chat/completions");
      } catch (e) {
        failoverTrace.push({
          provider: profile.provider,
          model: modelId,
          status: 0,
          reason: "INVALID_URL",
          detail: redactSecrets(e.message, allSecrets),
          latencyMs: 0,
        });
        skipRestOfProvider = true;
        break;
      }

      if (!isAllowedHost(url)) {
        failoverTrace.push({
          provider: profile.provider,
          model: modelId,
          status: 0,
          reason: "BLOCKED_HOST",
          latencyMs: 0,
        });
        skipRestOfProvider = true;
        break;
      }

      const attemptToolModes = Array.isArray(opts.tools) && opts.tools.length > 0 && opts.allowToolFallback
        ? [true, false]
        : [Boolean(Array.isArray(opts.tools) && opts.tools.length > 0)];

      for (const includeTools of attemptToolModes) {
        const rawPayload = {
          model: modelId,
          messages: opts.messages,
          stream,
          temperature: opts.temperature !== undefined ? opts.temperature : 0.7,
          max_tokens: opts.max_tokens !== undefined ? opts.max_tokens : 4096,
          top_p: opts.top_p,
          stop: opts.stop,
          response_format: opts.response_format,
          reasoning_effort: opts.reasoning_effort,
          presence_penalty: opts.presence_penalty,
          frequency_penalty: opts.frequency_penalty,
          logprobs: opts.logprobs,
          top_logprobs: opts.top_logprobs,
          logit_bias: opts.logit_bias,
          tool_stream: opts.tool_stream,
          n: opts.n,
        };
        if (includeTools && Array.isArray(opts.tools) && opts.tools.length > 0) {
          rawPayload.tools = opts.tools;
          rawPayload.tool_choice = opts.tool_choice || "auto";
        }

        const sanitizedBody = sanitizePayloadForProvider(profile.provider, rawPayload);
        const headers = buildProviderHeaders(profile.provider, profile.apiKey, { stream });
        const attemptStart = Date.now();

        let res;
        try {
          res = await timeoutFetch(
            url,
            {
              method: "POST",
              headers,
              body: JSON.stringify(sanitizedBody),
              signal,
            },
            timeoutMs,
            fetchImpl
          );
        } catch (e) {
          const latencyMs = Date.now() - attemptStart;
          if (signal && signal.aborted) {
            return {
              ok: false,
              aborted: true,
              errorCode: "ABORTED",
              error: "Solicitud cancelada por el usuario.",
              providerUsed: null,
              modelUsed: null,
              latencyMs: Date.now() - startedAll,
              tokens: null,
              failoverTrace,
            };
          }
          failoverTrace.push({
            provider: profile.provider,
            model: modelId,
            status: 0,
            reason: e && e.isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
            detail: redactSecrets(e && e.message ? e.message : String(e), allSecrets).slice(0, 200),
            latencyMs,
          });
          skipRestOfProvider = true;
          break;
        }

        const latencyMs = Date.now() - attemptStart;

        if (!res.ok) {
          let errBody = "";
          try { errBody = await res.text(); } catch (_) { errBody = ""; }
          const safeDetail = redactSecrets(errBody, allSecrets).slice(0, 260);
          const status = res.status;

          if (status === 429) {
            const retryAfterMs = parseRetryAfter(res.headers);
            const appliedMs = markCoolDown(profile.provider, retryAfterMs, "RATE_LIMIT");
            failoverTrace.push({
              provider: profile.provider,
              model: modelId,
              status: 429,
              reason: "RATE_LIMIT",
              retryAfterMs: appliedMs,
              detail: safeDetail,
              latencyMs,
            });
            skipRestOfProvider = true;
            break;
          }

          if (status === 401 || status === 403) {
            markAuthError(profile.provider, status, safeDetail || `HTTP ${status}`);
            failoverTrace.push({
              provider: profile.provider,
              model: modelId,
              status,
              reason: "AUTH_ERROR",
              detail: safeDetail,
              latencyMs,
            });
            skipRestOfProvider = true;
            break;
          }

          if (status === 400 || status === 404) {
            // Si 400 fue específicamente por herramientas nativas y tenemos fallback <tool_call>, reintentar sin `tools`
            if (status === 400 && includeTools && attemptToolModes.length === 2 && /tool|function/i.test(safeDetail)) {
              failoverTrace.push({
                provider: profile.provider,
                model: modelId,
                status: 400,
                reason: "TOOLS_UNSUPPORTED_FALLBACK",
                detail: safeDetail,
                latencyMs,
              });
              continue;
            }
            markCoolDown(modelKey, MODEL_ERROR_COOLDOWN_MS, `HTTP_${status}`);
            failoverTrace.push({
              provider: profile.provider,
              model: modelId,
              status,
              reason: status === 404 ? "MODEL_NOT_FOUND" : "BAD_REQUEST",
              detail: safeDetail,
              latencyMs,
            });
            break; // Degrada al siguiente modelo del proveedor o siguiente proveedor
          }

          // HTTP 5xx u otros errores transitorios -> saltar al siguiente proveedor
          failoverTrace.push({
            provider: profile.provider,
            model: modelId,
            status,
            reason: status >= 500 ? "SERVER_ERROR" : "HTTP_ERROR",
            detail: safeDetail,
            latencyMs,
          });
          skipRestOfProvider = true;
          break;
        }

        // HTTP 200 OK
        try {
          const parsed = await readCompletionResponse(res, { stream, signal, onChunk });
          if (parsed.aborted) {
            return {
              ok: false,
              aborted: true,
              errorCode: "ABORTED",
              error: "Solicitud cancelada por el usuario.",
              providerUsed: profile.provider,
              modelUsed: modelId,
              latencyMs: Date.now() - attemptStart,
              tokens: parsed.tokens,
              failoverTrace,
            };
          }
          clearCoolDown(profile.provider);
          clearCoolDown(modelKey);
          activeProviderInfo = { provider: profile.provider, model: modelId, at: Date.now() };
          return {
            ok: true,
            status: res.status,
            content: parsed.content,
            role: parsed.role || "assistant",
            toolCalls: parsed.toolCalls || [],
            usedNativeTools: includeTools,
            providerUsed: profile.provider,
            modelUsed: modelId,
            latencyMs: Date.now() - attemptStart,
            tokens: parsed.tokens,
            failoverTrace,
          };
        } catch (e) {
          failoverTrace.push({
            provider: profile.provider,
            model: modelId,
            status: res.status || 0,
            reason: "STREAM_READ_ERROR",
            detail: redactSecrets(e && e.message ? e.message : String(e), allSecrets).slice(0, 200),
            latencyMs: Date.now() - attemptStart,
          });
          skipRestOfProvider = true;
          break;
        }
      }
    }
  }

  const lastHop = failoverTrace[failoverTrace.length - 1];
  return {
    ok: false,
    errorCode: "ALL_PROVIDERS_FAILED",
    error: lastHop
      ? `Todos los proveedores gratuitos fallaron (último: ${lastHop.provider} HTTP ${lastHop.status} ${lastHop.reason})`
      : "Todos los proveedores gratuitos fallaron.",
    providerUsed: null,
    modelUsed: null,
    latencyMs: Date.now() - startedAll,
    tokens: null,
    failoverTrace,
  };
}

// ---------------------------------------------------------------------------
// Diagnóstico en vivo (Salud, Ping individual, Prueba de cascada Auto-Free)
// ---------------------------------------------------------------------------

function getProvidersHealth(cfg) {
  const models = Array.isArray(cfg && cfg.models) ? cfg.models : [];
  const results = [];

  for (const provId of PROVIDER_PRIORITY) {
    const meta = CLOUD_FREE_PROVIDERS[provId];
    const saved = models.find((m) => m && String(m.provider || "").toLowerCase() === provId);
    const hasKey = Boolean(saved && String(saved.apiKey || "").trim());
    const keyLast4 = hasKey ? String(saved.apiKey).trim().slice(-4) : "";
    const activeModel = stripModelPrefix((saved && saved.activeModel) || "") || meta.defaultModels[0];

    let state = "NO_KEY";
    let label = "Sin clave";
    let cooldownRemainingSec = 0;
    let authError = null;

    if (hasKey) {
      if (isAuthBlocked(provId)) {
        state = "AUTH_ERROR";
        label = "Error Auth";
        authError = authErrors.get(provId);
      } else {
        const remMs = getCooldownRemainingMs(provId);
        if (remMs > 0) {
          cooldownRemainingSec = Math.ceil(remMs / 1000);
          state = "COOLDOWN";
          label = `Enfriamiento 429 (${cooldownRemainingSec}s)`;
        } else if (activeProviderInfo.provider === provId && Date.now() - activeProviderInfo.at < 15 * 60 * 1000) {
          state = "ACTIVE";
          label = "Activo";
        } else {
          state = "READY";
          label = "Listo";
        }
      }
    }

    results.push({
      id: provId,
      name: meta.name,
      baseUrl: (saved && isAllowedHost(saved.baseUrl) ? saved.baseUrl : meta.baseUrl),
      hint: meta.hint,
      defaultModel: meta.defaultModels[0],
      activeModel,
      configured: hasKey,
      keyLast4,
      state,
      label,
      cooldownRemainingSec,
      authError: authError ? { status: authError.status, message: authError.message } : null,
    });
  }

  return results;
}

async function pingProvider(cfg, providerId, opts = {}) {
  const key = String(providerId || "").toLowerCase().trim();
  const meta = getProviderMeta(key);
  if (!meta) {
    return { ok: false, provider: key, status: 0, latencyMs: 0, error: "Proveedor cloud free desconocido" };
  }

  const saved = (Array.isArray(cfg && cfg.models) ? cfg.models : []).find(
    (m) => m && String(m.provider || "").toLowerCase() === key
  );
  const apiKey = String(opts.apiKey || (saved && saved.apiKey) || "").trim();
  if (!apiKey) {
    return { ok: false, provider: key, status: 0, latencyMs: 0, errorCode: "NO_KEY", error: "No hay clave API configurada para este proveedor" };
  }

  const baseUrl = (saved && isAllowedHost(saved.baseUrl)) ? saved.baseUrl : meta.baseUrl;
  const modelId = stripModelPrefix(opts.modelId || (saved && saved.activeModel) || "") || meta.defaultModels[0];
  const url = joinApiUrl(baseUrl, "chat/completions");
  if (!isAllowedHost(url)) {
    return { ok: false, provider: key, model: modelId, status: 0, latencyMs: 0, error: "Host no permitido (anti-SSRF)" };
  }

  const payload = sanitizePayloadForProvider(key, {
    model: modelId,
    messages: [{ role: "user", content: "Reply with OK." }],
    stream: false,
    max_tokens: 8,
    temperature: 0,
  });
  const headers = buildProviderHeaders(key, apiKey, { stream: false });
  const started = Date.now();
  const fetchImpl = opts.fetchImpl || globalThis.fetch;

  try {
    const res = await timeoutFetch(
      url,
      { method: "POST", headers, body: JSON.stringify(payload) },
      15_000,
      fetchImpl
    );
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      let txt = "";
      try { txt = await res.text(); } catch (_) {}
      const safeErr = redactSecrets(txt, [apiKey]).slice(0, 200);
      if (res.status === 401 || res.status === 403) {
        markAuthError(key, res.status, safeErr || `HTTP ${res.status}`);
      } else if (res.status === 429) {
        markCoolDown(key, parseRetryAfter(res.headers), "RATE_LIMIT");
      }
      return {
        ok: false,
        provider: key,
        model: modelId,
        status: res.status,
        latencyMs,
        error: `HTTP ${res.status}${safeErr ? ": " + safeErr : ""}`,
      };
    }
    clearAuthError(key);
    clearCoolDown(key);
    activeProviderInfo = { provider: key, model: modelId, at: Date.now() };
    return {
      ok: true,
      provider: key,
      model: modelId,
      status: res.status,
      latencyMs,
    };
  } catch (e) {
    return {
      ok: false,
      provider: key,
      model: modelId,
      status: 0,
      latencyMs: Date.now() - started,
      error: redactSecrets(e && e.message ? e.message : String(e), [apiKey]),
    };
  }
}

async function testAutoFreeCascade(cfg, opts = {}) {
  const res = await executeAutoFreeTurn(cfg, {
    messages: [{ role: "user", content: "Reply with OK." }],
    stream: false,
    max_tokens: 8,
    temperature: 0,
    timeoutMs: 15_000,
    fetchImpl: opts.fetchImpl || globalThis.fetch,
  });
  return {
    ok: res.ok,
    providerUsed: res.providerUsed,
    modelUsed: res.modelUsed,
    status: res.ok ? (res.status || 200) : (res.failoverTrace.length ? res.failoverTrace[res.failoverTrace.length - 1].status : 0),
    latencyMs: res.latencyMs,
    failoverTrace: res.failoverTrace,
    errorCode: res.errorCode || null,
    error: res.error || null,
  };
}

module.exports = {
  PROVIDER_PRIORITY,
  CLOUD_FREE_PROVIDERS,
  OPENROUTER_MODELS_URL,
  GROQ_MODELS_URL,
  GEMINI_MODELS_URL,
  ALLOWED_HOSTS,
  VORTEX_GATEWAY_ALLOWED_HOSTS,
  RATE_LIMIT_BACKOFF_MS,
  DEFAULT_COOLDOWN_MS,
  FIRST_BYTE_TIMEOUT_MS,
  MAX_RETRIES_PER_TURN,
  CURATED_FREE,
  isAllowedHost,
  isAllowedCloudHost,
  isAllowedVortexHost,
  isAllowedLocalLlmUrl,
  joinApiUrl,
  stripModelPrefix,
  classifyTier,
  isFreeModel,
  fetchOpenRouterModels,
  fetchGroqModels,
  fetchGeminiModels,
  fetchGenericProviderModels,
  discoverModelsForProvider,
  getConfiguredCloudProviders,
  getUserFreeProfiles,
  buildPool,
  buildPoolAsync,
  isCooledDown,
  getCooldownRemainingMs,
  markCoolDown,
  clearCoolDown,
  isAuthBlocked,
  markAuthError,
  clearAuthError,
  resetCircuitBreaker,
  selectFreeModel,
  selectFreeModelAsync,
  executeAutoFreeTurn,
  getProvidersHealth,
  pingProvider,
  testAutoFreeCascade,
  isRetryableError,
  parseRetryAfter,
  estimateTokens,
  get coolDown() { return coolDown; },
  get authErrors() { return authErrors; },
  get cache() { return cache; },
  set cache(v) { cache = v; },
};
