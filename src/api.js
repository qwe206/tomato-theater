// 🍅小剧场 — API 客户端（跟随 ST 主连接 + 独立 OpenAI 兼容流式接口）

import { addLog, getSTContext, loadSettings } from './storage.js';

function normalizeBaseUrl(url) {
    let clean = String(url || '').trim().replace(/\/+$/, '');
    if (!clean) return '';
    if (!/\/v\d+$/i.test(clean) && !clean.endsWith('/chat/completions')) {
        clean += '/v1';
    }
    return clean;
}

export function getActiveApiInfo(settings = loadSettings()) {
    const apiCfg = settings.api || { mode: 'st', profiles: [], activeProfileId: '' };
    if (apiCfg.mode === 'custom') {
        const profile = (apiCfg.profiles || []).find((p) => p.id === apiCfg.activeProfileId) || apiCfg.profiles?.[0];
        if (profile) {
            return {
                mode: 'custom',
                label: `${profile.name} (${profile.model || '未选模型'})`,
                modelName: profile.model || profile.name,
                profile,
            };
        }
    }
    return {
        mode: 'st',
        label: '跟随酒馆主连接',
        modelName: 'ST 主连接',
        profile: null,
    };
}

export async function fetchCustomModels(baseUrl, apiKey) {
    const base = normalizeBaseUrl(baseUrl).replace(/\/chat\/completions$/i, '');
    if (!base) throw new Error('请先填写 API Base URL');
    const url = `${base}/models`;
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey?.trim()) {
        headers.Authorization = `Bearer ${apiKey.trim()}`;
    }

    const resp = await fetch(url, { method: 'GET', headers });
    if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(`拉取模型列表失败 (${resp.status}): ${errText.slice(0, 200)}`);
    }
    const json = await resp.json();
    const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
    const names = list.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean);
    names.sort((a, b) => a.localeCompare(b));
    return names;
}

async function callSTMainConnection(messages, { onChunk, signal }) {
    const ctx = getSTContext();
    if (!ctx) {
        throw new Error('未检测到 SillyTavern 运行环境，请切换到「独立 API 方案」或在酒馆中使用。');
    }

    const systemParts = messages.filter((m) => m.role === 'system').map((m) => m.content);
    const nonSystem = messages.filter((m) => m.role !== 'system');
    const systemPrompt = systemParts.join('\n\n');
    const mergedPrompt = nonSystem
        .map((m) => (m.role === 'assistant' ? `[已生成内容]\n${m.content}` : m.content))
        .join('\n\n');

    addLog('info', '通过 ST 主连接发起请求', {
        systemChars: systemPrompt.length,
        promptChars: mergedPrompt.length,
    });

    if (signal?.aborted) throw new DOMException('已取消生成', 'AbortError');

    let text = '';
    if (typeof ctx.generateRaw === 'function') {
        text = await ctx.generateRaw({
            prompt: mergedPrompt,
            systemPrompt,
            quietToLoud: false,
            skipWIAN: true,
        });
    } else if (typeof ctx.generateQuietPrompt === 'function') {
        const combined = systemPrompt ? `${systemPrompt}\n\n${mergedPrompt}` : mergedPrompt;
        text = await ctx.generateQuietPrompt({
            quietPrompt: combined,
            skipWIAN: true,
        });
    } else {
        throw new Error('当前 SillyTavern 版本未暴露 generateRaw / generateQuietPrompt，请改用独立 API 方案。');
    }

    if (signal?.aborted) throw new DOMException('已取消生成', 'AbortError');

    const finalStr = String(text || '');
    onChunk?.(finalStr, finalStr);
    return { text: finalStr, model: 'ST 主连接' };
}

async function callCustomOpenAI(profile, messages, { onChunk, signal }) {
    const base = normalizeBaseUrl(profile.baseUrl);
    if (!base) throw new Error('独立 API 方案缺少 Base URL');
    if (!profile.model?.trim()) throw new Error('独立 API 方案缺少模型名称');

    const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const useStream = profile.stream !== false;

    const payload = {
        model: profile.model.trim(),
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        stream: useStream,
    };
    if (profile.temperature !== '' && profile.temperature !== undefined && !Number.isNaN(Number(profile.temperature))) {
        payload.temperature = Number(profile.temperature);
    }
    if (profile.maxTokens !== '' && profile.maxTokens !== undefined && Number(profile.maxTokens) > 0) {
        payload.max_tokens = Number(profile.maxTokens);
    }
    if (profile.topP !== '' && profile.topP !== undefined && !Number.isNaN(Number(profile.topP))) {
        payload.top_p = Number(profile.topP);
    }

    const headers = { 'Content-Type': 'application/json' };
    if (profile.apiKey?.trim()) {
        headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
    }

    addLog('info', `发起独立 API 请求: ${profile.name}`, {
        endpoint,
        model: payload.model,
        stream: useStream,
        messages: payload.messages.length,
    });

    const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal,
    });

    if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        addLog('error', `API 返回错误 (${resp.status})`, errBody.slice(0, 800));
        throw new Error(`API 请求失败 (${resp.status}): ${errBody.slice(0, 240)}`);
    }

    if (!useStream || !resp.body) {
        const json = await resp.json();
        const content = json?.choices?.[0]?.message?.content ?? json?.choices?.[0]?.text ?? '';
        const text = String(content || '');
        onChunk?.(text, text);
        return { text, model: payload.model };
    }

    // SSE 流式解码
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let fullText = '';

    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';

            for (const rawLine of lines) {
                const line = rawLine.trim();
                if (!line || !line.startsWith('data:')) continue;
                const dataStr = line.slice(5).trim();
                if (dataStr === '[DONE]') continue;

                try {
                    const parsed = JSON.parse(dataStr);
                    const delta = parsed?.choices?.[0]?.delta;
                    const piece = delta?.content ?? parsed?.choices?.[0]?.text ?? '';
                    if (piece) {
                        fullText += piece;
                        onChunk?.(piece, fullText);
                    }
                } catch {
                    // 忽略非 JSON 心跳行
                }
            }
        }
    } finally {
        reader.releaseLock();
    }

    return { text: fullText, model: payload.model };
}

export async function generateCompletion(messages, { onChunk, signal } = {}) {
    const info = getActiveApiInfo();
    if (info.mode === 'custom' && info.profile) {
        return callCustomOpenAI(info.profile, messages, { onChunk, signal });
    }
    return callSTMainConnection(messages, { onChunk, signal });
}
