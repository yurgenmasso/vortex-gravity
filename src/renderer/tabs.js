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
let terminalProcs = new Map(); // tabId -> { id: ipcTerminalId }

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

  // Solo crear paneles para terminales dinámicas; los demás ya están en index.html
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
}

function addTerminalTab() {
  terminalCounter++;
  const id = `terminal-${terminalCounter}`;
  const label = `Terminal ${terminalCounter}`;
  tabs.push({ id, type: "terminal", label, closable: true });

  if (ogApi && ogApi.terminal) {
    ogApi.terminal.spawn({ id, workspace: null }).then((res) => {
      if (res.ok) {
        terminalProcs.set(id, { id: res.id });
      }
    }).catch(() => {});
  }

  switchTab(id);
  renderTabs();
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

tabNewBtn?.addEventListener("click", () => addTerminalTab());

export function initTabs() {
  renderTabs();
  switchTab("agent");
}

export function getTabs() { return tabs; }
export function getActiveTab() { return activeTab; }
export function switchToTab(tabId) { switchTab(tabId); }
export function addTab(tab) { tabs.push(tab); renderTabs(); }
export function removeTab(tabId) { closeTab(tabId); }
