# Informe Técnico — VORTEX Gravity (Fase 2)

Producto de escritorio Agent-First por **Grupo Vórtice / VORTEX CORE**.
Stack: Electron + HTML5 + CSS moderno + JavaScript modular (sin frameworks de compilación).

## Estructura de carpetas final

```
vortex-open-gravity/
├── package.json              # productName: VORTEX Gravity, appId com.grupovortice.vortexgravity, icon assets/icon.ico
├── .gitignore                # node_modules/, dist/
├── make_branding.py          # script Python de procesamiento de branding (Pillow)
├── REPORTE_TECNICO.md
├── assets/
│   ├── vortex_core_isologo_transparente.jpg   # origen (entregado)
│   ├── vortex_core_isologo_transparente.png   # origen alternativo
│   ├── vortex-logo.png              # isologo completo, fondo transparente (umbral JPG)
│   ├── vortex-mark.png              # espiral solo (mitad izquierda), cuadrada centrada, transparente
│   └── icon.ico                     # icono multiresolucion 256/128/64/48/32/16
├── src/main/
│   ├── index.js         # Proceso principal: ventana, IPC config/modelos/sesiones/agente/archivos/terminal/cambios/audio/auto-free
│   ├── agent.js         # Motor agéntico: herramientas, executeTool, xmlFallbackSystemPrompt, resolveSafe
│   └── freeRouter.js    # Auto Free Router: descubrimiento y rotación de modelos gratuitos ($0 garantizado)
├── src/preload/index.js # contextBridge ogApi (config, models, chat, session{list,get,save,delete,rename,export}, workspace, files, changes, terminal, window, shell, audio, free, app)
├── src/renderer/
│   ├── index.html       # UI: topbar, sidebar, agent view, 4 paneles tab, composer, modal modelos
│   ├── styles.css       # Variables CSS, claro/oscuro, paleta VORTEX, paneles Files/Changes/Terminal/Browser
│   ├── app.js           # Boot: sidebar, sesiones, tema, agente (eventos multi-paso), tabs init, menú ⋮ sesión
│   ├── chat.js          # Conversacion + agente Ask/Plan/Code: streaming, tool calls, confirm Manual, tarjetas UI, Auto Free
│   ├── tabs.js          # 4 pestañas: Files (monaco), Changes (diff), Terminal (spawn/kill por pestaña), Browser (webview)
│   ├── markdown.js      # Renderizador Markdown con sanitización XSS (escape &<>"', enlaces solo http/https, rel noopener noreferrer)
│   ├── models.js        # Gestión de perfiles de modelo/API con safeStorage
│   ├── models.js        # Gestor universal de modelos (modal, presets, detectar, probar)
│   └── markdown.js      # Renderizador Markdown (bloques de código con Copiar)
└── node_modules/        # electron, electron-builder, monaco-editor (no versionar)
```

## v1.4.0 — PASO A1 + A2 + A3 (2026-11-29)

- **Sidebar por proyectos:** lista jerárquica bajo `Proyectos` con cabecera colapsable por carpeta, botón `+` (nueva conversación vinculada al proyecto), menú `⋮` del proyecto (quitar de lista sin borrar disco), campo `Buscar...` en tiempo real, clic fija workspace activo para Files/Changes/Terminal/Notebook, pie del sidebar `Vortex Core` + engranaje `Configuración`.
- **Barra de solapas con menú `+` de 6 vistas:** `Agent` (pestaña principal) + pestañas dinámicas con `×`; menú flotante con exactamente Agent, Terminal, Changes, Notebook, Browser, Files (iconos SVG); cierra al elegir, `Escape` o clic fuera.
- **Composer estilo Kilo:** caja redondeada con `[+]` adjuntar, selector `[Code ▾]` (Code/Architect/Ask/Debug), selector unificado `[Auto Free ▾]` activo por defecto mostrando `T1 · <modelo>`, selector `[Auto ▾]`, círculo SVG de consumo de contexto, micrófono, envío circular. Barra de estado 28px: `Local` + rama git, `↑/↓` tokens, `$0.00`, estado router `T1 Listo`/`T2 Respaldo`/Sin llave.
- **Panel de configuración a 2 columnas:** nav izquierda con buscador + 11 secciones (Acerca de, Cuenta, Apariencia, Python/Conda, Cuadernos, Notificaciones, Privacidad, Atajos, Comportamiento Agente, Proveedores IA, Servidor Local Modelo). Proveedores IA con save/test/removeKey (OpenRouter, Groq, Gemini, Ollama loopback); API keys cifradas con `safeStorage` solo en `src/main/` (renderer recibe solo estado booleano).
- **Motor Auto Free 4 fuentes $0:** OpenRouter (descubrimiento caché 30 min, pricing 0/0), Groq, Google Gemini (OpenAI-compatible), Ollama local; prioridad estricta T1→T2→T3, cooldown con `Retry-After` (5 min default), tope 4 reintentos/turno, recuperación automática a T1; `NO_FREE_PROVIDER_CONFIGURED` sin llaves ni Ollama.
- **Blindaje:** CSP (`default-src 'self'`, `script-src 'self'` sin `unsafe-inline`/`unsafe-eval`), sanitización XSS intacta en markdown.js, `redirect: 'error'` + `isAllowedHost` anti-SSRF en streaming, `execFileSync` con `timeout`/`maxBuffer` y `--` aislado en git diff (anti-CWE-88), `contextIsolation: true`/`nodeIntegration: false`, `<webview>` aislado.
- **Pruebas:** 73/73 PASS (incluye integridad ES modules, integridad DOM index.html↔renderer, seguridad loopback/SSRF/git-inyección, paridad estática ogApi).

## v1.4.1 — PASO A7 + PASO A8 CONSOLIDADO (2026-11-29)

- **Paridad visual Kilo:** cabecera de Configuración en bloque flex vertical limpio (`display: flex; flex-direction: column; gap: 8px; padding: 16px 14px 10px`) con botón `← Volver a la app` en una sola línea (`white-space: nowrap`) y cero solapamiento con el título `Configuración`; menú flotante `+` de 6 vistas con `position: fixed`, `z-index: 1000` y cálculo con `getBoundingClientRect()` del botón `+`.
- **Selector de modelos 2 columnas:** hitbox completo del botón de modelos (`pointer-events: none` en `<span>`/`<svg>` hijos), etiqueta limpia sin duplicados ni `Tundefined` (`Auto Free`, `Auto Frontier`, etc.), función `normalizeTierLabel` con validación `["T1", "T2", "T3", "Local"]`.
- **Permisos Auto/Manual:** botón `[Auto ▾]` / `[Manual ▾]` con popover que abre hacia arriba (`bottom: calc(100% + 8px); right: 0; z-index: 70`) con opciones `Auto` (ejecución automática confinada al workspace activo, bloqueando rutas fuera del workspace y operaciones destructivas) y `Manual` (diálogo de aprobación `Permitir`/`Rechazar` con comando/ruta exacta). `approvalMode` validado estrictamente contra `["auto", "manual"]`, persistido en configuración, sincronizado con `AI → Comportamiento del Agente` en `settings.js`, etiqueta del botón actualizada (`Auto ▾` / `Manual ▾`), cierre con `Escape`, clic fuera o al elegir opción.
- **Normalización de proyectos/chats:** `normalizeWorkspaceKey(p)` (en `src/main/index.js` y `src/renderer/app.js`) que normaliza rutas de Windows de forma determinista (`path.resolve`, barras unificadas sin barra final redundante, `.toLowerCase()` en Windows); `chats:create` acepta `{ title, workspacePath }` y guarda `workspacePath` normalizado en el chat en disco; agrupación por proyecto en `renderSidebar()` compara con `normalizeWorkspaceKey`; tarjeta `"Sin proyecto"` oculta cuando no tiene conversaciones huérfanas; carpetas nuevas del `+` superior se acumulan sin duplicar rutas equivalentes.
- **Fila de conversación en sidebar:** título con 100% de ancho disponible (`display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: #111827`) que nunca se corta en `Nu...`; fecha compacta debajo en sublínea discreta (`font-size: 10.5px; color: #9CA3AF`, formato `dd/mm · hh:mm` o `hh:mm` si es hoy) y botón `⋮` alineado a la derecha sin invadir el texto del título.
- **Logo oficial de VORTEX Gravity:** eliminado `<img src="../../assets/vortex-mark.png">` roto en la cabecera izquierda del sidebar; cargado `./assets/vortex-gravity-logo.jpg` con `object-fit: contain`, fondo blanco limpio (`#FFFFFF`), `height: 34px; max-width: 185px` (sin duplicar texto amontonado encima, dejando solo subtítulo discreto `Grupo Vórtice`); CSP `img-src 'self'` permite la imagen local sin bloqueos.
- **Pie del sidebar con engranaje limpio:** sidebar con `display: flex; flex-direction: column; height: 100%`, lista de proyectos con `flex: 1; min-height: 0; overflow-y: auto` y pie anclado abajo (`margin-top: auto; border-top: 1px solid #E5E7EB`); ícono de engranaje estándar limpio y simétrico (`width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"` con círculo central `cx="12" cy="12" r="3"` + contorno de 8 dientes).
- **Anti-traversal reforzado:** vector de escape profundo `src\..\..\..\windows\win.ini` confirmado rechazado por `resolveSafe` en `tests/stress_autofree.test.js`; cobertura total de rutas absolutas, UNC, bytes nulos, `~/../../etc/passwd` y variantes Windows/Linux.
- **Pruebas automatizadas:** **155 pruebas totales** (`router_and_chats.test.js` 106/106 PASS + `stress_autofree.test.js` 49/49 PASS, 0 fallos), incluyendo normalización de rutas Windows, validación estricta de `approvalMode` (`"auto"` / `"manual"` únicamente), etiqueta de botón `Auto Free` sin `"undefined"` ni duplicación, presencia de las 6 vistas en el menú `+` y existencia física del archivo `src/renderer/assets/vortex-gravity-logo.jpg`.
- **Validación obligatoria:** `node --check` sobre todos los JS modificados (OK); arranque limpio de Electron con 0 errores en `stderr` (renderer + preload); `package.json` `"version": "1.4.1"`; `"src/renderer/assets/**/*"` incluido en `build.files`; `"!tests/**"` excluido del empaquetado final; CSP sin `unsafe-inline`/`unsafe-eval`, `contextIsolation: true`, `nodeIntegration: false`, `<webview>` aislado, cifrado de llaves con `safeStorage`, `document.createElement` + `textContent` (sin `innerHTML` con datos externos).

## v1.4.2 — PASO B1 + B2 + B3 (2026-11-30)

- **Modo autónomo vía Vortex Gateway (malla autónoma):** `src/main/freeRouter.js` agrega validación de hosts Vortex Gateway (`http://127.0.0.1:9000`, `http://localhost:9000`, `https://*.vortexcore.space`, `https://*.trycloudflare.com`), `fetchVortexGatewayModels` (GET `/gateway/models` con header `X-Vortex-Key`), `getVortexGatewayProfile` y `selectFreeModelAsync` que prioriza Vortex Gateway antes que T1→T2→T3. `src/main/index.js` agrega IPC `vortex:connect`/`vortex:disconnect`/`vortex:status`/`vortex:models`, `attemptVortexStream` (POST `/chat/completions` con headers `X-Vortex-Model` y `X-Vortex-Tier`, cifrado de `partnerKey` vía `safeStorage` solo en `src/main/`), y `chat:stream` intenta Vortex Gateway primero antes del fallback a Auto Free existente. `models:catalog` incluye modelos de Vortex Gateway cuando está conectado.
- **Config → Cuenta / Vortex Core:** `src/renderer/settings.js` `renderAccount` ahora renderiza tarjeta Vortex Gateway con campo URL (predeterminado `http://127.0.0.1:9000`), campo llave de socio (`vk_<id>.<secret>`, tipo password, cifrada localmente), botones `Conectar a Vortex Core`, `Probar conexión` (valida `/gateway/auth/session`), `Desconectar`, y estado de conexión (`Conectado a Vortex Core · $0.00`). La llave nunca viaja en claro al renderer.
- **Auto Free con prioridad Vortex Gateway:** `src/renderer/chat.js` consulta `vortex.status()` al iniciar; si está conectado, muestra el proveedor como Vortex Core en la píldora Auto Free; si no hay proveedor gratuito ni Vortex Gateway, avisa al usuario para conectar desde Configuración.
- **Versión:** `package.json` `"version": "1.4.2"`. Empaquetado excluye `tests/**` y `REPORTE_TECNICO.md` del instalador final.
- **Pruebas:** suites `router_and_chats.test.js` y `stress_autofree.test.js` actualizadas con pruebas de Vortex Gateway (validación de hosts, selección prioritaria, cifrado de clave, desconexión).

## Cómo arrancar

Requisitos: Node.js + Python (solo para regenerar branding).

```powershell
cd C:\Users\USER\Desktop\vortex-open-gravity
npm install
npm start          # o npm run dev
```

Empaquetar instalador `.exe` (Windows, icono `assets/icon.ico`):
```powershell
npm run dist       # NSIS -> VORTEX-Gravity-Setup-1.4.1.exe
npm run pack       # directorio sin empaquetar
```

Si la descarga del binario de Electron se interrumpe:
```powershell
node node_modules/electron/install.js
```

## Archivos modificados/creados en esta sesión

- `package.json` (versión 1.4.1, `src/renderer/assets/**/*` incluido en `build.files`, `!tests/**` excluido)
- `REPORTE_TECNICO.md` (sección v1.4.1)
- `src/main/index.js` (`normalizeWorkspaceKey`, `session:save` normaliza `workspace`, nuevo IPC `chats:create`, validación `approvalMode` en `config:set`)
- `src/preload/index.js` (expone `ogApi.chats.create`)
- `src/renderer/app.js` (`normalizeWorkspaceKey`, `sessionBelongsToWorkspace`, agrupación sidebar con normalización, botón `+` del proyecto usa `ogApi.chats.create` con `workspacePath`, `renderSessionItem` reestructurado con `.s-body` y fecha compacta, `formatCompactTime`, boot sin sobrescribir `sb-logo`)
- `src/renderer/index.html` (sidebar header con logo oficial `./assets/vortex-gravity-logo.jpg`, engranaje SVG `stroke-width="1.8"`)
- `src/renderer/styles.css` (`.sb-logo-img` con `height:34px; max-width:185px; object-fit:contain; background:#FFFFFF`, sesión fila 2 líneas, `.session-menu` anclado derecho, `.sidebar-section flex:1 min-height:0`, `.sidebar-foot margin-top:auto`, cabecera Configuración vertical)
- `src/renderer/assets/vortex-gravity-logo.jpg` (nuevo: logo oficial VORTEX Gravity, 1.16 MB)
- `tests/router_and_chats.test.js` (11 pruebas nuevas PASO A7: botón Auto Free sin Tundefined, aprobación approvalMode, menú + 6 vistas)
- `tests/stress_autofree.test.js` (vector traversal profundo `src\..\..\..\windows\win.ini`)

## 1. Correcciones visuales (prioridad) — realizada

- **Branding regenerado:** `make_branding.py` usa umbral `max(R,G,B) < 35` → alfa 0 (elimina artefactos JPG), suavizado de bordes. `vortex-mark.png` recorta solo la **mitad izquierda** (espiral, sin texto "VORTEX"), bounding box centrada en lienzo cuadrado. `icon.ico` multiresolución desde `vortex-mark.png`.
- **Rutas de imagen corregidas:** `../../assets/vortex-logo.png` (bienvenida) y `../../assets/vortex-mark.png` (sidebar) desde `src/renderer/`.
- **Barra superior:** eliminados botones personalizados de minimizar/maximizar/cerrar HTML; solo `titleBarOverlay` nativo de Windows a la derecha. `padding-right: 150px` en `.topbar` para que pestañas `Agent/Files/Changes/Terminal/Browser/+` no choquen con controles de Windows.
- **Sidebar:** `box-sizing: border-box` global, `height: 100vh; overflow: hidden` en layout. Pie del sidebar `flex-shrink: 0` fijo abajo; lista de sesiones scrolleable (`.sidebar-scroll`) en el medio; `+ Nueva sesión` con padding interno sin salirse del borde. Botones Modelos/Ajustes, Tema y sello VORTEX CORE visibles.
- **Composer:** `bottom: 16px` con `margin-bottom` cómodo, borde redondeado `18px`, sombra. Selector de modelos se despliega **hacia arriba** (`.model-list` con `bottom: calc(100% + 6px)`).

## 2. Rebranding oficial a VORTEX Gravity

- Título de ventana: `VORTEX Gravity`.
- `sidebar-brand`: `VORTEX Gravity · by Grupo Vórtice / VORTEX CORE`.
- `package.json`: `productName: "VORTEX Gravity"`, `appId: "com.grupovortice.vortexgravity"`, `nsis.artifactName: "VORTEX-Gravity-Setup-${version}.exe"`.
- CSS comentario actualizado a "VORTEX Gravity — VORTEX CORE (Fase 2)".

## 3. Motor Agéntico Multi-Paso (Ask / Plan / Code)

Archivos: `src/main/agent.js` + IPC en `src/main/index.js` (`chat:agent`, `chat:agent:confirm`, `chat:agent:approve`) y renderer `src/renderer/chat.js`.

- **Herramientas (solo dentro del workspace, validación anti path-traversal vía `resolveSafe`):**
  `list_files`, `read_file`, `write_file`, `delete_file`, `search_in_files`, `run_command`.
- **Doble compatibilidad:**
  - Modelos con function calling nativa: bloque `tools`/`tool_calls` estándar OpenAI.
  - Modelos locales/gratuitos sin function calling (Ollama, LM Studio, vLLM): **modo respaldo automático** vía system prompt con bloques `🔧{"name":...,"arguments":...}🔧` (XML/JSON) que el parser `parseToolCalls` extrae y ejecuta.
- **Modos:**
  - **Ask:** solo lectura y respuestas conversacionales.
  - **Plan:** genera tarjeta visual estructurada de Plan con botón **Aprobar y ejecutar** → pasa a modo Code automáticamente (`chat:agent:approve`).
  - **Code:** bucle multi-paso (máx. 12 iteraciones). **Manual:** tarjeta de confirmación con vista previa del comando/herramienta antes de aplicar (`chat:agent:confirm`). **Auto:** ejecución seguida con tarjetas compactas de progreso en vivo (`agent:tool_call` / `agent:tool_result`).
- Espacio de trabajo: rutas validadas contra el workspace abierto (`workspace:open` guarda `currentWorkspace`).

## 4. Las 4 pestañas de trabajo (funcionales, sin node-pty / sin C++)

- **Files:** árbol expandible del workspace (izquierda) + editor de código real con **monaco-editor** (instalado en `node_modules`, sin CDN), pestañas de archivos abiertos, resaltado de sintaxis, guardado `Ctrl+S`. IPC: `files:tree`, `files:read`, `files:write`.
- **Changes:** lista de archivos del workspace con comparativa visual `git diff` línea por línea (rojo eliminadas / verde agregadas) y botón **Revertir archivo**. IPC: `changes:list`, `changes:diff`.
- **Terminal:** consola interactiva persistente de PowerShell/CMD con `child_process.spawn` desde Electron, conectada por IPC (`terminal:spawn/send/read/kill`). Entrada de comandos, historial con flechas arriba/abajo, salida con colores básicos, botones Limpiar / `^C`. **No se usa node-pty.**
- **Browser:** vista previa web con `<webview>` de Electron (`webviewTag: true`), barra de URL, atrás/adelante/recargar y accesos rápidos `localhost:3000` y `5173`.

## 5. Persistencia

- `config.json` en `app.getPath('userData')`: tema, modelos, modelo activo, lista de sesiones.
- `sessions/<id>.json`: sesiones guardadas en disco (sobreviven al cierre de la app).

## 6. Auto Free Router — Modelos Gratuitos ($0 garantizado)

Archivos: `src/main/freeRouter.js` + IPC en `src/main/index.js` (`free:status`, `free:refresh`, `free:select`) y renderer `src/renderer/chat.js` + `src/preload/index.js` (`ogApi.free.*`).

- **Descubrimiento:** consulta `https://openrouter.ai/api/v1/models` (caché 30 min) y filtra solo modelos con precio 0 o sufijo `:free`. Fallback a lista curada si falla la red.
- **Pool de modelos gratuitos:** combina modelos del usuario (OpenRouter, Groq, Gemini con llave configurada en `safeStorage`) y Ollama/Local. Cada uno se clasifica en Tier 1 (70B/235B/DeepSeek/Qwen3/Gemini Pro/Mistral Large), Tier 2 (32B/24B/Flash/Mixtral) o Tier 3 (8B/7B/Mini).
- **Rotación:** al enviar un mensaje con "Auto Free" activo, `free:select` elige aleatoriamente un modelo del nivel seleccionado (T1/T2/T3) y el `main` resuelve `baseUrl`/`apiKey` internamente sin exponer la clave al renderer.
- **Enfriamiento:** si un modelo falla (429, 503, 402 o timeout), se marca en `coolDown` por 5 minutos y no se vuelve a usar hasta que expire.
- **Composer:** píldora `cb-autofree` que rota Apagado → T1 → T2 → T3 → Apagado; círculo SVG de consumo de tokens estimado de la sesión; contador `0/50,000` tokens.

## Validación obligatoria

- `make_branding.py` ejecutado: 3 archivos en `assets/` con tamaño válido (vortex-logo.png, vortex-mark.png, icon.ico).
- `npm install` completado (incluye `monaco-editor` y binario de Electron descargado).
- Sintaxis de todos los archivos JS validada con `node --check` (CommonJS: `src/main/index.js`, `src/preload/index.js`; ES modules: `app.js`, `chat.js`, `models.js`, `markdown.js`, `tabs.js`) — **todos OK**.
- Arranque de Electron validado: ventana se abre sin errores de tiempo de ejecución.
- **IPC channels:** todos los nombres de canales coinciden entre `preload/index.js` (contextBridge) y `main/index.js` (ipcMain.handle) — chat:stream, chat:agent, chat:agent:confirm, chat:agent:approve, chat:abort, models:list, models:test, config:get, config:set, session:*, files:*, changes:*, terminal:*, workspace:open, window:*, shell:openExternal, asset:getUrl, asset:getMonacoBaseUrl.
- **HTML IDs:** todos los `id` referenciados en JS (`app.js`, `chat.js`, `models.js`) existen en `index.html` — messages, composer-input, cb-send, cb-auto, cb-mode, cb-model, cb-model-label, cb-model-config, new-session, sb-settings, session-list, ws-add, ws-chip, theme-toggle, sb-collapse, mb-presets, mb-profiles, mb-close, mb-done, model-modal, mb-backdrop.

## Causa raíz de botones muertos en v1.0.1

**Delegación duplicada de clics en `messagesEl`:** Tanto `src/renderer/app.js` (líneas 70-102) como `src/renderer/chat.js` (líneas 122-157) adjuntaban un `click` listener al mismo elemento `#messages`. Al hacer clic en "Aprobar y ejecutar" o "Ejecutar"/"Rechazar" de una tarjeta de herramienta, ambos handlers se disparaban: el primero procesaba la acción y removía la tarjeta/sesión; el segundo intentaba procesar la misma acción sobre una sesión ya eliminada, fallando silenciosamente. Se eliminó la delegación de `app.js` (la de `chat.js` es la fuente de verdad).

## Paso 1C — Parche quirúrgico verificación

### 1. Puente IPC preload ↔ main y multiterminal
- **Preload (`src/preload/index.js`):** agregados `session.rename` y `session.export` al contextBridge. Todos los canales invocados por el renderer (`session:rename`, `session:export`, `free:status`, `free:select`, `terminal:spawn/send/kill/read`) están expuestos explícitamente. No se expone `ipcRenderer` genérico.
- **Multiterminal (`src/renderer/tabs.js` + `src/main/index.js`):** cada pestaña `Terminal N` tiene identificador único (`terminal-1`, `terminal-2`, ...). Al cerrar (`×`) se invoca `terminal:kill` con el ID del subproceso de esa pestaña, terminando únicamente ese subproceso sin afectar las demás ni dejar huérfanos.

### 2. Clasificación por nombre real del modelo
- `freeRouter.js`: `classifyTier` ahora evalúa `m.activeModel || m.id` (nombre real del modelo, ej. `deepseek/deepseek-chat:free`) en lugar del ID genérico del proveedor (`groq`, `openrouter`, `ollama`). `getUserFreeProfiles` usa `classifyTier(m.activeModel || m.id)`.

### 3. Sanitización estricta Markdown XSS
- `markdown.js`: `escHtml` escapa `&`, `<`, `>`, `"`, `'`. Enlaces `[texto](url)` validan esquema `http:`/`https:` (rechazan `javascript:`, `data:`, `file:`, `vbscript:`), llevan `rel="noopener noreferrer"`, y tanto texto como URL se escapan antes de inyectar en HTML.

### 4. Verificación headless
- `tests/router_and_chats.test.js`: 48 pruebas, **48/48 PASS, 0 fail**.
- `node --check`: pasa en todos los archivos JS modificados (7 CommonJS + 4 ESM).

## Cómo arrancar

Requisitos: Node.js + Python (solo para regenerar branding).

```powershell
cd C:\Users\USER\Desktop\vortex-open-gravity
npm install
npm start          # o npm run dev
```

Empaquetar instalador `.exe` (Windows, icono `assets/icon.ico`):
```powershell
npm run dist       # NSIS -> VORTEX-Gravity-Setup-1.2.0.exe
npm run pack       # directorio sin empaquetar
```

Si la descarga del binario de Electron se interrumpe:
```powershell
node node_modules/electron/install.js
```

## Archivos modificados/creados en esta sesión

- `make_branding.py` (reescrito: umbral JPG, marca mitad izquierda)
- `assets/vortex-logo.png`, `assets/vortex-mark.png`, `assets/icon.ico` (regenerados)
- `package.json` (rebranding VORTEX Gravity, **versión 1.2.0**)
- `src/main/index.js` (ventana título, agente multi-paso, IPC files/terminal/changes/audio, webviewTag, **cifrado safeStorage de API Keys, config:get devuelve claves enmascaradas**, modelos:list/test/chat:stream/chat:agent usan modelProfileId, **IPC free:status/free:refresh/free:select, chat:stream soporta useFree**)
- `src/main/agent.js` (nuevo: motor agéntico, herramientas, XML fallback)
- `src/main/freeRouter.js` (nuevo: Auto Free Router, descubrimiento OpenRouter, clasificación T1/T2/T3 **por nombre real del modelo**, coolDown con Retry-After, selección T1→T2→T3, recuperación automática a T1)
- `src/preload/index.js` (expone files, changes, terminal, agent, audio, free, app IPC; **añadido session.rename y session.export**)
- `src/renderer/index.html` (rutas assets, 4 paneles tab, sin botones ventana HTML, **+ Nuevo chat**, **cb-autofree, cb-consumption (círculo SVG de tokens)**, menú ⋮ por sesión, diálogos renombrar/eliminar)
- `src/renderer/styles.css` (correcciones visuales + CSS paneles tab, **sb-footer-brand oculto cuando colapsado, new-session con text-overflow: ellipsis, autofree-pill, consumption-wrap, session-menu-panel**)
- `src/renderer/app.js` (**eliminada delegación de clics duplicada en messagesEl**, limpieza de imports y funciones no usadas, update checker GitHub, **menú ⋮ sesión: renombrar/exportar/copiar/eliminar, auto-título**)
- `src/renderer/chat.js` (agente Ask/Plan/Code, tarjetas UI, confirm Manual, sendMessage envía modelProfileId, **integración Auto Free: useFree/tierPreference, updateAutoFreeUI, updateConsumption, contador de tokens de sesión, exportar MD, copiar portapapeles**)
- `src/renderer/tabs.js` (nuevo: Files, Changes, Terminal con spawn/kill por identificador único, Browser)
- `src/renderer/models.js` (detectModels/testConnection envían modelProfileId, editModel preserva clave existente si se deja vacío, renderProfiles muestra [clave guardada])
- `src/renderer/markdown.js` (**reescrito: sanitización XSS estricta — escape & < > " ', enlaces solo http/https con rel="noopener noreferrer", rechazo javascript:/data:/file:/vbscript:**)
- `tests/router_and_chats.test.js` (nuevo: 48 pruebas headless — freeRouter clasificación T1/T2/T3, descenso T1→T2→T3, recuperación cooldown, límites de reintento, clasificación por nombre real, XSS markdown, verificación estática ogApi)

## v1.4.3 — Auto Free cero-config y release (2026-11-30)

- **Auto Free gestionado por defecto (cero-config):** `vortexGateway` usa `DEFAULT_VORTEX_GATEWAY_URL` (`http://127.0.0.1:9000`) como respaldo automático; no se exige configuración ni llave guardada. `fetchVortexGatewayModels` y `attemptVortexStream` operan contra el pool público `$0.00` (`model: "auto_free"`, `max_tokens <= 2048`, sin cabecera `Authorization`); si existe `vortexGateway.apiKey` se envía `Authorization: Bearer`. Se mantiene validación estricta de host (`isAllowedVortexHost`) y `redirect: 'error'`.
- **`hasFreeProvider`:** `free:status` y `models:catalog` reportan el pool Auto Free como listo cuando el Gateway responde, de modo que `chat.js` no muestra el aviso de configurar API al abrir la app.
- **Fix `.update-bar` / `checkForUpdates` anti-bucle:** el verificador de actualizaciones compara semver y solo abre la barra cuando hay un `.exe` válido del release; se evita el bucle de reapertura.
- **Versión:** `package.json` → `1.4.3`.

## v1.4.4 — Paridad Kilo, Auto Free transparente y pasarela oficial de pago (2026-12-01)

- **Píldora Auto Free transparente:** el compositor muestra únicamente el ícono SVG + texto `Auto Free` + una sola flecha `▾` integrada dentro del botón (nunca expone `groq:llama-3.3-70b-versatile`, `T1` ni nombres internos de modelos). La rotación silenciosa entre proveedores/modelos gratuitos continúa en segundo plano. Se restaura la flecha `▾` en el botón de permisos (`Auto ▾` / `Manual ▾`).
- **Barra de estado inferior simplificada:** solo `↑ <in>  ↓ <out>  $0.00` + anillo circular SVG de llenado de contexto; se elimina el texto fijo `Sin llave gratuita` (usa solo `title` informativo en el anillo SVG).
- **Sidebar plano estilo Kilo:** zona media rediseñada con estética minimalista y plana (sin tarjetas encajonadas ni bordes pesados): dos acciones planas arriba (`Nueva sesión` con Ctrl+N, `Buscar` con desplegable de campo), encabezados de proyecto como filas planas (`[ícono carpeta] <Nombre> ▾` con botones discretos `+` para nueva conversación y `+` agregar carpeta), subtítulo `Activas`, filas de conversación planas con fondo `#EFEFF4` solo en la sesión seleccionada, y `Sin proyecto` oculto cuando no hay conversaciones huérfanas.
- **Pasarela oficial de pago:** canal IPC `billing:openProvider` con lista blanca inmutable de 4 URLs HTTPS oficiales (`openrouter`, `groq`, `gemini`, `google_aistudio`); rechaza cualquier otro valor o protocolo. Al seleccionar un perfil/modelo de pago sin llave configurada, se muestra un modal (`document.createElement` + `textContent`, sin `innerHTML`) con botón a la pasarela oficial del sistema y botón para ingresar llave activa en Configuración. Invariante fail-closed `$0.00` de Auto Free mantenido.
- **Versión:** `package.json` → `1.4.4`.

## v1.4.5 — Jerarquía estricta T1→T2→T3→Local, respaldo local universal y pruebas de caos/seguridad (2026-12-01)

- **Autodescubrimiento universal de modelos locales en loopback:** `src/main/freeRouter.js` agrega `isAllowedLocalLlmUrl(url)` (acepta ÚNICAMENTE `http://` con host `127.0.0.1` o `localhost`, puerto válido excluyendo `8000/8080/8085/8090/9000`; rechaza IP LAN, pública, IPv6, `169.254.169.254`, credenciales y protocolos no-http) y `discoverClientLocalModels(customLocalUrl)` (timeout 1500ms, `redirect: 'error'`) que detecta Ollama (`11434/api/tags` → `11434/v1/chat/completions`), LM Studio/OpenAI local (`1234/v1/models` → `1234/v1/chat/completions`) y servidor personalizado (`{url}/v1/models` → `{url}/v1/chat/completions`). Dentro de Local se priorizan modelos de código/alta capacidad (`coder`, `qwen3.5`, `qwen3`, `deepseek-coder`, `codellama`, `9b/14b/32b`) sobre modelos pequeños (`1b`/`3b`).
- **Jerarquía estricta T1 → T2 → T3 → Local:** `chat:stream` intenta primero `vortexGateway` + proveedores cloud `T1 → T2 → T3`. Solo si todos fallan (caída, timeout, `429`/`503`), conmuta automáticamente al mejor modelo Local detectado (`$0.00`, sin cambiar la etiqueta limpia `Auto Free ▾`). En turnos posteriores, al expirar el cooldown o recuperar el Gateway, el tráfico retorna inmediatamente a `T1`. `classifyTier` incluye `qwen3.5`, `nemotron`, `ernie-5.5` en T1.
- **Campo opcional de servidor local loopback:** `defaultConfig` incluye `localLlmUrl: ""`. Sección **Configuración → AI → Servidor de Modelos Local (Respaldo)** con campo de URL (validación estricta `isAllowedLocalLlmUrl` en `src/main/`), botón `Detectar modelos locales` (`document.createElement` + `textContent`, sin `innerHTML`), y lista de modelos detectados con indicación de "último recurso tras T1→T2→T3".
- **Pruebas de caos y seguridad:** suites ampliadas con anti-SSRF en `isAllowedLocalLlmUrl` (rechaza `169.254.169.254`, IP LAN, `file://`, `javascript:`, puertos reservados), jerarquía estricta (T1→T2→T3→Local), recuperación post-caos, paridad IPC (`ogApi.local` ↔ preload), e invariante fail-closed `$0.00`.
- **Versión:** `package.json` → `1.4.5`.

## v1.4.6 — Alinear free:select con Gateway público y eliminar falso aviso de API (2026-12-01)

- **`vortex:status` añade `publicAvailable`:** `src/main/index.js` ahora expone `publicAvailable` (true si el Gateway público responde `200` sin requerir `partnerKeyEncrypted`), conservando `connected: !!vg.partnerKeyEncrypted` sin exponer nunca la clave cifrada.
- **`free:select` alineado con `free:status` y `chat:stream`:** resuelve las mismas fuentes (Vortex Gateway vía cascada operativo sin llave de socio, proveedores cloud `$0` configurados, respaldo Local en loopback). Cuando cualquiera de esas fuentes provee al menos un modelo `$0.00`, `free:select` retorna `{ ok: true, ... }`; jamás falla por ausencia de `partnerKeyEncrypted`.
- **`chat.js` usa `hasFreeProvider`:** la inicialización consulta `ogApi.free.status()` y muestra `showNoFreeProviderNotice()` únicamente si `status.hasFreeProvider === false` y `free.select()` falla (o no hay Gateway público ni modelos locales). Si hay proveedor gratuito, se remueve cualquier aviso previo del DOM y la píldora queda limpia en `Auto Free ▾`.
- **Versión:** `package.json` → `1.4.6`.

## v1.4.7 — Corrección de rutas de streaming (anti-truncación) y copia de mensajes (2026-12-01)

- **Corrección de URL de streaming:** `src/main/index.js` construye los endpoints de chat por concatenación de ruta (`base.replace(/\/+$/, '') + "/chat/completions"`) en `attemptFreeStream`, `callModelStream`, `attemptVortexStream`, `attemptLocalStream` y el handler `chat:stream`, y `/models` en `models:list`, `models:test` e `ipcTestProvider`. Antes, `new URL("/chat/completions", baseUrl)` trataba el path como absoluto y truncaba el path base de `baseUrl` (p. ej. `https://api.groq.com/openai/v1` → `https://api.groq.com/chat/completions` → HTTP 404 en Groq). Ahora se generan las rutas exactas: Groq `.../openai/v1/chat/completions`, OpenRouter `.../api/v1/chat/completions`, Gemini `.../v1beta/openai/chat/completions`, Vortex Gateway `.../gateway/ai/v1/chat/completions`.
- **Copia de mensajes y portapapeles:** menú contextual nativo (`Copiar`, `Seleccionar todo`, `Cortar`/`Pegar` en editables) vía `win.webContents.on("context-menu")` y `clipboard` de Electron; IPC `clipboard:writeText` (solo escritura, tamaño acotado) expuesto como `ogApi.clipboard.writeText`; botón `Copiar` (`.msg-copy`, `document.createElement` + `textContent`, sin `innerHTML`) en mensajes de usuario, asistente, agente y errores; `user-select: text` en `.message` y `.msg-content`.
- **Pruebas:** 11 nuevas pruebas (paridad de rutas Groq/OpenRouter/Gemini/Vortex Gateway, detección de construcción sin truncado, exposición de `ogApi.clipboard.writeText` y handler IPC, botón de copiar sin `innerHTML`). Suite completa: 266/266 PASS, 0 fallos.
- **Versión:** `package.json` → `1.4.7`.

## v1.4.8 — Motor de agente unificado + suite completa de 6 modos (2026-12-01)

- **Registro inmutable de 6 modos:** `src/main/agent.js` define `AGENT_MODES` (`Object.freeze`) con `code`, `architect`, `plan`, `debug`, `orchestrator`, `ask`. Cada modo tiene `allowedTools`, `maxSteps` y `systemPrompt` específico. `getModeConfig` rechaza fail-closed modos no registrados. `isToolAllowed` y `executeTool` aplican enforcement en `src/main/` (no solo en prompt/UI): `ask` sin herramientas, `plan` solo lectura, `architect` lectura + `.md` (bloquea `.js`/`.py` y terminal), `debug` lectura/escritura/comandos sin `delete_file`, `code` todas, `orchestrator` solo lectura.
- **Paso 0 `vortexGateway` en `chat:agent` y `chat:stream`:** ambos handlers resuelven el Gateway vía `resolveVortexGateway(cfg)` (incluye `http://127.0.0.1:9000` sin `partnerKeyEncrypted`) y despachan a `/gateway/ai/v1/chat/completions` con `"model": "auto_free"` y `max_tokens=2048` en modo invitado, antes de cualquier proveedor BYOK.
- **Rotación 401/403:** `isRetryableError` en `src/main/freeRouter.js` incluye 401 y 403. `chat:agent` rota automáticamente ante 401/403/404/429/500/502/503 marcando cooldown y continuando hacia Local o el siguiente candidato BYOK, sin abortar con `Error del agente: HTTP 401`.
- **UI:** menú de 6 modos en `src/renderer/chat.js` (Code, Architect, Plan, Debug, Orchestrator, Ask) con SVG 18x18, subtítulo vía `textContent`, check activo. `.popover-mode-subtitle` en `styles.css`.
- **Pruebas:** 18 nuevas pruebas (registro inmutable, rechazo de modos, enforcement de herramientas por modo, vortexGateway primacy en agente, rotación 401/403, UI con 6 modos). Suite completa: 287/287 PASS, 0 fallos.
- **Versión:** `package.json` → `1.4.8`.


## v1.4.8
- 6 modos ag�nticos (Code, Architect, Plan, Debug, Orchestrator, Ask) con AGENT_MODES Object.freeze y menor privilegio en src/main/agent.js.
- Paso 0 vortexGateway en chat:agent y chat:stream (auto_free, max_tokens <= 2048 sin partnerKey, failover BYOK con rotaci�n 401/403 y respaldo Local).
- Sanitizaci�n de mensajes sin 422 extra_forbidden.
- Indicador de actividad en vivo y bot�n Copiar visible.
- Controles de actualizaci�n en segundo y primer plano.
- 293 + 84 = 377 pruebas en verde.
