// 🍅小剧场 — 聊天上下文读取、标签清洗、ST 宏展开与世界书读取

import { addLog, getCurrentCharKey, getSTContext, loadSettings, saveSettings, uid } from './storage.js';

export function getParticipantNames() {
    const ctx = getSTContext();
    return {
        user: ctx?.name1 || 'User',
        char: ctx?.name2 || 'Character',
    };
}

function parseTagList(raw) {
    if (!raw || typeof raw !== 'string') return [];
    return raw
        .split(/[,，\n\s]+/)
        .map((t) => t.trim().replace(/^<\/?/, '').replace(/>$/, ''))
        .filter(Boolean);
}

export function stripTagsFromText(text, tagListRaw) {
    if (!text) return '';
    const tags = parseTagList(tagListRaw);
    let result = String(text);
    for (const tag of tags) {
        const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // 移除成对标签及内部内容
        const pairRe = new RegExp(`<${escaped}\\b[^>]*>[\\s\\S]*?<\\/${escaped}>`, 'gi');
        result = result.replace(pairRe, '');
        // 移除未闭合的尾部思考标签（常见于流式中断）
        const openRe = new RegExp(`<${escaped}\\b[^>]*>[\\s\\S]*$`, 'gi');
        result = result.replace(openRe, '');
    }
    return result.trim();
}

export function extractWhitelistTags(text, tagListRaw) {
    const tags = parseTagList(tagListRaw);
    if (!tags.length) return text;
    const chunks = [];
    for (const tag of tags) {
        const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, 'gi');
        let match;
        while ((match = re.exec(text)) !== null) {
            const inner = (match[1] || '').trim();
            if (inner) chunks.push(inner);
        }
    }
    return chunks.length ? chunks.join('\n\n') : text;
}

export function cleanMessageText(rawText, contextCfg) {
    let text = String(rawText || '');
    if (contextCfg?.whitelistTags) {
        text = extractWhitelistTags(text, contextCfg.whitelistTags);
    }
    if (contextCfg?.blacklistTags) {
        text = stripTagsFromText(text, contextCfg.blacklistTags);
    }
    return text.replace(/\n{3,}/g, '\n\n').trim();
}

export function expandMacros(text) {
    if (!text) return '';
    let result = String(text);
    const { user, char } = getParticipantNames();
    const ctx = getSTContext();

    // 先处理 {{random::A::B::C}} 与 {{pick::A::B::C}}
    result = result.replace(/\{\{(?:random|pick)::([^}]+)\}\}/gi, (_, listStr) => {
        const options = listStr.split('::').map((s) => s.trim()).filter(Boolean);
        if (!options.length) return '';
        return options[Math.floor(Math.random() * options.length)];
    });

    // 优先使用酒馆自带 substituteParams
    if (typeof ctx?.substituteParams === 'function') {
        try {
            result = ctx.substituteParams(result);
        } catch {
            // 回退到基础替换
        }
    }

    result = result
        .replace(/\{\{user\}\}/gi, user)
        .replace(/\{\{char\}\}/gi, char);

    return result;
}

export function collectChatHistory(contextCfg = loadSettings().context) {
    const ctx = getSTContext();
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const { user, char } = getParticipantNames();
    const maxCount = Math.max(0, Number(contextCfg?.historyCount ?? 12));

    if (!chat.length || maxCount === 0) {
        return { text: '（当前暂无聊天记录）', count: 0 };
    }

    const filtered = [];
    for (let i = chat.length - 1; i >= 0 && filtered.length < maxCount; i--) {
        const msg = chat[i];
        if (!msg) continue;
        if (contextCfg?.skipHidden && msg.is_system) continue;
        if (contextCfg?.onlyCharMessages && msg.is_user) continue;

        const cleaned = cleanMessageText(msg.mes || '', contextCfg);
        if (!cleaned) continue;

        const speaker = msg.name || (msg.is_user ? user : char);
        filtered.push(`${speaker}：${cleaned}`);
    }

    filtered.reverse();
    return {
        text: filtered.length ? filtered.join('\n\n') : '（当前无符合条件的聊天记录）',
        count: filtered.length,
    };
}

// ---------- 世界书读取与按角色方案管理 ----------

let cachedWorldInfoMod = null;

async function getWorldInfoHelpers() {
    const ctx = getSTContext();
    if (ctx?.loadWorldInfo && Array.isArray(ctx?.world_names)) {
        return {
            worldNames: ctx.world_names,
            loadWorldInfo: ctx.loadWorldInfo,
        };
    }
    if (!cachedWorldInfoMod) {
        try {
            // 在 SillyTavern third-party 目录下的相对路径
            cachedWorldInfoMod = await import('../../../world-info.js');
        } catch {
            cachedWorldInfoMod = null;
        }
    }
    if (cachedWorldInfoMod) {
        return {
            worldNames: cachedWorldInfoMod.world_names || [],
            loadWorldInfo: cachedWorldInfoMod.loadWorldInfo,
        };
    }
    return { worldNames: [], loadWorldInfo: null };
}

export async function fetchAllWorldBooks() {
    const { worldNames, loadWorldInfo } = await getWorldInfoHelpers();
    const books = [];

    if (Array.isArray(worldNames) && worldNames.length && typeof loadWorldInfo === 'function') {
        for (const name of worldNames) {
            try {
                const data = await loadWorldInfo(name);
                const entriesObj = data?.entries || {};
                const entries = Object.values(entriesObj).map((e) => ({
                    uid: String(e.uid ?? e.id ?? uid('wi')),
                    comment: e.comment || (Array.isArray(e.key) ? e.key.join(', ') : '') || '未命名条目',
                    keys: Array.isArray(e.key) ? e.key : [],
                    content: e.content || '',
                    disabled: Boolean(e.disable),
                }));
                books.push({ name, entries });
            } catch (err) {
                addLog('warn', `加载世界书失败: ${name}`, String(err));
            }
        }
        return books;
    }

    // 兜底：通过 ST 后端 API 获取
    const ctx = getSTContext();
    if (ctx?.getRequestHeaders && Array.isArray(worldNames)) {
        for (const name of worldNames) {
            try {
                const resp = await fetch('/api/worldinfo/get', {
                    method: 'POST',
                    headers: ctx.getRequestHeaders(),
                    body: JSON.stringify({ name }),
                });
                if (!resp.ok) continue;
                const data = await resp.json();
                const entries = Object.values(data?.entries || {}).map((e) => ({
                    uid: String(e.uid ?? e.id ?? uid('wi')),
                    comment: e.comment || (Array.isArray(e.key) ? e.key.join(', ') : '') || '未命名条目',
                    keys: Array.isArray(e.key) ? e.key : [],
                    content: e.content || '',
                    disabled: Boolean(e.disable),
                }));
                books.push({ name, entries });
            } catch { /* ignore */ }
        }
    }

    return books;
}

export function getCharWorldInfoState(charKey = getCurrentCharKey()) {
    const settings = loadSettings();
    if (!settings.worldInfo.schemesByChar) {
        settings.worldInfo.schemesByChar = {};
    }
    let state = settings.worldInfo.schemesByChar[charKey];
    if (!state) {
        const defaultSchemeId = uid('scheme');
        state = {
            activeSchemeId: defaultSchemeId,
            schemes: [{ id: defaultSchemeId, name: '默认方案', selected: {} }],
        };
        settings.worldInfo.schemesByChar[charKey] = state;
        saveSettings();
    }
    return state;
}

export function getActiveWorldInfoScheme(charKey = getCurrentCharKey()) {
    const state = getCharWorldInfoState(charKey);
    return state.schemes.find((s) => s.id === state.activeSchemeId) || state.schemes[0];
}

export async function collectSelectedWorldInfoText() {
    const settings = loadSettings();
    if (!settings.worldInfo?.enabled) return '';

    const scheme = getActiveWorldInfoScheme();
    const selectedMap = scheme?.selected || {};
    const bookNames = Object.keys(selectedMap).filter((k) => Array.isArray(selectedMap[k]) && selectedMap[k].length > 0);
    if (!bookNames.length) return '';

    const allBooks = await fetchAllWorldBooks();
    const bookByName = new Map(allBooks.map((b) => [b.name, b]));
    const blocks = [];

    for (const bookName of bookNames) {
        const book = bookByName.get(bookName);
        if (!book) continue;
        const wanted = new Set(selectedMap[bookName].map(String));
        for (const entry of book.entries) {
            if (wanted.has(String(entry.uid)) && entry.content.trim()) {
                blocks.push(`【${bookName} · ${entry.comment}】\n${entry.content.trim()}`);
            }
        }
    }
    return blocks.join('\n\n');
}
