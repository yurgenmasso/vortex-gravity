const ESC = (s) => String(s)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;");

const INLINE_CODE = /`([^`\n]+)`/g;
const BOLD = /\*\*(?!\s)([^*\n]+?)\*\*/g;
const ITALIC = /(?<!\w)\*(?!\s)([^*\n]+?)\*(?!\w)/g;
const LINK = /\[([^\]]+)\]\(([^)]+)\)/g;

export function renderInline(text) {
  let out = ESC(text);
  out = out.replace(LINK, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  out = out.replace(BOLD, '<strong>$1</strong>');
  out = out.replace(ITALIC, '<em>$1</em>');
  out = out.replace(INLINE_CODE, '<code>$1</code>');
  return out;
}

export function markdown(text) {
  const blocks = splitBlocks(text);
  let html = "";
  for (const block of blocks) {
    html += renderBlock(block);
  }
  return html;
}

function splitBlocks(text) {
  const blocks = [];
  let current = [];
  let inFence = false;
  let fenceLang = "";

  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      if (!inFence) {
        flush();
        inFence = true;
        fenceLang = line.slice(3).trim();
        current = [line];
      } else {
        current.push(line);
        blocks.push({ type: "fence", lang: fenceLang, lines: current });
        current = [];
        inFence = false;
        fenceLang = "";
      }
      continue;
    }
    if (inFence) {
      current.push(line);
      continue;
    }
    if (/^\s*$/.test(line)) {
      flush();
      current = [];
      continue;
    }
    current.push(line);
  }
  flush();
  return blocks;

  function flush() {
    if (!current.length) return;
    blocks.push({ type: "text", lines: current });
    current = [];
  }
}

function renderBlock(b) {
  if (b.type === "fence") {
    const code = b.lines.slice(1, -1).join("\n");
    const lang = b.lang || "text";
    return `
<div class="code-wrap">
  <button class="copy-btn" data-code="${ESC_ATTR(code)}" title="Copiar">Copiar</button>
  <pre class="lang-${ESC_ATTR(lang)}"><code>${ESC(code)}</code></pre>
</div>`;
  }
  const joined = b.lines.join("\n").trim();
  if (/^#{1,6}\s/.test(joined)) {
    const m = /^(#{1,6})\s+(.*)/.exec(joined);
    const level = m[1].length;
    const content = renderInline(m[2].trim());
    return `<h${level}>${content}</h${level}>`;
  }
  if (/^>\s/.test(joined)) {
    const content = b.lines.map(l => renderInline(l.replace(/^>\s*/, ""))).join("<br>");
    return `<blockquote>${content}</blockquote>`;
  }
  if (/^(\*|-|\+)\s/.test(joined)) {
    const items = b.lines.map(l => {
      const m = /^(\*|-|\+)\s+(.*)/.exec(l);
      return `<li>${renderInline(m ? m[2] : l)}</li>`;
    }).join("");
    return `<ul>${items}</ul>`;
  }
  if (/^\d+\.\s/.test(joined)) {
    const items = b.lines.map(l => {
      const m = /^(\d+)\.\s+(.*)/.exec(l);
      return `<li>${renderInline(m ? m[2] : l)}</li>`;
    }).join("");
    return `<ol>${items}</ol>`;
  }
  if (/^---+\s*$/.test(joined)) return "<hr>";
  return `<p>${renderInline(joined)}</p>`;
}

function ESC_ATTR(s) {
    return String(s).replace(/"/g, "&quot;").replace(/&/g, "&amp;").replace(/</g, "&lt;");
}
