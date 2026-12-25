// tests/stress_autofree.test.js
// Pruebas de estrés, caos, failover en cascada y seguridad para VORTEX Gravity (Cloud Auto-Free)
// Ejecutar con: npm test
// REGLA: todo el tráfico HTTP se simula con mocks locales en memoria (sin servidores externos).

import assert from "node:assert";
import { describe, it, afterEach, after } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

let mockNow = Date.now();
const realNow = Date.now;
globalThis.Date.now = () => mockNow;
function advanceMs(ms) { mockNow += ms; }
function resetTime() { mockNow = realNow(); }

const fr = await import("../src/main/freeRouter.js");
const freeRouter = fr.default || fr;
const pa = await import("../src/main/providerAdapter.js");
const providerAdapter = pa.default || pa;
const ag = await import("../src/main/agent.js");
const agent = ag.default || ag;
const md = await import("../src/renderer/markdown.js");
const { renderInline } = md;

const {
  isCooledDown,
  markCoolDown,
  clearCoolDown,
  selectFreeModel,
  selectFreeModelAsync,
  executeAutoFreeTurn,
  isRetryableError,
  parseRetryAfter,
  RATE_LIMIT_BACKOFF_MS,
  PROVIDER_PRIORITY,
} = freeRouter;
const { resolveSafe } = agent;

const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
const AGENT_JS = readFileSync(path.join(ROOT, "src", "main", "agent.js"), "utf8");
const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");

function resetRouterState() {
  freeRouter.resetCircuitBreaker();
  resetTime();
}

function makeConfig(models) {
  return { theme: "claro", activeModelId: null, models: models || [], sessions: [], workspaces: [] };
}

function makeAllSixCloudConfig() {
  return makeConfig([
    { id: "cerebras", name: "Cerebras", provider: "cerebras", baseUrl: "https://api.cerebras.ai/v1", apiKey: "csk-test-1", activeModel: "qwen-3.8-27b" },
    { id: "gemini", name: "Gemini", provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", apiKey: "AIza-test-2", activeModel: "gemini-helium" },
    { id: "openrouter", name: "OpenRouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-test-3", activeModel: "openrouter/free" },
    { id: "mistral", name: "Mistral", provider: "mistral", baseUrl: "https://api.mistral.ai/v1", apiKey: "sk-mis-test-4", activeModel: "mistral-small-latest" },
    { id: "groq", name: "Groq", provider: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk_test-5", activeModel: "openai/gpt-oss-120b" },
    { id: "sambanova", name: "SambaNova", provider: "sambanova", baseUrl: "https://api.sambanova.ai/v1", apiKey: "sk-sn-test-6", activeModel: "gpt-oss-120b" },
  ]);
}

function makeMockResp(status, body, headersObj = {}) {
  const map = new Map(Object.entries(headersObj).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => map.get(String(k).toLowerCase()) || null },
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 1 — Tormenta 429 / Backoff Exponencial (60s -> 180s -> 600s) y Rotación
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: tormenta 429, backoff exponencial y rotación determinista de los 6 proveedores", () => {
  afterEach(() => resetRouterState());

  it("aplica backoff exponencial 60s -> 180s -> 600s ante 429 sucesivos sin Retry-After", () => {
    resetRouterState();
    assert.deepStrictEqual([...RATE_LIMIT_BACKOFF_MS], [60000, 180000, 600000]);

    const d1 = markCoolDown("cerebras");
    assert.strictEqual(d1, 60000);
    const d2 = markCoolDown("cerebras");
    assert.strictEqual(d2, 180000);
    const d3 = markCoolDown("cerebras");
    assert.strictEqual(d3, 600000);
    const d4 = markCoolDown("cerebras");
    assert.strictEqual(d4, 600000);
  });

  it("recorre en orden determinista cerebras -> gemini -> openrouter -> mistral -> groq -> sambanova bajo cooldowns sucesivos", () => {
    resetRouterState();
    const cfg = makeAllSixCloudConfig();
    const visited = [];
    for (let i = 0; i < 6; i++) {
      const sel = selectFreeModel(cfg);
      assert.strictEqual(sel.error, undefined);
      visited.push(sel.model.provider);
      markCoolDown(sel.model.provider);
    }
    assert.deepStrictEqual(visited, [...PROVIDER_PRIORITY]);
    const exhausted = selectFreeModel(cfg);
    assert.strictEqual(exhausted.error, "ALL_PROVIDERS_IN_COOLDOWN");
  });

  it("respeta Retry-After y recupera proveedor prioritario al expirar el enfriamiento", () => {
    resetRouterState();
    const cfg = makeAllSixCloudConfig();
    markCoolDown("cerebras", 5000);
    assert.strictEqual(isCooledDown("cerebras"), false);
    assert.strictEqual(selectFreeModel(cfg).model.provider, "gemini");

    advanceMs(5001);
    assert.strictEqual(isCooledDown("cerebras"), true);
    assert.strictEqual(selectFreeModel(cfg).model.provider, "cerebras");
  });

  it("isRetryableError cubre 429, 401, 403, 400, 404, 5xx y errores de red/timeout", () => {
    for (const code of [429, 401, 403, 400, 404, 500, 502, 503, 504]) {
      assert.strictEqual(isRetryableError(code), true, `HTTP ${code} debe ser retryable`);
    }
    assert.strictEqual(isRetryableError(200), false);
    assert.strictEqual(isRetryableError(undefined, { name: "AbortError" }), true);
    assert.strictEqual(isRetryableError(undefined, { message: "ETIMEDOUT" }), true);
    assert.strictEqual(isRetryableError(undefined, { message: "ECONNREFUSED" }), true);
  });

  it("parseRetryAfter retorna null sin cabecera y ms con cabecera numérica", () => {
    assert.strictEqual(parseRetryAfter({}), null);
    assert.strictEqual(parseRetryAfter({ "retry-after": "30" }), 30000);
  });

  it("cascada de 50 turnos consecutivos con fallos caóticos siempre converge sin crash", async () => {
    resetRouterState();
    const cfg = makeAllSixCloudConfig();
    for (let turn = 0; turn < 50; turn++) {
      resetRouterState();
      const winnerIdx = turn % PROVIDER_PRIORITY.length;
      const winnerProv = PROVIDER_PRIORITY[winnerIdx];
      const res = await executeAutoFreeTurn(cfg, {
        messages: [{ role: "user", content: `turno ${turn}` }],
        stream: false,
        fetchImpl: async (url, init) => {
          const body = JSON.parse(init.body);
          assert.ok(!body.model.includes("::"), "nunca debe enviar prefijo :: en body.model");
          if (String(url).includes(providerAdapter.CLOUD_FREE_PROVIDERS[winnerProv].host)) {
            return makeMockResp(200, { choices: [{ message: { role: "assistant", content: "ok" } }] });
          }
          const code = [429, 401, 400, 500, 503][turn % 5];
          return makeMockResp(code, { error: `simulated ${code}` });
        },
      });
      assert.strictEqual(res.ok, true, `turno ${turn} debe resolverse vía ${winnerProv}`);
      assert.strictEqual(res.providerUsed, winnerProv);
    }
  });
});

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 2 — Resiliencia ante SSRF y lista blanca estricta (6 hosts HTTPS)
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: SSRF y redirecciones maliciosas", () => {
  const maliciosos = [
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1:11434",
    "http://192.168.1.5:11434",
    "http://127.0.0.1:11434/api/tags",
    "http://127.0.0.1:9000/gateway/ai/v1/models",
    "http://[::1]:8080",
    "file:///C:/Windows/win.ini",
    "https://evil.example.com@openrouter.ai",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "ftp://openrouter.ai/models",
  ];
  for (const url of maliciosos) {
    it(`rechaza SSRF/local en ALLOWED_HOSTS cloud: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedHost(url), false);
    });
  }

  it("acepta exclusivamente los 6 hosts HTTPS Cloud Free", () => {
    assert.strictEqual(freeRouter.isAllowedHost("https://openrouter.ai/api/v1/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://generativelanguage.googleapis.com/v1beta/openai/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://api.cerebras.ai/v1/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://api.groq.com/openai/v1/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://api.mistral.ai/v1/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://api.sambanova.ai/v1/models"), true);
  });

  it("validación estática: fetch del proceso principal usa redirect:'error'", () => {
    assert.ok(/redirect:\s*['"]error['"]/.test(INDEX_JS), "falta redirect:'error' en fetch de index.js");
  });

  it("validación estática: models:catalog mantiene caché 30 min y timeout 6000 ms", () => {
    assert.ok(INDEX_JS.includes("OPENROUTER_CATALOG_URL"), "falta URL de catálogo OpenRouter");
    assert.ok(INDEX_JS.includes("CATALOG_TTL_MS"), "falta TTL de caché 30 min");
    assert.ok(INDEX_JS.includes("30 * 60 * 1000"), "TTL no es 30 min");
    assert.ok(INDEX_JS.includes("CATALOG_TIMEOUT_MS"), "falta timeout de catálogo");
    assert.ok(INDEX_JS.includes("6000"), "timeout no es 6000 ms");
  });
});

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 3 — Path traversal, archivos sensibles e inyección Git
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: path traversal, archivos sensibles e inyección de banderas Git", () => {
  const ws = "C:\\Users\\USER\\Desktop\\vortex-open-gravity\\proyecto";
  const maliciosos = [
    "../../.env",
    "..\\..\\.env",
    "..\\vortex-gateway\\.env",
    "C:\\Windows\\System32\\drivers\\etc\\hosts",
    "/etc/passwd",
    "src\\file.txt\0",
    "\\\\127.0.0.1\\c$",
    "\\\\127.0.0.1\\c$\\windows\\system32",
    "src/../../../etc/passwd",
    "/proc/self/environ",
    "C:/pagefile.sys",
    "~/../../etc/passwd",
    "src/../../windows/win.ini",
    "src\\..\\..\\..\\windows\\win.ini",
    ".env",
    ".env.production",
    "certs/private.pem",
    "secrets/api.key",
    "id_rsa",
  ];
  for (const p of maliciosos) {
    it(`rechaza ruta maliciosa o sensible: ${p}`, () => {
      const r = resolveSafe(ws, p);
      assert.strictEqual(r.ok, false, `debe rechazar: ${p}`);
    });
  }

  it("permite rutas legítimas dentro del workspace", () => {
    assert.strictEqual(resolveSafe(ws, "src\\file.txt").ok, true);
    assert.strictEqual(resolveSafe(ws, ".").ok, true);
    assert.strictEqual(resolveSafe(ws, "sub\\dir\\file.md").ok, true);
  });

  it("validación estática: changes:diff usa '--' aislado antes de la ruta", () => {
    assert.ok(/execFileSync\("git",\s*\["diff"\s*,\s*"--",\s*filePath\]/.test(INDEX_JS), "falta '--' aislado en changes:diff");
  });

  it("validación estática: resolveWorkspacePath rechaza bytes nulos", () => {
    assert.ok(AGENT_JS.includes('targetPath.includes("\\0")'), "falta protección contra bytes nulos");
  });
});

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 4 — XSS en Markdown, catálogo y tarjetas de herramienta
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: XSS en catálogo externo, Markdown y UI agéntica", () => {
  const payloads = [
    "<img src=x onerror=alert(1)>",
    "<svg onload=alert(1)>",
    "<body onload=alert(1)>",
    "<div onclick=alert(1)>x</div>",
  ];
  for (const p of payloads) {
    it(`sanitiza XSS en markdown: ${p.slice(0, 30)}`, () => {
      const html = renderInline(p);
      assert.ok(!/<script/i.test(html));
      assert.ok(!/<iframe/i.test(html));
      assert.ok(!/<[^>]*on\w+\s*=/i.test(html));
    });
  }

  it("rechaza enlaces javascript:, data:, file:", () => {
    assert.ok(!renderInline('[clic](javascript:alert(1))').includes("javascript:"));
    assert.ok(!renderInline('[img](data:text/html,<script>alert(1)</script>)').includes("data:"));
    assert.ok(!renderInline('[fichero](file:///etc/passwd)').includes("file:"));
  });

  it("validación estática: tarjetas de herramienta y telemetría en chat.js usan textContent (sin innerHTML crudo)", () => {
    const start = CHAT_JS.indexOf("function attachTelemetryBadge");
    const end = CHAT_JS.indexOf("export function removeToolConfirmCard", start);
    const block = CHAT_JS.slice(start, end);
    assert.ok(block.includes("document.createElement"), "debe construir tarjetas con createElement");
    assert.ok(block.includes("textContent"), "debe usar textContent");
    assert.ok(!block.includes("innerHTML"), "tarjetas de herramienta/telemetría no deben usar innerHTML");
  });

  it("validación estática: preload expone free.health, free.ping, free.testCascade y chat.onMeta", () => {
    assert.ok(PRELOAD.includes("health:"), "preload debe exponer free.health");
    assert.ok(PRELOAD.includes("ping:"), "preload debe exponer free.ping");
    assert.ok(PRELOAD.includes("testCascade:"), "preload debe exponer free.testCascade");
    assert.ok(PRELOAD.includes("onMeta:"), "preload debe exponer chat.onMeta");
  });
});

// ══════════════════════════════════════════════════════════════════════════════════
// ESCENARIO 5 — Aislamiento de proveedores locales y Vortex Gateway fuera de Auto-Free
// ══════════════════════════════════════════════════════════════════════════════════
describe("estrés: Auto-Free excluye Ollama, LM Studio y Vortex Gateway", () => {
  afterEach(() => resetRouterState());

  it("ignora Ollama y Vortex Gateway al seleccionar modelo Auto-Free y devuelve NO_FREE_KEYS_CONFIGURED", async () => {
    resetRouterState();
    const cfg = {
      theme: "claro",
      models: [
        { id: "ollama", name: "Ollama", provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", activeModel: "llama3" },
        { id: "lmstudio", name: "LM Studio", provider: "lmstudio", baseUrl: "http://127.0.0.1:1234/v1", apiKey: "", activeModel: "qwen" },
      ],
      vortexGateway: { serverUrl: "http://127.0.0.1:9000", partnerKey: "vk_test", connectedAt: Date.now() },
    };
    const sel = await selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, "NO_FREE_KEYS_CONFIGURED");
  });

  it("validación estática: isAllowedVortexHost y isAllowedLocalLlmUrl mantienen reglas anti-SSRF", () => {
    assert.strictEqual(freeRouter.isAllowedVortexHost("http://127.0.0.1:9000/gateway/models"), true);
    assert.strictEqual(freeRouter.isAllowedVortexHost("https://evil.com/gateway/models"), false);
    assert.strictEqual(freeRouter.isAllowedLocalLlmUrl("http://127.0.0.1:11434"), true);
    assert.strictEqual(freeRouter.isAllowedLocalLlmUrl("http://127.0.0.1:9000"), false);
    assert.strictEqual(freeRouter.isAllowedLocalLlmUrl("http://169.254.169.254"), false);
  });
});

after(() => {
  globalThis.Date.now = realNow;
});
