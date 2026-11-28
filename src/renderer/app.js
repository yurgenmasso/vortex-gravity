import { initChat, setConfig, loadSession, newSession, createErrorMessage, exportSessionMd, copySessionSummary } from "./chat.js";
import { openModelManager } from "./models.js";
import { initTabs, switchToTab } from "./tabs.js";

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

// Diálogos de sesión
const renameModal = $("rename-modal");
const renameBackdrop = $("rename-backdrop");
const renameInput = $("rename-input");
const renameStatus = $("rename-status");
const renameCancel = $("rename-cancel");
const renameSave = $("rename-save");

const deleteModal = $("delete-modal");
const deleteBackdrop = $("delete-backdrop");
const deleteTarget = $("delete-target");
const deleteStatus = $("delete-status");
const deleteCancel = $("delete-cancel");
const deleteConfirm = $("delete-confirm");

// Menú contextual de sesión
let sessionMenuEl = null;

let config = null;
let sessions = [];
let pendingRenameId = null;
let pendingDeleteId = null;

window._refreshSessions = renderSessionList;

async function boot() {
  try {
    config = await ogApi.config.get();
  } catch (e) {
    config = { theme: "claro", activeModelId: null, models: [], sessions: [] };
  }

  applyTheme(config.theme || "claro");
  setConfig(config);

  initTabs();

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

  setupDialogs();
  setupSessionMenuGlobal();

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
  switchToTab("agent");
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

function escHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escText(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function closeSessionMenu() {
  if (sessionMenuEl) {
    sessionMenuEl.remove();
    sessionMenuEl = null;
  }
}

function openSessionMenu(id, title, anchorBtn) {
  closeSessionMenu();
  const rect = anchorBtn.getBoundingClientRect();
  const menu = document.createElement("div");
  sessionMenuEl = menu;
  menu.className = "session-menu-panel";
  menu.style.cssText = `position:fixed;top:${rect.bottom + 4}px;left:${Math.max(0, rect.left - 20)}px;min-width:200px;background:var(--surface);border:var(--border-width) solid var(--border);border-radius:var(--radius-sm);box-shadow:var(--shadow-lg);z-index:200;font-size:13px;`;

  const makeItem = (label, onClick) => {
    const item = document.createElement("div");
    item.style.cssText = "padding:8px 12px;cursor:pointer;color:var(--text);";
    item.textContent = label;
    item.addEventListener("mouseenter", () => { item.style.background = "var(--surface-hover)"; });
    item.addEventListener("mouseleave", () => { item.style.background = "transparent"; });
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      closeSessionMenu();
      onClick();
    });
    menu.appendChild(item);
  };

  makeItem("Renombrar", () => openRename(id, title));
  makeItem("Exportar a Markdown…", async () => {
    await exportSessionMd(id);
  });
  makeItem("Copiar resumen", async () => {
    const sess = await ogApi.session.get(id);
    if (sess) {
      await copySessionSummary(sess.messages || []);
    }
  });
  makeItem("Eliminar", () => openDelete(id, title));

  document.body.appendChild(menu);

  const removeOnOutside = (e) => {
    if (!menu.contains(e.target)) {
      closeSessionMenu();
      window.removeEventListener("click", removeOnOutside);
    }
  };
  window.addEventListener("click", removeOnOutside);
}

async function openRename(id, title) {
  pendingRenameId = id;
  renameInput.value = title;
  renameStatus.textContent = "";
  renameModal.style.display = "flex";
  renameInput.focus();
  renameInput.select();
}

async function saveRename() {
  if (!pendingRenameId) return;
  const title = renameInput.value.trim();
  if (!title) {
    renameStatus.textContent = "El título no puede estar vacío";
    renameStatus.className = "form-status err";
    return;
  }
  if (title.length > 60) {
    renameStatus.textContent = "Máximo 60 caracteres";
    renameStatus.className = "form-status err";
    return;
  }
  try {
    const res = await ogApi.session.rename({ id: pendingRenameId, title });
    if (res.ok) {
      closeRenameModal();
      renderSessionList();
      const tb = $("tb-title");
      if (tb) tb.textContent = res.title;
    } else {
      renameStatus.textContent = res.error || "Error al renombrar";
      renameStatus.className = "form-status err";
    }
  } catch (e) {
    renameStatus.textContent = "Error: " + escHtml(e.message);
    renameStatus.className = "form-status err";
  }
}

function closeRenameModal() {
  renameModal.style.display = "none";
  pendingRenameId = null;
}

async function openDelete(id, title) {
  pendingDeleteId = id;
  deleteTarget.textContent = `"${escHtml(title)}"`;
  deleteStatus.textContent = "";
  deleteModal.style.display = "flex";
}

async function doDelete() {
  if (!pendingDeleteId) return;
  try {
    const res = await ogApi.session.delete(pendingDeleteId);
    if (res.ok) {
      closeDeleteModal();
      await loadSessions();
      const tb = $("tb-title");
      if (tb && sessions.length === 0) {
        tb.textContent = "Sin sesión";
      }
      renderSessionList();
    } else {
      deleteStatus.textContent = res.error || "Error al eliminar";
      deleteStatus.className = "form-status err";
    }
  } catch (e) {
    deleteStatus.textContent = "Error: " + escHtml(e.message);
    deleteStatus.className = "form-status err";
  }
}

function closeDeleteModal() {
  deleteModal.style.display = "none";
  pendingDeleteId = null;
}

function setupDialogs() {
  renameCancel?.addEventListener("click", closeRenameModal);
  renameSave?.addEventListener("click", saveRename);
  renameBackdrop?.addEventListener("click", closeRenameModal);
  document.getElementById("rename-close")?.addEventListener("click", closeRenameModal);
  renameInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveRename();
    if (e.key === "Escape") closeRenameModal();
  });

  deleteCancel?.addEventListener("click", closeDeleteModal);
  deleteConfirm?.addEventListener("click", doDelete);
  deleteBackdrop?.addEventListener("click", closeDeleteModal);
  document.getElementById("delete-close")?.addEventListener("click", closeDeleteModal);
}

function setupSessionMenuGlobal() {
  window.addEventListener("click", (e) => {
    if (sessionMenuEl && !sessionMenuEl.contains(e.target)) {
      closeSessionMenu();
    }
  });
}

async function renderSessionList() {
  sessionList.innerHTML = "";
  const list = await ogApi.session.list();
  sessions = list;
  if (!list.length) {
    const empty = document.createElement("div");
    empty.style.padding = "8px 10px";
    empty.style.fontSize = "12px";
    empty.style.color = "var(--text-muted)";
    empty.textContent = "Sin chats guardados";
    sessionList.appendChild(empty);
    return;
  }
  for (const s of list) {
    const item = document.createElement("div");
    item.className = "session-item";
    item.dataset.id = s.id;

    const dot = document.createElement("div");
    dot.className = "s-dot";
    item.appendChild(dot);

    const title = document.createElement("div");
    title.className = "s-title";
    title.textContent = escText(s.title);
    item.appendChild(title);

    const time = document.createElement("div");
    time.className = "s-time";
    time.textContent = new Date(s.updatedAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
    item.appendChild(time);

    const menu = document.createElement("button");
    menu.className = "session-menu";
    menu.type = "button";
    menu.title = "Más opciones";
    menu.textContent = "⋮";
    menu.addEventListener("click", (e) => {
      e.stopPropagation();
      openSessionMenu(s.id, s.title, menu);
    });
    item.appendChild(menu);

    item.addEventListener("click", async () => {
      closeSessionMenu();
      const sess = await ogApi.session.get(s.id);
      if (sess) loadSession(sess);
    });

    sessionList.appendChild(item);
  }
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
