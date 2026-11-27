import { initChat, setConfig, loadSession, newSession, createErrorMessage } from "./chat.js";
import { openModelManager } from "./models.js";
import { initTabs } from "./tabs.js";

const ogApi = window.ogApi;

const $ = (id) => document.getElementById(id);
const sidebar = $("sidebar");
const settingsBtn = $("sb-settings");
const newSessionBtn = $("new-session");
const wsAdd = $("ws-add");
const wsChip = $("ws-chip");
const sessionList = $("session-list");
const modelConfigBtn = $("cb-model-config");
const updateBar = $("update-bar");
const updateMsg = $("update-msg");
const updateDescBtn = $("update-desc");
const updateCloseBtn = $("update-close");

let config = null;
let sessions = [];

window._refreshSessions = renderSessionList;

async function boot() {
  try {
    config = await ogApi.config.get();
  } catch (e) {
    config = { theme: "claro", activeModelId: null, models: [], sessions: [] };
  }

  applyTheme(config.theme || "claro");
  setConfig(config);
  await loadSessions();

  settingsBtn?.addEventListener("click", () => openModelManager(ogApi, onConfigChange));
  modelConfigBtn?.addEventListener("click", () => openModelManager(ogApi, onConfigChange));
  newSessionBtn?.addEventListener("click", () => createNewChat());
  wsAdd?.addEventListener("click", async () => {
    const path = await ogApi.workspace.open();
    if (path) {
      wsChip.textContent = path.split(/[\\/]/).pop();
      wsChip.title = path;
    }
  });

  initChat(ogApi);
  initTabs();

  ;(async () => {
    try {
      const [markUrl, logoUrl] = await Promise.all([
        ogApi.asset.getUrl("vortex-mark.png"),
        ogApi.asset.getUrl("vortex-logo.png"),
      ]);
      const m = $("sb-mark");
      const l = $("wl-logo");
      if (m) m.src = markUrl;
      if (l) l.src = logoUrl;
    } catch (_) { /* rutas relativas por defecto */ }
  })();

  checkForUpdates();

  if (config.sessions && config.sessions[0]) {
    const sess = await ogApi.session.get(config.sessions[0].id);
    if (sess) loadSession(sess);
  }

  renderSessionList();
}

async function createNewChat() {
  const id = crypto.randomUUID();
  const now = Date.now();
  const session = {
    id,
    title: "Nuevo chat",
    updatedAt: now,
    messages: [],
    workspace: null,
  };
  const res = await ogApi.session.save(session);
  const newId = res.id || id;
  await loadSessions();
  const sess = await ogApi.session.get(newId);
  if (sess) loadSession(sess);
}

function onConfigChange(cfg) {
  config = cfg;
  setConfig(cfg);
  applyTheme(cfg.theme || "claro");
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme || "claro";
}

async function loadSessions() {
  sessions = await ogApi.session.list();
  renderSessionList();
}

async function renderSessionList() {
  sessionList.innerHTML = "";
  const list = await ogApi.session.list();
  sessions = list;
  if (!list.length) {
    sessionList.innerHTML = '<div style="padding:8px 10px;font-size:12px;color:var(--text-muted)">Sin chats guardados</div>';
    return;
  }
  for (const s of list) {
    const item = document.createElement("div");
    item.className = "session-item";
    item.innerHTML = `<div class="s-dot"></div><div class="s-title">${esc(s.title)}</div><div class="s-time">${new Date(s.updatedAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</div>`;
    item.addEventListener("click", async () => {
      const sess = await ogApi.session.get(s.id);
      if (sess) loadSession(sess);
    });
    sessionList.appendChild(item);
  }
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function checkForUpdates() {
  try {
    const current = await ogApi.app.version();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const res = await fetch("https://api.github.com/repos/yurgenmasso/vortex-gravity/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return;
    const data = await res.json();
    const latest = data.tag_name || data.name || "";
    const version = cleanSemver(latest);
    if (version && semverGt(version, current)) {
      updateMsg.textContent = `Nueva versión v${version} disponible`;
      updateBar.style.display = "flex";
      updateDescBtn?.addEventListener("click", () => {
        ogApi.shell.openExternal("https://github.com/yurgenmasso/vortex-gravity/releases/latest");
      });
      updateCloseBtn?.addEventListener("click", () => {
        updateBar.style.display = "none";
      });
    }
  } catch (_) {
    // silencioso
  }
}

function cleanSemver(v) {
  return String(v).replace(/^v/, "").replace(/[^0-9.].*$/, "").trim();
}

function semverGt(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

boot();
