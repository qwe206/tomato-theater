// 🍅小剧场 — 统一分组设置页（API 方案 / 上下文与世界书 / 提示词模板 / 导演与文笔 / 外观与过滤 / 备份与日志）

import { fetchCustomModels } from './api.js';
import { fetchAllWorldBooks, getActiveWorldInfoScheme, getCharWorldInfoState } from './context.js';
import { parseSTPresetToTemplates } from './prompt-builder.js';
import { downloadBlob } from './renderer.js';
import {
    clearLogs,
    DEFAULT_PROMPT_TEMPLATES,
    exportFullBackup,
    getCurrentCharKey,
    getLogs,
    importFullBackup,
    loadSettings,
    saveSettings,
    uid,
} from './storage.js';
import { refreshFloatingBall, resetFloatingBallPosition } from './ui-ball.js';

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const TABS = [
    { id: 'api', label: 'API 连接方案' },
    { id: 'context', label: '上下文与世界书' },
    { id: 'prompts', label: '提示词模板' },
    { id: 'director', label: '导演与文笔' },
    { id: 'appearance', label: '外观与渲染' },
    { id: 'backup', label: '备份与诊断日志' },
];

export function createSettingsController({ toast, onAppearanceChange, onFullReload }) {
    let container = null;
    let activeTab = 'api';
    let loadedWorldBooks = null; // 缓存已加载的世界书列表
    let wiLoading = false;
    let wiSearch = '';
    let editingProfileId = null;

    function renderApiTab(settings) {
        const profiles = settings.api.profiles || [];
        if (editingProfileId && !profiles.some((p) => p.id === editingProfileId)) {
            editingProfileId = profiles[0]?.id || null;
        }
        const activeEdit = profiles.find((p) => p.id === editingProfileId) || profiles[0] || null;
        if (activeEdit) editingProfileId = activeEdit.id;

        return `
            <div class="tt-card">
                <div class="tt-card-title"><span>连接模式</span></div>
                <div class="tt-row">
                    <label class="tt-switch">
                        <input type="radio" name="tt-api-mode" value="st" ${settings.api.mode === 'st' ? 'checked' : ''} />
                        <span>跟随酒馆主连接（免配置，直接复用 SillyTavern 当前 API）</span>
                    </label>
                    <label class="tt-switch">
                        <input type="radio" name="tt-api-mode" value="custom" ${settings.api.mode === 'custom' ? 'checked' : ''} />
                        <span>独立 OpenAI 兼容 API 方案（支持流式输出与独立模型）</span>
                    </label>
                </div>
            </div>

            <div class="tt-card">
                <div class="tt-card-title">
                    <span>独立 API 方案列表</span>
                    <button class="tt-btn tt-btn-sm tt-btn-primary" data-act="add-profile">+ 新增方案</button>
                </div>
                <div class="tt-row">
                    ${profiles.length
                        ? profiles.map((p) => `
                            <button class="tt-btn tt-btn-sm ${p.id === activeEdit?.id ? 'tt-btn-primary' : ''}" data-pick-profile="${esc(p.id)}">
                                ${esc(p.name)}${settings.api.activeProfileId === p.id ? ' ✓' : ''}
                            </button>
                        `).join('')
                        : `<span style="font-size:12.5px;color:var(--tt-text-muted);">暂无独立方案，点击右上角「新增方案」创建。</span>`
                    }
                </div>

                ${activeEdit ? `
                    <div class="tt-grid-2" style="margin-top:6px;">
                        <div class="tt-field">
                            <label>方案名称</label>
                            <input id="tt-ap-name" class="tt-input" value="${esc(activeEdit.name)}" />
                        </div>
                        <div class="tt-field">
                            <label>Base URL（如 https://api.openai.com/v1）</label>
                            <input id="tt-ap-url" class="tt-input" value="${esc(activeEdit.baseUrl)}" placeholder="https://.../v1" />
                        </div>
                        <div class="tt-field">
                            <label>API Key</label>
                            <input id="tt-ap-key" class="tt-input" type="password" value="${esc(activeEdit.apiKey)}" placeholder="sk-..." />
                        </div>
                        <div class="tt-field">
                            <label>模型名称（可手填或点击拉取）</label>
                            <div class="tt-row" style="flex-wrap:nowrap;">
                                <input id="tt-ap-model" class="tt-input" list="tt-ap-model-list" value="${esc(activeEdit.model)}" placeholder="例如 gpt-4o / deepseek-chat" />
                                <datalist id="tt-ap-model-list">
                                    ${(activeEdit.cachedModels || []).map((m) => `<option value="${esc(m)}"></option>`).join('')}
                                </datalist>
                                <button class="tt-btn tt-btn-sm" data-act="fetch-models">拉取</button>
                            </div>
                        </div>
                        <div class="tt-field">
                            <label>Temperature（留空默认）</label>
                            <input id="tt-ap-temp" class="tt-input" type="number" step="0.05" value="${esc(activeEdit.temperature ?? '')}" placeholder="0.85" />
                        </div>
                        <div class="tt-field">
                            <label>Max Tokens（留空默认）</label>
                            <input id="tt-ap-max" class="tt-input" type="number" step="100" value="${esc(activeEdit.maxTokens ?? '')}" placeholder="2048" />
                        </div>
                    </div>
                    <div class="tt-row" style="justify-content:space-between;margin-top:6px;">
                        <label class="tt-switch">
                            <input id="tt-ap-stream" type="checkbox" ${activeEdit.stream !== false ? 'checked' : ''} />
                            <span>启用流式输出 (SSE)</span>
                        </label>
                        <div class="tt-row">
                            <button class="tt-btn tt-btn-sm" data-act="set-active-profile">设为当前使用</button>
                            <button class="tt-btn tt-btn-sm tt-btn-primary" data-act="save-profile">保存方案</button>
                            <button class="tt-btn tt-btn-sm tt-btn-danger" data-act="del-profile">删除</button>
                        </div>
                    </div>
                ` : ''}
            </div>
        `;
    }

    function renderContextTab(settings) {
        const charKey = getCurrentCharKey();
        const wiState = getCharWorldInfoState(charKey);
        const activeScheme = getActiveWorldInfoScheme(charKey);
        const selectedMap = activeScheme?.selected || {};

        let wiBooksHtml = '';
        if (wiLoading) {
            wiBooksHtml = `<div style="font-size:13px;color:var(--tt-text-muted);">正在读取酒馆世界书...</div>`;
        } else if (!loadedWorldBooks) {
            wiBooksHtml = `<div style="font-size:13px;color:var(--tt-text-muted);">点击「刷新加载世界书」列出当前酒馆中的所有世界书与条目。</div>`;
        } else if (!loadedWorldBooks.length) {
            wiBooksHtml = `<div style="font-size:13px;color:var(--tt-text-muted);">未检测到可用的世界书。</div>`;
        } else {
            const kw = wiSearch.trim().toLowerCase();
            wiBooksHtml = loadedWorldBooks.map((book) => {
                const chosen = new Set((selectedMap[book.name] || []).map(String));
                const entries = book.entries.filter((e) => !kw || `${e.comment} ${e.content}`.toLowerCase().includes(kw));
                if (kw && !entries.length) return '';
                return `
                    <details class="tt-card" style="padding:10px 12px;" ${chosen.size > 0 || kw ? 'open' : ''}>
                        <summary style="cursor:pointer;font-weight:600;font-size:13px;display:flex;justify-content:space-between;align-items:center;">
                            <span>📚 ${esc(book.name)}（已选 ${chosen.size} / ${book.entries.length}）</span>
                            <button type="button" class="tt-btn tt-btn-sm" data-wi-toggle-book="${esc(book.name)}">全选/反选</button>
                        </summary>
                        <div style="margin-top:10px;display:flex;flex-direction:column;gap:6px;max-height:240px;overflow-y:auto;">
                            ${entries.map((e) => `
                                <label class="tt-switch" style="align-items:flex-start;padding:4px 6px;border-radius:7px;background:var(--tt-surface-2);">
                                    <input type="checkbox" data-wi-book="${esc(book.name)}" data-wi-uid="${esc(e.uid)}" ${chosen.has(String(e.uid)) ? 'checked' : ''} />
                                    <span style="font-size:12.5px;">
                                        <strong>${esc(e.comment)}</strong>
                                        ${e.disabled ? `<span class="tt-pill" style="margin-left:4px;">酒馆已禁用</span>` : ''}
                                        <div style="font-size:11.5px;color:var(--tt-text-muted);margin-top:2px;">${esc((e.content || '').slice(0, 90))}</div>
                                    </span>
                                </label>
                            `).join('')}
                        </div>
                    </details>
                `;
            }).join('');
        }

        return `
            <div class="tt-card">
                <div class="tt-card-title"><span>聊天记录读取规则</span></div>
                <div class="tt-grid-2">
                    <div class="tt-field">
                        <label>读取最近楼层数</label>
                        <input id="tt-ctx-count" class="tt-input" type="number" min="0" max="200" value="${Number(settings.context.historyCount ?? 12)}" />
                    </div>
                    <div class="tt-field" style="justify-content:center;gap:8px;">
                        <label class="tt-switch">
                            <input id="tt-ctx-only-char" type="checkbox" ${settings.context.onlyCharMessages ? 'checked' : ''} />
                            <span>只读取 AI 角色回复（跳过用户消息）</span>
                        </label>
                        <label class="tt-switch">
                            <input id="tt-ctx-skip-hidden" type="checkbox" ${settings.context.skipHidden !== false ? 'checked' : ''} />
                            <span>跳过隐藏/系统楼层</span>
                        </label>
                    </div>
                    <div class="tt-field">
                        <label>历史标签白名单（逗号分隔，留空则提取全部）</label>
                        <input id="tt-ctx-wl" class="tt-input" value="${esc(settings.context.whitelistTags || '')}" placeholder="例如：content, story" />
                    </div>
                    <div class="tt-field">
                        <label>历史标签黑名单（逗号分隔，发送前剔除）</label>
                        <input id="tt-ctx-bl" class="tt-input" value="${esc(settings.context.blacklistTags || '')}" placeholder="think, thought, details" />
                    </div>
                </div>
                <div class="tt-row" style="justify-content:flex-end;">
                    <button class="tt-btn tt-btn-primary tt-btn-sm" data-act="save-context">保存上下文规则</button>
                </div>
            </div>

            <div class="tt-card">
                <div class="tt-card-title">
                    <span>世界书条目注入（当前角色：${esc(charKey)}）</span>
                    <label class="tt-switch">
                        <input id="tt-wi-enabled" type="checkbox" ${settings.worldInfo.enabled !== false ? 'checked' : ''} />
                        <span>启用注入</span>
                    </label>
                </div>
                <div class="tt-row">
                    <select id="tt-wi-scheme-select" class="tt-select">
                        ${wiState.schemes.map((s) => `<option value="${esc(s.id)}" ${s.id === activeScheme?.id ? 'selected' : ''}>方案：${esc(s.name)}</option>`).join('')}
                    </select>
                    <button class="tt-btn tt-btn-sm" data-act="wi-new-scheme">+ 新建方案</button>
                    <button class="tt-btn tt-btn-sm" data-act="wi-rename-scheme">重命名</button>
                    <button class="tt-btn tt-btn-sm tt-btn-danger" data-act="wi-del-scheme" ${wiState.schemes.length <= 1 ? 'disabled' : ''}>删方案</button>
                    <button class="tt-btn tt-btn-sm tt-btn-primary" data-act="wi-load-books" style="margin-left:auto;">刷新加载世界书</button>
                </div>
                <input id="tt-wi-search" class="tt-input" type="text" placeholder="筛选世界书条目关键词..." value="${esc(wiSearch)}" />
                <div style="display:flex;flex-direction:column;gap:8px;">${wiBooksHtml}</div>
            </div>
        `;
    }

    function renderPromptsTab(settings) {
        const list = settings.promptTemplates || [];
        return `
            <div class="tt-card">
                <div class="tt-card-title">
                    <span>提示词模板编排</span>
                    <div class="tt-row">
                        <button class="tt-btn tt-btn-sm" data-act="tpl-import-preset">导入 ST 预设</button>
                        <button class="tt-btn tt-btn-sm" data-act="tpl-reset">恢复默认</button>
                        <button class="tt-btn tt-btn-sm tt-btn-primary" data-act="tpl-add">+ 新增条目</button>
                        <input id="tt-tpl-preset-file" type="file" accept=".json" style="display:none;" />
                    </div>
                </div>
                <div style="font-size:12px;color:var(--tt-text-muted);line-height:1.6;">
                    可用变量：<code>{{char}}</code> <code>{{user}}</code> <code>{{chat_history}}</code> <code>{{script_name}}</code> <code>{{script_prompt}}</code> <code>{{temp_instruction_block}}</code> <code>{{director_block}}</code> <code>{{style_block}}</code> <code>{{world_info_block}}</code>
                </div>
                <div style="display:flex;flex-direction:column;gap:10px;">
                    ${list.map((tpl, idx) => `
                        <div class="tt-card" style="padding:12px;background:var(--tt-surface-2);" data-tpl-idx="${idx}">
                            <div class="tt-row" style="justify-content:space-between;">
                                <div class="tt-row" style="flex:1;">
                                    <input type="checkbox" class="tt-tpl-enabled" ${tpl.enabled ? 'checked' : ''} />
                                    <input class="tt-input tt-tpl-name" style="max-width:220px;" value="${esc(tpl.name)}" />
                                    <select class="tt-select tt-tpl-role">
                                        <option value="system" ${tpl.role === 'system' ? 'selected' : ''}>system</option>
                                        <option value="user" ${tpl.role === 'user' ? 'selected' : ''}>user</option>
                                        <option value="assistant" ${tpl.role === 'assistant' ? 'selected' : ''}>assistant</option>
                                    </select>
                                </div>
                                <div class="tt-row">
                                    <button class="tt-btn tt-btn-sm" data-tpl-move="-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
                                    <button class="tt-btn tt-btn-sm" data-tpl-move="1" ${idx === list.length - 1 ? 'disabled' : ''}>↓</button>
                                    <button class="tt-btn tt-btn-sm tt-btn-danger" data-tpl-del="${idx}">删</button>
                                </div>
                            </div>
                            <textarea class="tt-textarea tt-tpl-content" rows="3">${esc(tpl.content)}</textarea>
                        </div>
                    `).join('')}
                </div>
                <div class="tt-row" style="justify-content:flex-end;">
                    <button class="tt-btn tt-btn-primary" data-act="tpl-save">保存模板更改</button>
                </div>
            </div>
        `;
    }

    function renderDirectorTab(settings) {
        const d = settings.director || { enabled: false, instruction: '', stylePresets: [], activeStyleId: '' };
        const activeStyle = (d.stylePresets || []).find((s) => s.id === d.activeStyleId) || null;

        return `
            <div class="tt-card">
                <div class="tt-card-title">
                    <span>导演指令与文笔参考</span>
                    <label class="tt-switch">
                        <input id="tt-dir-enabled" type="checkbox" ${d.enabled ? 'checked' : ''} />
                        <span>启用注入</span>
                    </label>
                </div>
                <div class="tt-field">
                    <label>导演指令（固定注入到每次小剧场的全局要求）</label>
                    <textarea id="tt-dir-instr" class="tt-textarea" rows="5" placeholder="例如：注重感官描写与对话潜台词，避免总结性套话...">${esc(d.instruction || '')}</textarea>
                </div>
                <div class="tt-row" style="justify-content:flex-end;">
                    <button class="tt-btn tt-btn-primary tt-btn-sm" data-act="save-director">保存导演设置</button>
                </div>
            </div>

            <div class="tt-card">
                <div class="tt-card-title">
                    <span>文笔参考样本（支持多套切换，不限字数）</span>
                    <button class="tt-btn tt-btn-sm tt-btn-primary" data-act="add-style">+ 新增文笔方案</button>
                </div>
                <div class="tt-row">
                    <button class="tt-btn tt-btn-sm ${!d.activeStyleId ? 'tt-btn-primary' : ''}" data-pick-style="">不使用文笔参考</button>
                    ${(d.stylePresets || []).map((st) => `
                        <button class="tt-btn tt-btn-sm ${st.id === d.activeStyleId ? 'tt-btn-primary' : ''}" data-pick-style="${esc(st.id)}">${esc(st.name)}</button>
                    `).join('')}
                </div>
                ${activeStyle ? `
                    <div class="tt-field">
                        <label>方案名称</label>
                        <input id="tt-st-name" class="tt-input" value="${esc(activeStyle.name)}" />
                    </div>
                    <div class="tt-field">
                        <label>文风样本文本（当前 ${activeStyle.content.length} 字）</label>
                        <textarea id="tt-st-content" class="tt-textarea" rows="8">${esc(activeStyle.content)}</textarea>
                    </div>
                    <div class="tt-row" style="justify-content:flex-end;">
                        <button class="tt-btn tt-btn-sm tt-btn-danger" data-act="del-style">删除此方案</button>
                        <button class="tt-btn tt-btn-sm tt-btn-primary" data-act="save-style">保存文笔方案</button>
                    </div>
                ` : ''}
            </div>
        `;
    }

    function renderAppearanceTab(settings) {
        const ui = settings.ui;
        const r = settings.render;
        return `
            <div class="tt-card">
                <div class="tt-card-title"><span>主题与阅读排版</span></div>
                <div class="tt-grid-2">
                    <div class="tt-field">
                        <label>界面主题</label>
                        <select id="tt-ui-theme" class="tt-select">
                            <option value="dark" ${ui.theme === 'dark' ? 'selected' : ''}>暖炭夜间主题</option>
                            <option value="light" ${ui.theme === 'light' ? 'selected' : ''}>米纸日间主题</option>
                        </select>
                    </div>
                    <div class="tt-field">
                        <label>正文字号 (${ui.fontSize || 15}px)</label>
                        <input id="tt-ui-fontsize" class="tt-input" type="number" min="12" max="24" value="${ui.fontSize || 15}" />
                    </div>
                    <div class="tt-field">
                        <label>默认渲染模式</label>
                        <select id="tt-r-mode" class="tt-select">
                            <option value="auto" ${r.mode === 'auto' ? 'selected' : ''}>自动识别（Markdown / HTML 沙箱）</option>
                            <option value="markdown" ${r.mode === 'markdown' ? 'selected' : ''}>始终 Markdown 排版</option>
                            <option value="html" ${r.mode === 'html' ? 'selected' : ''}>始终 HTML iframe 沙箱</option>
                        </select>
                    </div>
                    <div class="tt-field">
                        <label>输出过滤标签（逗号分隔，自动隐藏）</label>
                        <input id="tt-r-strip" class="tt-input" value="${esc(r.stripTags || '')}" placeholder="think, thought, thinking" />
                    </div>
                    <div class="tt-field">
                        <label>自定义字体名（留空使用系统字体）</label>
                        <input id="tt-ui-font" class="tt-input" value="${esc(ui.fontFamily || '')}" placeholder="例如：LXGW WenKai, Noto Serif SC" />
                    </div>
                    <div class="tt-field" style="justify-content:center;">
                        <label class="tt-switch">
                            <input id="tt-r-mask" type="checkbox" ${r.maskUserOnExport !== false ? 'checked' : ''} />
                            <span>导出长图时自动给 {{user}} 用户名打码</span>
                        </label>
                    </div>
                </div>
                <div class="tt-field">
                    <label>自定义 CSS（作用于 #tt-root 内部）</label>
                    <textarea id="tt-ui-css" class="tt-textarea" rows="4" placeholder="#tt-root .tt-prose { letter-spacing: 0.03em; }">${esc(ui.customCss || '')}</textarea>
                </div>
            </div>

            <div class="tt-card">
                <div class="tt-card-title"><span>悬浮球设置</span></div>
                <div class="tt-grid-2">
                    <label class="tt-switch">
                        <input id="tt-ball-vis" type="checkbox" ${ui.ball.visible !== false ? 'checked' : ''} />
                        <span>显示悬浮球</span>
                    </label>
                    <label class="tt-switch">
                        <input id="tt-ball-tuck" type="checkbox" ${ui.ball.edgeTuck !== false ? 'checked' : ''} />
                        <span>贴近屏幕边缘时半隐藏</span>
                    </label>
                    <div class="tt-field">
                        <label>悬浮球图标（Emoji 或单字）</label>
                        <input id="tt-ball-icon" class="tt-input" value="${esc(ui.ball.icon || '🍅')}" />
                    </div>
                    <div class="tt-field">
                        <label>不透明度 (${Math.round((ui.ball.opacity ?? 0.95) * 100)}%)</label>
                        <input id="tt-ball-opacity" type="range" min="0.2" max="1" step="0.05" value="${ui.ball.opacity ?? 0.95}" />
                    </div>
                </div>
                <div class="tt-row" style="justify-content:space-between;">
                    <button class="tt-btn tt-btn-sm" data-act="reset-ball">重置悬浮球位置</button>
                    <button class="tt-btn tt-btn-primary" data-act="save-appearance">保存外观与渲染设置</button>
                </div>
            </div>
        `;
    }

    function renderBackupTab() {
        const logs = getLogs();
        return `
            <div class="tt-card">
                <div class="tt-card-title"><span>全量数据备份与恢复</span></div>
                <div style="font-size:12.5px;color:var(--tt-text-muted);line-height:1.6;">
                    导出文件包含所有设置、API 方案、剧本库、提示词模板、收藏馆与聊天剧场历史。⚠️ 含 API Key，请妥善保管。
                </div>
                <div class="tt-row">
                    <button class="tt-btn tt-btn-primary tt-btn-sm" data-act="backup-export">💾 导出全量备份 (JSON)</button>
                    <button class="tt-btn tt-btn-sm" data-act="backup-import">📂 导入备份恢复</button>
                    <input id="tt-backup-file" type="file" accept=".json" style="display:none;" />
                </div>
            </div>

            <div class="tt-card">
                <div class="tt-card-title">
                    <span>诊断日志（最近 ${logs.length} 条）</span>
                    <div class="tt-row">
                        <button class="tt-btn tt-btn-sm" data-act="logs-export">导出日志</button>
                        <button class="tt-btn tt-btn-sm tt-btn-danger" data-act="logs-clear">清空</button>
                    </div>
                </div>
                <div style="max-height:360px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;">
                    ${logs.length
                        ? logs.map((l) => `
                            <div style="padding:8px 10px;border-radius:8px;background:var(--tt-surface-2);font-size:12px;">
                                <div class="tt-row" style="justify-content:space-between;">
                                    <strong style="color:${l.level === 'error' ? '#ff7b7f' : l.level === 'warn' ? '#ffb366' : 'var(--tt-text)'};">[${esc(l.level.toUpperCase())}] ${esc(l.title)}</strong>
                                    <span style="color:var(--tt-text-faint);">${esc(l.time)}</span>
                                </div>
                                ${l.detail ? `<pre style="margin:4px 0 0;white-space:pre-wrap;word-break:break-all;color:var(--tt-text-muted);font-family:monospace;font-size:11.5px;">${esc(l.detail)}</pre>` : ''}
                            </div>
                        `).join('')
                        : `<div style="font-size:12.5px;color:var(--tt-text-muted);">暂无日志记录</div>`
                    }
                </div>
            </div>
        `;
    }

    function render() {
        if (!container) return;
        const settings = loadSettings();

        const tabContent = {
            api: () => renderApiTab(settings),
            context: () => renderContextTab(settings),
            prompts: () => renderPromptsTab(settings),
            director: () => renderDirectorTab(settings),
            appearance: () => renderAppearanceTab(settings),
            backup: () => renderBackupTab(),
        }[activeTab]?.() || '';

        container.innerHTML = `
            <div class="tt-split">
                <div class="tt-split-left" style="width:210px;">
                    <div class="tt-list-scroll" style="padding:10px;">
                        ${TABS.map((t) => `
                            <div class="tt-list-item ${t.id === activeTab ? 'is-active' : ''}" data-set-tab="${t.id}">
                                <div class="tt-list-item-title"><span>${t.label}</span></div>
                            </div>
                        `).join('')}
                    </div>
                </div>
                <div class="tt-split-right">${tabContent}</div>
            </div>
        `;

        bindEvents(settings);
    }

    function bindEvents(settings) {
        if (!container) return;

        container.querySelectorAll('[data-set-tab]').forEach((el) => {
            el.addEventListener('click', () => {
                activeTab = el.dataset.setTab;
                render();
            });
        });

        // API tab
        container.querySelectorAll('input[name="tt-api-mode"]').forEach((r) => {
            r.addEventListener('change', () => {
                settings.api.mode = r.value;
                saveSettings();
                toast(r.value === 'st' ? '已切换为跟随酒馆主连接' : '已切换为独立 API 方案');
            });
        });
        container.querySelectorAll('[data-pick-profile]').forEach((btn) => {
            btn.addEventListener('click', () => {
                editingProfileId = btn.dataset.pickProfile;
                render();
            });
        });

        // Context & WorldInfo
        container.querySelector('#tt-wi-enabled')?.addEventListener('change', (e) => {
            settings.worldInfo.enabled = e.target.checked;
            saveSettings();
        });
        container.querySelector('#tt-wi-scheme-select')?.addEventListener('change', (e) => {
            const wiState = getCharWorldInfoState();
            wiState.activeSchemeId = e.target.value;
            saveSettings();
            render();
        });
        container.querySelector('#tt-wi-search')?.addEventListener('input', (e) => {
            wiSearch = e.target.value;
            render();
        });
        container.querySelectorAll('[data-wi-book][data-wi-uid]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const scheme = getActiveWorldInfoScheme();
                const book = cb.dataset.wiBook;
                const entryUid = cb.dataset.wiUid;
                const set = new Set((scheme.selected[book] || []).map(String));
                if (cb.checked) set.add(entryUid);
                else set.delete(entryUid);
                scheme.selected[book] = Array.from(set);
                saveSettings();
            });
        });
        container.querySelectorAll('[data-wi-toggle-book]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const bookName = btn.dataset.wiToggleBook;
                const book = (loadedWorldBooks || []).find((b) => b.name === bookName);
                if (!book) return;
                const scheme = getActiveWorldInfoScheme();
                const current = scheme.selected[bookName] || [];
                scheme.selected[bookName] = current.length === book.entries.length
                    ? []
                    : book.entries.map((en) => String(en.uid));
                saveSettings();
                render();
            });
        });

        // Prompts tab
        container.querySelectorAll('[data-tpl-move]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const idx = Number(btn.closest('[data-tpl-idx]')?.dataset.tplIdx);
                const dir = Number(btn.dataset.tplMove);
                const target = idx + dir;
                if (target < 0 || target >= settings.promptTemplates.length) return;
                const arr = settings.promptTemplates;
                [arr[idx], arr[target]] = [arr[target], arr[idx]];
                saveSettings();
                render();
            });
        });
        container.querySelectorAll('[data-tpl-del]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const idx = Number(btn.dataset.tplDel);
                settings.promptTemplates.splice(idx, 1);
                saveSettings();
                render();
            });
        });
        const presetFile = container.querySelector('#tt-tpl-preset-file');
        presetFile?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                const json = JSON.parse(await file.text());
                settings.promptTemplates = parseSTPresetToTemplates(json);
                saveSettings();
                toast(`已导入 ${settings.promptTemplates.length} 条预设提示词`, 'ok');
                render();
            } catch (err) {
                toast(`预设导入失败：${err.message || err}`, 'error');
            } finally {
                presetFile.value = '';
            }
        });

        // Director styles
        container.querySelectorAll('[data-pick-style]').forEach((btn) => {
            btn.addEventListener('click', () => {
                settings.director.activeStyleId = btn.dataset.pickStyle;
                saveSettings();
                render();
            });
        });

        // Backup import
        const backupFile = container.querySelector('#tt-backup-file');
        backupFile?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                const json = JSON.parse(await file.text());
                importFullBackup(json);
                toast('已恢复全量备份', 'ok');
                onFullReload?.();
                render();
            } catch (err) {
                toast(`恢复失败：${err.message || err}`, 'error');
            } finally {
                backupFile.value = '';
            }
        });

        // General action buttons
        container.querySelectorAll('[data-act]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const act = btn.dataset.act;

                if (act === 'add-profile') {
                    const p = {
                        id: uid('api'),
                        name: `方案 ${(settings.api.profiles?.length || 0) + 1}`,
                        baseUrl: 'https://api.openai.com/v1',
                        apiKey: '',
                        model: '',
                        temperature: 0.85,
                        maxTokens: 2048,
                        topP: '',
                        stream: true,
                        cachedModels: [],
                    };
                    settings.api.profiles.push(p);
                    if (!settings.api.activeProfileId) settings.api.activeProfileId = p.id;
                    editingProfileId = p.id;
                    saveSettings();
                    render();
                } else if (act === 'save-profile') {
                    const p = settings.api.profiles.find((x) => x.id === editingProfileId);
                    if (!p) return;
                    p.name = container.querySelector('#tt-ap-name')?.value.trim() || p.name;
                    p.baseUrl = container.querySelector('#tt-ap-url')?.value.trim() || '';
                    p.apiKey = container.querySelector('#tt-ap-key')?.value.trim() || '';
                    p.model = container.querySelector('#tt-ap-model')?.value.trim() || '';
                    p.temperature = container.querySelector('#tt-ap-temp')?.value;
                    p.maxTokens = container.querySelector('#tt-ap-max')?.value;
                    p.stream = Boolean(container.querySelector('#tt-ap-stream')?.checked);
                    saveSettings();
                    toast('API 方案已保存', 'ok');
                    render();
                } else if (act === 'set-active-profile') {
                    settings.api.mode = 'custom';
                    settings.api.activeProfileId = editingProfileId;
                    saveSettings();
                    toast('已设为当前使用的 API 方案', 'ok');
                    render();
                } else if (act === 'del-profile') {
                    settings.api.profiles = settings.api.profiles.filter((x) => x.id !== editingProfileId);
                    if (settings.api.activeProfileId === editingProfileId) {
                        settings.api.activeProfileId = settings.api.profiles[0]?.id || '';
                    }
                    editingProfileId = settings.api.profiles[0]?.id || null;
                    saveSettings();
                    render();
                } else if (act === 'fetch-models') {
                    const url = container.querySelector('#tt-ap-url')?.value.trim();
                    const key = container.querySelector('#tt-ap-key')?.value.trim();
                    try {
                        btn.disabled = true;
                        btn.textContent = '拉取中...';
                        const models = await fetchCustomModels(url, key);
                        const p = settings.api.profiles.find((x) => x.id === editingProfileId);
                        if (p) {
                            p.cachedModels = models;
                            if (!p.model && models[0]) p.model = models[0];
                            saveSettings();
                        }
                        toast(`已拉取 ${models.length} 个模型`, 'ok');
                        render();
                    } catch (err) {
                        toast(err.message || String(err), 'error');
                        btn.disabled = false;
                        btn.textContent = '拉取';
                    }
                } else if (act === 'save-context') {
                    settings.context.historyCount = Math.max(0, Number(container.querySelector('#tt-ctx-count')?.value || 0));
                    settings.context.onlyCharMessages = Boolean(container.querySelector('#tt-ctx-only-char')?.checked);
                    settings.context.skipHidden = Boolean(container.querySelector('#tt-ctx-skip-hidden')?.checked);
                    settings.context.whitelistTags = container.querySelector('#tt-ctx-wl')?.value.trim() || '';
                    settings.context.blacklistTags = container.querySelector('#tt-ctx-bl')?.value.trim() || '';
                    saveSettings();
                    toast('上下文规则已保存', 'ok');
                } else if (act === 'wi-load-books') {
                    wiLoading = true;
                    render();
                    loadedWorldBooks = await fetchAllWorldBooks();
                    wiLoading = false;
                    render();
                } else if (act === 'wi-new-scheme') {
                    const name = prompt('输入新世界书方案名称：', '新方案');
                    if (!name?.trim()) return;
                    const wiState = getCharWorldInfoState();
                    const sc = { id: uid('scheme'), name: name.trim(), selected: {} };
                    wiState.schemes.push(sc);
                    wiState.activeSchemeId = sc.id;
                    saveSettings();
                    render();
                } else if (act === 'wi-rename-scheme') {
                    const sc = getActiveWorldInfoScheme();
                    const name = prompt('重命名当前方案：', sc.name);
                    if (!name?.trim()) return;
                    sc.name = name.trim();
                    saveSettings();
                    render();
                } else if (act === 'wi-del-scheme') {
                    const wiState = getCharWorldInfoState();
                    if (wiState.schemes.length <= 1) return;
                    wiState.schemes = wiState.schemes.filter((s) => s.id !== wiState.activeSchemeId);
                    wiState.activeSchemeId = wiState.schemes[0].id;
                    saveSettings();
                    render();
                } else if (act === 'tpl-add') {
                    settings.promptTemplates.push({
                        id: uid('tpl'),
                        name: '新提示词条目',
                        role: 'system',
                        enabled: true,
                        content: '',
                    });
                    saveSettings();
                    render();
                } else if (act === 'tpl-reset') {
                    if (!confirm('确定恢复默认提示词模板吗？')) return;
                    settings.promptTemplates = structuredClone(DEFAULT_PROMPT_TEMPLATES);
                    saveSettings();
                    toast('已恢复默认模板', 'ok');
                    render();
                } else if (act === 'tpl-import-preset') {
                    presetFile?.click();
                } else if (act === 'tpl-save') {
                    const cards = container.querySelectorAll('[data-tpl-idx]');
                    cards.forEach((card) => {
                        const idx = Number(card.dataset.tplIdx);
                        const item = settings.promptTemplates[idx];
                        if (!item) return;
                        item.enabled = Boolean(card.querySelector('.tt-tpl-enabled')?.checked);
                        item.name = card.querySelector('.tt-tpl-name')?.value.trim() || item.name;
                        item.role = card.querySelector('.tt-tpl-role')?.value || 'system';
                        item.content = card.querySelector('.tt-tpl-content')?.value || '';
                    });
                    saveSettings();
                    toast('提示词模板已保存', 'ok');
                } else if (act === 'save-director') {
                    settings.director.enabled = Boolean(container.querySelector('#tt-dir-enabled')?.checked);
                    settings.director.instruction = container.querySelector('#tt-dir-instr')?.value || '';
                    saveSettings();
                    toast('导演设置已保存', 'ok');
                } else if (act === 'add-style') {
                    const st = { id: uid('style'), name: `文笔方案 ${(settings.director.stylePresets?.length || 0) + 1}`, content: '' };
                    settings.director.stylePresets.push(st);
                    settings.director.activeStyleId = st.id;
                    saveSettings();
                    render();
                } else if (act === 'save-style') {
                    const st = (settings.director.stylePresets || []).find((s) => s.id === settings.director.activeStyleId);
                    if (!st) return;
                    st.name = container.querySelector('#tt-st-name')?.value.trim() || st.name;
                    st.content = container.querySelector('#tt-st-content')?.value || '';
                    saveSettings();
                    toast('文笔方案已保存', 'ok');
                    render();
                } else if (act === 'del-style') {
                    settings.director.stylePresets = (settings.director.stylePresets || []).filter((s) => s.id !== settings.director.activeStyleId);
                    settings.director.activeStyleId = '';
                    saveSettings();
                    render();
                } else if (act === 'reset-ball') {
                    resetFloatingBallPosition();
                    toast('已重置悬浮球位置', 'ok');
                } else if (act === 'save-appearance') {
                    settings.ui.theme = container.querySelector('#tt-ui-theme')?.value || 'dark';
                    settings.ui.fontSize = Math.max(12, Math.min(24, Number(container.querySelector('#tt-ui-fontsize')?.value || 15)));
                    settings.ui.fontFamily = container.querySelector('#tt-ui-font')?.value.trim() || '';
                    settings.ui.customCss = container.querySelector('#tt-ui-css')?.value || '';
                    settings.ui.ball.visible = Boolean(container.querySelector('#tt-ball-vis')?.checked);
                    settings.ui.ball.edgeTuck = Boolean(container.querySelector('#tt-ball-tuck')?.checked);
                    settings.ui.ball.icon = container.querySelector('#tt-ball-icon')?.value.trim() || '🍅';
                    settings.ui.ball.opacity = Number(container.querySelector('#tt-ball-opacity')?.value || 0.95);
                    settings.render.mode = container.querySelector('#tt-r-mode')?.value || 'auto';
                    settings.render.stripTags = container.querySelector('#tt-r-strip')?.value.trim() || '';
                    settings.render.maskUserOnExport = Boolean(container.querySelector('#tt-r-mask')?.checked);
                    saveSettings();
                    refreshFloatingBall();
                    onAppearanceChange?.();
                    toast('外观与渲染设置已保存', 'ok');
                    render();
                } else if (act === 'backup-export') {
                    const data = exportFullBackup();
                    downloadBlob(
                        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' }),
                        `tomato-theater-backup-${new Date().toISOString().slice(0, 10)}.json`,
                    );
                    toast('全量备份已导出', 'ok');
                } else if (act === 'backup-import') {
                    backupFile?.click();
                } else if (act === 'logs-export') {
                    downloadBlob(
                        new Blob([JSON.stringify(getLogs(), null, 2)], { type: 'application/json;charset=utf-8' }),
                        'tomato-theater-logs.json',
                    );
                } else if (act === 'logs-clear') {
                    clearLogs();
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
    };
}
