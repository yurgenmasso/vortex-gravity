const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Menu, clipboard } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { URL } = require("node:url");

const { TOOLS, MAX_ITERATIONS, AGENT_MODES, getModeConfig, isToolAllowed, isReadOnlyTool, systemPromptForMode, executeTool, resolveSafe, sanitizeMessagesForProvider } = require("./agent");
const freeRouter = require("./freeRouter");
const { isAllowedHost, isAllowedVortexHost, isAllowedLocalLlmUrl, getVortexGatewayProfile, buildLocalPoolAsync, selectLocalModelAsync } = freeRouter;

// URL por defecto del Vortex Gateway (Auto Free cero-config): túnel HTTPS central.
const DEFAULT_VORTEX_GATEWAY_URL = "https://gateway.vortexcore.space";
// Gateway local en el mismo equipo (cascada: se prueba tras la URL guardada).
const LOCAL_VORTEX_GATEWAY_URL = "http://127.0.0.1:9000";

const USER_DATA = app.getPath("userData");
const CONFIG_PATH = path.join(USER_DATA, "config.json");
const SESSIONS_DIR = path.join(USER_DATA, "sessions");

let mainWindow = null;
const streams = new Map(); // id -> { controller, aborted }
let currentWorkspace = null;

// ---------- Registro defensivo de errores en tiempo de ejecución ----------
// Solo se registran nombre, mensaje sanitizado (sin secretos/tokens/prompts) y stack.
const RUNTIME_LOG = path.join(USER_DATA, "runtime-errors.log");
const RUNTIME_LOG_MAX = 1024 * 1024; // 1 MB, recorte por la mitad al superarse

function sanitizeErrorText(s) {
  let t = String(s == null ? "" : s);
  t = t.replace(/sk-[A-Za-z0-9_-]{6,}/g, "[REDACTED_KEY]");
  t = t.replace(/gsk_[A-Za-z0-9_-]{6,}/g, "[REDACTED_KEY]");
  t = t.replace(/AIza[A-Za-z0-9_-]{6,}/g, "[REDACTED_KEY]");
  t = t.replace(/vk_[A-Za-z0-9_-]{6,}/g, "[REDACTED_KEY]");
  t = t.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  t = t.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]");
  return t.slice(0, 500);
}

function logRuntimeError(kind, err) {
  try {
    const name = err && err.name ? String(err.name) : "Error";
    const msg = sanitizeErrorText(err && err.message != null ? err.message : err);
    const stack = sanitizeErrorText(err && err.stack ? err.stack : "");
    const line = "[" + new Date().toISOString() + "] " + kind + " " + name + ": " + msg + "\n" + stack + "\n";
    let existing = "";
    try { existing = fs.readFileSync(RUNTIME_LOG, "utf8"); } catch (_) {}
    if (existing.length + line.length > RUNTIME_LOG_MAX) {
      existing = existing.slice(Math.floor(existing.length * 0.5));
    }
    fs.writeFileSync(RUNTIME_LOG, existing + line, "utf8");
  } catch (_) {}
}

function notifyRenderer(kind, err) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("runtime:error", {
        kind: String(kind || "error"),
        message: sanitizeErrorText(err && err.message != null ? err.message : err),
      });
    }
  } catch (_) {}
}

process.on("uncaughtException", (err) => {
  logRuntimeError("uncaughtException", err);
  notifyRenderer("uncaughtException", err);
});
process.on("unhandledRejection", (reason) => {
  logRuntimeError("unhandledRejection", reason);
  notifyRenderer("unhandledRejection", reason);
});

// Caché del catálogo público de OpenRouter (TTL 30 min, sin red persistente)
let catalogCache = { models: null, fetchedAt: 0 };
const CATALOG_TTL_MS = 30 * 60 * 1000;
const CATALOG_TIMEOUT_MS = 6000;
const OPENROUTER_CATALOG_URL = "https://openrouter.ai/api/v1/models";

// ---------- Actividad en vivo (thinking / streaming / running / waiting / idle) ----------
const streamingNotified = new Set();
function emitActivity(sender, id, phase, label, detail) {
  try {
    const p = String(phase || "idle");
    if (p === "idle" || p === "error" || p === "cancelled") streamingNotified.delete(id);
    sender.send("chat:activity", {
      sessionId: id,
      phase: p,
      label: String(label || ""),
      detail: sanitizeErrorText(detail == null ? "" : detail),
    });
  } catch (_) {}
}
function notifyStreamingOnce(sender, id) {
  if (streamingNotified.has(id)) return;
  streamingNotified.add(id);
  emitActivity(sender, id, "streaming", "Responding", "Generando respuesta...");
}
function sendChunk(sender, id, payload) {
  notifyStreamingOnce(sender, id);
  sender.send("chat:chunk", id, payload);
}
function toolDetail(name, args) {
  try {
    const a = args || {};
    const pick = a.path || a.command || a.pattern || a.query || a.file || a.url || "";
    const brief = String(pick).replace(/\s+/g, " ").trim().slice(0, 40);
    return brief ? String(name || "tool") + " · " + brief : String(name || "tool");
  } catch (_) {
    return String(name || "tool");
  }
}

function priceLabel(prompt, completion) {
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

function localCuratedCatalog() {
  return [
    { id: "deepseek/deepseek-chat:free", name: "DeepSeek Chat", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "deepseek/deepseek-coder:free", name: "DeepSeek Coder", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "qwen/qwen-2.5-coder-32b:free", name: "Qwen 2.5 Coder 32B", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "qwen/qwen3-235b-a22b:free", name: "Qwen3 235B", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "google/gemini-2.5-pro-exp:free", name: "Gemini 2.5 Pro", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "google/gemini-2.0-flash-exp:free", name: "Gemini 2.0 Flash", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "google/gemma-3-27b-it:free", name: "Gemma 3 27B", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "mistralai/mistral-large:free", name: "Mistral Large", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "mistralai/codestral-mamba:free", name: "Codestral Mamba", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 1 },
    { id: "meta-llama/llama-3.1-8b-instruct:free", name: "Llama 3.1 8B", provider: "openrouter", pricing: { prompt: "0", completion: "0" }, tier: 3 },
  ];
}

fs.mkdirSync(SESSIONS_DIR, { recursive: true });

function defaultConfig() {
  return {
    theme: "light",
    activeModelId: null,
    models: [
      {
        id: "ollama",
        name: "Ollama (local)",
        provider: "ollama",
        baseUrl: "http://localhost:11434/v1",
        apiKey: "",
        models: [],
        activeModel: null,
      },
      {
        id: "lmstudio",
        name: "LM Studio (local)",
        provider: "lmstudio",
        baseUrl: "http://localhost:1234/v1",
        apiKey: "",
        models: [],
        activeModel: null,
      },
      {
        id: "vllm",
        name: "vLLM / Servidor propio",
        provider: "vllm",
        baseUrl: "",
        apiKey: "",
        models: [],
        activeModel: null,
      },
      {
        id: "openai",
        name: "OpenAI",
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "",
        models: [],
        activeModel: null,
      },
      {
        id: "openrouter",
        name: "OpenRouter",
        provider: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "",
        models: [],
        activeModel: null,
      },
      {
        id: "gemini",
        name: "Google Gemini (OpenAI compat)",
        provider: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
        apiKey: "",
        models: [],
        activeModel: null,
      },
      {
        id: "groq",
        name: "Groq",
        provider: "groq",
        baseUrl: "https://api.groq.com/openai/v1",
        apiKey: "",
        models: [],
        activeModel: null,
      },
      {
        id: "deepseek",
        name: "DeepSeek",
        provider: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "",
        models: [],
        activeModel: null,
      },
      {
        id: "anthropic",
        name: "Anthropic (native/compat)",
        provider: "anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "",
        models: [],
        activeModel: null,
      },
      {
        id: "custom",
        name: "Personalizado (cualquier Base URL)",
        provider: "custom",
        baseUrl: "",
        apiKey: "",
        models: [],
        activeModel: null,
      },
    ],
    sessions: [],
    workspaces: [],
    vortexGateway: {
      serverUrl: DEFAULT_VORTEX_GATEWAY_URL,
      url: DEFAULT_VORTEX_GATEWAY_URL,
      partnerKeyEncrypted: "",
      connectedAt: 0,
    },
    localLlmUrl: "",
  };
}

function readConfig() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return defaultConfig();
    const raw = fs.readFileSync(CONFIG_PATH, "utf8");
    const cfg = JSON.parse(raw);
    const def = defaultConfig();
    const result = { ...def, ...cfg, models: cfg.models || def.models, sessions: cfg.sessions || [] };
    // Respaldo cero-config: si no hay gateway configurado o la URL está vacía,
    // se usa DEFAULT_VORTEX_GATEWAY_URL como valor por defecto.
    if (!result.vortexGateway || typeof result.vortexGateway !== "object") {
      result.vortexGateway = def.vortexGateway;
    }
    const vgUrl = String(result.vortexGateway.serverUrl || result.vortexGateway.url || "").trim();
    if (!vgUrl) {
      result.vortexGateway.serverUrl = DEFAULT_VORTEX_GATEWAY_URL;
      result.vortexGateway.url = DEFAULT_VORTEX_GATEWAY_URL;
    }
    for (const m of result.models) {
      if (m.apiKeyEncrypted) {
        m.apiKey = decryptApiKey(m.apiKeyEncrypted);
      }
      if (!m.apiKey) m.apiKey = "";
    }
    if (result.vortexGateway && result.vortexGateway.partnerKeyEncrypted) {
      result.vortexGateway.partnerKey = decryptApiKey(result.vortexGateway.partnerKeyEncrypted);
    } else if (result.vortexGateway) {
      result.vortexGateway.partnerKey = "";
    }
    return result;
  } catch (e) {
    return defaultConfig();
  }
}

function writeConfig(cfg) {
  const cfgToSave = JSON.parse(JSON.stringify(cfg));
  if (cfgToSave.models) {
    for (const m of cfgToSave.models) {
      if (m.apiKey) {
        m.apiKeyEncrypted = encryptApiKey(m.apiKey);
        delete m.apiKey;
      }
    }
  }
  if (cfgToSave.vortexGateway && cfgToSave.vortexGateway.partnerKey) {
    cfgToSave.vortexGateway.partnerKeyEncrypted = encryptApiKey(cfgToSave.vortexGateway.partnerKey);
    delete cfgToSave.vortexGateway.partnerKey;
  }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfgToSave, null, 2), "utf8");
  return { ok: true };
}

function sessionPath(id) {
  return path.join(SESSIONS_DIR, `${id}.json`);
}

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeWorkspaceKey(p) {
  if (!p) return null;
  let normalized = String(p);
  try { normalized = path.resolve(normalized); } catch (_) {}
  normalized = normalized.replace(/\\/g, "/").replace(/\/+$/, "");
  if (process.platform === "win32") normalized = normalized.toLowerCase();
  return normalized || null;
}

function encryptApiKey(apiKey) {
  if (!apiKey) return "";
  try { return safeStorage.encryptString(apiKey).toString("base64"); } catch (_) { return ""; }
}

function decryptApiKey(encrypted) {
  if (!encrypted) return "";
  try { return safeStorage.decryptString(Buffer.from(encrypted, "base64")); } catch (_) { return ""; }
}

// ---------- Ventana ----------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: "VORTEX Gravity",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#f7f7f9",
      symbolColor: "#18181b",
      height: 36,
    },
    icon: path.join(__dirname, "..", "assets", "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));

  // Destapar errores del renderer (no quedan ocultos tras npm start)
  const win = mainWindow;
  win.webContents.on("console-message", (_e, level, msg, line, src) => {
    if (level >= 2) console.error("[RENDERER]", String(msg), String(src) + ":" + String(line));
  });
  win.webContents.on("preload-error", (_e, path, err) => console.error("[PRELOAD ERROR]", path, err));

  // Estabilidad: captura caídas del renderer sin cerrar silenciosamente la ventana
  win.webContents.on("render-process-gone", (_e, details) => {
    const reason = details && details.reason ? String(details.reason) : "unknown";
    logRuntimeError("render-process-gone", new Error(reason));
    notifyRenderer("render-process-gone", new Error("El proceso de interfaz se cerró inesperadamente (" + reason + ")."));
  });
  win.webContents.on("unresponsive", () => {
    logRuntimeError("unresponsive", new Error("renderer unresponsive"));
    notifyRenderer("unresponsive", new Error("La interfaz no responde."));
  });

  // ---------- Menú contextual nativo (Copiar / Seleccionar todo / Cortar / Pegar) ----------
  win.webContents.on("context-menu", (event, params) => {
    const template = [];
    if (params.selectionText && params.selectionText.trim()) {
      template.push({
        label: "Copiar",
        click: () => {
          clipboard.writeText(params.selectionText);
        },
      });
      template.push({
        label: "Seleccionar todo",
        click: () => {
          win.webContents.executeJavaScript("document.execCommand('selectAll')");
        },
      });
      template.push({ type: "separator" });
    }
    if (params.isEditable) {
      template.push({ label: "Cortar", role: "cut" });
      template.push({ label: "Copiar", role: "copy" });
      template.push({ label: "Pegar", role: "paste" });
    }
    if (template.length > 0) {
      const menu = Menu.buildFromTemplate(template);
      menu.popup({ window: win });
    }
  });

  // Autotest de botones (VG_SELFTEST=1)
  if (process.env.VG_SELFTEST === "1") {
    win.webContents.on("did-finish-load", async () => {
      await new Promise((r) => setTimeout(r, 1500));
      const results = [];
      const check = (name, ok) => {
        results.push(`${name}: ${ok ? "PASS" : "FAIL"}`);
        console.log(`[SELFTEST] ${name}: ${ok ? "PASS" : "FAIL"}`);
      };

      // 1. ogApi existe
      const t1 = await win.webContents.executeJavaScript("typeof window.ogApi === 'object' && window.ogApi !== null");
      check("ogApi", t1 === true);

      // 2. Clic en + (proyecto) → se agrega un proyecto/chat al sidebar
      await win.webContents.executeJavaScript(`
        (() => {
          const btn = document.getElementById('ws-add');
          if (!btn) throw new Error('ws-add not found');
          btn.click();
        })();
      `);
      await new Promise((r) => setTimeout(r, 800));
      const t2 = await win.webContents.executeJavaScript(`
        (() => {
          const list = document.getElementById('projects-list');
          return !!list && list.children.length > 0;
        })();
      `);
      check("nuevo chat/proyecto", t2 === true);

      // 3. Clic en Configuración → modal visible
      await win.webContents.executeJavaScript(`
        (() => {
          const btn = document.getElementById('sb-settings');
          if (!btn) throw new Error('sb-settings not found');
          btn.click();
        })();
      `);
      await new Promise((r) => setTimeout(r, 500));
      const t3 = await win.webContents.executeJavaScript(`
        (() => {
          const m = document.getElementById('model-modal');
          return !!m && m.style.display !== 'none';
        })();
      `);
      check("configuración", t3 === true);

      // Cerrar modal para no interferir con los siguientes tests
      await win.webContents.executeJavaScript(`
        (() => {
          const m = document.getElementById('model-modal');
          if (m) m.style.display = 'none';
        })();
      `);

      // 4. Los 4 temas cambian document.documentElement.dataset.theme
      for (const theme of ["claro", "gris", "oscuro", "verde"]) {
        const ok = await win.webContents.executeJavaScript(`
          (() => {
            const btn = document.getElementById('theme-${theme}');
            if (!btn) return false;
            btn.click();
            return document.documentElement.dataset.theme === '${theme}';
          })();
        `);
        check(`tema ${theme}`, ok === true);
      }

      // 5. Botones + (adjuntar), Micrófono y Enviar no lanzan excepción
      try {
        await win.webContents.executeJavaScript(`
          (() => {
            // +
            const attach = document.getElementById('cb-attach');
            if (!attach) throw new Error('cb-attach missing');
            attach.click();
            // Micrófono
            const mic = document.getElementById('cb-mic');
            if (!mic) throw new Error('cb-mic missing');
            mic.click();
            // Enviar (sin modelo → debe mostrar aviso visible, no excepción)
            const send = document.getElementById('cb-send');
            if (!send) throw new Error('cb-send missing');
            send.click();
          })();
        `);
        check("botones composer", true);
      } catch (e) {
        check("botones composer", false);
        console.error("[SELFTEST] composer error:", String(e));
      }

      // 6. Auto Free: clic rota entre Apagado, T1, T2, T3 y vuelve al inicio
      try {
        const t6 = await win.webContents.executeJavaScript(`
          (() => {
            const btn = document.getElementById('cb-autofree');
            if (!btn) throw new Error('cb-autofree missing');
            const initial = btn.textContent;
            btn.click(); btn.click(); btn.click(); btn.click();
            return btn.textContent === initial;
          })();
        `);
        check("auto free rota", t6 === true);
      } catch (e) {
        check("auto free rota", false);
        console.error("[SELFTEST] auto free error:", String(e));
      }

      // 7. Círculo de consumo de tokens existe
      try {
        const t7 = await win.webContents.executeJavaScript(`
          (() => {
            const circle = document.querySelector('.consumption-fill');
            const text = document.getElementById('cb-consumption-text');
            return !!circle && !!text;
          })();
        `);
        check("consumo circle", t7 === true);
      } catch (e) {
        check("consumo circle", false);
        console.error("[SELFTEST] consumption error:", String(e));
      }

      // Resumen
      const fails = results.filter((r) => r.includes("FAIL")).length;
      console.log(`[SELFTEST] Resumen: ${results.length - fails}/${results.length} PASS`);
      if (fails > 0) {
        console.error("[SELFTEST] HAY PRUEBAS FALLANDO:");
        results.filter((r) => r.includes("FAIL")).forEach((r) => console.error("  " + r));
      }
    });
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// ---------- IPC: configuracion ----------
ipcMain.handle("config:get", () => {
  const cfg = readConfig();
  const safeCfg = JSON.parse(JSON.stringify(cfg));
  if (safeCfg.models) {
    for (const m of safeCfg.models) {
      m.hasApiKey = !!m.apiKey;
      m.apiKeyMasked = m.apiKey ? "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022" + m.apiKey.slice(-4) : "";
      delete m.apiKey;
    }
  }
  return safeCfg;
});
ipcMain.handle("config:set", (_, cfg) => {
  if (cfg && cfg.settings && cfg.settings.approvalMode && !["auto", "manual"].includes(cfg.settings.approvalMode)) {
    return { ok: false, error: "approvalMode inválido: debe ser 'auto' o 'manual'" };
  }
  return writeConfig(cfg);
});

// ---------- IPC: modelos ----------
ipcMain.handle("models:list", async (_, { modelProfileId }) => {
  try {
    const cfg = readConfig();
    const model = cfg.models.find((m) => m.id === modelProfileId);
    if (!model) return { ok: false, error: "Modelo no encontrado" };
    const baseUrl = model.baseUrl || "http://localhost:11434/v1";
    const apiKey = model.apiKey || "";
    const url = new URL(baseUrl.replace(/\/+$/, '') + "/models").toString();
    const headers = { Accept: "application/json" };
    if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(url, { headers, signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = (data.data || data.models || []).map((m) => m.id || m);
    return { ok: true, models: list };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("models:catalog", async () => {
  const now = Date.now();
  if (catalogCache.models && now - catalogCache.fetchedAt < CATALOG_TTL_MS) {
    return { ok: true, models: catalogCache.models, cached: true };
  }

  let remote = [];
  try {
    const url = new URL(OPENROUTER_CATALOG_URL);
    if (!isAllowedHost(url.toString())) throw new Error("Host no permitido en lista blanca");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CATALOG_TIMEOUT_MS);
    const res = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
      signal: controller.signal,
      redirect: "error",
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    remote = (data.data || []).map((m) => ({
      id: m.id || "",
      name: m.name || m.id || "",
      provider: "openrouter",
      pricing: m.pricing || { prompt: "0", completion: "0" },
      tier: freeRouter.classifyTier(m.id || ""),
    }));
  } catch (_) {
    remote = localCuratedCatalog();
  }

  const cfg = readConfig();
  const user = (cfg.models || [])
    .filter((m) => (m.provider === "openrouter" || m.provider === "groq" || m.provider === "gemini") && m.apiKey)
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      provider: m.provider,
      baseUrl: m.baseUrl || "",
      activeModel: m.activeModel || null,
      tier: freeRouter.classifyTier(m.activeModel || m.id),
      pricing: { prompt: "0", completion: "0" },
    }));
  const ollama = (cfg.models || []).find((m) => m.provider === "ollama");
  if (ollama) {
    user.push({
      id: ollama.id,
      name: ollama.name || "Ollama (local)",
      provider: "ollama",
      baseUrl: ollama.baseUrl || OLLAMA_TAGS_URL,
      activeModel: ollama.activeModel || null,
      tier: freeRouter.classifyTier(ollama.activeModel || ollama.id),
      pricing: { prompt: "0", completion: "0" },
    });
  }

  // Vortex Gateway: modelos de malla autónoma (cero-config, cascada resiliente)
  const vg = await freeRouter.resolveVortexGateway(cfg);
  let vgOk = false;
  if (vg) {
    try {
      const vgModels = await freeRouter.fetchVortexGatewayModels(vg.url, vg.partnerKey);
      for (const m of vgModels) {
        user.push({
          ...m,
          priceLabel: priceLabel(m.pricing?.prompt, m.pricing?.completion),
        });
      }
      vgOk = vgModels.length > 0;
    } catch (_) {
      // Vortex Gateway no alcanzable: se omite del catálogo
    }
  }

  const out = [...user, ...remote.map((m) => ({
    ...m,
    priceLabel: priceLabel(m.pricing?.prompt, m.pricing?.completion),
  }))];

  // Auto Free listo si el Gateway respondió o hay cualquier modelo $0 en el catálogo.
  const hasFreeProvider = vgOk || out.some((m) => m.priceLabel === "Free" || m.pricing?.prompt === "0");

  catalogCache = { models: out, fetchedAt: now };
  return { ok: true, models: out, cached: false, hasFreeProvider };
});

ipcMain.handle("models:test", async (_, { modelProfileId }) => {
  const start = Date.now();
  try {
    const cfg = readConfig();
    const model = cfg.models.find((m) => m.id === modelProfileId);
    if (!model) return { ok: false, error: "Modelo no encontrado", ms: Date.now() - start };
    const baseUrl = model.baseUrl || "http://localhost:11434/v1";
    const apiKey = model.apiKey || "";
    const url = new URL(baseUrl.replace(/\/+$/, '') + "/models").toString();
    const headers = { Accept: "application/json" };
    if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    await fetch(url, { headers, signal: controller.signal });
    clearTimeout(timeout);
    return { ok: true, ms: Date.now() - start };
  } catch (e) {
    return { ok: false, ms: Date.now() - start, error: e.message };
  }
});

// ---------- IPC: chat streaming ----------
function buildBody(model, messages, apiKey) {
  const body = {
    model,
    messages,
    stream: true,
    temperature: 0.7,
    max_tokens: 4096,
  };
  // Anthropic native usa otro esquema; si no hay /chat/completions, se asume OpenAI-compat.
  return body;
}

ipcMain.handle("chat:stream", async (event, { id, model, modelProfileId, messages, useFree, tierPreference }) => {
  if (streams.has(id)) streams.get(id).aborted = true;
  const controller = new AbortController();
  streams.set(id, { controller, aborted: false });

  const sender = event.sender;

  emitActivity(sender, id, "thinking", "Thinking", "Analizando solicitud y seleccionando modelo...");

  const cfg = readConfig();
  let resolvedModel = model;
  let baseUrl, apiKey;

  if (useFree) {
    let lastErr = null;
    // Paso 0: Vortex Gateway siempre primero (prioridad absoluta en Auto Free)
    const vg = await freeRouter.resolveVortexGateway(cfg);
    if (vg) {
      try {
        const result = await attemptVortexStream(sender, id, "auto_free", vg.url, vg.partnerKey, messages, controller, { tier: 1, provider: "vortex_gateway" });
        if (result.ok) return { ok: true };
        lastErr = result.error;
        if (result.retryable && result.retryAfterMs) {
          freeRouter.markCoolDown(`vortex_gateway::auto_free`, result.retryAfterMs);
        } else if (result.retryable) {
          freeRouter.markCoolDown(`vortex_gateway::auto_free`);
        }
      } catch (e) {
        lastErr = e.message;
        freeRouter.markCoolDown(`vortex_gateway::auto_free`);
      }
    }
    // Fase 1: Cloud (T1 -> T2 -> T3 + Vortex Gateway como respaldo si falló el Paso 0)
    for (let attempt = 0; attempt < freeRouter.MAX_RETRIES_PER_TURN; attempt++) {
      const sel = await freeRouter.selectFreeModelAsync(cfg);
      if (sel.error) break;
      resolvedModel = sel.model.id;
      baseUrl = sel.model.baseUrl;
      apiKey = sel.model.apiKey || sel.model.partnerKey || "";
      const isVortex = sel.model.provider === "vortex_gateway";
      try {
        const result = isVortex
          ? await attemptVortexStream(sender, id, resolvedModel, baseUrl, apiKey, messages, controller, sel.model)
          : await attemptFreeStream(sender, id, resolvedModel, baseUrl, apiKey, messages, controller);
        if (result.ok) return { ok: true };
        lastErr = result.error;
        if (result.retryable && result.retryAfterMs) {
          freeRouter.markCoolDown(resolvedModel, result.retryAfterMs);
        } else if (result.retryable) {
          freeRouter.markCoolDown(resolvedModel);
        }
        continue;
      } catch (e) {
        lastErr = e.message;
        freeRouter.markCoolDown(resolvedModel);
        continue;
      }
    }
    // Fase 2: Local (último recurso tras agotar T1->T2->T3 cloud)
    try {
      const localPool = await freeRouter.buildLocalPoolAsync(cfg);
      const localSel = freeRouter.selectLocalModelAsync(localPool);
      if (!localSel.error) {
        resolvedModel = localSel.model.modelId || localSel.model.id;
        baseUrl = localSel.model.baseUrl;
        apiKey = localSel.model.apiKey || "";
        const result = await attemptLocalStream(sender, id, resolvedModel, baseUrl, apiKey, messages, controller, localSel.model);
        if (result.ok) return { ok: true };
        lastErr = result.error;
      }
    } catch (e) {
      lastErr = e.message;
    }
    emitActivity(sender, id, "error", "Error", "Todos los modelos gratuitos fallaron");
    sender.send("chat:error", id, `Todos los modelos gratuitos fallaron (${freeRouter.MAX_RETRIES_PER_TURN} intentos cloud + local): ${lastErr}`);
    streams.delete(id);
    return { ok: false, error: lastErr || "Todos los modelos fallaron" };
  } else {
    const modelProfile = modelProfileId ? cfg.models.find((m) => m.id === modelProfileId) : null;
    baseUrl = modelProfile ? modelProfile.baseUrl : "http://localhost:11434/v1";
    apiKey = modelProfile ? modelProfile.apiKey || "" : "";
  }

  (async () => {
    try {
      const url = new URL((baseUrl || "http://localhost:11434/v1").replace(/\/+$/, '') + "/chat/completions").toString();
      if (!isAllowedHost(url)) {
        emitActivity(sender, id, "error", "Error", "Host no permitido (anti-SSRF)");
        sender.send("chat:error", id, "Host no permitido en lista blanca (anti-SSRF)");
        streams.delete(id);
        return;
      }
      const headers = {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "Cache-Control": "no-cache",
      };
      if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
      const body = buildBody(resolvedModel, messages, apiKey);

      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: "error",
      });
      if (!res.ok) {
        const txt = await res.text();
        emitActivity(sender, id, "error", "Error", "HTTP " + res.status);
        sender.send("chat:error", id, `HTTP ${res.status}: ${txt}`);
        streams.delete(id);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (streams.get(id).aborted) {
            emitActivity(sender, id, "cancelled", "Cancelled", "Generación cancelada");
            sender.send("chat:end", id, true);
            streams.delete(id);
            return;
          }
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === "[DONE]") continue;
          try {
            const json = JSON.parse(payload);
            const choice = json.choices && json.choices[0];
            const delta = choice && choice.delta ? choice.delta : {};
            const content = delta.content || "";
            const role = delta.role || "";
            if (content || role) {
              sendChunk(sender, id, { content, role, done: false });
            }
          } catch (_) {
            // ignorar lineas de datos mal formadas
          }
        }
      }

      emitActivity(sender, id, "idle", "Completed", "Respuesta completada");
      sender.send("chat:end", id, false);
    } catch (e) {
      if (e.name === "AbortError") {
        emitActivity(sender, id, "cancelled", "Cancelled", "Generación cancelada");
        sender.send("chat:end", id, true);
      } else {
        emitActivity(sender, id, "error", "Error", e.message);
        sender.send("chat:error", id, e.message);
      }
    } finally {
      streams.delete(id);
    }
  })();

  return { ok: true };
});

async function attemptFreeStream(sender, id, model, baseUrl, apiKey, messages, controller) {
  const url = new URL((baseUrl || "http://localhost:11434/v1").replace(/\/+$/, '') + "/chat/completions").toString();
  if (!isAllowedHost(url)) {
    return { ok: false, error: "Host no permitido en lista blanca (anti-SSRF)", retryable: false };
  }
  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "Cache-Control": "no-cache",
  };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  const body = buildBody(model, messages, apiKey);

  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal, redirect: "error" });
  } catch (e) {
    return { ok: false, error: e.message, retryable: freeRouter.isRetryableError(undefined, e) };
  }
  if (!res.ok) {
    const txt = await res.text();
    const retryable = freeRouter.isRetryableError(res.status);
    let retryAfterMs = null;
    if (retryable) {
      retryAfterMs = freeRouter.parseRetryAfter(res.headers.raw ? res.headers.raw() : res.headers);
    }
    return { ok: false, error: `HTTP ${res.status}: ${txt}`, retryable, retryAfterMs };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      if (controller.signal.aborted) { return { ok: true, aborted: true }; }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (controller.signal.aborted) { return { ok: true, aborted: true }; }
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const json = JSON.parse(payload);
          const choice = json.choices && json.choices[0];
          const delta = choice && choice.delta ? choice.delta : {};
          const content = delta.content || "";
          const role = delta.role || "";
          if (content || role) {
            sendChunk(sender, id, { content, role, done: false });
          }
        } catch (_) {}
      }
    }
    emitActivity(sender, id, "idle", "Completed", "Respuesta completada");
    sender.send("chat:end", id, false);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message, retryable: freeRouter.isRetryableError(undefined, e) };
  }
}

async function attemptVortexStream(sender, id, model, baseUrl, apiKey, messages, controller, modelMeta) {
  const url = new URL((baseUrl || freeRouter.VORTEX_GATEWAY_DEFAULT_URL).replace(/\/+$/, '') + "/gateway/ai/v1/chat/completions").toString();
  if (!isAllowedVortexHost(url)) {
    return { ok: false, error: "Host Vortex Gateway no permitido", retryable: false };
  }
  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Vortex-Model": model,
    "X-Vortex-Tier": String(modelMeta ? modelMeta.tier : 1),
  };
  // Cero-config: con llave se autentica; sin llave se usa el pool público auto_free.
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  const body = {
    model: apiKey ? model : "auto_free",
    messages,
    stream: true,
    temperature: 0.7,
    max_tokens: apiKey ? 4096 : 2048,
  };

  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal, redirect: "error" });
  } catch (e) {
    return { ok: false, error: e.message, retryable: freeRouter.isRetryableError(undefined, e) };
  }
  if (!res.ok) {
    const txt = await res.text();
    const retryable = freeRouter.isRetryableError(res.status);
    let retryAfterMs = null;
    if (retryable) {
      retryAfterMs = freeRouter.parseRetryAfter(res.headers.raw ? res.headers.raw() : res.headers);
    }
    return { ok: false, error: `HTTP ${res.status}: ${txt}`, retryable, retryAfterMs };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      if (controller.signal.aborted) { return { ok: true, aborted: true }; }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (controller.signal.aborted) { return { ok: true, aborted: true }; }
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const json = JSON.parse(payload);
          const choice = json.choices && json.choices[0];
          const delta = choice && choice.delta ? choice.delta : {};
          const content = delta.content || "";
          const role = delta.role || "";
          if (content || role) {
            sendChunk(sender, id, { content, role, done: false });
          }
        } catch (_) {}
      }
    }
    emitActivity(sender, id, "idle", "Completed", "Respuesta completada");
    sender.send("chat:end", id, false);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message, retryable: freeRouter.isRetryableError(undefined, e) };
  }
}

async function attemptLocalStream(sender, id, model, baseUrl, apiKey, messages, controller, modelMeta) {
  const localProvider = modelMeta && modelMeta.localProvider ? modelMeta.localProvider : "ollama";
  const chatBase = baseUrl || "http://127.0.0.1:11434/v1";
  let url;
  try {
    if (localProvider === "ollama") {
      url = new URL("/api/chat", chatBase.replace(/\/v1$/, "")).toString();
    } else {
      url = new URL(chatBase.replace(/\/+$/, '') + "/chat/completions").toString();
    }
  } catch (_) {
    return { ok: false, error: "URL de servidor local no válida", retryable: false };
  }
  if (!isAllowedLocalLlmUrl(url)) {
    return { ok: false, error: "Servidor local no permitido (anti-SSRF loopback)", retryable: false };
  }
  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "Cache-Control": "no-cache",
  };
  const body = localProvider === "ollama"
    ? { model: modelMeta && modelMeta.modelId ? modelMeta.modelId : model, messages, stream: true }
    : buildBody(model, messages, apiKey);

  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal, redirect: "error" });
  } catch (e) {
    return { ok: false, error: e.message, retryable: freeRouter.isRetryableError(undefined, e) };
  }
  if (!res.ok) {
    const txt = await res.text();
    const retryable = freeRouter.isRetryableError(res.status);
    let retryAfterMs = null;
    if (retryable) {
      retryAfterMs = freeRouter.parseRetryAfter(res.headers.raw ? res.headers.raw() : res.headers);
    }
    return { ok: false, error: `HTTP ${res.status}: ${txt}`, retryable, retryAfterMs };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      if (controller.signal.aborted) { return { ok: true, aborted: true }; }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (controller.signal.aborted) { return { ok: true, aborted: true }; }
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const json = JSON.parse(payload);
          let content = "";
          let role = "";
          if (localProvider === "ollama") {
            const msg = json.message || {};
            content = msg.content || "";
            role = msg.role || "";
            if (json.done === true) {
              emitActivity(sender, id, "idle", "Completed", "Respuesta completada");
              sender.send("chat:end", id, false);
              return { ok: true };
            }
          } else {
            const choice = json.choices && json.choices[0];
            const delta = choice && choice.delta ? choice.delta : {};
            content = delta.content || "";
            role = delta.role || "";
          }
          if (content || role) {
            sendChunk(sender, id, { content, role, done: false });
          }
        } catch (_) {}
      }
    }
    if (localProvider !== "ollama") {
      emitActivity(sender, id, "idle", "Completed", "Respuesta completada");
      sender.send("chat:end", id, false);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message, retryable: freeRouter.isRetryableError(undefined, e) };
  }
}

ipcMain.handle("chat:abort", (_, { id }) => {
  const entry = streams.get(id);
  if (entry) {
    entry.aborted = true;
    entry.controller.abort();
  }
  const pending = confirmPending.get(id);
  if (pending) pending.aborted = true;
  return { ok: true };
});

// ---------- IPC: agente multi-paso ----------
const confirmPending = new Map(); // id -> { resolve, reject, aborted, tool }
const agentSessions = new Map(); // id -> { messages, mode, workspace, iteration, model, baseUrl, apiKey }

function parseToolCalls(text) {
  // OpenAI-style tool_calls in content (rare in streaming) - try JSON blocks first
  const calls = [];
  const xmlRegex = /TOOL_CALL\s*\{\s*"name"\s*:\s*"([^"]+)"\s*,\s*"arguments"\s*:\s*(\{[\s\S]*?\})\s*\}\s*TOOL_CALL/g;
  let m;
  while ((m = xmlRegex.exec(text)) !== null) {
    try {
      calls.push({ name: m[1], arguments: JSON.parse(m[2]) });
    } catch (_) {}
  }
  return calls;
}

function stripToolCallBlocks(text) {
  if (typeof text !== "string") return "";
  return text.replace(/TOOL_CALL\{[\s\S]*?\}TOOL_CALL/g, "").trim();
}

function buildAgentMessages(systemPrompt, messages) {
  return sanitizeMessagesForProvider([
    { role: "system", content: systemPrompt },
    ...messages,
  ]);
}

async function callModelStream({ sender, id, model, baseUrl, apiKey, messages, signal, onChunk, endpointPath, maxTokens, gatewayMode }) {
  const ep = endpointPath || "/chat/completions";
  const url = new URL((baseUrl || "http://localhost:11434/v1").replace(/\/+$/, '') + ep).toString();
  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "Cache-Control": "no-cache",
  };
  if (gatewayMode) {
    headers["X-Vortex-Model"] = model;
    if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  } else if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }
  const body = { model: gatewayMode && !apiKey ? "auto_free" : model, messages, stream: true, temperature: 0.7, max_tokens: maxTokens || 4096 };

  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal });
  } catch (e) {
    return { ok: false, error: e.message };
  }
  if (!res.ok) {
    const txt = await res.text();
    return { ok: false, error: `HTTP ${res.status}: ${txt}`, status: res.status };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullContent = "";
  let fullRole = "";

  try {
    while (true) {
      if (signal.aborted) { return { ok: true, content: fullContent, role: fullRole, aborted: true }; }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (signal.aborted) { return { ok: true, content: fullContent, role: fullRole, aborted: true }; }
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const json = JSON.parse(payload);
          const choice = json.choices && json.choices[0];
          const delta = choice && choice.delta ? choice.delta : {};
          const content = delta.content || "";
          const role = delta.role || "";
          if (content) { fullContent += content; onChunk({ content, role, done: false }); }
          if (role) fullRole = role;
        } catch (_) {}
      }
    }
    return { ok: true, content: fullContent, role: fullRole };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

ipcMain.handle("chat:agent", async (event, { id, model, modelProfileId, messages, mode, workspace, useFree, tierPreference, autoApprove }) => {
  const sender = event.sender;
  const controller = new AbortController();
  streams.set(id, { controller, aborted: false });

  const cfg = readConfig();
  const modeKey = typeof mode === "string" ? mode.toLowerCase() : "ask";
  const modeConfig = getModeConfig(modeKey);
  if (!modeConfig) {
    sender.send("agent:error", id, `Modo "${mode}" no reconocido. Modos válidos: code, architect, plan, debug, orchestrator, ask.`);
    streams.delete(id);
    return { ok: false, error: "UNKNOWN_MODE" };
  }

  const modelProfile = modelProfileId ? cfg.models.find((m) => m.id === modelProfileId) : null;
  let baseUrl = modelProfile ? modelProfile.baseUrl : "";
  let apiKey = modelProfile ? modelProfile.apiKey || "" : "";
  let resolvedModel = model;
  let endpointPath = "/chat/completions";
  let maxTokens = 4096;
  let gatewayMode = false;

  if (useFree) {
    const vg = await freeRouter.resolveVortexGateway(cfg);
    if (vg) {
      resolvedModel = "auto_free";
      baseUrl = vg.url;
      apiKey = vg.partnerKey || "";
      endpointPath = "/gateway/ai/v1/chat/completions";
      maxTokens = vg.partnerKey ? 4096 : 2048;
      gatewayMode = true;
    } else {
      const sel = await freeRouter.selectFreeModelAsync(cfg);
      if (!sel.error) {
        resolvedModel = sel.model.id;
        baseUrl = sel.model.baseUrl;
        apiKey = sel.model.apiKey || sel.model.partnerKey || "";
      }
    }
  }

  const session = {
    messages: [...messages],
    mode: modeKey,
    workspace: workspace || currentWorkspace,
    iteration: 0,
    model: resolvedModel, baseUrl, apiKey,
    endpointPath, maxTokens, gatewayMode,
    useFree: !!useFree,
    tierPreference: tierPreference || 1,
    autoApprove: autoApprove === true,
  };
  agentSessions.set(id, session);

  emitActivity(sender, id, "thinking", "Thinking", "Analizando solicitud y seleccionando modelo...");

  (async () => {
    let streamEnded = false;
    try {
      while (session.iteration < MAX_ITERATIONS) {
        session.iteration++;
        const systemPrompt = systemPromptForMode(session.mode, { workspacePath: session.workspace });
        const agentMessages = buildAgentMessages(systemPrompt, session.messages);

        const result = await callModelStream({
          sender, id,
          model: session.model, baseUrl: session.baseUrl, apiKey: session.apiKey,
          messages: agentMessages, signal: controller.signal,
          onChunk: (chunk) => {
            if (chunk.content) {
              notifyStreamingOnce(sender, id);
              const filtered = stripToolCallBlocks(chunk.content);
              if (filtered) sender.send("agent:chunk", id, filtered);
            }
          },
          endpointPath: session.endpointPath,
          maxTokens: session.maxTokens,
          gatewayMode: session.gatewayMode,
        });

        if (result.aborted) break;
        if (!result.ok) {
          const status = result.status;
          const retryable = status && [401, 403, 404, 429, 500, 502, 503].includes(status);
          if (retryable && session.useFree) {
            freeRouter.markCoolDown(session.model);
            const localPool = await freeRouter.buildLocalPoolAsync(cfg);
            const localSel = freeRouter.selectLocalModelAsync(localPool);
            if (!localSel.error) {
              session.model = localSel.model.modelId || localSel.model.id;
              session.baseUrl = localSel.model.baseUrl;
              session.apiKey = localSel.model.apiKey || "";
              session.endpointPath = "/chat/completions";
              session.maxTokens = 4096;
              session.gatewayMode = false;
            } else {
              const sel = await freeRouter.selectFreeModelAsync(cfg);
              if (!sel.error) {
                session.model = sel.model.id;
                session.baseUrl = sel.model.baseUrl;
                session.apiKey = sel.model.apiKey || sel.model.partnerKey || "";
                session.endpointPath = sel.model.provider === "vortex_gateway" ? "/gateway/ai/v1/chat/completions" : "/chat/completions";
                session.maxTokens = sel.model.provider === "vortex_gateway" ? 2048 : 4096;
                session.gatewayMode = sel.model.provider === "vortex_gateway";
              } else {
                emitActivity(sender, id, "error", "Error", "Sin proveedor disponible");
                sender.send("agent:error", id, result.error);
                streamEnded = true;
                break;
              }
            }
            continue;
          }
          emitActivity(sender, id, "error", "Error", "Fallo del modelo");
          sender.send("agent:error", id, result.error);
          streamEnded = true;
          break;
        }

        if (controller.signal.aborted) break;

        const toolCalls = parseToolCalls(result.content);
        if (toolCalls.length === 0) {
          const cleanContent = stripToolCallBlocks(result.content);
          if (cleanContent.trim()) {
            session.messages.push({ role: result.role || "assistant", content: cleanContent });
          }
          if (session.mode === "plan") {
            emitActivity(sender, id, "idle", "Completed", "Plan generado");
            sender.send("agent:plan", id, cleanContent);
          } else {
            emitActivity(sender, id, "idle", "Completed", "Respuesta completada");
            sender.send("agent:end", id, false);
          }
          streamEnded = true;
          agentSessions.delete(id);
          streams.delete(id);
          return;
        }

        for (const call of toolCalls) {
          if (controller.signal.aborted) break;
          emitActivity(sender, id, "running", "Running", toolDetail(call.name, call.arguments));
          sender.send("agent:tool_call", id, call.name, call.arguments);

          const needsApproval = !session.autoApprove && !isReadOnlyTool(call.name);
          if (needsApproval) {
            const pending = { resolve: null, reject: null, aborted: false, tool: call };
            const p = new Promise((res, rej) => { pending.resolve = res; pending.reject = rej; });
            confirmPending.set(id, pending);
            emitActivity(sender, id, "waiting", "Waiting approval", "Esperando confirmación para " + String(call.name || "herramienta"));
            sender.send("agent:tool_confirm", id, call.name, call.arguments);
            const timeoutId = setTimeout(() => {
              pending.aborted = true;
              pending.reject(new Error("Tiempo de espera agotado para aprobación de herramienta"));
            }, 120000);
            try {
              await p;
            } catch (_) {
              // Rejected by user or timeout
            } finally {
              clearTimeout(timeoutId);
              confirmPending.delete(id);
            }
            if (pending.aborted) {
              emitActivity(sender, id, "cancelled", "Cancelled", "Operación cancelada");
              sender.send("agent:end", id, true);
              agentSessions.delete(id);
              streams.delete(id);
              return;
            }
          }

          const toolResult = executeTool(call.name, call.arguments, session.workspace, session.mode);
          sender.send("agent:tool_result", id, call.name, toolResult);
          session.messages.push({ role: "assistant", content: `TOOL_CALL{"name":"${call.name}","arguments":${JSON.stringify(call.arguments)}}TOOL_CALL` });
          const sessionToolText = (() => { try { return typeof toolResult === "string" ? toolResult : JSON.stringify(toolResult); } catch (_) { return String(toolResult); } })();
          session.messages.push({ role: "user", content: `Resultado de herramienta (${call.name}):\n${sessionToolText}` });
        }
      }

      if (!streamEnded) {
        emitActivity(sender, id, "idle", "Completed", "Respuesta completada");
        sender.send("agent:end", id, false);
        streamEnded = true;
      }
    } catch (e) {
      if (!streamEnded) {
        emitActivity(sender, id, "error", "Error", e.message);
        sender.send("agent:error", id, e.message);
        streamEnded = true;
      }
    } finally {
      agentSessions.delete(id);
      streams.delete(id);
    }
  })();

  return { ok: true };
});

ipcMain.handle("chat:agent:confirm", (_, { id, approved }) => {
  const pending = confirmPending.get(id);
  if (!pending) return { ok: false, error: "No hay confirmación pendiente" };
  pending.aborted = !approved;
  if (approved) pending.resolve();
  else pending.reject(new Error("Rechazado por el usuario"));
  return { ok: true };
});

ipcMain.handle("chat:agent:approve", async (event, { id, plan }) => {
  const sender = event.sender;
  const session = agentSessions.get(id);
  if (!session) {
    const cfg = readConfig();
    const active = cfg.models.find((m) => m.id === cfg.activeModelId) || {};
    agentSessions.set(id, {
      messages: [{ role: "user", content: plan }],
      mode: "code",
      workspace: currentWorkspace,
      iteration: 0,
      model: active.models?.[active.activeModel] || "",
      baseUrl: active.baseUrl || "",
      apiKey: active.apiKey || "",
      endpointPath: "/chat/completions",
      maxTokens: 4096,
      gatewayMode: false,
      useFree: false,
      tierPreference: 1,
      autoApprove: true,
    });
  } else {
    session.mode = "code";
    session.messages.push({ role: "user", content: `PLAN APROBADO:\n${plan}` });
  }

  // Re-run the agent loop for this id
  const s = agentSessions.get(id);
  const controller = new AbortController();
  streams.set(id, { controller, aborted: false });

  (async () => {
    let streamEnded = false;
    emitActivity(sender, id, "thinking", "Thinking", "Ejecutando plan aprobado...");
    try {
      while (s.iteration < MAX_ITERATIONS) {
        s.iteration++;
        const systemPrompt = systemPromptForMode("code", { workspacePath: s.workspace });
        const agentMessages = buildAgentMessages(systemPrompt, s.messages);

        const result = await callModelStream({
          sender, id,
          model: s.model, baseUrl: s.baseUrl, apiKey: s.apiKey,
          messages: agentMessages, signal: controller.signal,
          onChunk: (chunk) => {
            if (chunk.content) {
              notifyStreamingOnce(sender, id);
              const filtered = stripToolCallBlocks(chunk.content);
              if (filtered) sender.send("agent:chunk", id, filtered);
            }
          },
          endpointPath: s.endpointPath,
          maxTokens: s.maxTokens,
          gatewayMode: s.gatewayMode,
        });

        if (result.aborted) break;
        if (!result.ok) {
          emitActivity(sender, id, "error", "Error", "Fallo del modelo");
          sender.send("agent:error", id, result.error);
          streamEnded = true;
          break;
        }

        if (controller.signal.aborted) break;
        const toolCalls = parseToolCalls(result.content);
        if (toolCalls.length === 0) {
          const cleanContent = stripToolCallBlocks(result.content);
          if (cleanContent.trim()) {
            s.messages.push({ role: result.role || "assistant", content: cleanContent });
          }
          emitActivity(sender, id, "idle", "Completed", "Respuesta completada");
          sender.send("agent:end", id, false);
          streamEnded = true;
          agentSessions.delete(id);
          streams.delete(id);
          return;
        }

        for (const call of toolCalls) {
          if (controller.signal.aborted) break;
          emitActivity(sender, id, "running", "Running", toolDetail(call.name, call.arguments));
          sender.send("agent:tool_call", id, call.name, call.arguments);

          const needsApproval = !s.autoApprove && !isReadOnlyTool(call.name);
          if (needsApproval) {
            const pending = { resolve: null, reject: null, aborted: false, tool: call };
            const p = new Promise((res, rej) => { pending.resolve = res; pending.reject = rej; });
            confirmPending.set(id, pending);
            emitActivity(sender, id, "waiting", "Waiting approval", "Esperando confirmación para " + String(call.name || "herramienta"));
            sender.send("agent:tool_confirm", id, call.name, call.arguments);
            const timeoutId = setTimeout(() => {
              pending.aborted = true;
              pending.reject(new Error("Tiempo de espera agotado para aprobación de herramienta"));
            }, 120000);
            try {
              await p;
            } catch (_) {
              // Rejected by user or timeout
            } finally {
              clearTimeout(timeoutId);
              confirmPending.delete(id);
            }
            if (pending.aborted) {
              sender.send("agent:end", id, true);
              agentSessions.delete(id);
              streams.delete(id);
              return;
            }
          }

          const toolResult = executeTool(call.name, call.arguments, s.workspace, s.mode);
          sender.send("agent:tool_result", id, call.name, toolResult);
          s.messages.push({ role: "assistant", content: `TOOL_CALL{"name":"${call.name}","arguments":${JSON.stringify(call.arguments)}}TOOL_CALL` });
          const approveToolText = (() => { try { return typeof toolResult === "string" ? toolResult : JSON.stringify(toolResult); } catch (_) { return String(toolResult); } })();
          s.messages.push({ role: "user", content: `Resultado de herramienta (${call.name}):\n${approveToolText}` });
        }
      }
      if (!streamEnded) {
        emitActivity(sender, id, "idle", "Completed", "Respuesta completada");
        sender.send("agent:end", id, false);
        streamEnded = true;
      }
    } catch (e) {
      if (!streamEnded) {
        emitActivity(sender, id, "error", "Error", e.message);
        sender.send("agent:error", id, e.message);
        streamEnded = true;
      }
    } finally {
      agentSessions.delete(id);
      streams.delete(id);
    }
  })();

  return { ok: true };
});

// ---------- IPC: sesiones ----------
ipcMain.handle("session:list", () => {
  const cfg = readConfig();
  return (cfg.sessions || []).map((s) => {
    let workspace = s.workspace || null;
    if (!workspace) {
      try {
        const record = JSON.parse(fs.readFileSync(sessionPath(s.id), "utf8"));
        workspace = record.workspace || null;
      } catch (_) {}
    }
    return { id: s.id, title: s.title, updatedAt: s.updatedAt, workspace };
  });
});

ipcMain.handle("session:get", (_, id) => {
  try {
    const raw = fs.readFileSync(sessionPath(id), "utf8");
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
});

ipcMain.handle("session:save", (_, session) => {
  const id = session.id || makeId();
  const record = {
    id,
    title: session.title || "Nueva sesi\u00f3n",
    updatedAt: session.updatedAt || Date.now(),
    messages: session.messages || [],
    workspace: normalizeWorkspaceKey(session.workspace) || null,
  };
  fs.writeFileSync(sessionPath(id), JSON.stringify(record, null, 2), "utf8");

  const cfg = readConfig();
  const existing = cfg.sessions.findIndex((s) => s.id === id);
  const entry = { id, title: record.title, updatedAt: record.updatedAt, workspace: record.workspace };
  if (existing >= 0) cfg.sessions[existing] = entry;
  else cfg.sessions.unshift(entry);
  writeConfig(cfg);
  return { id, ok: true };
});

ipcMain.handle("session:delete", (_, id) => {
  try { fs.unlinkSync(sessionPath(id)); } catch (_) {}
  const cfg = readConfig();
  cfg.sessions = cfg.sessions.filter((s) => s.id !== id);
  writeConfig(cfg);
  return { ok: true };
});

ipcMain.handle("session:rename", (_, { id, title }) => {
  if (typeof title !== "string") return { ok: false, error: "Título inválido" };
  const safeTitle = title.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 80);
  if (!safeTitle) return { ok: false, error: "Título vacío" };
  try {
    const record = JSON.parse(fs.readFileSync(sessionPath(id), "utf8"));
    record.title = safeTitle;
    record.updatedAt = Date.now();
    fs.writeFileSync(sessionPath(id), JSON.stringify(record, null, 2), "utf8");
  } catch (_) {
    return { ok: false, error: "Sesión no encontrada" };
  }
  const cfg = readConfig();
  const entry = cfg.sessions.find((s) => s.id === id);
  if (entry) {
    entry.title = safeTitle;
    entry.updatedAt = Date.now();
    writeConfig(cfg);
  }
  return { ok: true, title: safeTitle };
});

ipcMain.handle("session:export", async (_, { id }) => {
  try {
    const record = JSON.parse(fs.readFileSync(sessionPath(id), "utf8"));
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: `VORTEX-${record.title.replace(/[^a-z0-9]/gi, "_")}.md`,
      filters: [{ name: "Markdown", extensions: ["md"] }],
      title: "Exportar chat",
    });
    if (canceled) return { ok: false, error: "Cancelado" };
    const lines = [`# ${record.title}`, "", `Exportado: ${new Date(record.updatedAt).toISOString()}`, ""];
    (record.messages || []).forEach((m) => {
      lines.push(`## ${m.role}`, "", m.content, "");
    });
    fs.writeFileSync(filePath, lines.join("\n"), "utf8");
    return { ok: true, path: filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- IPC: chats:create ----------
ipcMain.handle("chats:create", async (_, { title, workspacePath }) => {
  const id = makeId();
  const now = Date.now();
  const session = {
    id,
    title: String(title || "Nuevo chat").trim() || "Nuevo chat",
    updatedAt: now,
    messages: [],
    workspace: normalizeWorkspaceKey(workspacePath) || null,
  };
  const record = {
    id,
    title: session.title,
    updatedAt: session.updatedAt,
    messages: [],
    workspace: session.workspace,
  };
  fs.writeFileSync(sessionPath(id), JSON.stringify(record, null, 2), "utf8");
  const cfg = readConfig();
  const existing = cfg.sessions.findIndex((s) => s.id === id);
  const entry = { id, title: record.title, updatedAt: record.updatedAt, workspace: record.workspace };
  if (existing >= 0) cfg.sessions[existing] = entry;
  else cfg.sessions.unshift(entry);
  writeConfig(cfg);
  return { id, ok: true };
});

// ---------- IPC: workspace ----------
ipcMain.handle("workspace:open", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"],
    title: "Seleccionar carpeta del workspace",
  });
  if (result.canceled) return null;
  currentWorkspace = result.filePaths[0];
  return currentWorkspace;
});

// ---------- IPC: workspaces (proyectos del sidebar) ----------
ipcMain.handle("workspace:list", () => {
  const cfg = readConfig();
  const wsList = (cfg.workspaces || []).map((w) => ({
    id: w.id,
    name: w.name,
    path: w.path,
    active: currentWorkspace === w.path,
  }));
  return wsList;
});

ipcMain.handle("workspace:add", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"],
    title: "Abrir carpeta como proyecto",
  });
  if (result.canceled) return null;
  const wsPath = result.filePaths[0];
  const wsName = wsPath.split(/[\\/]/).filter(Boolean).pop() || wsPath;
  const wsId = `ws-${makeId()}`;
  currentWorkspace = wsPath;
  const cfg = readConfig();
  cfg.workspaces = cfg.workspaces || [];
  if (!cfg.workspaces.some((w) => w.path === wsPath)) {
    cfg.workspaces.push({ id: wsId, name: wsName, path: wsPath });
  } else {
    cfg.workspaces = cfg.workspaces.map((w) => (w.path === wsPath ? { ...w, name: wsName, active: true } : w));
  }
  writeConfig(cfg);
  return { id: wsId, name: wsName, path: wsPath, active: true };
});

ipcMain.handle("workspace:remove", (_, { id }) => {
  const cfg = readConfig();
  cfg.workspaces = (cfg.workspaces || []).filter((w) => w.id !== id);
  if (currentWorkspace && !(cfg.workspaces || []).some((w) => w.path === currentWorkspace)) {
    currentWorkspace = null;
  }
  writeConfig(cfg);
  return { ok: true };
});

ipcMain.handle("workspace:setActive", (_, { path: wsPath }) => {
  currentWorkspace = wsPath || null;
  return { ok: true, activeWorkspace: currentWorkspace };
});

// ---------- IPC: controles de ventana ----------
ipcMain.handle("window:minimize", () => mainWindow && mainWindow.minimize());
ipcMain.handle("window:maximize", () => {
  if (!mainWindow) return;
  mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
});
ipcMain.handle("window:close", () => mainWindow && mainWindow.close());

ipcMain.handle("shell:openExternal", async (_, url) => {
  await shell.openExternal(url);
});

// ---------- IPC: update background download ----------
ipcMain.handle("update:startBackgroundDownload", async (_, opts) => {
  const url = String(opts?.url || "");
  if (!/^https:\/\/github\.com\/yurgenmasso\/vortex-gravity\/releases\/download\//.test(url)) {
    return { ok: false, error: "URL no permitida" };
  }
  try {
    const res = await fetch(url);
    if (!res.ok) return { ok: false, error: "Descarga fallida" };
    const buf = Buffer.from(await res.arrayBuffer());
    const tmp = path.join(app.getPath("temp"), "vortex-update.exe");
    fs.writeFileSync(tmp, buf);
    if (mainWindow) mainWindow.webContents.send("update:ready", { path: tmp });
    return { ok: true, path: tmp };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("update:installForegroundUpdate", async (_, opts) => {
  const url = String(opts?.url || "");
  if (!/^https:\/\/github\.com\/yurgenmasso\/vortex-gravity\/releases\/download\//.test(url)) {
    return { ok: false, error: "URL no permitida" };
  }
  try {
    const res = await fetch(url);
    if (!res.ok) return { ok: false, error: "Descarga fallida" };
    const buf = Buffer.from(await res.arrayBuffer());
    const tmp = path.join(app.getPath("temp"), "vortex-update-fg.exe");
    fs.writeFileSync(tmp, buf);
    if (mainWindow) mainWindow.webContents.send("update:ready", { path: tmp });
    return { ok: true, path: tmp };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- IPC: clipboard write-only ----------
ipcMain.handle("clipboard:writeText", async (_, text) => {
  if (typeof text !== "string") return { ok: false, error: "Texto requerido" };
  if (text.length > 2_000_000) return { ok: false, error: "Texto demasiado largo" };
  try {
    clipboard.writeText(text);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- IPC: audio transcribe (Whisper via Groq/OpenAI) ----------
ipcMain.handle("audio:transcribe", async (_, { audioBase64, mimeType }) => {
  try {
    const cfg = readConfig();
    // Buscar perfil Groq o OpenAI con llave configurada
    const groqProfile = cfg.models.find((m) => m.provider === "groq" && m.apiKey);
    const openaiProfile = cfg.models.find((m) => m.provider === "openai" && m.apiKey);
    const profile = groqProfile || openaiProfile;
    if (!profile) {
      return { ok: false, error: "No hay llave API de Groq ni OpenAI configurada. El dictado por voz requiere una llave de Groq (gratis/rápida) o OpenAI." };
    }

    const isGroq = profile.provider === "groq";
    const url = isGroq
      ? "https://api.groq.com/openai/v1/audio/transcriptions"
      : "https://api.openai.com/v1/audio/transcriptions";
    const model = isGroq ? "whisper-large-v3-turbo" : "whisper-1";

    const formData = new FormData();
    const audioBuffer = Buffer.from(audioBase64, "base64");
    const blob = new Blob([audioBuffer], { type: mimeType || "audio/webm" });
    formData.append("file", blob, "recording.webm");
    formData.append("model", model);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${profile.apiKey}` },
      body: formData,
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) {
      const txt = await res.text();
      return { ok: false, error: `HTTP ${res.status}: ${txt}` };
    }
    const data = await res.json();
    return { ok: true, text: data.text || "" };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- IPC: Auto Free Router ----------
ipcMain.handle("free:status", async (_, { tierPreference = 1 } = {}) => {
  const cfg = readConfig();
  const pool = await freeRouter.buildPoolAsync(cfg);
  const status = {
    ok: true,
    pool: pool.map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      tier: m.tier,
      cooledDown: !freeRouter.isCooledDown(m.id),
      source: m.source,
    })),
    coolDown: {},
    sessionTokenUsage: 0,
    sessionTokenLimit: 0,
    selected: null,
  };
  const selection = await freeRouter.selectFreeModelAsync(cfg);
  if (!selection.error) {
    status.selected = { model: selection.model.id, tier: selection.tier, reason: selection.reason };
  } else {
    status.selected = { error: selection.error };
  }
  // Auto Free listo (cero-config) cuando hay al menos un proveedor $0 disponible.
  status.hasFreeProvider = !selection.error || pool.length > 0;
  for (const [id, entry] of freeRouter.coolDown) {
    status.coolDown[id] = entry.until;
  }
  return status;
});

ipcMain.handle("free:refresh", async () => {
  try {
    const models = await freeRouter.fetchOpenRouterModels();
    const freeModels = models.filter((m) => freeRouter.isFreeModel(m));
    return { ok: true, models: freeModels.map((m) => ({ id: m.id, name: m.name || m.id, tier: freeRouter.classifyTier(m.id) })) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("free:select", async (_, { tierPreference = 1 } = {}) => {
  const cfg = readConfig();
  const selection = await freeRouter.selectFreeModelAsync(cfg);
  if (selection.error) return { ok: false, error: selection.error };
  return { ok: true, model: { id: selection.model.id, name: selection.model.name, provider: selection.model.provider, tier: selection.tier, baseUrl: selection.model.baseUrl, apiKey: selection.model.apiKey || selection.model.partnerKey || "" } };
});

// ---------- IPC: Vortex Gateway (malla autónoma) ----------
ipcMain.handle("vortex:connect", async (_, { serverUrl, partnerKey }) => {
  try {
    if (!serverUrl) return { ok: false, error: "URL del servidor requerida" };
    const url = new URL(serverUrl);
    if (!isAllowedVortexHost(url.toString())) {
      return { ok: false, error: "Host no permitido. Usa http://127.0.0.1:9000, http://localhost:9000, https://*.vortexcore.space o https://*.trycloudflare.com" };
    }
    const cfg = readConfig();
    cfg.vortexGateway = {
      serverUrl: url.toString(),
      partnerKeyEncrypted: encryptApiKey(partnerKey || ""),
      connectedAt: Date.now(),
    };
    writeConfig(cfg);
    return { ok: true, serverUrl: cfg.vortexGateway.serverUrl };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("vortex:disconnect", (_) => {
  try {
    const cfg = readConfig();
    cfg.vortexGateway = { serverUrl: "", partnerKeyEncrypted: "", connectedAt: 0 };
    writeConfig(cfg);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("vortex:status", (_) => {
  const cfg = readConfig();
  const vg = cfg.vortexGateway;
  const publicAvailable = freeRouter.resolveVortexGateway
    ? freeRouter.resolveVortexGateway(cfg) !== null
    : false;
  return {
    ok: true,
    connected: !!vg && !!vg.serverUrl && !!vg.partnerKeyEncrypted,
    publicAvailable,
    serverUrl: vg ? vg.serverUrl : null,
    connectedAt: vg ? vg.connectedAt : 0,
  };
});

ipcMain.handle("vortex:models", async (_) => {
  const cfg = readConfig();
  const vg = getVortexGatewayProfile(cfg);
  if (!vg || !vg.partnerKey) {
    return { ok: false, error: "Vortex Gateway no conectado" };
  }
  try {
    const models = await freeRouter.fetchVortexGatewayModels(vg.serverUrl, vg.partnerKey);
    return { ok: true, models };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- IPC: billing:openProvider (pasarela oficial de pago) ----------
const BILLING_WHITELIST = Object.freeze({
  openrouter: "https://openrouter.ai/settings/credits",
  groq: "https://console.groq.com/settings/billing",
  gemini: "https://console.cloud.google.com/billing",
  google_aistudio: "https://aistudio.google.com/app/apikey",
});

function isOfficialBillingUrl(providerId, url) {
  if (!providerId || typeof providerId !== "string") return false;
  const official = BILLING_WHITELIST[providerId];
  if (!official) return false;
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && u.href === official;
  } catch (_) {
    return false;
  }
}

ipcMain.handle("billing:openProvider", async (_, providerId) => {
  try {
    const official = BILLING_WHITELIST[providerId];
    if (!official) {
      return { ok: false, error: "Proveedor de pago no válido" };
    }
    await shell.openExternal(official);
    return { ok: true, url: official };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- IPC: local LLM discovery ----------
ipcMain.handle("local:discover", async (_, { customLocalUrl } = {}) => {
  try {
    const models = await freeRouter.discoverClientLocalModels(customLocalUrl || "");
    return { ok: true, models: models.map((m) => ({ id: m.modelId || m.id, name: m.name, provider: m.localProvider || m.provider, baseUrl: m.baseUrl })) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("local:models", async (_) => {
  try {
    const cfg = readConfig();
    const pool = await freeRouter.buildLocalPoolAsync(cfg);
    return { ok: true, models: pool.map((m) => ({ id: m.modelId || m.id, name: m.name, provider: m.localProvider || m.provider, baseUrl: m.baseUrl, tier: m.tier })) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- IPC: Files (árbol, leer, escribir) ----------
function walkDir(dir, base) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { return []; }
  const out = [];
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".") continue;
    if (e.name === "node_modules") continue;
    const full = path.join(dir, e.name);
    const rel = path.join(base, e.name);
    if (e.isDirectory()) {
      out.push({ name: e.name, path: rel, type: "dir", children: walkDir(full, rel) });
    } else {
      out.push({ name: e.name, path: rel, type: "file" });
    }
  }
  out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
  return out;
}

ipcMain.handle("files:tree", (_, workspace) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  return { ok: true, tree: walkDir(ws, ".") };
});

ipcMain.handle("files:read", async (_, { workspace, filePath }) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  const safe = resolveSafe(ws, filePath);
  if (!safe.ok) return { ok: false, error: "Ruta fuera del workspace" };
  try {
    const content = fs.readFileSync(safe.resolved, "utf8");
    return { ok: true, content };
  } catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle("files:write", async (_, { workspace, filePath, content }) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  const safe = resolveSafe(ws, filePath);
  if (!safe.ok) return { ok: false, error: "Ruta fuera del workspace" };
  try {
    fs.mkdirSync(path.dirname(safe.resolved), { recursive: true });
    fs.writeFileSync(safe.resolved, content, "utf8");
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
});

// ---------- IPC: Terminal ----------
const terminalProcs = new Map(); // id -> { proc, chunks: string[] }

ipcMain.handle("terminal:spawn", (_, { id, workspace, shell: sh = "powershell.exe" }) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  if (terminalProcs.has(id)) return { ok: false, error: "Terminal ya existe" };
  const proc = require("node:child_process").spawn(sh, [], { cwd: ws, shell: true });
  const chunks = [];
  proc.stdout.on("data", (d) => chunks.push(d.toString()));
  proc.stderr.on("data", (d) => chunks.push(d.toString()));
  proc.on("close", () => terminalProcs.delete(id));
  terminalProcs.set(id, { proc, chunks, shell: sh });
  return { ok: true, id };
});

ipcMain.handle("terminal:send", (_, { id, data }) => {
  const t = terminalProcs.get(id);
  if (!t) return { ok: false, error: "Terminal no encontrada" };
  t.proc.stdin.write(data);
  return { ok: true };
});

ipcMain.handle("terminal:kill", (_, { id }) => {
  const t = terminalProcs.get(id);
  if (!t) return { ok: false, error: "Terminal no encontrada" };
  try { t.proc.kill(); } catch (_) {}
  terminalProcs.delete(id);
  return { ok: true };
});

ipcMain.handle("terminal:read", (_, { id }) => {
  const t = terminalProcs.get(id);
  if (!t) return { ok: false, error: "Terminal no encontrada" };
  const out = t.chunks.join("");
  t.chunks = [];
  return { ok: true, output: out };
});

// ---------- IPC: Changes ----------
ipcMain.handle("changes:list", (_, workspace) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  try {
    const out = execFileSync("git", ["status", "--porcelain"], { cwd: ws, encoding: "utf8", timeout: 5000, maxBuffer: 2 * 1024 * 1024 });
    const files = [];
    for (const line of String(out).split("\n")) {
      if (!line.trim()) continue;
      const statusXY = line.slice(0, 2);
      let filePath = line.slice(3);
      // Manejo de renombrados: "R  old -> new"
      if (statusXY.trim() === "R" && filePath.includes(" -> ")) {
        filePath = filePath.split(" -> ").pop().trim();
      }
      if (filePath.startsWith('"')) {
        try { filePath = JSON.parse(filePath); } catch (_) {}
      }
      files.push({ path: filePath, status: statusXY.trim() });
    }
    return { ok: true, files };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("changes:diff", async (_, { workspace, filePath }) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  const safe = resolveSafe(ws, filePath);
  if (!safe.ok) return { ok: false, error: "Ruta fuera del workspace" };
  try {
    let diff = "";
    try { diff = execFileSync("git", ["diff", "--", filePath], { cwd: ws, encoding: "utf8", timeout: 5000, maxBuffer: 2 * 1024 * 1024 }); }
    catch (_) { diff = "(no hay historial git o archivo no versionado)"; }
    return { ok: true, diff };
  } catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle("changes:branch", (_, workspace) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  try {
    const branch = execFileSync("git", ["branch", "--show-current"], { cwd: ws, encoding: "utf8", timeout: 5000, maxBuffer: 2 * 1024 * 1024 });
    return { ok: true, branch: String(branch).trim() || "—" };
  } catch (_) {
    return { ok: true, branch: "—" };
  }
});

// ---------- IPC: Proveedores y entorno ----------
ipcMain.handle("providers:save", (_, { provider, baseUrl, apiKey, modelId, name }) => {
  try {
    const cfg = readConfig();
    let existing = cfg.models.find((m) => m.provider === provider && (m.name || m.id) === (name || provider));
    const model = {
      id: existing ? existing.id : `${provider}-${makeId()}`,
      name: name || provider,
      provider,
      baseUrl: baseUrl || "",
      apiKey: apiKey || "",
      models: [],
      activeModel: modelId || null,
    };
    if (existing) {
      Object.assign(existing, model);
    } else {
      cfg.models.push(model);
    }
    writeConfig(cfg);
    return { ok: true, model: { id: model.id, name: model.name, provider: model.provider, hasKey: !!apiKey, activeModel: model.activeModel } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("providers:test", async (_, { provider, baseUrl, apiKey }) => {
  try {
    const res = await ipcTestProvider(provider, baseUrl, apiKey);
    return res;
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("providers:removeKey", (_, { provider, name }) => {
  try {
    const cfg = readConfig();
    const target = name || provider;
    cfg.models = cfg.models.filter((m) => !(m.provider === provider && (m.name || m.id) === target));
    if (cfg.activeModelId && cfg.models.every((m) => m.id !== cfg.activeModelId)) cfg.activeModelId = null;
    writeConfig(cfg);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("env:detect", () => {
  const results = [];
  try {
    let out;
    try { out = execFileSync("where", ["python"], { encoding: "utf8", timeout: 4000, maxBuffer: 2 * 1024 * 1024 }); }
    catch (_) { out = ""; }
    for (const line of String(out).split("\n")) {
      if (line.trim()) results.push({ kind: "python", name: "python", path: line.trim() });
    }
  } catch (_) {}
  try {
    let cwd = currentWorkspace || process.cwd();
    let venv = "";
    try { venv = execFileSync("where", [".venv\\Scripts\\python.exe"], { cwd, encoding: "utf8", timeout: 4000, maxBuffer: 2 * 1024 * 1024 }); }
    catch (_) { venv = ""; }
    if (venv.trim()) results.push({ kind: "venv", name: ".venv (proyecto)", path: venv.trim().split("\n")[0] });
  } catch (_) {}
  try {
    let out;
    try { out = execFileSync("conda", ["info", "--envs"], { encoding: "utf8", timeout: 4000, maxBuffer: 2 * 1024 * 1024 }); }
    catch (_) { out = ""; }
    for (const line of String(out).split("\n")) {
      const m = line.trim().match(/^(\S+)\s+\*?\s+(.+)$/);
      if (m) results.push({ kind: "conda", name: m[1], path: m[2] });
    }
  } catch (_) {}
  return { ok: true, envs: results };
});

ipcMain.handle("ollama:listModels", async () => {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch("http://127.0.0.1:11434/api/tags", { headers: { Accept: "application/json" }, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    return { ok: true, models: (data.models || []).map((m) => ({ name: m.name, id: m.name })) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

async function ipcTestProvider(provider, baseUrl, apiKey) {
  const testUrl = new URL((baseUrl || "http://localhost:11434/v1").replace(/\/+$/, '') + "/models").toString();
  if (!isAllowedHost(testUrl)) return { ok: false, error: "Host no permitido en lista blanca" };
  const headers = { Accept: "application/json" };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(testUrl, { headers, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, error: e.message };
  }
}

// ---------- IPC: Notebook (celdas Markdown / código) ----------
const NOTEBOOK_FILES = [".vortex-notebook.json", ".ipynb"];

function resolveNotebookPath(ws, filePath) {
  const safe = resolveSafe(ws, filePath);
  if (!safe.ok) return { ok: false, error: "Ruta fuera del proyecto" };
  const base = path.basename(safe.resolved);
  if (base !== ".vortex-notebook.json" && !base.endsWith(".ipynb")) {
    return { ok: false, error: "Archivo de cuaderno no válido" };
  }
  return safe;
}

ipcMain.handle("notebook:list", (_, workspace) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  const found = [];
  try {
    const entries = fs.readdirSync(ws, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && (e.name === ".vortex-notebook.json" || e.name.endsWith(".ipynb"))) {
        found.push(e.name);
      }
    }
  } catch (_) {}
  return { ok: true, files: found };
});

ipcMain.handle("notebook:read", async (_, { workspace, filePath }) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  const safe = resolveNotebookPath(ws, filePath || ".vortex-notebook.json");
  if (!safe.ok) return safe;
  try {
    const content = fs.readFileSync(safe.resolved, "utf8");
    return { ok: true, content };
  } catch (e) {
    if (e.code === "ENOENT") return { ok: true, content: "{}" };
    return { ok: false, error: e.message };
  }
});

ipcMain.handle("notebook:write", async (_, { workspace, filePath, content }) => {
  const ws = workspace || currentWorkspace;
  if (!ws) return { ok: false, error: "Sin workspace" };
  const safe = resolveNotebookPath(ws, filePath || ".vortex-notebook.json");
  if (!safe.ok) return safe;
  try {
    fs.mkdirSync(path.dirname(safe.resolved), { recursive: true });
    fs.writeFileSync(safe.resolved, content, "utf8");
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
});

const { pathToFileURL } = require("node:url");

function isPackaged() {
  return app.isPackaged || process.env.NODE_ENV === "production";
}

function resourcesAssetsDir() {
  return path.join(process.resourcesPath, "assets");
}

function resourcesMonacoDir() {
  return path.join(process.resourcesPath, "monaco", "vs");
}

function devAssetsDir() {
  return path.join(__dirname, "..", "assets");
}

ipcMain.handle("asset:getUrl", (_, name) => {
  const dir = isPackaged() ? resourcesAssetsDir() : devAssetsDir();
  return pathToFileURL(path.join(dir, name)).href;
});

ipcMain.handle("asset:getMonacoBaseUrl", () => {
  const dir = isPackaged() ? resourcesMonacoDir() : path.join(__dirname, "..", "..", "node_modules", "monaco-editor", "min", "vs");
  return pathToFileURL(dir).href + "/";
});
