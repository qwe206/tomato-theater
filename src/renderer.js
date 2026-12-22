// 🍅小剧场 — 内容清洗、Markdown/HTML iframe 沙箱渲染与 HTML/长图导出

import { getParticipantNames, stripTagsFromText } from './context.js';
import { loadSettings } from './storage.js';

export function cleanOutputContent(rawText, renderCfg = loadSettings().render) {
    let text = String(rawText || '');
    if (renderCfg?.stripTags) {
        text = stripTagsFromText(text, renderCfg.stripTags);
    }
    return text.trim();
}

export function looksLikeHtmlDocument(text) {
    if (!text) return false;
    const trimmed = text.trim();
    // 去掉 markdown ```html 代码块外壳检查
    const unwrapped = unwrapHtmlFence(trimmed);
    return (
        /^<!doctype\s+html/i.test(unwrapped) ||
        /^<html[\s>]/i.test(unwrapped) ||
        /<style[\s>]/i.test(unwrapped) ||
        (/^<(?:div|section|article|main|table|card|header)\b[^>]*style=/i.test(unwrapped) && /<\/(?:div|section|article|main|table|card|header)>\s*$/i.test(unwrapped))
    );
}

export function unwrapHtmlFence(text) {
    const trimmed = String(text || '').trim();
    const fenceMatch = trimmed.match(/^```(?:html|htm)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i);
    return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

export function resolveRenderMode(text, preferredMode = loadSettings().render?.mode || 'auto') {
    if (preferredMode === 'html') return 'html';
    if (preferredMode === 'markdown') return 'markdown';
    return looksLikeHtmlDocument(text) ? 'html' : 'markdown';
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// 轻量安全 Markdown 渲染器
export function renderMarkdownToHtml(rawText) {
    const text = String(rawText || '').replace(/\r\n/g, '\n');
    const codeBlocks = [];

    // 先抽取围栏代码块
    let processed = text.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
        const idx = codeBlocks.length;
        codeBlocks.push(`<pre class="tt-md-pre"><code class="lang-${escapeHtml(lang)}">${escapeHtml(code.trimEnd())}</code></pre>`);
        return `@@CODEBLOCK_${idx}@@`;
    });

    const lines = processed.split('\n');
    const html = [];
    let inUl = false;
    let inQuote = false;

    const closeLists = () => {
        if (inUl) { html.push('</ul>'); inUl = false; }
        if (inQuote) { html.push('</blockquote>'); inQuote = false; }
    };

    const formatInline = (line) => {
        let s = escapeHtml(line);
        s = s.replace(/`([^`]+)`/g, '<code class="tt-md-inline-code">$1</code>');
        s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
        s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
        s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
        return s;
    };

    for (const rawLine of lines) {
        const line = rawLine.trimEnd();
        const codeMatch = line.trim().match(/^@@CODEBLOCK_(\d+)@@$/);
        if (codeMatch) {
            closeLists();
            html.push(codeBlocks[Number(codeMatch[1])]);
            continue;
        }
        if (!line.trim()) {
            closeLists();
            continue;
        }
        if (/^[-*_]{3,}\s*$/.test(line.trim())) {
            closeLists();
            html.push('<hr class="tt-md-hr" />');
            continue;
        }
        const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
        if (hMatch) {
            closeLists();
            const level = hMatch[1].length;
            html.push(`<h${level} class="tt-md-h${level}">${formatInline(hMatch[2])}</h${level}>`);
            continue;
        }
        if (/^>\s?/.test(line)) {
            if (inUl) { html.push('</ul>'); inUl = false; }
            if (!inQuote) { html.push('<blockquote class="tt-md-quote">'); inQuote = true; }
            html.push(`<p>${formatInline(line.replace(/^>\s?/, ''))}</p>`);
            continue;
        }
        if (/^[-*+]\s+/.test(line)) {
            if (inQuote) { html.push('</blockquote>'); inQuote = false; }
            if (!inUl) { html.push('<ul class="tt-md-ul">'); inUl = true; }
            html.push(`<li>${formatInline(line.replace(/^[-*+]\s+/, ''))}</li>`);
            continue;
        }

        closeLists();
        html.push(`<p class="tt-md-p">${formatInline(line)}</p>`);
    }

    closeLists();
    return html.join('\n');
}

// 构造 iframe 沙箱文档（自动上报高度 + 主题适配）
export function buildSandboxedIframeDoc(rawHtml, { theme = 'dark', fontSize = 15, fontFamily = '', frameId = 'tt-frame' } = {}) {
    const htmlContent = unwrapHtmlFence(rawHtml);
    const isDark = theme !== 'light';
    const baseBg = isDark ? '#1a1816' : '#fffdf9';
    const baseFg = isDark ? '#f2ede6' : '#241f1c';
    const customFont = fontFamily ? `font-family: ${fontFamily}, system-ui, sans-serif;` : '';

    const helperScript = `
<script>
(function(){
  function postHeight(){
    var h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, 120);
    parent.postMessage({ type: 'tt-iframe-height', frameId: ${JSON.stringify(frameId)}, height: h }, '*');
  }
  window.addEventListener('load', postHeight);
  window.addEventListener('resize', postHeight);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(postHeight).observe(document.documentElement);
  }
  setTimeout(postHeight, 80);
  setTimeout(postHeight, 350);
})();
</script>`;

    const baseStyle = `
<style>
  html, body {
    margin: 0;
    padding: 12px;
    background: ${baseBg};
    color: ${baseFg};
    font-size: ${fontSize}px;
    line-height: 1.75;
    ${customFont}
    box-sizing: border-box;
    word-break: break-word;
  }
  *, *::before, *::after { box-sizing: border-box; }
  img { max-width: 100%; height: auto; }
</style>`;

    if (/<html[\s>]/i.test(htmlContent) || /<body[\s>]/i.test(htmlContent)) {
        return `${htmlContent}\n${helperScript}`;
    }
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">${baseStyle}</head><body>${htmlContent}${helperScript}</body></html>`;
}

// ---------- 导出功能（HTML 与纯本地 Canvas 长图，支持用户名打码） ----------

export function maskUserName(text, shouldMask = true) {
    if (!shouldMask || !text) return text;
    const { user } = getParticipantNames();
    if (!user || user === 'User') return text;
    const mask = '█'.repeat(Math.max(2, user.length));
    return String(text).replaceAll(user, mask);
}

export function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function exportTheaterAsHtml({ title, charName, content, theme = 'dark', renderMode = 'auto' }) {
    const cleaned = cleanOutputContent(content);
    const mode = resolveRenderMode(cleaned, renderMode);
    const isDark = theme !== 'light';
    const bodyHtml = mode === 'html' ? unwrapHtmlFence(cleaned) : renderMarkdownToHtml(cleaned);

    const doc = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)} - 🍅小剧场</title>
<style>
  body {
    margin: 0;
    padding: 32px 16px;
    background: ${isDark ? '#141312' : '#faf7f2'};
    color: ${isDark ? '#f3efe9' : '#231f1d'};
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
    line-height: 1.85;
  }
  .wrap {
    max-width: 760px;
    margin: 0 auto;
    background: ${isDark ? '#1d1b19' : '#ffffff'};
    border: 1px solid ${isDark ? 'rgba(255,248,240,0.08)' : 'rgba(35,31,29,0.08)'};
    border-radius: 16px;
    padding: 32px 28px;
  }
  .meta {
    font-size: 13px;
    opacity: 0.65;
    margin-bottom: 20px;
    padding-bottom: 14px;
    border-bottom: 1px solid ${isDark ? 'rgba(255,248,240,0.08)' : 'rgba(35,31,29,0.08)'};
  }
  h1 { margin: 0 0 8px; font-size: 22px; color: #e54d2e; }
  p { margin: 0 0 1em; }
  blockquote { margin: 1em 0; padding: 8px 16px; border-left: 3px solid #e54d2e; opacity: 0.9; }
</style>
</head>
<body>
  <div class="wrap">
    <h1>🍅 ${escapeHtml(title)}</h1>
    <div class="meta">角色：${escapeHtml(charName || '未知')} · 导出时间：${new Date().toLocaleString('zh-CN')}</div>
    <div class="content">${bodyHtml}</div>
  </div>
</body>
</html>`;

    const safeName = (title || '小剧场').replace(/[\\/:*?"<>|]/g, '_');
    downloadBlob(new Blob([doc], { type: 'text/html;charset=utf-8' }), `${safeName}.html`);
}

export function exportTheaterAsImage({ title, charName, content, theme = 'dark', maskUser = true }) {
    const cleaned = cleanOutputContent(content)
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<[^>]+>/g, '')
        .trim();
    const displayText = maskUserName(cleaned, maskUser);
    const isDark = theme !== 'light';

    const width = 820;
    const padX = 56;
    const padY = 56;
    const innerW = width - padX * 2;
    const fontSize = 20;
    const lineHeight = 36;
    const fontFamily = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';

    const measureCanvas = document.createElement('canvas');
    const mCtx = measureCanvas.getContext('2d');
    mCtx.font = `${fontSize}px ${fontFamily}`;

    const wrappedLines = [];
    for (const para of displayText.split('\n')) {
        if (!para.trim()) {
            wrappedLines.push('');
            continue;
        }
        let line = '';
        for (const ch of para) {
            const test = line + ch;
            if (mCtx.measureText(test).width > innerW && line) {
                wrappedLines.push(line);
                line = ch;
            } else {
                line = test;
            }
        }
        if (line) wrappedLines.push(line);
    }

    const headerH = 92;
    const footerH = 48;
    const contentH = Math.max(120, wrappedLines.length * lineHeight);
    const totalH = Math.min(14000, padY * 2 + headerH + contentH + footerH);

    const canvas = document.createElement('canvas');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = width * dpr;
    canvas.height = totalH * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    // 背景
    ctx.fillStyle = isDark ? '#161413' : '#faf6f0';
    ctx.fillRect(0, 0, width, totalH);

    // 顶部番茄红装饰条
    ctx.fillStyle = '#e54d2e';
    ctx.fillRect(padX, padY - 12, 48, 4);

    // 标题
    ctx.fillStyle = isDark ? '#f6f2ec' : '#231f1d';
    ctx.font = `700 28px ${fontFamily}`;
    ctx.fillText(`🍅 ${title || '小剧场'}`, padX, padY + 28);

    // 元信息
    ctx.fillStyle = isDark ? 'rgba(246,242,236,0.55)' : 'rgba(35,31,29,0.55)';
    ctx.font = `400 15px ${fontFamily}`;
    ctx.fillText(`角色：${charName || '未知'}  ·  ${new Date().toLocaleDateString('zh-CN')}`, padX, padY + 58);

    // 分割线
    ctx.strokeStyle = isDark ? 'rgba(255,248,240,0.1)' : 'rgba(35,31,29,0.1)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, padY + headerH - 14);
    ctx.lineTo(width - padX, padY + headerH - 14);
    ctx.stroke();

    // 正文
    ctx.fillStyle = isDark ? '#ece6de' : '#2c2623';
    ctx.font = `400 ${fontSize}px ${fontFamily}`;
    let y = padY + headerH + 20;
    for (const line of wrappedLines) {
        if (y > totalH - footerH - 20) break;
        if (line) ctx.fillText(line, padX, y);
        y += lineHeight;
    }

    // 页脚
    ctx.fillStyle = isDark ? 'rgba(246,242,236,0.38)' : 'rgba(35,31,29,0.38)';
    ctx.font = `400 13px ${fontFamily}`;
    ctx.fillText('Generated by 🍅小剧场', padX, totalH - 24);

    canvas.toBlob((blob) => {
        if (!blob) return;
        const safeName = (title || '小剧场').replace(/[\\/:*?"<>|]/g, '_');
        downloadBlob(blob, `${safeName}.png`);
    }, 'image/png');
}
