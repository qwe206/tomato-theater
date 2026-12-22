// 🍅小剧场 — 数据持久化、默认配置、备份恢复与诊断日志

export const EXTENSION_KEY = 'tomato_theater';
export const STORAGE_VERSION = 1;

const LOCAL_STORE_PREFIX = 'tomato_theater_v1_';

export const DEFAULT_SCRIPTS = [
    {
        id: 'default-inner-monologue',
        name: '内心独白',
        category: '默认',
        content: '请结合最近的对话情境，写一段 {{char}} 此时此刻未曾说出口的内心独白。细腻呈现情绪起伏与潜台词，字数 300~500 字，不要推进新的外部剧情。',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        usageCount: 0,
        lastUsedAt: 0,
    },
    {
        id: 'default-parallel-if',
        name: '平行世界 IF',
        category: '默认',
        content: '以当前人物关系为起点，展开一段温暖日常向的平行世界小剧场：假如 {{char}} 与 {{user}} 在雨夜偶然躲进同一家深夜食堂，会发生什么？',
        createdAt: 1700000000001,
        updatedAt: 1700000000001,
        usageCount: 0,
        lastUsedAt: 0,
    },
    {
        id: 'default-sns-card',
        name: '朋友圈 / 动态卡片（HTML）',
        category: 'HTML 卡片',
        content: '请以 {{char}} 的口吻生成一条刚刚发出的社交动态及 3 条相关角色的评论。请直接输出一段美观、自包含的 HTML+CSS 卡片代码（不要包含外部资源链接，适配暗色与亮色阅读）。',
        createdAt: 1700000000002,
        updatedAt: 1700000000002,
        usageCount: 0,
        lastUsedAt: 0,
    },
];

export const DEFAULT_PROMPT_TEMPLATES = [
    {
        id: 'tpl-sys-core',
        name: '小剧场核心规则',
        role: 'system',
        enabled: true,
        content: '你正在为互动故事创作独立的小剧场番外/衍生片段。请严格贴合角色性格、关系状态与当前语境，避免 OOC，不要输出无关的寒暄或元解释。',
    },
    {
        id: 'tpl-sys-director',
        name: '导演与文笔要求',
        role: 'system',
        enabled: true,
        content: '{{director_block}}\n{{style_block}}',
    },
    {
        id: 'tpl-sys-wi',
        name: '世界书设定注入',
        role: 'system',
        enabled: true,
        content: '{{world_info_block}}',
    },
    {
        id: 'tpl-user-context',
        name: '最近剧情上下文',
        role: 'user',
        enabled: true,
        content: '【当前角色】{{char}}\n【用户】{{user}}\n\n【最近对话记录】\n{{chat_history}}',
    },
    {
        id: 'tpl-user-script',
        name: '本次小剧场剧本指令',
        role: 'user',
        enabled: true,
        content: '【小剧场剧本：{{script_name}}】\n{{script_prompt}}\n{{temp_instruction_block}}',
    },
];

export function createDefaultSettings() {
    return {
        version: STORAGE_VERSION,
        ui: {
            theme: 'dark', // 'dark' | 'light'
            fontSize: 15,
            uiScale: 100,
            fontFamily: '',
            customCss: '',
            zenMode: false,
            favoritesView: 'poster', // 'poster' | 'compact'
            ball: {
                visible: true,
                edgeTuck: true,
                icon: '🍅',
                opacity: 0.95,
                x: null,
                y: null,
            },
        },
        api: {
            mode: 'st', // 'st' | 'custom'
            activeProfileId: '',
            profiles: [],
        },
        context: {
            historyCount: 12,
            onlyCharMessages: false,
            skipHidden: true,
            whitelistTags: '',
            blacklistTags: 'think,thought,thinking,details,summary',
        },
        render: {
            mode: 'auto', // 'auto' | 'markdown' | 'html'
            stripTags: 'think,thought,thinking',
            maskUserOnExport: true,
        },
        director: {
            enabled: false,
            instruction: '',
            stylePresets: [],
            activeStyleId: '',
        },
        worldInfo: {
            enabled: true,
            schemesByChar: {}, // { [charKey]: { activeSchemeId, schemes: [{ id, name, selected: { [book]: [uid,...] } }] } }
        },
        promptTemplates: structuredClone(DEFAULT_PROMPT_TEMPLATES),
        scripts: structuredClone(DEFAULT_SCRIPTS),
        activeScriptId: DEFAULT_SCRIPTS[0].id,
        scriptSort: 'recent', // 'recent' | 'frequent' | 'newest' | 'name'
    };
}

let cachedSettings = null;
let diagLogs = [];
const MAX_LOGS = 200;
const logListeners = new Set();

export function uid(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getSTContext() {
    if (typeof window !== 'undefined' && window.SillyTavern?.getContext) {
        return window.SillyTavern.getContext();
    }
    return null;
}

export function addLog(level, title, detail = '') {
    const entry = {
        id: uid('log'),
        time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        level, // 'info' | 'warn' | 'error'
        title,
        detail: typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2),
    };
    diagLogs.unshift(entry);
    if (diagLogs.length > MAX_LOGS) diagLogs.length = MAX_LOGS;
    for (const fn of logListeners) {
        try { fn(entry); } catch { /* ignore */ }
    }
    return entry;
}

export function getLogs() {
    return diagLogs;
}

export function clearLogs() {
    diagLogs = [];
    for (const fn of logListeners) {
        try { fn(null); } catch { /* ignore */ }
    }
}

export function onLogChange(fn) {
    logListeners.add(fn);
    return () => logListeners.delete(fn);
}

function deepMerge(target, source) {
    if (!source || typeof source !== 'object') return target;
    for (const key of Object.keys(source)) {
        const srcVal = source[key];
        const tgtVal = target[key];
        if (Array.isArray(srcVal)) {
            target[key] = structuredClone(srcVal);
        } else if (srcVal && typeof srcVal === 'object' && tgtVal && typeof tgtVal === 'object' && !Array.isArray(tgtVal)) {
            deepMerge(tgtVal, srcVal);
        } else if (srcVal !== undefined) {
            target[key] = srcVal;
        }
    }
    return target;
}

export function loadSettings() {
    if (cachedSettings) return cachedSettings;
    const defaults = createDefaultSettings();
    const ctx = getSTContext();
    let stored = null;

    if (ctx?.extensionSettings?.[EXTENSION_KEY]) {
        stored = ctx.extensionSettings[EXTENSION_KEY];
    } else {
        try {
            const raw = localStorage.getItem(`${LOCAL_STORE_PREFIX}settings`);
            if (raw) stored = JSON.parse(raw);
        } catch (err) {
            addLog('warn', '读取本地设置失败', String(err));
        }
    }

    cachedSettings = deepMerge(defaults, stored || {});
    if (!Array.isArray(cachedSettings.scripts) || cachedSettings.scripts.length === 0) {
        cachedSettings.scripts = structuredClone(DEFAULT_SCRIPTS);
    }
    if (!Array.isArray(cachedSettings.promptTemplates) || cachedSettings.promptTemplates.length === 0) {
        cachedSettings.promptTemplates = structuredClone(DEFAULT_PROMPT_TEMPLATES);
    }

    if (ctx?.extensionSettings) {
        ctx.extensionSettings[EXTENSION_KEY] = cachedSettings;
    }
    return cachedSettings;
}

export function saveSettings() {
    const settings = loadSettings();
    const ctx = getSTContext();
    if (ctx?.extensionSettings) {
        ctx.extensionSettings[EXTENSION_KEY] = settings;
        try {
            ctx.saveSettingsDebounced?.();
        } catch (err) {
            addLog('warn', 'ST saveSettingsDebounced 失败', String(err));
        }
    }
    try {
        localStorage.setItem(`${LOCAL_STORE_PREFIX}settings`, JSON.stringify(settings));
    } catch (err) {
        addLog('warn', '写入 localStorage 设置失败', String(err));
    }
}

// ---------- 历史记录（按聊天独立保存） ----------

function getHistoryStorageKey(chatKey) {
    return `${LOCAL_STORE_PREFIX}history_${chatKey || 'global'}`;
}

export function getCurrentChatKey() {
    const ctx = getSTContext();
    if (!ctx) return 'global';
    const chatId = ctx.getCurrentChatId?.() || ctx.chatId || '';
    const charName = ctx.name2 || 'unknown';
    return encodeURIComponent(`${charName}__${chatId || 'default'}`).slice(0, 140);
}

export function getCurrentCharKey() {
    const ctx = getSTContext();
    if (!ctx) return 'default';
    return ctx.name2 || String(ctx.characterId ?? 'default');
}

export function loadHistory(chatKey = getCurrentChatKey()) {
    try {
        const raw = localStorage.getItem(getHistoryStorageKey(chatKey));
        if (!raw) return [];
        const list = JSON.parse(raw);
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

export function saveHistory(items, chatKey = getCurrentChatKey()) {
    try {
        // 最多保留 120 条防止撑爆 localStorage
        const trimmed = items.slice(-120);
        localStorage.setItem(getHistoryStorageKey(chatKey), JSON.stringify(trimmed));
    } catch (err) {
        addLog('error', '保存剧场历史失败（可能超出浏览器存储上限）', String(err));
    }
}

// ---------- 收藏馆（全局独立存储） ----------

const FAV_KEY = `${LOCAL_STORE_PREFIX}favorites`;

export function loadFavorites() {
    try {
        const raw = localStorage.getItem(FAV_KEY);
        if (!raw) return [];
        const list = JSON.parse(raw);
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

export function saveFavorites(favorites) {
    try {
        localStorage.setItem(FAV_KEY, JSON.stringify(favorites));
    } catch (err) {
        addLog('error', '保存收藏失败', String(err));
    }
}

export function upsertFavoriteFromRecord(record, charName = '') {
    const favs = loadFavorites();
    const chainKey = record.chainId || record.id;
    const existingIdx = favs.findIndex((f) => f.chainId === chainKey);

    const segment = {
        id: record.id,
        content: record.content,
        instruction: record.continueInstruction || '',
        createdAt: record.createdAt || Date.now(),
        model: record.model || '',
    };

    if (existingIdx >= 0) {
        const fav = favs[existingIdx];
        const segIdx = fav.segments.findIndex((s) => s.id === segment.id);
        if (segIdx >= 0) {
            fav.segments[segIdx] = segment;
        } else {
            fav.segments.push(segment);
        }
        fav.updatedAt = Date.now();
        saveFavorites(favs);
        return { action: 'updated', favorite: fav };
    }

    const newFav = {
        id: uid('fav'),
        chainId: chainKey,
        title: record.scriptName || '未命名小剧场',
        scriptId: record.scriptId || '',
        charName: charName || record.charName || '未知角色',
        renderMode: record.renderMode || 'auto',
        createdAt: record.createdAt || Date.now(),
        updatedAt: Date.now(),
        segments: [segment],
    };
    favs.unshift(newFav);
    saveFavorites(favs);
    return { action: 'created', favorite: newFav };
}

// ---------- 全量备份与恢复 ----------

export function exportFullBackup() {
    const histories = {};
    const histPrefix = `${LOCAL_STORE_PREFIX}history_`;
    for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(histPrefix)) {
            try {
                histories[k.slice(histPrefix.length)] = JSON.parse(localStorage.getItem(k) || '[]');
            } catch { /* ignore */ }
        }
    }
    return {
        app: 'tomato-theater',
        version: STORAGE_VERSION,
        exportedAt: new Date().toISOString(),
        settings: loadSettings(),
        favorites: loadFavorites(),
        histories,
    };
}

export function importFullBackup(data) {
    if (!data || typeof data !== 'object' || !data.settings) {
        throw new Error('无效的备份文件格式');
    }
    const defaults = createDefaultSettings();
    cachedSettings = deepMerge(defaults, data.settings);
    saveSettings();

    if (Array.isArray(data.favorites)) {
        saveFavorites(data.favorites);
    }
    if (data.histories && typeof data.histories === 'object') {
        for (const [chatKey, items] of Object.entries(data.histories)) {
            if (Array.isArray(items)) {
                saveHistory(items, chatKey);
            }
        }
    }
    addLog('info', '已成功恢复全量备份');
}
