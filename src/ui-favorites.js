// 🍅小剧场 — 收藏馆（续写链路自动归组、海报/紧凑视图、搜索与导出）

import {
    buildSandboxedIframeDoc,
    cleanOutputContent,
    exportTheaterAsHtml,
    exportTheaterAsImage,
    renderMarkdownToHtml,
    resolveRenderMode,
} from './renderer.js';
import { loadFavorites, loadSettings, saveFavorites, saveSettings } from './storage.js';

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function createFavoritesController({ toast }) {
    let container = null;
    let searchKeyword = '';
    let activeFavId = null;

    function renderReader(fav, settings) {
        const mergedText = (fav.segments || []).map((s) => s.content || '').join('\n\n---\n\n');

        const segsHtml = (fav.segments || []).map((seg, idx) => {
            const cleaned = cleanOutputContent(seg.content || '', settings.render);
            const mode = resolveRenderMode(cleaned, settings.render.mode);
            let bodyHtml = '';
            if (mode === 'html') {
                const frameId = `tt-fav-frame-${seg.id}`;
                const doc = buildSandboxedIframeDoc(cleaned, {
                    theme: settings.ui.theme,
                    fontSize: settings.ui.fontSize,
                    fontFamily: settings.ui.fontFamily,
                    frameId,
                });
                bodyHtml = `<iframe id="${frameId}" class="tt-sandbox-iframe" sandbox="allow-scripts" srcdoc="${esc(doc)}"></iframe>`;
            } else {
                bodyHtml = `<div class="tt-prose">${renderMarkdownToHtml(cleaned)}</div>`;
            }

            return `
                <div class="tt-card">
                    <div class="tt-row" style="justify-content:space-between;font-size:12px;color:var(--tt-text-muted);">
                        <span>第 ${idx + 1} 段 ${seg.instruction ? `· 指令：${esc(seg.instruction)}` : ''}</span>
                        <button class="tt-btn tt-btn-sm tt-btn-danger" data-del-seg="${esc(seg.id)}">删此段</button>
                    </div>
                    ${bodyHtml}
                </div>
            `;
        }).join('');

        container.innerHTML = `
            <div class="tt-fav-wrap">
                <div class="tt-fav-toolbar">
                    <button class="tt-btn tt-btn-sm" data-act="back-list">← 返回列表</button>
                    <strong style="font-size:15px;">${esc(fav.title)}</strong>
                    <span class="tt-pill">${esc(fav.charName || '未知')}</span>
                    <span class="tt-pill">共 ${(fav.segments || []).length} 段</span>
                    <div style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap;">
                        <button class="tt-btn tt-btn-sm" data-act="rename-fav">重命名</button>
                        <button class="tt-btn tt-btn-sm" data-act="export-fav-html">导出 HTML</button>
                        <button class="tt-btn tt-btn-sm" data-act="export-fav-img">导出长图</button>
                        <button class="tt-btn tt-btn-sm tt-btn-danger" data-act="del-fav">删除整组</button>
                    </div>
                </div>
                <div class="tt-stage-canvas">
                    <div class="tt-stage-article" style="display:flex;flex-direction:column;gap:14px;">
                        ${segsHtml}
                    </div>
                </div>
            </div>
        `;

        container.querySelector('[data-act="back-list"]')?.addEventListener('click', () => {
            activeFavId = null;
            render();
        });
        container.querySelector('[data-act="rename-fav"]')?.addEventListener('click', () => {
            const next = prompt('输入新的收藏标题：', fav.title);
            if (!next?.trim()) return;
            const list = loadFavorites();
            const target = list.find((f) => f.id === fav.id);
            if (target) {
                target.title = next.trim();
                saveFavorites(list);
                toast('已重命名', 'ok');
                render();
            }
        });
        container.querySelector('[data-act="export-fav-html"]')?.addEventListener('click', () => {
            exportTheaterAsHtml({
                title: fav.title,
                charName: fav.charName,
                content: mergedText,
                theme: settings.ui.theme,
                renderMode: settings.render.mode,
            });
        });
        container.querySelector('[data-act="export-fav-img"]')?.addEventListener('click', () => {
            exportTheaterAsImage({
                title: fav.title,
                charName: fav.charName,
                content: mergedText,
                theme: settings.ui.theme,
                maskUser: settings.render.maskUserOnExport,
            });
        });
        container.querySelector('[data-act="del-fav"]')?.addEventListener('click', () => {
            if (!confirm(`确定删除整组收藏「${fav.title}」吗？`)) return;
            const list = loadFavorites().filter((f) => f.id !== fav.id);
            saveFavorites(list);
            activeFavId = null;
            toast('已删除收藏', 'ok');
            render();
        });
        container.querySelectorAll('[data-del-seg]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!confirm('确定删除这一段续写记录吗？')) return;
                const list = loadFavorites();
                const target = list.find((f) => f.id === fav.id);
                if (!target) return;
                target.segments = (target.segments || []).filter((s) => s.id !== btn.dataset.delSeg);
                if (!target.segments.length) {
                    saveFavorites(list.filter((f) => f.id !== fav.id));
                    activeFavId = null;
                } else {
                    saveFavorites(list);
                }
                render();
            });
        });
    }

    function render() {
        if (!container) return;
        const settings = loadSettings();
        const favs = loadFavorites();

        if (activeFavId) {
            const target = favs.find((f) => f.id === activeFavId);
            if (target) {
                renderReader(target, settings);
                return;
            }
            activeFavId = null;
        }

        const kw = searchKeyword.trim().toLowerCase();
        const filtered = favs.filter((f) => {
            if (!kw) return true;
            const segText = (f.segments || []).map((s) => s.content || '').join(' ');
            return `${f.title} ${f.charName} ${segText}`.toLowerCase().includes(kw);
        });

        const viewMode = settings.ui.favoritesView || 'poster';
        const cardsHtml = filtered.length
            ? filtered.map((f) => {
                const firstText = cleanOutputContent(f.segments?.[0]?.content || '', settings.render)
                    .replace(/<[^>]+>/g, '')
                    .slice(0, 180);
                return `
                    <div class="tt-fav-card" data-open-fav="${esc(f.id)}">
                        <div class="tt-list-item-title">
                            <span>${esc(f.title)}</span>
                            <span class="tt-pill">${(f.segments || []).length} 段</span>
                        </div>
                        <div class="tt-list-item-meta">
                            <span>${esc(f.charName || '未知角色')}</span>
                            <span>· ${new Date(f.updatedAt || f.createdAt || Date.now()).toLocaleDateString('zh-CN')}</span>
                        </div>
                        ${viewMode === 'poster' ? `<div class="tt-fav-excerpt">${esc(firstText || '（空白）')}</div>` : ''}
                    </div>
                `;
            }).join('')
            : `<div class="tt-empty" style="grid-column:1/-1;"><div class="tt-empty-emoji">🔖</div><div class="tt-empty-title">收藏馆空空如也</div><div class="tt-empty-sub">在剧场主舞台点击「收藏」，同一条续写链路会自动归组保存在这里。</div></div>`;

        container.innerHTML = `
            <div class="tt-fav-wrap">
                <div class="tt-fav-toolbar">
                    <input id="tt-fav-search" class="tt-input" style="max-width:280px;" type="text" placeholder="搜索收藏标题、角色或正文..." value="${esc(searchKeyword)}" />
                    <span class="tt-pill">共 ${filtered.length} 组</span>
                    <div style="margin-left:auto;display:flex;gap:6px;">
                        <button class="tt-btn tt-btn-sm ${viewMode === 'poster' ? 'tt-btn-primary' : ''}" data-view="poster">海报视图</button>
                        <button class="tt-btn tt-btn-sm ${viewMode === 'compact' ? 'tt-btn-primary' : ''}" data-view="compact">紧凑列表</button>
                    </div>
                </div>
                <div class="tt-fav-grid ${viewMode === 'compact' ? 'is-compact' : ''}">
                    ${cardsHtml}
                </div>
            </div>
        `;

        container.querySelector('#tt-fav-search')?.addEventListener('input', (e) => {
            searchKeyword = e.target.value;
            render();
        });
        container.querySelectorAll('[data-view]').forEach((btn) => {
            btn.addEventListener('click', () => {
                settings.ui.favoritesView = btn.dataset.view;
                saveSettings();
                render();
            });
        });
        container.querySelectorAll('[data-open-fav]').forEach((card) => {
            card.addEventListener('click', () => {
                activeFavId = card.dataset.openFav;
                render();
            });
        });
    }

    return {
        mount(el) {
            container = el;
            render();
        },
        render,
    };
}
