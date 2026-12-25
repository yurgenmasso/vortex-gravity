/* ============================================================
   VORTEX Gravity — Configuración (2 columnas)
   Panel de preferencias, proveedores IA y entorno local.
   Toda la entrada del usuario se renderiza con textContent;
   las API keys nunca viajan en claro al renderer.
   ============================================================ */

const ogApi = window.ogApi;
const $ = (id) => document.getElementById(id);

const modal = $("settings-modal");
const backdrop = $("settings-backdrop");
const btnBack = $("settings-back");
const inputSearch = $("settings-search");
const sectionsEl = $("settings-sections");
const detailHeader = $("settings-detail-header");
const detailTitle = $("settings-detail-title");
const detailBody = $("settings-detail-body");

let config = null;
let settings = {};
let activeSection = null;
let sectionsOrder = [];

const DEFAULTS = {
  agentMode: "Code",
  agentApproval: "Manual",
  approvalMode: "manual",
  maxContext: 50000,
  cooldownBase: 5,
  textSizeInterface: "Normal",
  textSizeChat: "Normal",
  accentColor: "blue",
  sidebarVibrancy: false,
  theme: "claro",
  notifications: { longResponses: true, tierChange: true, sound: false },
  privacy: { telemetry: false },
  pythonEnv: "",
  notebookAutoSave: true,
};

// Íconos SVG limpios (sin emojis)
const ICON = {
  about: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  account: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  appearance: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg>',
  pythonEnv: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 4-3.649 6-8 6s-8-2-8-6c0-4 3.649-6 8-6s8 2 8 6z"/></svg>',
  notebooks: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>',
  notifications: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
  privacy: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  shortcuts: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7c0-1.1 0-2 0-3 0-1.1 1-2 2-2h2a2 2 0 0 1 2 2v2c0 1.1 0 2 0 3 0 1.1-1 3-2 3H6a2 2 0 0 1-2-2V9z"/><path d="M4 15c0-1.1 0-2 0-3 0-1.1 1-2 2-2h2a2 2 0 0 1 2 2v2c0 1.1 0 2 0 3 0 1.1-1 3-2 3H6a2 2 0 0 1-2-2v-2z"/></svg>',
  agentBehavior: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/></svg>',
  aiProviders: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 14.18a1.65 1.65 0 0 0-1-1.51 2 2 0 0 1-2.83 0l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82-.33h.09A1.65 1.65 0 0 0 19.4 15"/></svg>',
  localModelServer: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="3" y2="21"/><line x1="19" y1="21" x2="23" y2="21"/><line x1="16" y1="21" x2="18" y2="21"/><line x1="13" y1="21" x2="15" y2="21"/></svg>',
};

function escHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// ---------- Carga ----------
async function load() {
  try {
    config = await ogApi.config.get();
  } catch (e) {
    config = { theme: "claro", models: [], sessions: [], workspaces: [], settings: {} };
  }
  settings = { ...DEFAULTS, ...(config.settings || {}) };
  applyLive(settings.theme || "claro", settings.accentColor || "blue", settings.textSizeInterface, settings.textSizeChat, settings.sidebarVibrancy);
}

// ---------- Render ----------
function renderNav() {
  sectionsEl.innerHTML = "";
  const query = (inputSearch.value || "").toLowerCase().trim();
  const groups = [
    { id: "general", label: "General", items: [] },
    { id: "ai", label: "AI", items: [] },
  ];

  const allSections = [
    { id: "about", group: "general", title: "Acerca de", label: "About" },
    { id: "account", group: "general", title: "Cuenta / Vortex Core", label: "Account" },
    { id: "appearance", group: "general", title: "Apariencia", label: "Appearance" },
    { id: "pythonEnv", group: "general", title: "Entornos Python / Conda", label: "Python / Conda Environments" },
    { id: "notebooks", group: "general", title: "Cuadernos", label: "Notebooks" },
    { id: "notifications", group: "general", title: "Notificaciones", label: "Notifications" },
    { id: "privacy", group: "general", title: "Privacidad", label: "Privacy" },
    { id: "shortcuts", group: "general", title: "Atajos", label: "Shortcuts" },
    { id: "agentBehavior", group: "ai", title: "Comportamiento del Agente", label: "Agent Behavior" },
    { id: "aiProviders", group: "ai", title: "Auto-Free & Salud de Proveedores", label: "Auto-Free Health" },
    { id: "localModelServer", group: "ai", title: "Servidor de Modelos Local", label: "Local Model Server" },
  ];

  sectionsOrder = [];
  for (const s of allSections) {
    const hay = !query || s.title.toLowerCase().includes(query) || s.label.toLowerCase().includes(query) || s.id.includes(query);
    if (!hay) continue;
    sectionsOrder.push(s);
    const item = document.createElement("div");
    item.className = `settings-nav-item${activeSection === s.id ? " active" : ""}`;
    item.dataset.id = s.id;
    const ic = document.createElement("div");
    ic.className = "settings-nav-icon";
    ic.innerHTML = ICON[s.id] || ICON.appearance;
    item.appendChild(ic);
    const name = document.createElement("div");
    name.className = "settings-nav-name";
    name.textContent = s.title;
    item.appendChild(name);
    const sub = document.createElement("div");
    sub.className = "settings-nav-sub";
    sub.textContent = s.label;
    item.appendChild(sub);
    item.addEventListener("click", async () => await openSection(s.id));
    sectionsEl.appendChild(item);
  }

  // Agrupar visualmente
  let currentGroup = null;
  const children = Array.from(sectionsEl.children);
  for (const el of children) {
    const id = el.dataset.id;
    const s = allSections.find((x) => x.id === id);
    if (!s) continue;
    if (s.group !== currentGroup) {
      currentGroup = s.group;
      const sep = document.createElement("div");
      sep.className = "settings-nav-group";
      sep.textContent = s.group === "general" ? "General" : "AI";
      sectionsEl.insertBefore(sep, el);
    }
  }
}

async function renderDetail(id) {
  detailBody.innerHTML = "";
  const s = { id: "about", title: "Acerca de", label: "About", ...(allSectionsData().find((x) => x.id === id) || {}) };
  detailTitle.textContent = s.title;

  const wrap = document.createElement("div");
  wrap.className = "settings-card";

  const renderers = {
    about: renderAbout,
    account: renderAccount,
    appearance: renderAppearance,
    pythonEnv: renderPythonEnv,
    notebooks: renderNotebooks,
    notifications: renderNotifications,
    privacy: renderPrivacy,
    shortcuts: renderShortcuts,
    agentBehavior: renderAgentBehavior,
    aiProviders: renderAIProviders,
    localModelServer: renderLocalModelServer,
  };

  const fn = renderers[id];
  if (fn) {
    const content = await fn();
    if (content) wrap.appendChild(content);
  }
  detailBody.appendChild(wrap);
}

async function openSection(id) {
  activeSection = id;
  renderNav();
  await renderDetail(id);
}

function allSectionsData() {
  return [
    { id: "about", title: "Acerca de", label: "About" },
    { id: "account", title: "Cuenta / Vortex Core", label: "Account" },
    { id: "appearance", title: "Apariencia", label: "Appearance" },
    { id: "pythonEnv", title: "Entornos Python / Conda", label: "Python / Conda Environments" },
    { id: "notebooks", title: "Cuadernos", label: "Notebooks" },
    { id: "notifications", title: "Notificaciones", label: "Notifications" },
    { id: "privacy", title: "Privacidad", label: "Privacy" },
    { id: "shortcuts", title: "Atajos", label: "Shortcuts" },
    { id: "agentBehavior", title: "Comportamiento del Agente", label: "Agent Behavior" },
    { id: "aiProviders", title: "Auto-Free & Salud de Proveedores", label: "Auto-Free Health" },
    { id: "localModelServer", title: "Servidor de Modelos Local", label: "Local Model Server" },
  ];
}

// ---------- Utilidades UI ----------
function addRow(wrap, label, control, hint) {
  const row = document.createElement("div");
  row.className = "settings-row";
  if (label) {
    const lb = document.createElement("label");
    lb.className = "settings-label";
    lb.textContent = label;
    row.appendChild(lb);
  }
  row.appendChild(control);
  if (hint) {
    const h = document.createElement("div");
    h.className = "settings-hint";
    h.textContent = hint;
    row.appendChild(h);
  }
  wrap.appendChild(row);
  return row;
}

function addToggle(wrap, label, checked, onChange, hint) {
  const row = document.createElement("div");
  row.className = "settings-row settings-toggle";
  const lb = document.createElement("label");
  lb.className = "settings-label";
  lb.textContent = label;
  row.appendChild(lb);
  const sw = document.createElement("button");
  sw.className = `settings-toggle-switch${checked ? " active" : ""}`;
  sw.type = "button";
  sw.setAttribute("aria-pressed", String(checked));
  const knob = document.createElement("span");
  knob.className = "settings-toggle-knob";
  sw.appendChild(knob);
  sw.addEventListener("click", () => {
    const next = !checked;
    sw.className = `settings-toggle-switch${next ? " active" : ""}`;
    sw.setAttribute("aria-pressed", String(next));
    onChange(next);
  });
  row.appendChild(sw);
  if (hint) {
    const h = document.createElement("div");
    h.className = "settings-hint";
    h.textContent = hint;
    row.appendChild(h);
  }
  wrap.appendChild(row);
  return sw;
}

function addSelect(wrap, label, value, options, onChange, hint) {
  const row = document.createElement("div");
  row.className = "settings-row";
  const lb = document.createElement("label");
  lb.className = "settings-label";
  lb.textContent = label;
  row.appendChild(lb);
  const sel = document.createElement("select");
  sel.className = "settings-select";
  for (const [val, txt] of options) {
    const o = document.createElement("option");
    o.value = val;
    o.textContent = txt;
    if (val === value) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener("change", (e) => onChange(e.target.value));
  row.appendChild(sel);
  if (hint) {
    const h = document.createElement("div");
    h.className = "settings-hint";
    h.textContent = hint;
    row.appendChild(h);
  }
  wrap.appendChild(row);
  return sel;
}

function addText(wrap, label, value, placeholder, onChange, hint, password = false) {
  const row = document.createElement("div");
  row.className = "settings-row";
  const lb = document.createElement("label");
  lb.className = "settings-label";
  lb.textContent = label;
  row.appendChild(lb);
  const inp = document.createElement("input");
  inp.type = password ? "password" : "text";
  inp.className = "settings-input";
  inp.value = value || "";
  inp.placeholder = placeholder || "";
  inp.addEventListener("input", (e) => onChange(e.target.value));
  row.appendChild(inp);
  if (hint) {
    const h = document.createElement("div");
    h.className = "settings-hint";
    h.textContent = hint;
    row.appendChild(h);
  }
  wrap.appendChild(row);
  return inp;
}

function addBtn(wrap, label, onClick, kind = "ghost") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `btn btn-${kind} btn-sm`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  wrap.appendChild(btn);
  return btn;
}

function showStatus(container, providerId, statusText, kind = "muted") {
  const existing = container.querySelector(`.settings-status-${providerId}`);
  if (existing) existing.remove();
  const s = document.createElement("div");
  s.className = `settings-status settings-status-${providerId} settings-status-${kind}`;
  s.textContent = statusText;
  container.appendChild(s);
}

// ---------- Aplicación en vivo ----------
function applyLive(theme, accent, sizeUi, sizeChat, vibrancy) {
  document.documentElement.dataset.theme = theme || "claro";
  document.documentElement.style.setProperty("--accent", accentMap(accent || "blue"));
  document.documentElement.style.setProperty("--ui-text-size", sizeMap(sizeUi || "Normal"));
  document.documentElement.style.setProperty("--chat-text-size", sizeMap(sizeChat || "Normal"));
  if (vibrancy) document.documentElement.classList.add("sidebar-vibrancy");
  else document.documentElement.classList.remove("sidebar-vibrancy");
}

function accentMap(a) {
  const m = { blue: "#4F3CC9", indigo: "#6366f1", emerald: "#10b981", amber: "#f59e0b", graphite: "#6b7280" };
  return m[a] || m.blue;
}

function sizeMap(s) {
  const m = { Pequeno: "12px", Normal: "14px", Grande: "16px" };
  return m[s] || m.Normal;
}

// ---------- Secciones ----------
async function renderAbout() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Acerca de";
  wrap.appendChild(h);
  addRow(wrap, "Versión", (() => {
    const c = document.createElement("div");
    c.textContent = config ? config.theme : "";
    return c;
  })(), "");
  // Versión real
  const verRow = document.createElement("div");
  verRow.className = "settings-row";
  const vl = document.createElement("label");
  vl.className = "settings-label";
  vl.textContent = "Versión";
  verRow.appendChild(vl);
  const vc = document.createElement("div");
  vc.textContent = config ? String(config.theme || "") : "";
  verRow.appendChild(vc);
  wrap.appendChild(verRow);
  // Electron/Node
  const nodeRow = document.createElement("div");
  nodeRow.className = "settings-row";
  const nl = document.createElement("label");
  nl.className = "settings-label";
  nl.textContent = "Entorno";
  nodeRow.appendChild(nl);
  const nc = document.createElement("div");
  try {
    const ver = await ogApi.app.version();
    nc.textContent = `App v${ver} / Electron`;
  } catch (_) {
    nc.textContent = "App / Electron";
  }
  nodeRow.appendChild(nc);
  wrap.appendChild(nodeRow);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-primary btn-sm";
  btn.textContent = "Ver Releases en GitHub";
  btn.addEventListener("click", async () => {
    try { await ogApi.shell.openExternal("https://github.com/yurgenmasso/vortex-gravity/releases"); } catch (_) {}
  });
  wrap.appendChild(btn);
  return wrap;
}

async function renderAccount() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Cuenta / Vortex Core";
  wrap.appendChild(h);

  // Vortex Gateway connection card
  const vgCard = document.createElement("div");
  vgCard.className = "settings-card";
  const vgTitle = document.createElement("h4");
  vgTitle.textContent = "Vortex Gateway (malla autónoma)";
  vgCard.appendChild(vgTitle);

  let vgStatus = null;
  try {
    vgStatus = await ogApi.vortex.status();
  } catch (_) {}

  const serverInput = document.createElement("input");
  serverInput.type = "text";
  serverInput.className = "settings-input";
  serverInput.placeholder = "http://127.0.0.1:9000";
  serverInput.value = (vgStatus && vgStatus.serverUrl) ? vgStatus.serverUrl : "http://127.0.0.1:9000";
  serverInput.disabled = !!(vgStatus && vgStatus.connected);

  const keyInput = document.createElement("input");
  keyInput.type = "password";
  keyInput.className = "settings-input";
  keyInput.placeholder = "vk_<id>.<secret>";
  keyInput.disabled = !!(vgStatus && vgStatus.connected);

  const btns = document.createElement("div");
  btns.className = "settings-provider-actions";
  const connectBtn = document.createElement("button");
  connectBtn.type = "button";
  connectBtn.className = "btn btn-primary btn-sm";
  connectBtn.textContent = (vgStatus && vgStatus.connected) ? "Conectado" : "Conectar a Vortex Core";
  connectBtn.disabled = !!(vgStatus && vgStatus.connected);
  const testBtn = document.createElement("button");
  testBtn.type = "button";
  testBtn.className = "btn btn-ghost btn-sm";
  testBtn.textContent = "Probar conexión";
  testBtn.disabled = !!(vgStatus && vgStatus.connected);
  const disconnectBtn = document.createElement("button");
  disconnectBtn.type = "button";
  disconnectBtn.className = "btn btn-ghost btn-sm danger";
  disconnectBtn.textContent = "Desconectar";
  disconnectBtn.style.display = (vgStatus && vgStatus.connected) ? "inline-flex" : "none";
  btns.appendChild(connectBtn);
  btns.appendChild(testBtn);
  btns.appendChild(disconnectBtn);
  vgCard.appendChild(btns);

  const statusDiv = document.createElement("div");
  statusDiv.className = "settings-hint";
  statusDiv.textContent = (vgStatus && vgStatus.connected) ? "Conectado a Vortex Core · $0.00" : "Desconectado — configura la URL y llave de socio";
  vgCard.appendChild(statusDiv);

  wrap.appendChild(vgCard);

  addRow(wrap, "Operador", (() => {
    const d = document.createElement("div");
    d.textContent = "Vortex Core (local)";
    return d;
  })(), "Perfil de operador local del workspace.");
  addRow(wrap, "Gateway", (() => {
    const d = document.createElement("div");
    d.textContent = (vgStatus && vgStatus.connected) ? `Conectado: ${vgStatus.serverUrl || "—"}` : "Standby (sin login obligatorio)";
    return d;
  })(), "Enlace opcional preparado hacia vortex-gateway (solo https:// o loopback 127.0.0.1 / localhost).");

  connectBtn.addEventListener("click", async () => {
    const url = serverInput.value.trim();
    const key = keyInput.value.trim();
    try {
      const res = await ogApi.vortex.connect({ serverUrl: url, partnerKey: key });
      if (res.ok) {
        statusDiv.textContent = "Conectado a Vortex Core · $0.00";
        statusDiv.className = "settings-hint settings-status-ok";
        connectBtn.disabled = true;
        connectBtn.textContent = "Conectado";
        serverInput.disabled = true;
        keyInput.disabled = true;
        testBtn.disabled = true;
        disconnectBtn.style.display = "inline-flex";
        keyInput.value = "";
      } else {
        statusDiv.textContent = "Error: " + escHtml(res.error);
        statusDiv.className = "settings-hint settings-status-err";
      }
    } catch (e) {
      statusDiv.textContent = "Error: " + escHtml(e.message);
      statusDiv.className = "settings-hint settings-status-err";
    }
  });

  testBtn.addEventListener("click", async () => {
    const url = serverInput.value.trim();
    const key = keyInput.value.trim();
    try {
      const res = await ogApi.vortex.connect({ serverUrl: url, partnerKey: key });
      if (res.ok) {
        statusDiv.textContent = "Conexión OK · $0.00";
        statusDiv.className = "settings-hint settings-status-ok";
      } else {
        statusDiv.textContent = "Error de autenticación: " + escHtml(res.error);
        statusDiv.className = "settings-hint settings-status-err";
      }
    } catch (e) {
      statusDiv.textContent = "Error de autenticación: " + escHtml(e.message);
      statusDiv.className = "settings-hint settings-status-err";
    }
  });

  disconnectBtn.addEventListener("click", async () => {
    try {
      await ogApi.vortex.disconnect();
      statusDiv.textContent = "Desconectado";
      statusDiv.className = "settings-hint settings-status-muted";
      connectBtn.disabled = false;
      connectBtn.textContent = "Conectar a Vortex Core";
      serverInput.disabled = false;
      keyInput.disabled = false;
      testBtn.disabled = false;
      disconnectBtn.style.display = "none";
    } catch (e) {
      statusDiv.textContent = "Error: " + escHtml(e.message);
      statusDiv.className = "settings-hint settings-status-err";
    }
  });

  return wrap;
}

function renderAppearance() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Apariencia";
  wrap.appendChild(h);

  // Tema
  const themeWrap = document.createElement("div");
  themeWrap.className = "settings-theme-grid";
  const themes = [["claro", "Claro"], ["oscuro", "Oscuro"], ["verde", "Verde"], ["gris", "Gris"]];
  for (const [val, txt] of themes) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `settings-theme-card${settings.theme === val ? " active" : ""}`;
    card.textContent = txt;
    card.addEventListener("click", () => {
      settings.theme = val;
      document.querySelectorAll(".settings-theme-card").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      applyLive(val, settings.accentColor, settings.textSizeInterface, settings.textSizeChat, settings.sidebarVibrancy);
      save();
    });
    themeWrap.appendChild(card);
  }
  wrap.appendChild(themeWrap);

  // Color de acento
  const accWrap = document.createElement("div");
  accWrap.className = "settings-theme-grid";
  const accents = [["blue", "Azul"], ["indigo", "Índigo"], ["emerald", "Esmeralda"], ["amber", "Ámbar"], ["graphite", "Grafito"]];
  const al = document.createElement("label");
  al.className = "settings-label";
  al.textContent = "Color de acento";
  accWrap.appendChild(al);
  for (const [val, txt] of accents) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `settings-accent-card${settings.accentColor === val ? " active" : ""}`;
    card.style.setProperty("--accent-swatch", accentMap(val));
    card.textContent = txt;
    card.addEventListener("click", () => {
      settings.accentColor = val;
      document.querySelectorAll(".settings-accent-card").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      applyLive(settings.theme, val, settings.textSizeInterface, settings.textSizeChat, settings.sidebarVibrancy);
      save();
    });
    accWrap.appendChild(card);
  }
  wrap.appendChild(accWrap);

  // Vibrancy
  addToggle(wrap, "Translucidez del sidebar", !!settings.sidebarVibrancy, (v) => {
    settings.sidebarVibrancy = v;
    applyLive(settings.theme, settings.accentColor, settings.textSizeInterface, settings.textSizeChat, v);
    save();
  }, "Aplica contraste y translucidéz sutil al sidebar.");

  // Texto interfaz
  addSelect(wrap, "Tamaño de texto de interfaz", settings.textSizeInterface, [["Pequeno", "Pequeño"], ["Normal", "Normal"], ["Grande", "Grande"]], (v) => {
    settings.textSizeInterface = v;
    applyLive(settings.theme, settings.accentColor, v, settings.textSizeChat, settings.sidebarVibrancy);
    save();
  });

  // Texto chat
  addSelect(wrap, "Tamaño de texto del chat", settings.textSizeChat, [["Pequeno", "Pequeño"], ["Normal", "Normal"], ["Grande", "Grande"]], (v) => {
    settings.textSizeChat = v;
    applyLive(settings.theme, settings.accentColor, settings.textSizeInterface, v, settings.sidebarVibrancy);
    save();
  });

  return wrap;
}

function renderPythonEnv() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Entornos Python / Conda";
  wrap.appendChild(h);
  const hint = document.createElement("div");
  hint.className = "settings-hint";
  hint.textContent = "Detección en solo lectura desde el proceso principal. Ningún código se ejecuta arbitrariamente.";
  wrap.appendChild(hint);
  const list = document.createElement("div");
  list.className = "settings-env-list";
  wrap.appendChild(list);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-primary btn-sm";
  btn.textContent = "Detectar entornos";
  btn.addEventListener("click", async () => {
    list.innerHTML = "";
    const loading = document.createElement("div");
    loading.textContent = "Detectando...";
    list.appendChild(loading);
    try {
      const res = await ogApi.env.detect();
      list.innerHTML = "";
      if (res.ok && res.envs && res.envs.length) {
        for (const e of res.envs) {
          const row = document.createElement("div");
          row.className = "settings-env-item";
          const kind = document.createElement("span");
          kind.className = "settings-env-kind";
          kind.textContent = e.kind;
          const name = document.createElement("span");
          name.className = "settings-env-name";
          name.textContent = e.name;
          const path = document.createElement("span");
          path.className = "settings-env-path";
          path.textContent = e.path;
          const sel = document.createElement("button");
          sel.type = "button";
          sel.className = "btn btn-ghost btn-sm";
          sel.textContent = "Usar";
          sel.addEventListener("click", () => {
            settings.pythonEnv = e.path;
            save();
          });
          row.appendChild(kind);
          row.appendChild(name);
          row.appendChild(path);
          row.appendChild(sel);
          list.appendChild(row);
        }
      } else {
        const empty = document.createElement("div");
        empty.className = "settings-env-empty";
        empty.textContent = "No se detectaron entornos Python/Conda.";
        list.appendChild(empty);
      }
    } catch (e) {
      list.innerHTML = "";
      const err = document.createElement("div");
      err.className = "settings-env-empty";
      err.textContent = "Error al detectar entornos.";
      list.appendChild(err);
    }
  });
  wrap.appendChild(btn);
  addText(wrap, "Intérprete activo", settings.pythonEnv || "", "Ruta al intérprete", (v) => { settings.pythonEnv = v; save(); }, "Ruta usada por la terminal del proyecto.");
  return wrap;
}

function renderNotebooks() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Cuadernos";
  wrap.appendChild(h);
  addToggle(wrap, "Autoguardado", !!settings.notebookAutoSave, (v) => { settings.notebookAutoSave = v; save(); }, "Guarda automáticamente los cambios de las celdas.");
  addRow(wrap, "Ruta por defecto", (() => {
    const d = document.createElement("div");
    d.textContent = "Dentro del workspace activo (.vortex-notebook.json)";
    return d;
  })(), "Siempre restringida a la carpeta del proyecto activo.");
  return wrap;
}

function renderNotifications() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Notificaciones";
  wrap.appendChild(h);
  addToggle(wrap, "Aviso al finalizar respuestas largas", !!settings.notifications.longResponses, (v) => { settings.notifications.longResponses = v; save(); });
  addToggle(wrap, "Aviso de cambio de tier T1 -> T2", !!settings.notifications.tierChange, (v) => { settings.notifications.tierChange = v; save(); });
  addToggle(wrap, "Sonido discreto", !!settings.notifications.sound, (v) => { settings.notifications.sound = v; save(); });
  return wrap;
}

function renderPrivacy() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Privacidad";
  wrap.appendChild(h);
  addToggle(wrap, "Telemetría local", !!settings.privacy.telemetry, (v) => { settings.privacy.telemetry = v; save(); }, "Desactivada por defecto. Ninguna métrica sale del equipo.");
  addRow(wrap, "Limpieza de historial", (() => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn btn-ghost btn-sm";
    b.textContent = "Limpiar historial de chats";
    b.addEventListener("click", async () => {
      if (!confirm("¿Eliminar todo el historial de chats? Esta acción no se puede deshacer.")) return;
      try {
        const sessions = await ogApi.session.list();
        for (const s of sessions) {
          await ogApi.session.delete(s.id);
        }
        alert("Historial limpiado.");
      } catch (e) {
        alert("Error: " + escHtml(e.message));
      }
    });
    return b;
  })(), "Elimina todas las sesiones guardadas en disco.");
  addRow(wrap, "Cifrado de llaves API", (() => {
    const d = document.createElement("div");
    d.textContent = "Cifrado local con safeStorage. Ninguna llave sale del equipo en texto claro.";
    return d;
  })(), "Confirmado: las llaves API se almacenan cifradas únicamente en src/main/.");
  return wrap;
}

function renderShortcuts() {
  const wrap = document.createElement("h3");
  wrap.textContent = "Atajos";
  const container = document.createElement("div");
  container.className = "settings-shortcuts";
  const rows = [
    ["Ctrl+K", "Buscar en configuración / app"],
    ["Ctrl+N", "Nuevo chat en el proyecto activo"],
    ["Ctrl+,", "Abrir configuración"],
    ["Ctrl+Shift+T", "Nueva terminal"],
    ["Escape", "Cerrar menús y configuración"],
  ];
  for (const [key, desc] of rows) {
    const row = document.createElement("div");
    row.className = "settings-shortcut-row";
    const k = document.createElement("div");
    k.className = "settings-shortcut-key";
    k.textContent = key;
    const d = document.createElement("div");
    d.className = "settings-shortcut-desc";
    d.textContent = desc;
    row.appendChild(k);
    row.appendChild(d);
    container.appendChild(row);
  }
  const outer = document.createElement("div");
  outer.appendChild(wrap);
  outer.appendChild(container);
  return outer;
}

function renderAgentBehavior() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Comportamiento del Agente";
  wrap.appendChild(h);
  addSelect(wrap, "Modo predeterminado", settings.agentMode, [["Architect", "Architect"], ["Code", "Code"], ["Debug", "Debug"]], (v) => { settings.agentMode = v; save(); });
  addSelect(wrap, "Política de aprobación", settings.approvalMode, [["auto", "Auto"], ["manual", "Manual"]], (v) => { settings.approvalMode = v; save(); });
  addText(wrap, "Límite máximo de contexto (tokens)", String(settings.maxContext || 50000), "50000", (v) => {
    const n = parseInt(v, 10) || 50000;
    settings.maxContext = n;
    save();
  }, "Tokens máximos del contexto de la sesión.");
  addText(wrap, "Cooldown base de Auto Free (minutos)", String(settings.cooldownBase || 5), "1-30", (v) => {
    const n = Math.min(Math.max(parseInt(v, 10) || 5, 1), 30);
    settings.cooldownBase = n;
    save();
  }, "Minutos de cooldown base al rotar proveedores gratuitos.");
  return wrap;
}

function healthStatusClass(state) {
  if (state === "ACTIVE" || state === "READY") return "settings-status-ok";
  if (state === "AUTH_ERROR") return "settings-status-err";
  if (state === "COOLDOWN") return "settings-status-warn";
  return "settings-status-muted";
}

async function renderAIProviders() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Auto-Free & Salud de Proveedores";
  wrap.appendChild(h);

  const summary = document.createElement("div");
  summary.className = "settings-hint";
  summary.textContent = "Cascada determinista Cloud Free: Cerebras → Gemini → OpenRouter → Mistral → Groq → SambaNova. Todas las claves se cifran localmente con safeStorage y nunca se envían en claro al renderer.";
  wrap.appendChild(summary);

  // Panel superior de prueba de cascada Auto-Free
  const cascadeCard = document.createElement("div");
  cascadeCard.className = "settings-provider-card cascade-card";
  const cascadeHead = document.createElement("div");
  cascadeHead.className = "settings-provider-head";
  const cascadeTitle = document.createElement("div");
  cascadeTitle.className = "settings-provider-name";
  cascadeTitle.textContent = "Diagnóstico en vivo de cascada Auto-Free";
  cascadeHead.appendChild(cascadeTitle);
  const cascadeActions = document.createElement("div");
  cascadeActions.className = "settings-provider-actions";
  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "btn btn-ghost btn-sm";
  refreshBtn.textContent = "Actualizar salud";
  const cascadeBtn = document.createElement("button");
  cascadeBtn.type = "button";
  cascadeBtn.className = "btn btn-primary btn-sm";
  cascadeBtn.textContent = "Probar cascada Auto-Free";
  cascadeActions.appendChild(refreshBtn);
  cascadeActions.appendChild(cascadeBtn);
  cascadeHead.appendChild(cascadeActions);
  cascadeCard.appendChild(cascadeHead);

  const cascadeResult = document.createElement("div");
  cascadeResult.className = "cascade-result-box";
  cascadeResult.textContent = "Ejecuta una petición mínima real para verificar proveedor ganador, modelo, código HTTP y latencia.";
  cascadeCard.appendChild(cascadeResult);
  wrap.appendChild(cascadeCard);

  const providersContainer = document.createElement("div");
  providersContainer.className = "providers-health-list";
  wrap.appendChild(providersContainer);

  // Conserva resultados explícitos de Ping al refrescar la lista de salud
  const pingResultsByProvider = new Map();

  async function renderProvidersList() {
    providersContainer.textContent = "";
    let providers = [];
    try {
      const health = await ogApi.free.health();
      if (health && health.ok && Array.isArray(health.providers)) {
        providers = health.providers;
      }
    } catch (_) {}

    if (providers.length === 0) {
      providers = [
        { id: "cerebras", name: "Cerebras", baseUrl: "https://api.cerebras.ai/v1", defaultModel: "qwen-3.8-27b", activeModel: "qwen-3.8-27b", configured: false, keyLast4: "", state: "NO_KEY", label: "Sin clave", hint: "Alta velocidad y cuota estable para tool calling" },
        { id: "gemini", name: "Google AI Studio / Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", defaultModel: "gemini-helium", activeModel: "gemini-helium", configured: false, keyLast4: "", state: "NO_KEY", label: "Sin clave", hint: "Google AI Studio compatible con OpenAI" },
        { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", defaultModel: "openrouter/free", activeModel: "openrouter/free", configured: false, keyLast4: "", state: "NO_KEY", label: "Sin clave", hint: "Enrutador cloud gratuito (openrouter/free)" },
        { id: "mistral", name: "Mistral", baseUrl: "https://api.mistral.ai/v1", defaultModel: "mistral-small-latest", activeModel: "mistral-small-latest", configured: false, keyLast4: "", state: "NO_KEY", label: "Sin clave", hint: "Tier gratuito experimental de Mistral" },
        { id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", defaultModel: "openai/gpt-oss-120b", activeModel: "openai/gpt-oss-120b", configured: false, keyLast4: "", state: "NO_KEY", label: "Sin clave", hint: "Inferencia ultrarrápida (tier gratuito)" },
        { id: "sambanova", name: "SambaNova", baseUrl: "https://api.sambanova.ai/v1", defaultModel: "gpt-oss-120b", activeModel: "gpt-oss-120b", configured: false, keyLast4: "", state: "NO_KEY", label: "Sin clave", hint: "Modelos open-weights rápidos" },
      ];
    }

    for (const p of providers) {
      const card = document.createElement("div");
      card.className = "settings-provider-card";

      const head = document.createElement("div");
      head.className = "settings-provider-head";
      const nameEl = document.createElement("div");
      nameEl.className = "settings-provider-name";
      nameEl.textContent = p.name;
      head.appendChild(nameEl);

      const statusEl = document.createElement("div");
      statusEl.className = `settings-provider-status provider-health-pill ${healthStatusClass(p.state)}`;
      statusEl.textContent = p.label || "Sin clave";
      head.appendChild(statusEl);
      card.appendChild(head);

      const hintEl = document.createElement("div");
      hintEl.className = "settings-hint";
      hintEl.textContent = p.configured
        ? `${p.hint || p.baseUrl} · Clave guardada (••••${p.keyLast4 || "****"})`
        : `${p.hint || p.baseUrl} · Sin clave configurada`;
      card.appendChild(hintEl);

      const keyInput = document.createElement("input");
      keyInput.type = "password";
      keyInput.className = "settings-input";
      keyInput.placeholder = p.configured
        ? `Nueva clave para actualizar (actual: ••••${p.keyLast4 || "****"})`
        : "Pega tu API key gratuita (cifrada con safeStorage)";
      keyInput.value = "";

      const modelInput = document.createElement("input");
      modelInput.type = "text";
      modelInput.className = "settings-input";
      modelInput.placeholder = `Modelo por defecto: ${p.defaultModel}`;
      modelInput.value = p.activeModel || "";

      const row = document.createElement("div");
      row.className = "settings-provider-actions";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn btn-primary btn-sm";
      saveBtn.textContent = p.configured ? "Actualizar (cifrado)" : "Guardar (cifrado)";

      const pingBtn = document.createElement("button");
      pingBtn.type = "button";
      pingBtn.className = "btn btn-ghost btn-sm";
      pingBtn.textContent = "Probar conexión (Ping)";

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-ghost btn-sm danger";
      delBtn.textContent = "Eliminar llave";
      delBtn.style.display = p.configured ? "inline-flex" : "none";

      row.appendChild(saveBtn);
      row.appendChild(pingBtn);
      row.appendChild(delBtn);

      const diagEl = document.createElement("div");
      diagEl.className = "settings-hint provider-ping-diag";
      const savedPing = pingResultsByProvider.get(p.id);
      if (savedPing) {
        diagEl.textContent = savedPing.text;
        diagEl.className = `settings-hint provider-ping-diag ${savedPing.cls}`;
      } else if (p.authError && p.authError.message) {
        diagEl.textContent = `HTTP ${p.authError.status} · ${p.authError.message}`;
        diagEl.className = "settings-hint provider-ping-diag settings-status-err";
      }

      card.appendChild(keyInput);
      card.appendChild(modelInput);
      card.appendChild(row);
      card.appendChild(diagEl);
      providersContainer.appendChild(card);

      saveBtn.addEventListener("click", async () => {
        const apiKey = keyInput.value.trim();
        const modelId = modelInput.value.trim() || p.defaultModel;
        try {
          const res = await ogApi.providers.save({
            provider: p.id,
            baseUrl: p.baseUrl,
            apiKey,
            modelId,
            name: p.name,
          });
          if (res && res.ok) {
            keyInput.value = "";
            pingResultsByProvider.set(p.id, { text: "Guardado y cifrado con safeStorage.", cls: "settings-status-ok" });
            await load();
            await renderProvidersList();
          } else {
            pingResultsByProvider.set(p.id, { text: `Error al guardar: ${(res && res.error) || "desconocido"}`, cls: "settings-status-err" });
            diagEl.textContent = pingResultsByProvider.get(p.id).text;
            diagEl.className = "settings-hint provider-ping-diag settings-status-err";
          }
        } catch (e) {
          diagEl.textContent = `Error al guardar: ${e.message}`;
          diagEl.className = "settings-hint provider-ping-diag settings-status-err";
        }
      });

      pingBtn.addEventListener("click", async () => {
        pingBtn.disabled = true;
        const origText = pingBtn.textContent;
        pingBtn.textContent = "Probando...";
        diagEl.textContent = "Enviando petición mínima real...";
        diagEl.className = "settings-hint provider-ping-diag";
        try {
          const res = await ogApi.free.ping({
            provider: p.id,
            apiKey: keyInput.value.trim() || undefined,
            modelId: modelInput.value.trim() || undefined,
          });
          if (res && res.ok) {
            const msg = `HTTP ${res.status || 200} · ${res.model || p.activeModel || p.defaultModel} · ${res.latencyMs || 0} ms`;
            pingResultsByProvider.set(p.id, { text: msg, cls: "settings-status-ok" });
          } else {
            const statusPart = res && res.status ? `HTTP ${res.status}` : "Error de red";
            const modelPart = (res && res.model) || p.activeModel || p.defaultModel;
            const errPart = (res && res.error) ? String(res.error).replace(/^HTTP\s+\d+:\s*/i, "") : "Conexión fallida";
            const msg = `${statusPart} · ${modelPart} · ${(res && res.latencyMs) || 0} ms · ${errPart}`;
            pingResultsByProvider.set(p.id, { text: msg, cls: "settings-status-err" });
          }
          await renderProvidersList();
        } catch (e) {
          const msg = `Error de ping · ${e.message}`;
          pingResultsByProvider.set(p.id, { text: msg, cls: "settings-status-err" });
          diagEl.textContent = msg;
          diagEl.className = "settings-hint provider-ping-diag settings-status-err";
        } finally {
          pingBtn.disabled = false;
          pingBtn.textContent = origText;
        }
      });

      delBtn.addEventListener("click", async () => {
        try {
          await ogApi.providers.removeKey({ provider: p.id, name: p.name });
          keyInput.value = "";
          pingResultsByProvider.delete(p.id);
          await load();
          await renderProvidersList();
        } catch (e) {
          diagEl.textContent = `Error eliminando llave: ${e.message}`;
        }
      });
    }
  }

  refreshBtn.addEventListener("click", async () => {
    await renderProvidersList();
  });

  cascadeBtn.addEventListener("click", async () => {
    cascadeBtn.disabled = true;
    const orig = cascadeBtn.textContent;
    cascadeBtn.textContent = "Probando cascada...";
    cascadeResult.textContent = "Ejecutando petición mínima a través de la cascada Cloud Free...";
    cascadeResult.className = "cascade-result-box";
    try {
      const res = await ogApi.free.testCascade();
      cascadeResult.textContent = "";
      const summaryLine = document.createElement("div");
      summaryLine.style.fontWeight = "600";
      if (res && res.ok) {
        cascadeResult.className = "cascade-result-box settings-status-ok";
        summaryLine.textContent = `Éxito · Proveedor: ${res.providerUsed} · Modelo: ${res.modelUsed} · HTTP ${res.status || 200} · ${res.latencyMs} ms`;
      } else {
        cascadeResult.className = "cascade-result-box settings-status-err";
        summaryLine.textContent = `Fallo (${(res && res.errorCode) || "ERROR"}): ${(res && res.error) || "No se pudo completar la cascada"}`;
      }
      cascadeResult.appendChild(summaryLine);

      if (res && Array.isArray(res.failoverTrace) && res.failoverTrace.length > 0) {
        const traceWrap = document.createElement("div");
        traceWrap.className = "cascade-trace-list";
        for (const hop of res.failoverTrace) {
          const item = document.createElement("div");
          item.className = "cascade-trace-item";
          item.textContent = `↳ Salto: ${hop.provider} (${hop.model}) · HTTP ${hop.status} · ${hop.reason} · ${hop.latencyMs || 0} ms`;
          traceWrap.appendChild(item);
        }
        cascadeResult.appendChild(traceWrap);
      }
      await renderProvidersList();
    } catch (e) {
      cascadeResult.className = "cascade-result-box settings-status-err";
      cascadeResult.textContent = `Error ejecutando cascada: ${e.message}`;
    } finally {
      cascadeBtn.disabled = false;
      cascadeBtn.textContent = orig;
    }
  });

  await renderProvidersList();
  return wrap;
}

async function renderLocalModelServer() {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = "Servidor de Modelos Local (Respaldo)";
  wrap.appendChild(h);

  const hint = document.createElement("div");
  hint.className = "settings-hint";
  hint.textContent = "Los modelos locales se usan ÚNICAMENTE como último recurso tras T1 → T2 → T3 (Vortex Gateway y proveedores cloud gratuitos). Solo loopback 127.0.0.1 / localhost, puertos no reservados de Vortex.";
  wrap.appendChild(hint);

  // URL de servidor local personalizado opcional
  const urlRow = document.createElement("div");
  urlRow.className = "settings-row";
  const urlLabel = document.createElement("label");
  urlLabel.className = "settings-label";
  urlLabel.textContent = "Servidor local personalizado (opcional)";
  urlRow.appendChild(urlLabel);
  const urlInput = document.createElement("input");
  urlInput.type = "text";
  urlInput.className = "settings-input";
  urlInput.placeholder = "http://127.0.0.1:11434";
  urlInput.value = config && config.localLlmUrl ? config.localLlmUrl : "";
  urlInput.addEventListener("input", (e) => {
    config.localLlmUrl = e.target.value.trim();
    save();
  });
  urlRow.appendChild(urlInput);
  const urlHint = document.createElement("div");
  urlHint.className = "settings-hint";
  urlHint.textContent = "Ej: Bionic, Jan, llama.cpp local. Solo http:// en loopback. Se ignora si no supera la validación de seguridad.";
  urlRow.appendChild(urlHint);
  wrap.appendChild(urlRow);

  const list = document.createElement("div");
  list.className = "settings-env-list";
  wrap.appendChild(list);

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-primary btn-sm";
  btn.textContent = "Detectar modelos locales";
  btn.addEventListener("click", async () => {
    list.innerHTML = "";
    const loading = document.createElement("div");
    loading.textContent = "Descubriendo Ollama (11434), LM Studio (1234) y servidor personalizado...";
    list.appendChild(loading);
    try {
      const res = await ogApi.local.discover({ customLocalUrl: config && config.localLlmUrl ? config.localLlmUrl : "" });
      list.innerHTML = "";
      if (res.ok && res.models && res.models.length) {
        const note = document.createElement("div");
        note.className = "settings-hint";
        note.textContent = "Modelos detectados (último recurso tras T1→T2→T3):";
        list.appendChild(note);
        for (const m of res.models) {
          const row = document.createElement("div");
          row.className = "settings-env-item";
          const name = document.createElement("span");
          name.className = "settings-env-name";
          name.textContent = m.name;
          const prov = document.createElement("span");
          prov.className = "settings-env-kind";
          prov.textContent = m.provider;
          const sel = document.createElement("button");
          sel.type = "button";
          sel.className = "btn btn-ghost btn-sm";
          sel.textContent = "Usar como respaldo local";
          sel.addEventListener("click", () => {
            settings.pythonEnv = m.id;
            save();
          });
          row.appendChild(name);
          row.appendChild(prov);
          row.appendChild(sel);
          list.appendChild(row);
        }
      } else {
        const empty = document.createElement("div");
        empty.className = "settings-env-empty";
        empty.textContent = "No se detectaron modelos locales en loopback. Instala Ollama (11434) o LM Studio (1234), o configura una URL local válida.";
        list.appendChild(empty);
      }
    } catch (e) {
      list.innerHTML = "";
      const err = document.createElement("div");
      err.className = "settings-env-empty";
      err.textContent = "Error al descubrir modelos locales.";
      list.appendChild(err);
    }
  });
  wrap.appendChild(btn);
  return wrap;
}

// ---------- Guardado ----------
async function save() {
  try {
    const next = { ...config, settings };
    await ogApi.settings.update(next);
    config = next;
  } catch (e) {
    // silencioso
  }
}

// ---------- Apertura / cierre ----------
async function openSettings(targetSection) {
  await load();
  renderNav();
  await openSection(targetSection || activeSection || "aiProviders");
  modal.style.display = "flex";
}

function closeSettings() {
  modal.style.display = "none";
  activeSection = null;
}

function init() {
  btnBack?.addEventListener("click", closeSettings);
  backdrop?.addEventListener("click", (e) => { if (e.target === backdrop) closeSettings(); });
  inputSearch?.addEventListener("input", () => {
    activeSection = null;
    renderNav();
    detailBody.innerHTML = "";
    detailTitle.textContent = "Selecciona una sección";
  });

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey && e.key === ",") || (e.ctrlKey && e.shiftKey && e.key === "P")) {
      e.preventDefault();
      if (modal.style.display === "flex") closeSettings();
      else openSettings();
    }
    if (modal.style.display === "flex" && e.key === "Escape") {
      closeSettings();
    }
  });
}

export { openSettings, init };
