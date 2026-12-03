import { initChat, setConfig, loadSession, newSession, createErrorMessage, exportSessionMd, copySessionSummary, refreshSessionList, updateBreadcrumb, setSessionTitle } from "./chat.js";
import { initTabs, switchToTab, addTab, getTabs, getActiveTab, setActiveWorkspace, addTerminalTabExported } from "./tabs.js";
import { openSettings, init as initSettings } from "./settings.js";

const ogApi = window.ogApi;

const $ = (id) => document.getElementById(id);
const sidebar = $("sidebar");
const settingsBtn = $("sb-settings");
const wsNew = $("ws-new-session");
const wsAddProject = $("ws-add-project");
const wsSearch = $("ws-search");
const projectsSearch = $("sb-projects-search");
const projectsList = $("projects-list");
const updateBar = $("update-bar");
const updateMsg = $("update-msg");
const updateBgBtn = $("update-bg");
const updateFgBtn = $("update-fg");
const updateProgress = $("update-progress");
const updateRestartBtn = $("update-restart");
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

let config = null;
let sessions = [];
let workspaces = [];
let activeWorkspace = null;
let pendingRenameId = null;
let pendingDeleteId = null;
let sessionMenuEl = null;
let searchQuery = "";

function normalizeWorkspaceKey(p) {
  if (!p) return null;
  let normalized = String(p);
  normalized = normalized.replace(/\\/g, "/").replace(/\/+$/, "");
  if (typeof navigator !== "undefined" && navigator.platform && /^Win/i.test(navigator.platform)) {
    normalized = normalized.toLowerCase();
  }
  return normalized || null;
}

window._refreshSessions = renderSidebar;

// Captura global de errores del renderer (no imprime secretos ni contenido de mensajes)
window.addEventListener("error", (e) => {
  try { console.error("[RENDERER ERROR]", e.message || String(e), e.filename || "", e.lineno || ""); } catch (_) {}
});
window.addEventListener("unhandledrejection", (e) => {
  try { console.error("[RENDERER UNHANDLED]", String(e.reason || e)); } catch (_) {}
});

async function boot() {
  try {
    config = await ogApi.config.get();
  } catch (e) {
    config = { theme: "claro", activeModelId: null, models: [], sessions: [], workspaces: [] };
  }

  applyTheme(config.theme || "claro");
  try { setConfig(config); } catch (_) {}

  initTabs();

  await loadWorkspaces();
  await loadSessions();
  updateBreadcrumb();

  settingsBtn?.addEventListener("click", () => openSettings());
  initSettings();

  // Atajos de teclado
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key === ",") {
      e.preventDefault(); openSettings();
    }
    if (e.ctrlKey && e.shiftKey && e.key === "T") {
      e.preventDefault();
      addTerminalTabExported();
    }
    if (e.ctrlKey && e.key === "n") {
      e.preventDefault();
      createNewChat(activeWorkspace || null);
    }
    if (e.ctrlKey && e.key === "k") {
      e.preventDefault();
      const search = $("sb-projects-search");
      if (search) { search.focus(); search.select(); }
    }
  });

  wsNew?.addEventListener("click", async () => {
    const res = await ogApi.workspace.add();
    if (res) {
      activeWorkspace = res.path;
      await ogApi.workspace.setActive({ path: res.path });
      setActiveWorkspace(res.path);
      await loadWorkspaces();
      await loadSessions();
      renderSidebar();
      switchToTab("agent");
    }
  });

  wsAddProject?.addEventListener("click", async () => {
    const res = await ogApi.workspace.add();
    if (res) {
      activeWorkspace = res.path;
      await ogApi.workspace.setActive({ path: res.path });
      setActiveWorkspace(res.path);
      await loadWorkspaces();
      await loadSessions();
      renderSidebar();
      switchToTab("agent");
    }
  });

  projectsSearch?.addEventListener("input", (e) => {
    searchQuery = (e.target.value || "").toLowerCase().trim();
    renderSidebar();
  });

  wsSearch?.addEventListener("click", () => {
    const wrap = document.querySelector(".projects-search-wrap");
    if (wrap) {
      const hidden = wrap.style.display === "none";
      wrap.style.display = hidden ? "block" : "none";
      if (hidden) projectsSearch?.focus();
    }
  });

  try { initChat(ogApi); } catch (_) {}

  // El logo central de bienvenida usa ./assets/vortex-gravity-logo.jpg (verde) y
  // no se sobrescribe con el isotipo morado anterior.

  checkForUpdates();

  setupDialogs();
  setupSessionMenuGlobal();

  try { renderSidebar(); } catch (_) {}
}

async function loadWorkspaces() {
  try {
    workspaces = await ogApi.workspace.list();
  } catch (e) {
    workspaces = [];
  }
}

async function loadSessions() {
  try {
    sessions = await ogApi.session.list();
  } catch (e) {
    sessions = [];
  }
}

function matchesQuery(text) {
  if (!searchQuery) return true;
  const t = String(text || "").toLowerCase();
  return t.includes(searchQuery);
}

function sessionBelongsToWorkspace(session, wsPath) {
  return normalizeWorkspaceKey(session.workspace) === normalizeWorkspaceKey(wsPath);
}

function renderSidebar() {
  projectsList.innerHTML = "";

  const query = searchQuery;
  const visibleWorkspaces = workspaces.filter((w) => matchesQuery(w.name));

  if (visibleWorkspaces.length === 0 && sessions.length === 0) {
    const empty = document.createElement("div");
    empty.className = "session-empty";
    empty.textContent = "Sin proyectos ni chats";
    projectsList.appendChild(empty);
    return;
  }

  // Agrupar sesiones por workspace (clave normalizada para evitar mismatch de separadores/mayúsculas)
  const byWs = new Map();
  const orphanSessions = [];
  const activeId = window._activeSessionId || null;
  for (const s of sessions) {
    if (!matchesQuery(s.title)) continue;
    // La sesión activa con workspace aún sin asignar se vincula al proyecto activo.
    const ws = s.workspace || (s.id === activeId ? activeWorkspace : null);
    if (ws && visibleWorkspaces.some((w) => normalizeWorkspaceKey(w.path) === normalizeWorkspaceKey(ws))) {
      const key = normalizeWorkspaceKey(ws);
      if (!byWs.has(key)) byWs.set(key, []);
      byWs.get(key).push(s);
    } else {
      orphanSessions.push(s);
    }
  }

  // Ordenar sesiones más recientes primero
  const sortSessions = (arr) => arr.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  // Renderizar proyectos (workspaces)
  for (const w of visibleWorkspaces) {
    const projectEl = document.createElement("div");
    projectEl.className = "project";
    projectEl.dataset.wsId = w.id;
    projectEl.dataset.wsPath = w.path;

    const head = document.createElement("div");
    head.className = "project-head";
    head.title = w.path;

    const icon = document.createElement("div");
    icon.className = "project-icon";
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3-2 3z"/></svg>';
    head.appendChild(icon);

    const name = document.createElement("div");
    name.className = "project-name";
    name.textContent = w.name;
    head.appendChild(name);

    const dropdown = document.createElement("button");
    dropdown.className = "project-dropdown";
    dropdown.type = "button";
    dropdown.title = "Colapsar / expandir";
    dropdown.textContent = "▾";
    dropdown.addEventListener("click", (e) => {
      e.stopPropagation();
      projectEl.classList.toggle("project-collapsed");
    });
    head.appendChild(dropdown);

    const actions = document.createElement("div");
    actions.className = "project-actions";

    const btnAdd = document.createElement("button");
    btnAdd.className = "project-btn-add";
    btnAdd.type = "button";
    btnAdd.title = "Nueva conversación en este proyecto";
    btnAdd.textContent = "+";
    btnAdd.addEventListener("click", async (e) => {
      e.stopPropagation();
      await createAndActivateChat(w.path, projectEl);
    });
    actions.appendChild(btnAdd);

    const menu = document.createElement("button");
    menu.className = "project-menu";
    menu.type = "button";
    menu.title = "Más opciones del proyecto";
    menu.textContent = "⋮";
    menu.addEventListener("click", (e) => {
      e.stopPropagation();
      openProjectMenu(w, menu);
    });
    actions.appendChild(menu);

    head.appendChild(actions);

    const sessionsEl = document.createElement("div");
    sessionsEl.className = "project-sessions";
    const projSessions = sortSessions(byWs.get(normalizeWorkspaceKey(w.path)) || []);
    if (projSessions.length === 0) {
      const empty = document.createElement("div");
      empty.className = "session-empty";
      empty.textContent = "Sin conversaciones";
      sessionsEl.appendChild(empty);
    } else {
      const sub = document.createElement("div");
      sub.className = "subtitle-activas";
      sub.textContent = "Activas";
      sessionsEl.appendChild(sub);
      for (const s of projSessions) {
        sessionsEl.appendChild(renderSessionItem(s, w.path));
      }
    }

    projectEl.appendChild(head);
    projectEl.appendChild(sessionsEl);

    // Clic en el proyecto: fija workspace y alterna colapso
    head.addEventListener("click", async () => {
      activeWorkspace = w.path;
      await ogApi.workspace.setActive({ path: w.path });
      setActiveWorkspace(w.path);
      projectEl.classList.toggle("project-collapsed");
      switchToTab("agent");
    });

    projectsList.appendChild(projectEl);
  }

  // Sesiones sin proyecto (huérfanas) bajo "Sin proyecto" — solo si tienen mensajes reales
  const visibleOrphans = orphanSessions.filter((s) => matchesQuery(s.title) && Array.isArray(s.messages) && s.messages.length > 0);
  if (visibleOrphans.length > 0) {
    const projectEl = document.createElement("div");
    projectEl.className = "project";
    projectEl.dataset.wsPath = null;

    const head = document.createElement("div");
    head.className = "project-head";

    const name = document.createElement("div");
    name.className = "project-name";
    name.textContent = "Sin proyecto";
    head.appendChild(name);

    const menu = document.createElement("button");
    menu.className = "project-menu";
    menu.type = "button";
    menu.title = "Más opciones";
    menu.textContent = "⋮";
    head.appendChild(menu);

    const sessionsEl = document.createElement("div");
    sessionsEl.className = "project-sessions";
    for (const s of sortSessions(visibleOrphans)) {
      sessionsEl.appendChild(renderSessionItem(s, null));
    }

    projectEl.appendChild(head);
    projectEl.appendChild(sessionsEl);
    projectsList.appendChild(projectEl);
  }
}

function renderSessionItem(s, wsPath) {
  const item = document.createElement("div");
  item.className = "session-item project-session" + (s.id === (window._activeSessionId || "") ? " active" : "");
  item.dataset.id = s.id;
  item.dataset.wsPath = String(wsPath || null);

  const dot = document.createElement("div");
  dot.className = "s-dot";
  item.appendChild(dot);

  const body = document.createElement("div");
  body.className = "s-body";

  const title = document.createElement("div");
  title.className = "s-title";
  title.textContent = escText(s.title || "Sin título");
  body.appendChild(title);

  const time = document.createElement("div");
  time.className = "s-time";
  time.textContent = formatCompactTime(s.updatedAt || 0);
  body.appendChild(time);

  item.appendChild(body);

  const menu = document.createElement("button");
  menu.className = "session-menu";
  menu.type = "button";
  menu.title = "Más opciones";
  menu.textContent = "⋮";
  menu.addEventListener("click", (e) => {
    e.stopPropagation();
    openSessionMenu(s.id, s.title, menu, wsPath);
  });
  item.appendChild(menu);

    item.addEventListener("click", async () => {
      closeSessionMenu();
      const sess = await ogApi.session.get(s.id);
      if (sess) {
        activeWorkspace = sess.workspace || null;
        setActiveWorkspace(sess.workspace || null);
        if (activeWorkspace) {
          await ogApi.workspace.setActive({ path: activeWorkspace });
        }
        loadSession(sess);
        switchToTab("agent");
      }
    });

  return item;
}

function formatCompactTime(ts) {
  const d = new Date(ts || 0);
  if (!d || Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const isToday = d.getDate() === now.getDate() && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (isToday) return `${hh}:${mm}`;
  const dd = String(d.getDate()).padStart(2, "0");
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mo} · ${hh}:${mm}`;
}

async function createNewChat(workspacePath) {
  let wsPath = workspacePath || activeWorkspace;
  if (!wsPath && workspaces.length > 0) {
    wsPath = workspaces[0].path;
  }
  if (!wsPath) {
    const res = await ogApi.workspace.add();
    if (!res) return;
    wsPath = res.path;
  }
  await createAndActivateChat(wsPath, null);
}

async function createAndActivateChat(wsPath, projectEl) {
  activeWorkspace = wsPath;
  await ogApi.workspace.setActive({ path: wsPath });
  setActiveWorkspace(wsPath);
  if (projectEl) projectEl.classList.remove("project-collapsed");
  const res = await ogApi.chats.create({ title: "Nuevo chat", workspacePath: wsPath });
  const newId = res.id;
  window._activeSessionId = newId;
  await loadWorkspaces();
  await loadSessions();
  renderSidebar();
  const sess = await ogApi.session.get(newId);
  if (sess) loadSession(sess);
  switchToTab("agent");
  startInlineRename(newId, wsPath);
  const composer = $("composer-input");
  if (composer) composer.focus();
}

function startInlineRename(sessionId, wsPath) {
  const item = projectsList.querySelector(`.session-item[data-id="${sessionId}"]`);
  if (!item) return;
  const titleEl = item.querySelector(".s-title");
  if (!titleEl) return;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "s-title-input";
  input.value = titleEl.textContent || "Nuevo chat";
  input.maxLength = 80;
  titleEl.replaceWith(input);
  input.focus();
  input.select();
  let saved = false;
  const save = async () => {
    if (saved) return;
    saved = true;
    const val = input.value.trim();
    try {
      if (val) {
        await ogApi.session.rename({ id: sessionId, title: val });
      }
      await loadSessions();
      renderSidebar();
      const current = await ogApi.session.get(sessionId);
      if (current && current.id === window._activeSessionId) {
        setSessionTitle(current.title);
      }
    } catch (_) {}
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); save(); }
    if (e.key === "Escape") { e.preventDefault(); saved = true; renderSidebar(); }
  });
  input.addEventListener("blur", () => save());
}

function onConfigChange(cfg) {
  config = cfg;
  setConfig(cfg);
  applyTheme(cfg.theme || "claro");
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme || "claro";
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

function openProjectMenu(w, anchorBtn) {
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

  makeItem("Nueva conversación", async () => {
    await createAndActivateChat(w.path, null);
  });
  makeItem("Quitar proyecto (no borra archivos)", async () => {
    await ogApi.workspace.remove({ id: w.id });
    await loadWorkspaces();
    await loadSessions();
    updateBreadcrumb();
    renderSidebar();
  });

  document.body.appendChild(menu);

  const removeOnOutside = (e) => {
    if (!menu.contains(e.target)) {
      closeSessionMenu();
      window.removeEventListener("click", removeOnOutside);
    }
  };
  window.addEventListener("click", removeOnOutside);
}

function openSessionMenu(id, title, anchorBtn, wsPath) {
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

  makeItem("Renombrar", () => startInlineRename(id, wsPath));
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
      await loadSessions();
      renderSidebar();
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
      renderSidebar();
      const tb = $("tb-title");
      if (tb) {
        const active = document.querySelector(".session-item.active");
        if (!active) tb.textContent = "Sin sesión";
      }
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
    if (!version || !semverGt(version, current)) return;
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
    if (!version || !semverGt(version, current)) return;
    const asset = Array.isArray(data.assets) ? data.assets.find((a) => {
      const name = String(a.name || "");
      const url = String(a.browser_download_url || "");
      return name.endsWith(".exe")
        && name.includes(version)
        && url.startsWith("https://github.com/yurgenmasso/vortex-gravity/releases/download/");
    }) : null;
    if (!asset) return;
    const downloadUrl = asset.browser_download_url;
    updateMsg.textContent = `Nueva versión v${version} disponible`;
    updateBar.style.display = "flex";
    if (updateProgress) updateProgress.style.display = "none";
    if (updateRestartBtn) updateRestartBtn.style.display = "none";

    updateBgBtn.onclick = async () => {
      try {
        updateBgBtn.disabled = true;
        if (updateProgress) { updateProgress.style.display = "inline"; updateProgress.textContent = "Descargando en segundo plano... 0%"; }
        await ogApi.update.startBackgroundDownload({ url: downloadUrl });
        if (ogApi.update.onUpdateProgress) {
          ogApi.update.onUpdateProgress((p) => {
            if (updateProgress) updateProgress.textContent = `Descargando en segundo plano... ${p.percent || 0}%`;
          });
        }
      } catch (e) {
        updateBgBtn.disabled = false;
      }
    };

    updateFgBtn.onclick = async () => {
      try {
        updateFgBtn.disabled = true;
        if (updateProgress) { updateProgress.style.display = "inline"; updateProgress.textContent = "Descargando... 0%"; }
        await ogApi.update.installForegroundUpdate({ url: downloadUrl });
        if (updateRestartBtn) updateRestartBtn.style.display = "inline-flex";
      } catch (e) {
        updateFgBtn.disabled = false;
      }
    };

    updateCloseBtn.onclick = () => {
      updateBar.style.display = "none";
    };
  } catch (_) {
    // silencioso
  }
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
