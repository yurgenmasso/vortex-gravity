import { markdown } from "./markdown.js";
import {
  initChat, setConfig, loadSession, newSession, refreshSessionList as _rl,
  endAgentStreaming,
  createPlanCard, createToolCallCard, updateToolResult,
  createToolConfirmCard, removeToolConfirmCard,
  agentConfirm, agentApprove,
} from "./chat.js";
import { openModelManager } from "./models.js";
import { initTabs } from "./tabs.js";

const ogApi = window.ogApi;

const $ = (id) => document.getElementById(id);
const sidebar = $("sidebar");
const themeToggle = $("theme-toggle");
const settingsBtn = $("sb-settings");
const newSessionBtn = $("new-session");
const wsAdd = $("ws-add");
const wsChip = $("ws-chip");
const sessionList = $("session-list");
const modelConfigBtn = $("cb-model-config");

let config = null;
let sessions = [];

window._refreshSessions = renderSessionList;

async function boot() {
  try {
    config = await ogApi.config.get();
  } catch (e) {
    config = { theme: "light", activeModelId: null, models: [], sessions: [] };
  }

  applyTheme(config.theme);
  setConfig(config);
  await loadSessions();

  themeToggle.addEventListener("click", toggleTheme);
  settingsBtn.addEventListener("click", () => openModelManager(ogApi, onConfigChange));
  modelConfigBtn.addEventListener("click", () => openModelManager(ogApi, onConfigChange));
  newSessionBtn.addEventListener("click", () => {
    newSession();
    renderSessionList();
  });
  wsAdd.addEventListener("click", async () => {
    const path = await ogApi.workspace.open();
    if (path) {
      wsChip.textContent = path.split(/[\\/]/).pop();
      wsChip.title = path;
    }
  });

  $("sb-collapse").addEventListener("click", () => {
    sidebar.classList.toggle("collapsed");
  });

  initChat(ogApi);
  initTabs();

  // Resolver de rutas de assets (funciona en desarrollo y empaquetado)
  ;(async () => {
    try {
      const [markUrl, logoUrl] = await Promise.all([
        ogApi.asset.getUrl("vortex-mark.png"),
        ogApi.asset.getUrl("vortex-logo.png"),
      ]);
      const m = document.getElementById("sb-mark");
      const l = document.getElementById("wl-logo");
      if (m) m.src = markUrl;
      if (l) l.src = logoUrl;
    } catch (_) { /* se mantienen las rutas relativas por defecto */ }
  })();

  // ---------- Delegación de clics en tarjetas de plan y confirmación ----------
  messagesEl().addEventListener("click", (e) => {
    const approve = e.target.closest(".plan-approve");
    if (approve) {
      const id = approve.dataset.id;
      const card = messagesEl().querySelector(`.plan-card[data-id="${id}"]`);
      const planText = card ? card.querySelector(".plan-body").textContent : "";
      agentApprove(id, planText).then(() => card.remove());
      return;
    }
    const reject = e.target.closest(".plan-reject");
    if (reject) {
      const id = reject.dataset.id;
      messagesEl().querySelector(`.plan-card[data-id="${id}"]`)?.remove();
      finishAgentStream(id, true);
      return;
    }
    const yes = e.target.closest(".tool-confirm-yes");
    if (yes) {
      const id = yes.dataset.id;
      agentConfirm(id, true).then(() => removeToolConfirmCard(id));
      return;
    }
    const no = e.target.closest(".tool-confirm-no");
    if (no) {
      const id = no.dataset.id;
      agentConfirm(id, false).then(() => {
        removeToolConfirmCard(id);
        finishAgentStream(id, true);
      });
      return;
    }
  });

  // Cargar última sesión si existe
  if (config.sessions && config.sessions[0]) {
    const sess = await ogApi.session.get(config.sessions[0].id);
    if (sess) loadSession(sess);
  }

  renderSessionList();
}

function onConfigChange(cfg) {
  config = cfg;
  setConfig(cfg);
  applyTheme(cfg.theme);
}

function applyTheme(theme) {
  if (theme === "dark") document.documentElement.classList.add("dark");
  else document.documentElement.classList.remove("dark");
}

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle("dark");
  config.theme = isDark ? "dark" : "light";
  ogApi.config.set(config);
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
    sessionList.innerHTML = '<div style="padding:8px 10px;font-size:12px;color:var(--text-muted)">Sin sesiones guardadas</div>';
    return;
  }
  for (const s of list) {
    const item = document.createElement("div");
    item.className = "session-item";
    item.innerHTML = `<div class="s-dot"></div><div class="s-title">${esc(s.title)}</div><div class="s-time">${new Date(s.updatedAt).toLocaleString([], { dateStyle: "short", timeStyle: "narrow" })}</div>`;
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

function messagesEl() { return document.getElementById("messages"); }
function scrollBottom() { const m = messagesEl(); if (m) m.scrollTop = m.scrollHeight; }

let stateAgentPendingId = null;
function stateAutoConfirm() { return document.getElementById("cb-auto").textContent === "Auto"; }

function ensureAgentAssistant(id) {
  let el = messagesEl().querySelector(`.agent-stream[data-id="${id}"]`);
  if (!el) {
    el = document.createElement("div");
    el.className = "message assistant agent-stream";
    el.dataset.id = id;
    el.innerHTML = '<div class="msg-content"></div>';
    messagesEl().appendChild(el);
    scrollBottom();
  }
  return el;
}
function appendAgentText(id, text) {
  const el = ensureAgentAssistant(id);
  const content = el.querySelector(".msg-content");
  content.innerHTML = (content.innerHTML || "") + markdown(text);
  scrollBottom();
}
function finishAgentStream(id, aborted) {
  stateAgentPendingId = null;
  endAgentStreaming();
  const streams = messagesEl().querySelectorAll(".agent-stream");
  streams.forEach((s) => s.classList.remove("agent-stream"));
}

boot();
