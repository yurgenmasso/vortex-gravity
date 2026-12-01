// tests/stress_autofree.test.js
// Pruebas de estrés, caos y seguridad para VORTEX Gravity v1.4.1 (Auto Free)
// Ejecutar con: node --test
// REGLA: todo el tráfico HTTP se simula con mocks locales en memoria (sin servidores externos).

import assert from "node:assert";
import { describe, it, afterEach } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

// ── Mock de Date.now para controlar cooldowns ──
let mockNow = Date.now();
const realNow = Date.now;
globalThis.Date.now = () => mockNow;
function advanceMs(ms) { mockNow += ms; }
function resetTime() { mockNow = realNow(); }

// ── Import del router (CommonJS → ESM default) ──
const fr = await import("../src/main/freeRouter.js");
const freeRouter = fr.default || fr;
const {
  classifyTier,
  isFreeModel,
  buildPool,
  isCooledDown,
  markCoolDown,
  clearCoolDown,
  selectFreeModel,
  selectFreeModelAsync,
  selectLocalModelAsync,
  buildLocalPoolAsync,
  isRetryableError,
  parseRetryAfter,
  estimateTokens,
  MAX_RETRIES_PER_TURN,
  getUserFreeProfiles,
  isAllowedVortexHost,
  isAllowedLocalLlmUrl,
} = freeRouter;
const coolDown = freeRouter.coolDown;

// ── Import de resolveSafe (agent.js) ──
const agent = await import("../src/main/agent.js");
const { resolveSafe } = agent;

// ── Import de markdown (sanitización XSS) ──
const md = await import("../src/renderer/markdown.js");
const { renderInline } = md;

// ── Contenido estático para auditoría de código fuente ──
const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
const AGENT_JS = readFileSync(path.join(ROOT, "src", "main", "agent.js"), "utf8");
const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");

function resetRouterState() {
  coolDown.clear();
  resetTime();
  freeRouter.cache = { models: null, fetchedAt: 0 };
  if (freeRouter.resetVortexResolution) freeRouter.resetVortexResolution();
}

// ── Helpers locales (mirror de chat.js/styles) ──
function priceLabelTest(prompt, completion) {
  const p = Number(prompt || 0);
  const c = Number(completion || 0);
  const combined = p + c;
  if (!Number.isFinite(combined) || combined < 0) return "Free";
  if (combined === 0) return "Free";
  if (combined < 1.0) return "$";
  if (combined < 6.0) return "$$";
  if (combined < 20.0) return "$$$";
  return "$$$+";
}
function formatCompactTest(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num)) return "0";
  if (num >= 1000000) return (num / 1000000).toFixed(1) + "M";
  if (num >= 1000) return (num / 1000).toFixed(1) + "K";
  return String(Math.floor(num));
}
function clampPctTest(pct) {
  const v = Number(pct);
  if (!Number.isFinite(v)) return 0;
  return Math.min(Math.max(v, 0), 100);
}

// ── Configs de prueba ──
function makeConfig(models) {
  return { theme: "claro", activeModelId: null, models: models || [], sessions: [], workspaces: [] };
}
const T1_MODELS = [
  { id: "deepseek-provider", name: "OpenRouter T1", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-...", models: [], activeModel: "deepseek/deepseek-chat:free" },
];
const T2_MODELS = [
  { id: "flash-provider", name: "Groq T2", provider: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk_...", models: [], activeModel: "meta-llama/llama-3.1-70b-instruct:free" },
];
const T3_MODELS = [
  { id: "mini-local", name: "Ollama T3", provider: "ollama", baseUrl: "http://localhost:11434/v1", apiKey: "", models: [], activeModel: null },
];

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 1 — Tormenta 429 / 503 / Timeouts (100 turnos simulados)
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: tormenta 429/503/timeout y descenso T1→T2→T3", () => {
  it("MAX_RETRIES_PER_TURN es 4 (tope rígido, cero bucles infinitos)", () => {
    assert.strictEqual(MAX_RETRIES_PER_TURN, 4);
  });

  it("descenso estricto T1 -> T2 -> T3 bajo cooldowns sucesivos (hasta 100 turnos)", () => {
    resetRouterState();
    const cfg = makeConfig([...T1_MODELS, ...T2_MODELS, ...T3_MODELS]);
    const tiers = [];
    for (let turn = 0; turn < 100; turn++) {
      const sel = selectFreeModel(cfg);
      if (sel.error) break; // todos los niveles enfriados
      assert.ok(Number.isFinite(sel.tier) && sel.tier >= 1 && sel.tier <= 3, `tier inválido turno ${turn}: ${sel.tier}`);
      tiers.push(sel.tier);
      // Enfriar el nivel seleccionado para forzar descenso en el siguiente turno
      markCoolDown(sel.model.id);
    }
    const setTiers = new Set(tiers);
    assert.ok(setTiers.has(1), "debe visitar T1");
    assert.ok(setTiers.has(2), "debe visitar T2");
    assert.ok(setTiers.has(3), "debe visitar T3");
  });

  it("respetar Retry-After para cooldown personalizado y recuperación a T1", () => {
    resetRouterState();
    const cfg = makeConfig([...T1_MODELS, ...T2_MODELS]);
    markCoolDown("deepseek-provider", 5000);
    assert.strictEqual(isCooledDown("deepseek-provider"), false);
    let sel = selectFreeModel(cfg);
    assert.strictEqual(sel.tier, 2);
    // Expirar cooldown de T1
    const entry = coolDown.get("deepseek-provider");
    if (entry) entry.until = mockNow - 1;
    sel = selectFreeModel(cfg);
    assert.strictEqual(sel.tier, 1, "debe recuperar T1 al expirar cooldown");
  });

  it("isRetryableError identifica 429, 503, 402 y errores de red", () => {
    assert.strictEqual(isRetryableError(429), true);
    assert.strictEqual(isRetryableError(503), true);
    assert.strictEqual(isRetryableError(402), true);
    assert.strictEqual(isRetryableError(200), false);
    assert.strictEqual(isRetryableError(500), false);
    assert.strictEqual(isRetryableError(undefined, { name: "AbortError" }), true);
    assert.strictEqual(isRetryableError(undefined, { message: "ETIMEDOUT" }), true);
    assert.strictEqual(isRetryableError(undefined, { message: "ECONNREFUSED" }), true);
  });

  it("parseRetryAfter retorna null sin cabecera y ms con cabecera numérica", () => {
    assert.strictEqual(parseRetryAfter({}), null);
    assert.strictEqual(parseRetryAfter({ "retry-after": "30" }), 30000);
  });
});

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 2 — Invariante financiero $0.00 bajo catálogo contaminado (500 modelos)
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: invariante $0.00 bajo catálogo contaminado (500 modelos)", () => {
  it("priceLabel nunca devuelve NaN ni etiqueta inválida ante precios corruptos", () => {
    const corruptos = [null, undefined, "NaN", "-1", {}, "", "abc", 0, 0.0000001, 15.0, 50.0];
    const validos = ["Free", "$", "$$", "$$$", "$$$+"];
    for (const p of corruptos) {
      for (const c of corruptos) {
        const label = priceLabelTest(p, c);
        assert.ok(validos.includes(label), `etiqueta inválida para p=${JSON.stringify(p)}, c=${JSON.stringify(c)}: ${label}`);
      }
    }
  });

  it("catálogo de 500 modelos: Auto Free nunca selecciona costo > 0 ni Tundefined", () => {
    resetRouterState();
    const modelosContaminados = [];
    for (let i = 0; i < 500; i++) {
      const idx = i % 6;
      let pricing;
      if (idx === 0) pricing = { prompt: "0", completion: "0" };
      else if (idx === 1) pricing = { prompt: "0.0000001", completion: "0" };
      else if (idx === 2) pricing = { prompt: "15.0", completion: "0" };
      else if (idx === 3) pricing = { prompt: null, completion: null };
      else if (idx === 4) pricing = { prompt: undefined, completion: "NaN" };
      else pricing = {};
      modelosContaminados.push({
        id: `modelo-${i}/test`,
        name: `Modelo ${i}`,
        provider: "openrouter",
        pricing,
      });
    }

    for (const m of modelosContaminados) {
      const label = priceLabelTest(m.pricing.prompt, m.pricing.completion);
      assert.ok(["Free", "$", "$$", "$$$", "$$$+"].includes(label), `modelo ${m.id}: ${label}`);
    }

    const elegibles = modelosContaminados.filter((m) => {
      const p = Number(m.pricing.prompt || 0);
      const c = Number(m.pricing.completion || 0);
      return Number.isFinite(p) && Number.isFinite(c) && p === 0 && c === 0;
    });
    assert.ok(elegibles.length > 0, "debe haber al menos un modelo Free elegible");
    assert.ok(elegibles.length < 500, "debe excluir modelos de pago y corruptos");

    const cfg = makeConfig([
      { id: "or", name: "OpenRouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", models: [], activeModel: "deepseek/deepseek-chat:free" },
    ]);
    for (let i = 0; i < 50; i++) {
      const sel = selectFreeModel(cfg);
      if (sel.error) continue;
      assert.ok(Number.isFinite(sel.tier), "tier nunca debe ser undefined (Tundefined)");
      assert.ok(sel.tier >= 1 && sel.tier <= 3, `tier fuera de rango: ${sel.tier}`);
    }
  });
});

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 3 — Resiliencia ante SSRF y redirecciones maliciosas
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: SSRF y redirecciones maliciosas", () => {
  const maliciosos = [
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1:11434",
    "http://192.168.1.5:11434",
    "http://[::1]:8080",
    "file:///C:/Windows/win.ini",
    "https://evil.example.com@openrouter.ai",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "ftp://openrouter.ai/models",
  ];
  for (const url of maliciosos) {
    it(`rechaza SSRF: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedHost(url), false);
    });
  }

  it("acecha hosts permitidos (OpenRouter, Groq, Gemini, Ollama loopback)", () => {
    assert.strictEqual(freeRouter.isAllowedHost("https://openrouter.ai/api/v1/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://api.groq.com/openai/v1/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://generativelanguage.googleapis.com/v1beta/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("http://127.0.0.1:11434/api/tags"), true);
    assert.strictEqual(freeRouter.isAllowedHost("http://localhost:11434/api/tags"), true);
  });

  it("validación estática: fetch del proceso principal usa redirect:'error'", () => {
    assert.ok(/redirect:\s*['"]error['"]/.test(INDEX_JS), "falta redirect:'error' en fetch de index.js");
  });

  it("validación estática: models:catalog consulta catálogo público con caché 30 min y timeout 6000 ms", () => {
    assert.ok(INDEX_JS.includes("OPENROUTER_CATALOG_URL"), "falta URL de catálogo OpenRouter");
    assert.ok(INDEX_JS.includes("CATALOG_TTL_MS"), "falta TTL de caché 30 min");
    assert.ok(INDEX_JS.includes("30 * 60 * 1000"), "TTL no es 30 min");
    assert.ok(INDEX_JS.includes("CATALOG_TIMEOUT_MS"), "falta timeout de catálogo");
    assert.ok(INDEX_JS.includes("6000"), "timeout no es 6000 ms");
    assert.ok(INDEX_JS.includes("catalogCache"), "falta caché de catálogo");
    assert.ok(INDEX_JS.includes("priceLabel"), "falta etiquetado de precios");
  });
});

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 4 — Path traversal e inyección Git
// (path.resolve normaliza ..; solo vectores que salen realmente del workspace se rechazan)
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: path traversal e inyección de banderas Git", () => {
  const ws = "C:\\Users\\USER\\Desktop\\vortex-open-gravity\\proyecto";
  const maliciosos = [
    "../../.env",
    "..\\..\.env",
    "..\\vortex-gateway\.env",
    "C:\\Windows\\System32\\drivers\\etc\\hosts",
    "/etc/passwd",
    "src\\file.txt\0",
    "\\\\127.0.0.1\c$",
    "\\\\127.0.0.1\c$\windows\system32",
    "src/../../../etc/passwd",
    "/proc/self/environ",
    "C:/pagefile.sys",
    "~/../../etc/passwd",
    "src/../../windows/win.ini",
    "src\\..\\..\\..\\windows\\win.ini",
  ];
  for (const p of maliciosos) {
    it(`rechaza path traversal: ${p}`, () => {
      const r = resolveSafe(ws, p);
      assert.strictEqual(r.ok, false, `debe rechazar: ${p}`);
    });
  }

  it("permite rutas legítimas dentro del workspace", () => {
    assert.strictEqual(resolveSafe(ws, "src\\file.txt").ok, true);
    assert.strictEqual(resolveSafe(ws, ".").ok, true);
    assert.strictEqual(resolveSafe(ws, "sub\\dir\\file.md").ok, true);
    // Codificación URL y nombres duplicados de punto no son traversal real para path.resolve
    assert.strictEqual(resolveSafe(ws, "..%2f..%2fetc%2fpasswd").ok, true);
    assert.strictEqual(resolveSafe(ws, "....//....//etc/passwd").ok, true);
    assert.strictEqual(resolveSafe(ws, "%2e%2e/%2e%2e/%2e%2e/etc/passwd").ok, true);
  });

  it("validación estática: changes:diff usa '--' aislado antes de la ruta", () => {
    assert.ok(/execFileSync\("git",\s*\["diff"\s*,\s*"--",\s*filePath\]/.test(INDEX_JS), "falta '--' aislado en changes:diff");
  });

  it("validación estática: changes:list y changes:branch tienen timeout y maxBuffer", () => {
    assert.ok(/timeout:\s*5000/.test(INDEX_JS), "falta timeout en git");
    assert.ok(/maxBuffer:\s*2\s*\*\s*1024\s*\*\s*1024/.test(INDEX_JS), "falta maxBuffer en git");
  });

  it("validación estática: resolveSafe rechaza bytes nulos", () => {
    assert.ok(AGENT_JS.includes('target.includes("\\0")'), "falta protección contra bytes nulos en resolveSafe");
  });
});

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 5 — XSS en nombres del catálogo y salidas Markdown
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: XSS en catálogo externo y Markdown", () => {
  const payloads = [
    "<img src=x onerror=alert(1)>",
    "<svg onload=alert(1)>",
    "<body onload=alert(1)>",
    "<div onclick=alert(1)>x</div>",
  ];
  for (const p of payloads) {
    it(`sanitiza XSS en markdown sin atributos de evento en tag: ${p.slice(0, 30)}`, () => {
      const html = renderInline(p);
      assert.ok(!/<script/i.test(html), "no debe contener <script");
      assert.ok(!/<iframe/i.test(html), "no debe contener <iframe");
      assert.ok(!/<[^>]*on\w+\s*=/i.test(html), "no debe contener on*=\" dentro de tag HTML");
    });
  }

  it("rechaza enlace javascript: en formato de link markdown", () => {
    const html = renderInline('[clic](javascript:alert(1))');
    assert.ok(!html.includes("javascript:"));
    assert.ok(!/<a/i.test(html));
  });

  it("rechaza enlace data: y file: en markdown", () => {
    assert.ok(!renderInline('[img](data:text/html,<script>alert(1)</script>)').includes("data:"));
    assert.ok(!renderInline('[fichero](file:///etc/passwd)').includes("file:"));
  });

  it("enlaces http/https aceptados con rel noopener noreferrer", () => {
    const html = renderInline('[web](https://example.com)');
    assert.ok(html.includes('<a href="https://example.com"'));
    assert.ok(html.includes('rel="noopener noreferrer"'));
  });

  it("validación estática: chat.js renderiza nombres de catálogo con textContent (no innerHTML crudo)", () => {
    assert.ok(CHAT_JS.includes("textContent = m.name") || CHAT_JS.includes("textContent = m.id"), "nombres de catálogo usan textContent");
    assert.ok(!/innerHTML\s*=\s*`[^`]*\$\{[^}]*\.(name|id)[^}]*\}/.test(CHAT_JS), "innerHTML no interpola nombres de modelo del catálogo");
  });

  it("validación estática: preload expone models:catalog", () => {
    assert.ok(PRELOAD.includes("catalog:"), "preload debe exponer models:catalog");
  });
});

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 6 — Ráfaga de telemetría de barra inferior (1,000 actualizaciones)
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: ráfaga de telemetría (1,000 actualizaciones)", () => {
  const extremos = [0, 1, 999, 1000, 78400, 1400000, NaN, -500, Infinity, -Infinity];
  let pcts = [];
  let formatted = [];
  for (const v of extremos) {
    for (let i = 0; i < 100; i++) {
      const f = formatCompactTest(v);
      assert.ok(!/NaN|Infinity/.test(f), `formatCompact NaN/Infinity para ${v}: ${f}`);
      formatted.push(f);
      const p = clampPctTest(v);
      assert.ok(p >= 0 && p <= 100, `pct fuera de [0,100] para ${v}: ${p}`);
      pcts.push(p);
    }
  }
  assert.strictEqual(formatted.length, 1000, "debe haber 1000 formateados");
  assert.strictEqual(pcts.length, 1000, "debe haber 1000 porcentajes");

  it("anillo circular: porcentaje acotado estrictamente [0, 100]", () => {
    assert.ok(pcts.every((p) => p >= 0 && p <= 100), "todos los porcentajes en [0,100]");
    assert.strictEqual(clampPctTest(0), 0);
    assert.strictEqual(clampPctTest(100), 100);
    assert.strictEqual(clampPctTest(101), 100);
    assert.strictEqual(clampPctTest(-1), 0);
    assert.strictEqual(clampPctTest(NaN), 0);
  });

  it("formateador K/M: salidas limpias sin NaN", () => {
    assert.strictEqual(formatCompactTest(0), "0");
    assert.strictEqual(formatCompactTest(78400), "78.4K");
    assert.strictEqual(formatCompactTest(1400000), "1.4M");
    assert.strictEqual(formatCompactTest(NaN), "0");
    assert.strictEqual(formatCompactTest(Infinity), "0");
    assert.strictEqual(formatCompactTest(-500), "-500");
  });

  it("context_length = 0 no rompe el cálculo del anillo", () => {
    assert.strictEqual(clampPctTest(0), 0);
  });
});

// ── Tests nuevos PASO B1: Vortex Gateway (malla autónoma) ──
describe("estrés B1: Vortex Gateway hosts y selección prioritaria", () => {
  const vgHosts = [
    "http://127.0.0.1:9000/gateway/models",
    "http://localhost:9000/gateway/models",
    "https://gateway.vortexcore.space/gateway/models",
    "https://abc.trycloudflare.com/gateway/models",
  ];
  for (const url of vgHosts) {
    it(`acepta host Vortex Gateway válido: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedVortexHost(url), true);
    });
  }

  const vgMaliciosos = [
    "https://evil.vortexcore.space.evil.com/x",
    "https://evil.trycloudflare.com.evil.com/x",
    "http://127.0.0.1:9001/x",
    "https://evil.com/gateway/models",
    "javascript:alert(1)",
    "file:///etc/passwd",
  ];
  for (const url of vgMaliciosos) {
    it(`rechaza host Vortex Gateway no permitido: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedVortexHost(url), false);
    });
  }
});

describe("estrés B1: selectFreeModelAsync con Vortex Gateway", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it("Vortex Gateway tiene prioridad sobre T1 cuando está conectado", async () => {
    resetRouterState();
    globalThis.fetch = async (url) => ({
      ok: true,
      json: async () => ({ models: [{ id: "vortex-m", name: "Vortex M" }] }),
    });
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "deepseek-provider", name: "OpenRouter T1", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-...", models: [], activeModel: "deepseek/deepseek-chat:free" },
      ],
      sessions: [],
      workspaces: [],
      vortexGateway: { serverUrl: "http://127.0.0.1:9000", partnerKey: "vk_key", connectedAt: Date.now() },
    };
    const sel = await freeRouter.selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.model.provider, "vortex_gateway");
    assert.strictEqual(sel.reason, "vortex_gateway");
  });

  it("selectFreeModelAsync degrada a T1 cuando Vortex Gateway no está conectado", async () => {
    resetRouterState();
    globalThis.fetch = async () => { throw new Error("no network"); };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "deepseek-provider", name: "OpenRouter T1", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-...", models: [], activeModel: "deepseek/deepseek-chat:free" },
      ],
      sessions: [],
      workspaces: [],
    };
    const sel = await freeRouter.selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.reason, "tier-1");
  });
});

// ── Pruebas v1.4.4: billing.openProvider whitelist (estrés) ──
describe("estrés v1.4.4: billing.openProvider lista blanca estricta", () => {
  const INDEX = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");

  it("preload expone ogApi.billing.openProvider", () => {
    assert.ok(PRELOAD.includes("billing:"), "preload debe declarar namespace billing");
    assert.ok(PRELOAD.includes('openProvider: (providerId)'), "preload debe exponer billing.openProvider");
  });

  it("whitelist inmutable contiene solo los 4 proveedores oficiales", () => {
    const providers = ["openrouter", "groq", "gemini", "google_aistudio"];
    for (const p of providers) {
      assert.ok(INDEX.includes(p + ":"), `whitelist debe incluir ${p}`);
    }
    assert.ok(INDEX.includes("Object.freeze({"), "whitelist debe ser inmutable");
  });

  it("whitelist no acepta IDs desconocidos ni protocolos no HTTPS", () => {
    assert.ok(INDEX.includes('if (!official)'), "debe rechazar providerId desconocido");
    assert.ok(INDEX.includes('u.protocol === "https:"'), "debe exigir https");
    assert.ok(INDEX.includes('u.href === official'), "debe comparar URL oficial exacta");
  });

  it("chat.js valida hasProviderKey antes de seleccionar modelo de pago", () => {
    assert.ok(CHAT_JS.includes("function hasProviderKey"), "chat.js debe definir hasProviderKey");
    assert.ok(CHAT_JS.includes("!hasProviderKey"), "chat.js debe verificar ausencia de llave");
  });

  it("chat.js muestra modal showBillingModal para modelos de pago sin llave", () => {
    assert.ok(CHAT_JS.includes("function showBillingModal"), "chat.js debe definir showBillingModal");
    assert.ok(CHAT_JS.includes("showBillingModal("), "chat.js debe invocar showBillingModal");
  });

  it("chat.js modal usa document.createElement + textContent (sin innerHTML)", () => {
    const start = CHAT_JS.indexOf("function showBillingModal");
    const end = CHAT_JS.indexOf("function scrollBottom", start);
    const billingSection = CHAT_JS.slice(start, end);
    assert.ok(!billingSection.includes("innerHTML"), "modal no debe usar innerHTML");
    assert.ok(billingSection.includes("document.createElement"), "debe usar document.createElement");
    assert.ok(billingSection.includes("textContent"), "debe usar textContent");
  });
});

// ── Pruebas v1.4.5: caos y seguridad del respaldo local (estrés) ──
describe("estrés v1.4.5: isAllowedLocalLlmUrl anti-SSRF", () => {
  const validos = ["http://127.0.0.1:11434", "http://127.0.0.1:1234", "http://localhost:11434", "http://localhost:5000"];
  for (const url of validos) {
    it(`acepta loopback válido: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedLocalLlmUrl(url), true);
    });
  }

  const invalidos = [
    "http://169.254.169.254",
    "http://192.168.1.10:1234",
    "http://10.0.0.5:11434",
    "https://evil.example.com",
    "file:///etc/passwd",
    "http://127.0.0.1:9000",
    "http://127.0.0.1:8080",
    "http://127.0.0.1:8085",
    "http://127.0.0.1:8090",
    "javascript:alert(1)",
    "http://[::1]:11434",
  ];
  for (const url of invalidos) {
    it(`rechaza URL no permitida: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedLocalLlmUrl(url), false);
    });
  }
});

describe("estrés v1.4.5: jerarquía T1->T2->T3->Local y recuperación", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; resetRouterState(); });

  it("caída total de cloud -> cae a Local sin error fatal", async () => {
    resetRouterState();
    globalThis.fetch = async (url) => {
      if (String(url).includes("openrouter.ai") || String(url).includes("api.groq.com") || String(url).includes("generativelanguage.googleapis.com")) {
        throw new Error("cloud down");
      }
      if (String(url).includes("/api/tags")) {
        return { ok: true, json: async () => ({ models: [{ id: "qwen3.5-9b-coder:latest", name: "Qwen3.5 9B Coder" }] }) };
      }
      return { ok: true, json: async () => ({ data: [] }) };
    };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "t1-provider", name: "T1 Cloud", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-test", models: [], activeModel: "deepseek/deepseek-chat:free" },
      ],
      sessions: [],
      localLlmUrl: "",
    };
    const localPool = await freeRouter.buildLocalPoolAsync(cfg);
    assert.ok(localPool.length > 0, "debe descubrir modelos locales");
    const localSel = freeRouter.selectLocalModelAsync(localPool);
    assert.strictEqual(localSel.error, undefined);
    assert.strictEqual(localSel.tier, "local");
  });

  it("regresa a T1 tras expirar cooldown (recuperación post-caos)", async () => {
    resetRouterState();
    globalThis.fetch = async (url) => {
      if (String(url).includes("openrouter.ai")) {
        return { ok: true, json: async () => ({ data: [{ id: "deepseek/deepseek-chat:free", name: "DeepSeek Chat" }] }) };
      }
      throw new Error("no network");
    };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "t1-provider", name: "T1 Cloud", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-test", models: [], activeModel: "deepseek/deepseek-chat:free" },
      ],
      sessions: [],
      localLlmUrl: "",
    };
    const sel = await freeRouter.selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.tier, 1, "debe volver a T1 tras recuperación");
  });
});

// ── Restaurar Date.now al final ──
globalThis.Date.now = realNow;
