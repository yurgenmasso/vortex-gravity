# VORTEX Gravity

<img src="assets/vortex-logo.png" alt="VORTEX Gravity" width="200">

**Agente-first de escritorio** para Windows, desarrollado por **Grupo Vórtice / VORTEX CORE** (Open Source, licencia MIT).

Interfaz limpia y moderna inspirada en Antigravity y Kilo (sin estilo Visual Studio). Chat con streaming real, gestor universal de modelos (locales y de pago), motor agéntico multi-paso (Ask / Plan / Code) y pestañas de Files, Changes, Terminal y Browser.

---

## Descargar e Instalar

Descarga el instalador `.exe` más reciente desde la pestaña **Releases** del repositorio:

- `VORTEX-Gravity-win-x64-1.0.0-setup.exe` — Instalador clásico (NSIS)
- `VORTEX-Gravity-win-x64-1.0.0-portable.exe` — Ejecutable portable (sin instalación)

Ejecuta el instalador y sigue los pasos. El portable solo hay que descargarlo y ejecutarlo.

---

## Modelos compatibles

VORTEX Gravity se conecta a cualquier proveedor compatible con OpenAI, además de proveedores nativos. Configúralos desde **Ajustes / Modelos**.

### Locales (gratuitos, se ejecutan en tu PC)
- **Ollama** — `http://localhost:11434/v1`
- **LM Studio** — `http://localhost:1234/v1`
- **vLLM / Servidor propio** — cualquier Base URL

### Nube / Pago / Gratuitos
- **OpenAI**
- **Anthropic** (API nativa o compatible)
- **Google Gemini** (OpenAI compat)
- **OpenRouter**
- **Groq**
- **DeepSeek**
- **Personalizado** (cualquier Base URL)

Cada perfil incluye botones **Detectar modelos** (lista con un clic) y **Probar conexión** (latencia en ms).

---

## Modos de agente

- **Ask** — solo lectura y respuestas conversacionales.
- **Plan** — analiza el workspace y genera un plan estructurado con botón *Aprobar y ejecutar*.
- **Code** — bucle agéntico multi-paso (máx. 12 iteraciones) con herramientas de archivos y comandos. En modo *Manual* se confirma cada acción; en *Auto* se ejecuta seguido.

Compatible con function calling nativa (OpenAI/Anthropic/etc.) y con respaldo automático vía bloques estructurados para modelos locales pequeños (Ollama, LM Studio, vLLM).

---

## Para desarrolladores

### Requisitos
- Node.js 20 LTS o superior
- Python 3 (solo si regeneras los assets de branding)

### Instalación y ejecución en desarrollo
```powershell
# Clonar el repositorio
git clone https://github.com/GrupoVortec/vortex-gravity.git
cd vortex-gravity

# Instalar dependencias (incluye Electron y monaco-editor)
npm install

# Ejecutar en modo desarrollo
npm start
```

### Empaquetar instalador y portable (Windows x64)
```powershell
npm run dist
```

Genera en `dist/`:
- `VORTEX-Gravity-win-x64-1.0.0-setup.exe`
- `VORTEX-Gravity-win-x64-1.0.0-portable.exe`

La compilación automática también se ejecuta en **GitHub Actions** al pushear un tag `v*` o mediante `workflow_dispatch`.

---

## Estructura del proyecto

```
src/main/          # Proceso principal Electron (IPC, agente, archivos, terminal)
src/main/agent.js  # Motor agéntico multi-paso
src/preload/       # Puente de contexto (contextBridge)
src/renderer/      # Interfaz (HTML, CSS, JS modular)
assets/            # Logos e icono de marca
```

---

## Licencia

MIT — Grupo Vórtice / VORTEX CORE. Consulta el archivo `LICENSE`.
