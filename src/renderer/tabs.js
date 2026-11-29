const ogApi = window.ogApi;
const $ = (id) => document.getElementById(id);

const tabStrip = $("topbar-tabs");
const tabPanels = $("tab-panels");
const tabNewBtn = $("tab-new");

let tabs = [
  { id: "agent", type: "agent", label: "Agent", closable: false },
  { id: "files", type: "files", label: "Files", closable: false },
  { id: "changes", type: "changes", label: "Changes", closable: false },
  { id: "browser", type: "browser", label: "Browser", closable: false },
];
let terminalCounter = 0;
let activeTab = "agent";
let activeWorkspace = null;
let terminalProcs = new Map(); // tabId -> { id: ipcTerminalId }
let tabMenuEl = null;

function panelIdFor(tabId) {
  return `panel-${tabId}`;
}

function renderTabs() {
  tabStrip.innerHTML = "";
  for (const tab of tabs) {
    const btn = document.createElement("button");
    btn.className = `tab${tab.id === activeTab ? " active" : ""}`;
    btn.dataset.tab = tab.id;
    btn.type = "button";

    const labelSpan = document.createElement("span");
    labelSpan.textContent = tab.label;
    btn.appendChild(labelSpan);

    if (tab.closable) {
      const closeBtn = document.createElement("button");
      closeBtn.className = "tab-close";
      closeBtn.type = "button";
      closeBtn.title = "Cerrar pestaña";
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeTab(tab.id);
      });
      btn.appendChild(closeBtn);
    }

    btn.addEventListener("click", () => switchTab(tab.id));
    tabStrip.appendChild(btn);
  }
  tabStrip.appendChild(tabNewBtn);
}

function ensurePanel(tab) {
  let panel = document.getElementById(panelIdFor(tab.id));
  if (panel) return panel;

  if (tab.type !== "terminal") return null;

  panel = document.createElement("div");
  panel.className = `tab-panel tab-terminal`;
  panel.id = panelIdFor(tab.id);
  panel.innerHTML = `
    <div class="terminal-panel">
      <div class="terminal-toolbar">
        <div class="terminal-path" id="terminal-path-${tab.id}">Sin carpeta abierta</div>
        <div class="terminal-actions">
          <button class="iconbtn" id="terminal-clear-${tab.id}" title="Limpiar pantalla">⌧</button>
        </div>
      </div>
      <div class="terminal-output" id="terminal-output-${tab.id}"></div>
      <div class="terminal-input-wrap">
        <span class="terminal-prompt">▶</span>
        <input type="text" id="terminal-input-${tab.id}" placeholder="Escribe un comando...">
      </div>
    </div>
  `;

  tabPanels.appendChild(panel);
  setupTerminalPanel(tab);
  const pathEl = $(`terminal-path-${tab.id}`);
  if (pathEl && tab.workspace) {
    pathEl.textContent = tab.workspace.split(/[\\/]/).filter(Boolean).pop() || tab.workspace;
  }
  return panel;
}

function switchTab(tabId) {
  if (tabId === activeTab) return;
  const tab = tabs.find((t) => t.id === tabId);
  if (!tab) return;

  document.querySelector(`.tab[data-tab="${activeTab}"]`)?.classList.remove("active");
  document.getElementById(panelIdFor(activeTab))?.classList.remove("active");

  activeTab = tabId;
  ensurePanel(tab);

  document.querySelector(`.tab[data-tab="${tabId}"]`)?.classList.add("active");
  document.getElementById(panelIdFor(tabId))?.classList.add("active");

  // Actualizar ruta de la terminal si corresponde
  if (tab.type === "terminal") {
    const pathEl = $(`terminal-path-${tab.id}`);
    if (pathEl && tab.workspace) {
      pathEl.textContent = tab.workspace.split(/[\\/]/).filter(Boolean).pop() || tab.workspace;
    }
  }
}

function addTerminalTab() {
  terminalCounter++;
  const id = `terminal-${terminalCounter}`;
  const label = `Terminal ${terminalCounter}`;
  tabs.push({ id, type: "terminal", label, closable: true, workspace: activeWorkspace });

  if (ogApi && ogApi.terminal) {
    ogApi.terminal.spawn({ id, workspace: activeWorkspace }).then((res) => {
      if (res.ok) {
        terminalProcs.set(id, { id: res.id });
      }
    }).catch(() => {});
  }

  switchTab(id);
  renderTabs();
}

function closeTabMenu() {
  if (tabMenuEl) {
    tabMenuEl.remove();
    tabMenuEl = null;
  }
}

function openTabMenu() {
  closeTabMenu();
  const rect = tabNewBtn.getBoundingClientRect();
  const menu = document.createElement("div");
  tabMenuEl = menu;
  menu.className = "tab-menu";
  menu.style.cssText = `position:fixed;top:${rect.bottom + 6}px;right:${window.innerWidth - rect.right}px;z-index:1000;`;

  const items = [
    { view: "agent", label: "Agent", icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/></svg>' },
    { view: "terminal", label: "Terminal", icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><polyline points="20 17 14 11 20 5"/></svg>' },
    { view: "changes", label: "Changes", icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="10 20 7 14 15 8 9 2"/></svg>' },
    { view: "notebook", label: "Notebook", icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/></svg>' },
    { view: "browser", label: "Browser", icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 0-9 10c0 2.8 1.2 5.4 3 7.2"/></svg>' },
    { view: "files", label: "Files", icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>' },
  ];

  const head = document.createElement("div");
  head.className = "tab-menu-head";
  head.textContent = "Agregar vista";
  menu.appendChild(head);

  for (const it of items) {
    const item = document.createElement("button");
    item.className = "tab-menu-item";
    item.type = "button";
    item.dataset.view = it.view;
    item.innerHTML = `<span class="tab-menu-icon">${it.icon}</span><span class="tab-menu-label">${it.label}</span>`;
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTabMenu();
      openView(it.view);
    });
    menu.appendChild(item);
  }

  document.body.appendChild(menu);

  const removeOnOutside = (e) => {
    if (!menu.contains(e.target)) {
      closeTabMenu();
      window.removeEventListener("click", removeOnOutside);
      window.removeEventListener("keydown", onKey);
    }
  };
  const onKey = (e) => { if (e.key === "Escape") { closeTabMenu(); window.removeEventListener("click", removeOnOutside); window.removeEventListener("keydown", onKey); } };
  window.addEventListener("click", removeOnOutside);
  window.addEventListener("keydown", onKey);
}

function openView(view) {
  if (view === "agent") {
    switchToTab("agent");
  } else if (view === "terminal") {
    addTerminalTab();
  } else if (view === "changes") {
    switchToTab("changes");
  } else if (view === "notebook") {
    switchToTab("notebook");
  } else if (view === "browser") {
    switchToTab("browser");
  } else if (view === "files") {
    switchToTab("files");
  }
}

function closeTab(tabId) {
  const idx = tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return;
  const tab = tabs[idx];

  if (tab.type === "terminal") {
    const proc = terminalProcs.get(tabId);
    if (proc && ogApi && ogApi.terminal) {
      ogApi.terminal.kill({ id: proc.id }).catch(() => {});
    }
    terminalProcs.delete(tabId);
  }

  const wasActive = tabId === activeTab;
  tabs.splice(idx, 1);

  if (wasActive) {
    const fallback = tabs[0];
    if (fallback) switchTab(fallback.id);
  }

  renderTabs();
}

function setupTerminalPanel(tab) {
  const input = $(`terminal-input-${tab.id}`);
  const output = $(`terminal-output-${tab.id}`);
  const clearBtn = $(`terminal-clear-${tab.id}`);

  if (!input || !output) return;

  const appendOutput = (text) => {
    output.textContent += text;
    output.scrollTop = output.scrollHeight;
  };

  clearBtn?.addEventListener("click", () => {
    output.textContent = "";
  });

  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const cmd = input.value;
      input.value = "";
      appendOutput(`$ ${cmd}\n`);
      if (ogApi && ogApi.terminal) {
        const proc = terminalProcs.get(tab.id);
        if (proc) {
          ogApi.terminal.send({ id: proc.id, data: cmd + "\n" }).catch(() => {});
        }
      }
    }
  });

  setInterval(async () => {
    if (!ogApi || !ogApi.terminal) return;
    const proc = terminalProcs.get(tab.id);
    if (!proc) return;
    try {
      const res = await ogApi.terminal.read({ id: proc.id });
      if (res.ok && res.output) {
        appendOutput(res.output);
      }
    } catch (_) {}
  }, 1000);
}

tabNewBtn?.addEventListener("click", openTabMenu);

export function initTabs() {
  renderTabs();
  switchTab("agent");
}

export function addTerminalTabExported() {
  addTerminalTab();
}

export function getTabs() { return tabs; }
export function getActiveTab() { return activeTab; }
export function switchToTab(tabId) { switchTab(tabId); }
export function addTab(tab) { tabs.push(tab); renderTabs(); }
export function removeTab(tabId) { closeTab(tabId); }
export function setActiveWorkspace(path) { activeWorkspace = path; }
