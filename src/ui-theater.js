// 🍅小剧场 — 剧场主舞台视图（演绎、主动续写、队列批量、历史翻页、提示词审查、原位编辑、导出与 Zen）

import { getActiveApiInfo } from './api.js';
import { buildTheaterMessages } from './prompt-builder.js';
import {
    buildSandboxedIframeDoc,
    cleanOutputContent,
    exportTheaterAsHtml,
    exportTheaterAsImage,
    renderMarkdownToHtml,
    resolveRenderMode,
} from './renderer.js';
import {
    abortCurrentRun,
    clearNotification,
    getRunnerSnapshot,
    runContinueRecord,
    runScriptQueue,
    runSingleScript,
} from './runner.js';
import {
    getCurrentChatKey,
    loadHistory,
    loadSettings,
    saveHistory,
    saveSettings,
    upsertFavoriteFromRecord,
} from './storage.js';

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function createStageController({ toast, onToggleZen }) {
    let container = null;
    let currentIndex = -1; // 当前浏览的 history 下标
    let editingRecordId = null;
    let activeSheet = null; // null | 'queue' | 'inspector'
    let inspectorData = null;
    let dockInputValue = '';

    // 监听 iframe 高度上报
    window.addEventListener('message', (e) => {
        const data = e.data;
        if (data?.type === 'tt-iframe-height' && data.frameId) {
            const iframe = document.getElementById(data.frameId);
            if (iframe) {
                iframe.style.height = `${Math.max(200, Number(data.height) + 16)}px`;
            }
        }
    });

    function getHistoryAndCurrent() {
        const chatKey = getCurrentChatKey();
        const history = loadHistory(chatKey);
        if (!history.length) {
            currentIndex = -1;
            return { chatKey, history, record: null };
        }
        if (currentIndex < 0 || currentIndex >= history.length) {
            currentIndex = history.length - 1;
        }
        return { chatKey, history, record: history[currentIndex] };
    }

    function jumpToLatest() {
        const history = loadHistory(getCurrentChatKey());
        currentIndex = history.length - 1;
        editingRecordId = null;
        render();
    }

    function getSelectedScript(settings) {
        return settings.scripts.find((s) => s.id === settings.activeScriptId) || settings.scripts[0] || null;
    }

    function renderSheetHtml(settings) {
        if (activeSheet === 'queue') {
            const items = settings.scripts
                .map((s) => `
                    <label class="tt-list-item" style="flex-direction:row;align-items:center;gap:10px;border:1px solid var(--tt-border);">
                        <input type="checkbox" class="tt-queue-check" value="${esc(s.id)}" />
                        <div style="flex:1;min-width:0;">
                            <div style="font-weight:600;font-size:13px;">${esc(s.name)}</div>
                            <div style="font-size:11.5px;color:var(--tt-text-muted);">${esc(s.category || '默认')}</div>
                        </div>
                    </label>
                `)
                .join('');
            return `
                <div class="tt-side-sheet">
                    <div class="tt-sheet-head">
                        <span>队列批量生成</span>
                        <button class="tt-btn tt-btn-ghost tt-btn-sm" data-act="close-sheet">关闭</button>
                    </div>
                    <div class="tt-sheet-body">
                        <div class="tt-row" style="justify-content:space-between;">
                            <span style="font-size:12.5px;color:var(--tt-text-muted);">勾选要连续演绎的剧本：</span>
                            <button class="tt-btn tt-btn-sm" data-act="queue-random-3">随机抽 3 个</button>
                        </div>
                        ${items}
                    </div>
                    <div class="tt-sheet-foot">
                        <button class="tt-btn" data-act="close-sheet">取消</button>
                        <button class="tt-btn tt-btn-primary" data-act="start-queue">开始队列生成</button>
                    </div>
                </div>
            `;
        }

        if (activeSheet === 'inspector') {
            const body = inspectorData
                ? `
                    <div class="tt-row">
                        <span class="tt-pill">消息条数：${inspectorData.stats.messageCount}</span>
                        <span class="tt-pill">聊天楼层：${inspectorData.stats.historyCount}</span>
                        <span class="tt-pill">估算 Token：~${inspectorData.stats.totalTokens}</span>
                    </div>
                    ${inspectorData.messages.map((m, idx) => `
                        <div class="tt-card" style="padding:12px;">
                            <div class="tt-row" style="justify-content:space-between;font-size:12px;">
                                <strong>#${idx + 1} ${esc(m.name || '提示词')}</strong>
                                <span class="tt-pill">${esc(m.role)}</span>
                            </div>
                            <pre style="margin:0;white-space:pre-wrap;word-break:break-word;font-size:12px;color:var(--tt-text-muted);font-family:inherit;">${esc(m.content)}</pre>
                        </div>
                    `).join('')}
                `
                : `<div class="tt-empty">正在构建提示词预览...</div>`;

            return `
                <div class="tt-side-sheet">
                    <div class="tt-sheet-head">
                        <span>提示词审查预览</span>
                        <button class="tt-btn tt-btn-ghost tt-btn-sm" data-act="close-sheet">关闭</button>
                    </div>
                    <div class="tt-sheet-body">${body}</div>
                </div>
            `;
        }

        return '';
    }

    function renderArticleBody(record, settings, snap) {
        const isStreamingThis = snap.isRunning && snap.activeJob?.recordId === record.id;
        const rawText = isStreamingThis ? (snap.activeJob.partialText || '') : (record.content || '');
        const cleaned = cleanOutputContent(rawText, settings.render);

        if (editingRecordId === record.id) {
            return `
                <div class="tt-field">
                    <textarea id="tt-inline-edit-area" class="tt-textarea" rows="16">${esc(record.content || '')}</textarea>
                    <div class="tt-row" style="justify-content:flex-end;margin-top:8px;">
                        <button class="tt-btn" data-act="cancel-edit">取消</button>
                        <button class="tt-btn tt-btn-primary" data-act="save-edit">保存修改</button>
                    </div>
                </div>
            `;
        }

        if (record.status === 'error' && !cleaned) {
            return `
                <div class="tt-card" style="border-color:rgba(229,72,77,0.4);">
                    <strong style="color:#ff7b7f;">生成失败</strong>
                    <div style="font-size:13px;color:var(--tt-text-muted);">${esc(record.errorMessage || '未知错误')}</div>
                </div>
            `;
        }

        if (!cleaned) {
            return isStreamingThis
                ? `<div class="tt-prose" style="color:var(--tt-text-muted);">正在落笔中…</div>`
                : `<div class="tt-prose" style="color:var(--tt-text-muted);">（内容为空）</div>`;
        }

        const mode = resolveRenderMode(cleaned, settings.render.mode);
        if (mode === 'html' && !isStreamingThis) {
            const frameId = `tt-frame-${record.id}`;
            const doc = buildSandboxedIframeDoc(cleaned, {
                theme: settings.ui.theme,
                fontSize: settings.ui.fontSize,
                fontFamily: settings.ui.fontFamily,
                frameId,
            });
            return `<iframe id="${frameId}" class="tt-sandbox-iframe" sandbox="allow-scripts" srcdoc="${esc(doc)}"></iframe>`;
        }

        return `<div class="tt-prose" id="tt-live-prose">${renderMarkdownToHtml(cleaned)}</div>`;
    }

    function render() {
        if (!container) return;
        const settings = loadSettings();
        const snap = getRunnerSnapshot();
        const { history, record } = getHistoryAndCurrent();
        const selectedScript = getSelectedScript(settings);
        const apiInfo = getActiveApiInfo(settings);

        // API 快捷选项
        const apiOptions = [
            `<option value="st" ${settings.api.mode === 'st' ? 'selected' : ''}>跟随酒馆主连接</option>`,
            ...(settings.api.profiles || []).map((p) => {
                const selected = settings.api.mode === 'custom' && settings.api.activeProfileId === p.id;
                return `<option value="custom:${esc(p.id)}" ${selected ? 'selected' : ''}>API · ${esc(p.name)}</option>`;
            }),
        ].join('');

        // 剧本快捷选项
        const scriptOptions = settings.scripts
            .map((s) => `<option value="${esc(s.id)}" ${s.id === selectedScript?.id ? 'selected' : ''}>${esc(s.category || '默认')} / ${esc(s.name)}</option>`)
            .join('');

        // 后台任务提示条（当正在后台生成另一条，或刚完成还没看时显示）
        let bgBanner = '';
        if (snap.isRunning && snap.activeJob && snap.activeJob.recordId !== record?.id) {
            const sec = ((snap.activeJob.elapsedMs || 0) / 1000).toFixed(1);
            bgBanner = `
                <div class="tt-bg-banner">
                    <span>⏳ 后台正在生成「${esc(snap.activeJob.scriptName)}」· ${sec}s</span>
                    <button class="tt-btn tt-btn-sm tt-btn-primary" data-act="jump-latest">跳过去看</button>
                </div>
            `;
        } else if (!snap.isRunning && snap.lastNotification && snap.lastNotification.recordId !== record?.id) {
            bgBanner = `
                <div class="tt-bg-banner">
                    <span>✨「${esc(snap.lastNotification.scriptName)}」已生成完成</span>
                    <div class="tt-row">
                        <button class="tt-btn tt-btn-sm tt-btn-primary" data-act="jump-latest">查看新内容</button>
                        <button class="tt-btn tt-btn-sm tt-btn-ghost" data-act="dismiss-notice">忽略</button>
                    </div>
                </div>
            `;
        }

        const renderModeLabel = { auto: '渲染:自动', markdown: '渲染:MD', html: '渲染:HTML' }[settings.render.mode || 'auto'];

        const canvasHtml = record
            ? `
                <article class="tt-stage-article">
                    <header class="tt-article-header">
                        <div>
                            <h2 class="tt-article-title">
                                ${esc(record.scriptName)}
                                ${record.round > 1 ? `<span class="tt-pill" style="margin-left:6px;vertical-align:middle;">续写第 ${record.round} 段</span>` : ''}
                            </h2>
                        </div>
                        <div class="tt-article-meta">
                            <span class="tt-pill">${esc(record.model || apiInfo.modelName)}</span>
                            <span class="tt-pill" id="tt-stat-chars">${(record.content || '').length} 字</span>
                            <span class="tt-pill" id="tt-stat-time">${((snap.isRunning && snap.activeJob?.recordId === record.id ? snap.activeJob.elapsedMs : record.elapsedMs || 0) / 1000).toFixed(1)}s</span>
                            ${record.status === 'aborted' ? `<span class="tt-pill" style="color:#ffb366;">已中止</span>` : ''}
                        </div>
                    </header>
                    ${renderArticleBody(record, settings, snap)}
                </article>
            `
            : `
                <div class="tt-empty">
                    <div class="tt-empty-emoji">🍅</div>
                    <div class="tt-empty-title">幕布已拉开，随时开演</div>
                    <div class="tt-empty-sub">在顶部挑一个剧本，点击下方「开始演绎」，我会结合当前聊天记录为你生成一段独立的小剧场。</div>
                </div>
            `;

        container.innerHTML = `
            <div class="tt-stage">
                <div class="tt-stage-topbar">
                    <select class="tt-select" id="tt-quick-script" title="切换剧本">${scriptOptions}</select>
                    <select class="tt-select" id="tt-quick-api" title="切换 API 方案">${apiOptions}</select>

                    <div class="tt-pager" title="切换当前聊天的历史小剧场">
                        <button class="tt-btn tt-btn-ghost tt-btn-sm" data-act="prev-rec" ${currentIndex <= 0 ? 'disabled' : ''}>◀</button>
                        <span>${history.length ? `${currentIndex + 1} / ${history.length}` : '0 / 0'}</span>
                        <button class="tt-btn tt-btn-ghost tt-btn-sm" data-act="next-rec" ${currentIndex >= history.length - 1 ? 'disabled' : ''}>▶</button>
                    </div>

                    <div class="tt-stage-actions">
                        <button class="tt-btn tt-btn-sm" data-act="cycle-render" title="切换内容渲染模式">${renderModeLabel}</button>
                        <button class="tt-btn tt-btn-sm" data-act="open-inspector" title="发送前预览完整提示词">审查</button>
                        ${record ? `
                            <button class="tt-btn tt-btn-sm" data-act="fav-rec" title="收藏本条（自动合并同剧场续写）">收藏</button>
                            <button class="tt-btn tt-btn-sm" data-act="edit-rec" title="原位编辑正文">编辑</button>
                            <button class="tt-btn tt-btn-sm" data-act="export-html" title="导出 HTML">HTML</button>
                            <button class="tt-btn tt-btn-sm" data-act="export-img" title="导出长图">长图</button>
                            <button class="tt-btn tt-btn-sm tt-btn-danger" data-act="del-rec" title="删除当前历史">删除</button>
                        ` : ''}
                        <button class="tt-btn tt-btn-sm" data-act="toggle-zen" title="Zen 沉浸阅读模式">沉浸</button>
                    </div>
                </div>

                ${bgBanner}

                <div class="tt-stage-canvas" id="tt-stage-canvas">
                    ${canvasHtml}
                </div>

                <div class="tt-stage-dock">
                    <div class="tt-dock-row">
                        <input
                            id="tt-dock-input"
                            class="tt-input tt-dock-input"
                            type="text"
                            placeholder="可选：填写本次临时指令，或续写方向（留空则按剧本自然演绎/续写）"
                            value="${esc(dockInputValue)}"
                        />
                        ${snap.isRunning
                            ? `<button class="tt-btn tt-btn-danger" data-act="abort-run">⏹ 停止生成</button>`
                            : `
                                <button class="tt-btn tt-btn-primary" data-act="run-single">▶ 开始演绎</button>
                                <button class="tt-btn" data-act="run-continue" ${!record ? 'disabled' : ''}>↻ 续写</button>
                                <button class="tt-btn" data-act="open-queue">☰ 队列</button>
                            `
                        }
                    </div>
                </div>
                ${renderSheetHtml(settings)}
            </div>
        `;

        bindEvents();
    }

    // 增量刷新流式内容，避免整页重建打断滚动或输入焦点
    function patchStreaming(text, elapsedMs) {
        const snap = getRunnerSnapshot();
        const { record } = getHistoryAndCurrent();
        if (!record || !snap.activeJob || snap.activeJob.recordId !== record.id) {
            // 如果正在看旧历史，只更新顶部横幅时间
            const banner = container?.querySelector('.tt-bg-banner span');
            if (banner && snap.activeJob) {
                banner.textContent = `⏳ 后台正在生成「${snap.activeJob.scriptName}」· ${(elapsedMs / 1000).toFixed(1)}s`;
            }
            return;
        }

        const prose = container?.querySelector('#tt-live-prose');
        if (prose) {
            const cleaned = cleanOutputContent(text, loadSettings().render);
            prose.innerHTML = renderMarkdownToHtml(cleaned || '正在落笔中…');
        }
        const charsEl = container?.querySelector('#tt-stat-chars');
        if (charsEl) charsEl.textContent = `${(text || '').length} 字`;
        const timeEl = container?.querySelector('#tt-stat-time');
        if (timeEl) timeEl.textContent = `${(elapsedMs / 1000).toFixed(1)}s`;
    }

    function bindEvents() {
        if (!container) return;

        container.querySelector('#tt-quick-script')?.addEventListener('change', (e) => {
            const settings = loadSettings();
            settings.activeScriptId = e.target.value;
            saveSettings();
        });

        container.querySelector('#tt-quick-api')?.addEventListener('change', (e) => {
            const settings = loadSettings();
            const val = e.target.value;
            if (val === 'st') {
                settings.api.mode = 'st';
            } else if (val.startsWith('custom:')) {
                settings.api.mode = 'custom';
                settings.api.activeProfileId = val.slice(7);
            }
            saveSettings();
            toast(`已切换连接：${getActiveApiInfo(settings).label}`);
        });

        container.querySelector('#tt-dock-input')?.addEventListener('input', (e) => {
            dockInputValue = e.target.value;
        });

        container.querySelectorAll('[data-act]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const act = btn.dataset.act;
                const settings = loadSettings();
                const { chatKey, history, record } = getHistoryAndCurrent();

                if (act === 'prev-rec') {
                    if (currentIndex > 0) {
                        currentIndex--;
                        editingRecordId = null;
                        render();
                    }
                } else if (act === 'next-rec') {
                    if (currentIndex < history.length - 1) {
                        currentIndex++;
                        editingRecordId = null;
                        render();
                    }
                } else if (act === 'jump-latest') {
                    clearNotification();
                    jumpToLatest();
                } else if (act === 'dismiss-notice') {
                    clearNotification();
                    render();
                } else if (act === 'cycle-render') {
                    const order = ['auto', 'markdown', 'html'];
                    const next = order[(order.indexOf(settings.render.mode || 'auto') + 1) % order.length];
                    settings.render.mode = next;
                    saveSettings();
                    render();
                } else if (act === 'toggle-zen') {
                    onToggleZen?.();
                } else if (act === 'edit-rec' && record) {
                    editingRecordId = editingRecordId === record.id ? null : record.id;
                    render();
                } else if (act === 'cancel-edit') {
                    editingRecordId = null;
                    render();
                } else if (act === 'save-edit' && record) {
                    const area = container.querySelector('#tt-inline-edit-area');
                    if (area) {
                        record.content = area.value;
                        history[currentIndex] = record;
                        saveHistory(history, chatKey);
                        editingRecordId = null;
                        toast('已保存正文修改', 'ok');
                        render();
                    }
                } else if (act === 'fav-rec' && record) {
                    const res = upsertFavoriteFromRecord(record, record.charName);
                    toast(res.action === 'updated' ? '已合并更新到同剧场收藏' : '已加入收藏馆', 'ok');
                } else if (act === 'export-html' && record) {
                    exportTheaterAsHtml({
                        title: record.scriptName,
                        charName: record.charName,
                        content: record.content,
                        theme: settings.ui.theme,
                        renderMode: settings.render.mode,
                    });
                } else if (act === 'export-img' && record) {
                    exportTheaterAsImage({
                        title: record.scriptName,
                        charName: record.charName,
                        content: record.content,
                        theme: settings.ui.theme,
                        maskUser: settings.render.maskUserOnExport,
                    });
                } else if (act === 'del-rec' && record) {
                    if (!confirm(`确定删除这条历史「${record.scriptName}」吗？`)) return;
                    history.splice(currentIndex, 1);
                    saveHistory(history, chatKey);
                    currentIndex = Math.min(currentIndex, history.length - 1);
                    render();
                } else if (act === 'run-single') {
                    const script = getSelectedScript(settings);
                    if (!script) return toast('请先在「剧本」页创建一个剧本', 'error');
                    const temp = dockInputValue.trim();
                    dockInputValue = '';
                    try {
                        const promise = runSingleScript({ script, tempInstruction: temp });
                        currentIndex = loadHistory(getCurrentChatKey()).length - 1;
                        render();
                        await promise;
                    } catch (err) {
                        toast(err.message || String(err), 'error');
                    }
                } else if (act === 'run-continue' && record) {
                    const instr = dockInputValue.trim();
                    dockInputValue = '';
                    try {
                        const promise = runContinueRecord({ baseRecord: record, continueInstruction: instr });
                        currentIndex = loadHistory(getCurrentChatKey()).length - 1;
                        render();
                        await promise;
                    } catch (err) {
                        toast(err.message || String(err), 'error');
                    }
                } else if (act === 'abort-run') {
                    abortCurrentRun();
                } else if (act === 'open-queue') {
                    activeSheet = 'queue';
                    render();
                } else if (act === 'queue-random-3') {
                    const checks = Array.from(container.querySelectorAll('.tt-queue-check'));
                    checks.forEach((c) => { c.checked = false; });
                    const shuffled = checks.sort(() => Math.random() - 0.5).slice(0, Math.min(3, checks.length));
                    shuffled.forEach((c) => { c.checked = true; });
                } else if (act === 'start-queue') {
                    const ids = Array.from(container.querySelectorAll('.tt-queue-check:checked')).map((c) => c.value);
                    const picked = settings.scripts.filter((s) => ids.includes(s.id));
                    if (!picked.length) return toast('请至少勾选一个剧本', 'error');
                    activeSheet = null;
                    const temp = dockInputValue.trim();
                    dockInputValue = '';
                    render();
                    try {
                        await runScriptQueue(picked, temp);
                    } catch (err) {
                        toast(err.message || String(err), 'error');
                    }
                } else if (act === 'open-inspector') {
                    activeSheet = 'inspector';
                    inspectorData = null;
                    render();
                    const script = getSelectedScript(settings);
                    inspectorData = await buildTheaterMessages({
                        script,
                        tempInstruction: dockInputValue.trim(),
                    });
                    if (activeSheet === 'inspector') render();
                } else if (act === 'close-sheet') {
                    activeSheet = null;
                    render();
                }
            });
        });
    }

    return {
        mount(el) {
            container = el;
            render();
        },
        render,
        jumpToLatest,
        onRunnerUpdate(evt) {
            if (!container) return;
            if (evt.type === 'job-chunk') {
                patchStreaming(evt.text, evt.state.activeJob?.elapsedMs || 0);
            } else if (evt.type === 'tick') {
                const snap = evt.state;
                if (snap.activeJob) {
                    patchStreaming(snap.activeJob.partialText, snap.activeJob.elapsedMs);
                }
            } else {
                render();
            }
        },
    };
}
