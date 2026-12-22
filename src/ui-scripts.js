// 🍅小剧场 — 剧本管理器（分类/搜索/排序/宏提示/JSON&TXT/世界书与预设导入）

import { extractScriptsFromPresetJson, extractScriptsFromWorldInfoJson } from './prompt-builder.js';
import { downloadBlob } from './renderer.js';
import { loadSettings, saveSettings, uid } from './storage.js';

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function createScriptsController({ toast, onUseInStage }) {
    let container = null;
    let selectedId = null;
    let searchKeyword = '';
    let activeCategory = 'ALL';

    function getFilteredSortedScripts(settings) {
        const kw = searchKeyword.trim().toLowerCase();
        let list = (settings.scripts || []).filter((s) => {
            if (activeCategory !== 'ALL' && (s.category || '默认') !== activeCategory) return false;
            if (kw && !`${s.name} ${s.category} ${s.content}`.toLowerCase().includes(kw)) return false;
            return true;
        });

        const sort = settings.scriptSort || 'recent';
        list = list.slice().sort((a, b) => {
            if (sort === 'frequent') return (b.usageCount || 0) - (a.usageCount || 0);
            if (sort === 'newest') return (b.createdAt || 0) - (a.createdAt || 0);
            if (sort === 'name') return (a.name || '').localeCompare(b.name || '', 'zh-CN');
            // recent
            return (b.lastUsedAt || b.updatedAt || 0) - (a.lastUsedAt || a.updatedAt || 0);
        });
        return list;
    }

    function importScriptsArray(newScripts, settings) {
        if (!newScripts.length) {
            toast('没有找到可导入的有效剧本', 'error');
            return;
        }
        settings.scripts.unshift(...newScripts);
        selectedId = newScripts[0].id;
        saveSettings();
        toast(`成功导入 ${newScripts.length} 个剧本`, 'ok');
        render();
    }

    function parseGenericImportText(rawText, filename = '') {
        const trimmed = String(rawText || '').trim();
        if (!trimmed) throw new Error('导入内容为空');

        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            const parsed = JSON.parse(trimmed);
            // 1. 世界书 JSON
            if (parsed && !Array.isArray(parsed) && parsed.entries && typeof parsed.entries === 'object') {
                return extractScriptsFromWorldInfoJson(parsed, '世界书导入', false);
            }
            // 2. ST 预设 JSON
            if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.prompts)) {
                return extractScriptsFromPresetJson(parsed, '预设提取');
            }
            // 3. 剧本数组或包裹对象
            const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed.scripts) ? parsed.scripts : [parsed];
            const now = Date.now();
            return arr
                .filter((item) => item && (item.content || item.prompt))
                .map((item, i) => ({
                    id: uid('script'),
                    name: String(item.name || item.title || `导入剧本 ${i + 1}`).slice(0, 60),
                    category: String(item.category || '导入'),
                    content: String(item.content || item.prompt || '').trim(),
                    createdAt: now + i,
                    updatedAt: now + i,
                    usageCount: 0,
                    lastUsedAt: 0,
                }));
        }

        // 纯 TXT 导入为单个剧本
        const baseName = filename ? filename.replace(/\.[^.]+$/, '') : '文本导入剧本';
        const now = Date.now();
        return [{
            id: uid('script'),
            name: baseName.slice(0, 60),
            category: '导入',
            content: trimmed,
            createdAt: now,
            updatedAt: now,
            usageCount: 0,
            lastUsedAt: 0,
        }];
    }

    function render() {
        if (!container) return;
        const settings = loadSettings();
        const categories = Array.from(new Set((settings.scripts || []).map((s) => s.category || '默认')));
        const list = getFilteredSortedScripts(settings);

        if (!selectedId || !settings.scripts.some((s) => s.id === selectedId)) {
            selectedId = list[0]?.id || settings.scripts[0]?.id || null;
        }
        const current = settings.scripts.find((s) => s.id === selectedId) || null;

        const catOptions = [
            `<option value="ALL" ${activeCategory === 'ALL' ? 'selected' : ''}>全部分类 (${settings.scripts.length})</option>`,
            ...categories.map((c) => `<option value="${esc(c)}" ${activeCategory === c ? 'selected' : ''}>${esc(c)}</option>`),
        ].join('');

        const listHtml = list.length
            ? list.map((s) => `
                <div class="tt-list-item ${s.id === current?.id ? 'is-active' : ''}" data-select-id="${esc(s.id)}">
                    <div class="tt-list-item-title">
                        <span>${esc(s.name)}</span>
                    </div>
                    <div class="tt-list-item-meta">
                        <span>${esc(s.category || '默认')}</span>
                        <span>· 使用 ${s.usageCount || 0} 次</span>
                    </div>
                </div>
            `).join('')
            : `<div class="tt-empty" style="padding:28px 12px;">暂无匹配剧本</div>`;

        const editorHtml = current
            ? `
                <div class="tt-card">
                    <div class="tt-card-title">
                        <span>编辑剧本</span>
                        <div class="tt-row">
                            <button class="tt-btn tt-btn-sm tt-btn-primary" data-act="use-in-stage">▶ 去舞台演绎</button>
                            <button class="tt-btn tt-btn-sm" data-act="dup-script">复制</button>
                            <button class="tt-btn tt-btn-sm tt-btn-danger" data-act="del-script">删除</button>
                        </div>
                    </div>
                    <div class="tt-grid-2">
                        <div class="tt-field">
                            <label>剧本名称</label>
                            <input id="tt-sc-name" class="tt-input" type="text" value="${esc(current.name)}" />
                        </div>
                        <div class="tt-field">
                            <label>分类</label>
                            <input id="tt-sc-cat" class="tt-input" type="text" value="${esc(current.category || '默认')}" placeholder="例如：日常 / 刀子 / HTML 卡片" />
                        </div>
                    </div>
                    <div class="tt-field">
                        <label>剧本提示词（支持宏：<code>{{user}}</code>、<code>{{char}}</code>、<code>{{random::选项A::选项B}}</code>）</label>
                        <textarea id="tt-sc-content" class="tt-textarea" rows="12">${esc(current.content)}</textarea>
                    </div>
                    <div class="tt-row" style="justify-content:flex-end;">
                        <button class="tt-btn tt-btn-primary" data-act="save-script">保存剧本</button>
                    </div>
                </div>
            `
            : `<div class="tt-empty"><div class="tt-empty-title">请先新建或选择一个剧本</div></div>`;

        container.innerHTML = `
            <div class="tt-split">
                <div class="tt-split-left">
                    <div class="tt-list-head">
                        <div class="tt-row">
                            <input id="tt-sc-search" class="tt-input" style="flex:1;" type="text" placeholder="搜索剧本..." value="${esc(searchKeyword)}" />
                            <button class="tt-btn tt-btn-primary tt-btn-sm" data-act="new-script">+ 新建</button>
                        </div>
                        <div class="tt-row">
                            <select id="tt-sc-filter-cat" class="tt-select" style="flex:1;">${catOptions}</select>
                            <select id="tt-sc-sort" class="tt-select">
                                <option value="recent" ${settings.scriptSort === 'recent' ? 'selected' : ''}>最近使用</option>
                                <option value="frequent" ${settings.scriptSort === 'frequent' ? 'selected' : ''}>最常用</option>
                                <option value="newest" ${settings.scriptSort === 'newest' ? 'selected' : ''}>最新添加</option>
                                <option value="name" ${settings.scriptSort === 'name' ? 'selected' : ''}>按名称</option>
                            </select>
                        </div>
                    </div>
                    <div class="tt-list-scroll">${listHtml}</div>
                </div>

                <div class="tt-split-right">
                    ${editorHtml}

                    <div class="tt-card">
                        <div class="tt-card-title"><span>导入与导出（自动识别 JSON / TXT / 酒馆世界书 / ST 预设）</span></div>
                        <div class="tt-row">
                            <button class="tt-btn tt-btn-sm" data-act="import-file">📂 从文件导入</button>
                            <button class="tt-btn tt-btn-sm" data-act="import-paste">📋 从剪贴板导入</button>
                            <button class="tt-btn tt-btn-sm" data-act="export-all">💾 导出全部剧本 (JSON)</button>
                            <input id="tt-sc-file-input" type="file" accept=".json,.txt" style="display:none;" />
                        </div>
                        <div style="font-size:12px;color:var(--tt-text-muted);line-height:1.6;">
                            提示：支持导入剧本 JSON、纯 TXT 文本、酒馆导出的世界书 JSON（每条转为一个剧本），以及酒馆 Chat Completion 预设 JSON。
                        </div>
                    </div>
                </div>
            </div>
        `;

        bindEvents(current);
    }

    function bindEvents(current) {
        if (!container) return;

        container.querySelector('#tt-sc-search')?.addEventListener('input', (e) => {
            searchKeyword = e.target.value;
            render();
        });
        container.querySelector('#tt-sc-filter-cat')?.addEventListener('change', (e) => {
            activeCategory = e.target.value;
            render();
        });
        container.querySelector('#tt-sc-sort')?.addEventListener('change', (e) => {
            const settings = loadSettings();
            settings.scriptSort = e.target.value;
            saveSettings();
            render();
        });

        container.querySelectorAll('[data-select-id]').forEach((el) => {
            el.addEventListener('click', () => {
                selectedId = el.dataset.selectId;
                render();
            });
        });

        const fileInput = container.querySelector('#tt-sc-file-input');
        fileInput?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                const text = await file.text();
                const list = parseGenericImportText(text, file.name);
                importScriptsArray(list, loadSettings());
            } catch (err) {
                toast(`导入失败：${err.message || err}`, 'error');
            } finally {
                fileInput.value = '';
            }
        });

        container.querySelectorAll('[data-act]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const act = btn.dataset.act;
                const settings = loadSettings();

                if (act === 'new-script') {
                    const now = Date.now();
                    const item = {
                        id: uid('script'),
                        name: '新剧本',
                        category: activeCategory === 'ALL' ? '默认' : activeCategory,
                        content: '',
                        createdAt: now,
                        updatedAt: now,
                        usageCount: 0,
                        lastUsedAt: 0,
                    };
                    settings.scripts.unshift(item);
                    selectedId = item.id;
                    saveSettings();
                    render();
                } else if (act === 'save-script' && current) {
                    const name = container.querySelector('#tt-sc-name')?.value.trim();
                    const cat = container.querySelector('#tt-sc-cat')?.value.trim() || '默认';
                    const content = container.querySelector('#tt-sc-content')?.value || '';
                    if (!name) return toast('剧本名称不能为空', 'error');
                    current.name = name;
                    current.category = cat;
                    current.content = content;
                    current.updatedAt = Date.now();
                    saveSettings();
                    toast('剧本已保存', 'ok');
                    render();
                } else if (act === 'dup-script' && current) {
                    const now = Date.now();
                    const copy = {
                        ...structuredClone(current),
                        id: uid('script'),
                        name: `${current.name} (副本)`,
                        createdAt: now,
                        updatedAt: now,
                        usageCount: 0,
                    };
                    settings.scripts.unshift(copy);
                    selectedId = copy.id;
                    saveSettings();
                    toast('已复制剧本', 'ok');
                    render();
                } else if (act === 'del-script' && current) {
                    if (!confirm(`确定删除剧本「${current.name}」吗？`)) return;
                    settings.scripts = settings.scripts.filter((s) => s.id !== current.id);
                    if (settings.activeScriptId === current.id) {
                        settings.activeScriptId = settings.scripts[0]?.id || '';
                    }
                    selectedId = settings.scripts[0]?.id || null;
                    saveSettings();
                    render();
                } else if (act === 'use-in-stage' && current) {
                    settings.activeScriptId = current.id;
                    saveSettings();
                    onUseInStage?.();
                } else if (act === 'import-file') {
                    fileInput?.click();
                } else if (act === 'import-paste') {
                    try {
                        const text = await navigator.clipboard.readText();
                        const list = parseGenericImportText(text, '剪贴板剧本');
                        importScriptsArray(list, settings);
                    } catch (err) {
                        toast(`读取剪贴板失败：${err.message || err}`, 'error');
                    }
                } else if (act === 'export-all') {
                    const payload = JSON.stringify({ app: 'tomato-theater-scripts', scripts: settings.scripts }, null, 2);
                    downloadBlob(new Blob([payload], { type: 'application/json;charset=utf-8' }), 'tomato-theater-scripts.json');
                    toast('已导出全部剧本', 'ok');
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
    };
}
