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
│   ├── index.js         # Proceso principal: ventana, IPC config/modelos/sesiones/agente/archivos/terminal/cambios
│   └── agent.js         # Motor agéntico: herramientas, executeTool, xmlFallbackSystemPrompt, resolveSafe
├── src/preload/index.js # contextBridge ogApi (config, models, chat, session, workspace, files, changes, terminal, window, shell)
├── src/renderer/
│   ├── index.html       # UI: topbar, sidebar, agent view, 4 paneles tab, composer, modal modelos
│   ├── styles.css       # Variables CSS, claro/oscuro, paleta VORTEX, paneles Files/Changes/Terminal/Browser
│   ├── app.js           # Boot: sidebar, sesiones, tema, agente (eventos multi-paso), tabs init
│   ├── chat.js          # Conversacion + agente Ask/Plan/Code: streaming, tool calls, confirm Manual, tarjetas UI
│   ├── tabs.js          # 4 pestañas: Files (monaco), Changes (diff), Terminal (spawn), Browser (webview)
│   ├── models.js        # Gestor universal de modelos (modal, presets, detectar, probar)
│   └── markdown.js      # Renderizador Markdown (bloques de código con Copiar)
└── node_modules/        # electron, electron-builder, monaco-editor (no versionar)
```

## 1. Correcciones visuales (prioridad) — realizadas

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

## Validación obligatoria

- `make_branding.py` ejecutado: 3 archivos en `assets/` con tamaño válido (vortex-logo.png, vortex-mark.png, icon.ico).
- `npm install` completado (incluye `monaco-editor` y binario de Electron descargado).
- Sintaxis de todos los archivos JS validada con `node --check` (CommonJS: `src/main/index.js`, `src/preload/index.js`; ES modules: `app.js`, `chat.js`, `models.js`, `markdown.js`, `tabs.js`) — **todos OK**.
- Arranque de Electron validado: ventana se abre sin errores de tiempo de ejecución.
- **IPC channels:** todos los nombres de canales coinciden entre `preload/index.js` (contextBridge) y `main/index.js` (ipcMain.handle) — chat:stream, chat:agent, chat:agent:confirm, chat:agent:approve, chat:abort, models:list, models:test, config:get, config:set, session:*, files:*, changes:*, terminal:*, workspace:open, window:*, shell:openExternal, asset:getUrl, asset:getMonacoBaseUrl.
- **HTML IDs:** todos los `id` referenciados en JS (`app.js`, `chat.js`, `models.js`) existen en `index.html` — messages, composer-input, cb-send, cb-auto, cb-mode, cb-model, cb-model-label, cb-model-config, new-session, sb-settings, session-list, ws-add, ws-chip, theme-toggle, sb-collapse, mb-presets, mb-profiles, mb-close, mb-done, model-modal, mb-backdrop.

## Causa raíz de botones muertos en v1.0.1

**Delegación duplicada de clics en `messagesEl`:** Tanto `src/renderer/app.js` (líneas 70-102) como `src/renderer/chat.js` (líneas 122-157) adjuntaban un `click` listener al mismo elemento `#messages`. Al hacer clic en "Aprobar y ejecutar" o "Ejecutar"/"Rechazar" de una tarjeta de herramienta, ambos handlers se disparaban: el primero procesaba la acción y removía la tarjeta/sesión; el segundo intentaba procesar la misma acción sobre una sesión ya eliminada, fallando silenciosamente. Se eliminó la delegación de `app.js` (la de `chat.js` es la fuente de verdad).

## Cómo arrancar

Requisitos: Node.js + Python (solo para regenerar branding).

```powershell
cd C:\Users\USER\Desktop\vortex-open-gravity
npm install
npm start          # o npm run dev
```

Empaquetar instalador `.exe` (Windows, icono `assets/icon.ico`):
```powershell
npm run dist       # NSIS -> VORTEX-Gravity-Setup-1.0.0.exe
npm run pack       # directorio sin empaquetar
```

Si la descarga del binario de Electron se interrumpe:
```powershell
node node_modules/electron/install.js
```

## Archivos modificados/creados en esta sesión

- `make_branding.py` (reescrito: umbral JPG, marca mitad izquierda)
- `assets/vortex-logo.png`, `assets/vortex-mark.png`, `assets/icon.ico` (regenerados)
- `package.json` (rebranding VORTEX Gravity)
- `src/main/index.js` (ventana título, agente multi-paso, IPC files/terminal/changes, webviewTag, **cifrado safeStorage de API Keys, config:get devuelve claves enmascaradas**, modelos:list/test/chat:stream/chat:agent usan modelProfileId)
- `src/main/agent.js` (nuevo: motor agéntico, herramientas, XML fallback)
- `src/preload/index.js` (expone files, changes, terminal, agent IPC)
- `src/renderer/index.html` (rutas assets, 4 paneles tab, sin botones ventana HTML, **+ Nuevo chat**, mb-hint con texto de cifrado)
- `src/renderer/styles.css` (correcciones visuales + CSS paneles tab, **sb-footer-brand oculto cuando colapsado, new-session con text-overflow: ellipsis**)
- `src/renderer/app.js` (**eliminada delegación de clics duplicada en messagesEl**, limpieza de imports y funciones no usadas)
- `src/renderer/chat.js` (agente Ask/Plan/Code, tarjetas UI, confirm Manual, **sendMessage envía modelProfileId en vez de apiKey**)
- `src/renderer/tabs.js` (nuevo: Files, Changes, Terminal, Browser)
- `src/renderer/models.js` (**detectModels/testConnection envían modelProfileId, editModel preserva clave existente si se deja vacío, renderProfiles muestra [clave guardada]**)
- `src/renderer/markdown.js` (sin cambios)
