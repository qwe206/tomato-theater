// 🍅小剧场 — 提示词模板引擎、Token 估算、预设/世界书剧本提取

import { collectChatHistory, collectSelectedWorldInfoText, expandMacros, getParticipantNames } from './context.js';
import { loadSettings, uid } from './storage.js';

export function estimateTokens(text) {
    if (!text) return 0;
    const str = String(text);
    let cjk = 0;
    let other = 0;
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
            cjk++;
        } else {
            other++;
        }
    }
    return Math.ceil(cjk * 1.45 + other / 4);
}

function getDirectorBlocks(settings) {
    const director = settings.director || {};
    let directorBlock = '';
    let styleBlock = '';

    if (director.enabled && director.instruction?.trim()) {
        directorBlock = `【导演指令】\n${director.instruction.trim()}`;
    }

    const activeStyle = (director.stylePresets || []).find((s) => s.id === director.activeStyleId);
    if (director.enabled && activeStyle?.content?.trim()) {
        styleBlock = `【文笔参考：${activeStyle.name}】\n${activeStyle.content.trim()}`;
    }

    return { directorBlock, styleBlock };
}

export async function buildTheaterMessages({
    script,
    tempInstruction = '',
    chainRecords = [],
    continueInstruction = '',
    isContinue = false,
}) {
    const settings = loadSettings();
    const { user, char } = getParticipantNames();
    const history = collectChatHistory(settings.context);
    const wiText = await collectSelectedWorldInfoText();
    const { directorBlock, styleBlock } = getDirectorBlocks(settings);

    const expandedScript = expandMacros(script?.content || '');
    const expandedTemp = tempInstruction?.trim()
        ? `\n【本次临时补充要求】\n${expandMacros(tempInstruction.trim())}`
        : '';

    const vars = {
        user,
        char,
        chat_history: history.text,
        script_name: script?.name || '自由演绎',
        script_prompt: expandedScript,
        temp_instruction_block: expandedTemp,
        director_block: directorBlock,
        style_block: styleBlock,
        world_info_block: wiText ? `【世界书补充设定】\n${wiText}` : '',
    };

    const messages = [];
    for (const tpl of settings.promptTemplates || []) {
        if (!tpl.enabled) continue;
        let content = String(tpl.content || '');
        for (const [key, val] of Object.entries(vars)) {
            content = content.replaceAll(`{{${key}}}`, val);
        }
        content = expandMacros(content).replace(/\n{3,}/g, '\n\n').trim();
        if (!content) continue;
        messages.push({
            id: tpl.id,
            name: tpl.name,
            role: ['system', 'user', 'assistant'].includes(tpl.role) ? tpl.role : 'user',
            content,
        });
    }

    // 如果是主动续写，把同链条的历史轮次拼到消息末尾
    if (isContinue && Array.isArray(chainRecords) && chainRecords.length > 0) {
        const recentChain = chainRecords.slice(-12);
        for (const rec of recentChain) {
            if (rec.continueInstruction?.trim()) {
                messages.push({
                    id: `chain_u_${rec.id}`,
                    name: '续写指令记录',
                    role: 'user',
                    content: rec.continueInstruction.trim(),
                });
            }
            if (rec.content?.trim()) {
                messages.push({
                    id: `chain_a_${rec.id}`,
                    name: '已生成小剧场',
                    role: 'assistant',
                    content: rec.content.trim(),
                });
            }
        }
        const nextPrompt = continueInstruction?.trim()
            ? `请紧接上文继续创作下一段小剧场，并满足以下要求：\n${expandMacros(continueInstruction.trim())}`
            : '请自然承接上文的情节、情绪与文风，继续往下续写下一段小剧场，不要重复已写过的段落。';
        messages.push({
            id: 'continue_trigger',
            name: '本次续写指令',
            role: 'user',
            content: nextPrompt,
        });
    }

    const totalTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);

    return {
        messages,
        stats: {
            historyCount: history.count,
            totalTokens,
            hasWorldInfo: Boolean(wiText),
            messageCount: messages.length,
        },
    };
}

// ---------- 从 ST 预设导入提示词模板 ----------

export function parseSTPresetToTemplates(jsonData) {
    if (!jsonData || typeof jsonData !== 'object') {
        throw new Error('无效的预设 JSON');
    }
    const prompts = Array.isArray(jsonData.prompts) ? jsonData.prompts : [];
    if (!prompts.length) {
        throw new Error('预设中未找到 prompts 数组');
    }

    const orderList = Array.isArray(jsonData.prompt_order)
        ? (jsonData.prompt_order.find((o) => Array.isArray(o.order))?.order || [])
        : [];
    const orderMap = new Map(orderList.map((item, idx) => [item.identifier, { idx, enabled: item.enabled }]));

    const mapped = prompts
        .filter((p) => p && typeof p.content === 'string' && p.content.trim())
        .map((p) => {
            const ord = orderMap.get(p.identifier);
            return {
                id: uid('tpl'),
                name: p.name || p.identifier || '未命名条目',
                role: ['system', 'user', 'assistant'].includes(p.role) ? p.role : 'system',
                enabled: ord ? Boolean(ord.enabled) : p.enabled !== false,
                content: p.content,
                _sort: ord ? ord.idx : 9999,
            };
        })
        .sort((a, b) => a._sort - b._sort)
        .map(({ _sort, ...rest }) => rest);

    if (!mapped.length) {
        throw new Error('预设中没有包含正文内容的提示词条目');
    }
    return mapped;
}

// ---------- 从世界书 JSON 或 ST 预设 JSON 提取剧本 ----------

export function extractScriptsFromWorldInfoJson(jsonData, category = '世界书导入', includeDisabled = false) {
    const entriesObj = jsonData?.entries;
    if (!entriesObj || typeof entriesObj !== 'object') {
        throw new Error('未在 JSON 中找到世界书 entries 字段');
    }
    const now = Date.now();
    const list = Object.values(entriesObj)
        .filter((e) => e && typeof e.content === 'string' && e.content.trim())
        .filter((e) => includeDisabled || !e.disable)
        .map((e, i) => ({
            id: uid('script'),
            name: (e.comment || (Array.isArray(e.key) ? e.key.join(' / ') : '') || `世界书条目 ${i + 1}`).slice(0, 60),
            category: category || '世界书导入',
            content: e.content.trim(),
            createdAt: now + i,
            updatedAt: now + i,
            usageCount: 0,
            lastUsedAt: 0,
        }));
    return list;
}

export function extractScriptsFromPresetJson(jsonData, category = '预设提取') {
    const prompts = Array.isArray(jsonData?.prompts) ? jsonData.prompts : [];
    if (!prompts.length) {
        throw new Error('未在 JSON 中找到预设 prompts 字段');
    }
    const now = Date.now();
    return prompts
        .filter((p) => p && typeof p.content === 'string' && p.content.trim())
        .map((p, i) => ({
            id: uid('script'),
            name: (p.name || p.identifier || `预设条目 ${i + 1}`).slice(0, 60),
            category: category || '预设提取',
            content: p.content.trim(),
            createdAt: now + i,
            updatedAt: now + i,
            usageCount: 0,
            lastUsedAt: 0,
        }));
}
