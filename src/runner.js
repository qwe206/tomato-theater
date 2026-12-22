// 🍅小剧场 — 任务调度器（单次演绎、主动续写、队列批量与后台生成）

import { generateCompletion, getActiveApiInfo } from './api.js';
import { getParticipantNames } from './context.js';
import { buildTheaterMessages } from './prompt-builder.js';
import {
    addLog,
    getCurrentChatKey,
    loadHistory,
    loadSettings,
    saveHistory,
    saveSettings,
    uid,
} from './storage.js';

const listeners = new Set();

const state = {
    isRunning: false,
    abortController: null,
    activeJob: null, // { recordId, chatKey, scriptName, startedAt, elapsedMs, partialText, isContinue, queueIndex, queueTotal }
    queue: [],
    lastNotification: null, // { recordId, scriptName, time }
};

let timerHandle = null;

function emit(type, payload = {}) {
    for (const fn of listeners) {
        try {
            fn({ type, state: getRunnerSnapshot(), ...payload });
        } catch (err) {
            console.error('[🍅小剧场] runner listener error:', err);
        }
    }
}

export function onRunnerEvent(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

export function getRunnerSnapshot() {
    return {
        isRunning: state.isRunning,
        activeJob: state.activeJob ? { ...state.activeJob } : null,
        queueRemaining: state.queue.length,
        lastNotification: state.lastNotification ? { ...state.lastNotification } : null,
    };
}

export function clearNotification() {
    state.lastNotification = null;
    emit('notification-cleared');
}

export function abortCurrentRun() {
    state.queue = [];
    if (state.abortController) {
        state.abortController.abort();
        addLog('warn', '用户主动中止了生成任务');
    }
}

function startTimer() {
    stopTimer();
    timerHandle = setInterval(() => {
        if (state.activeJob) {
            state.activeJob.elapsedMs = Date.now() - state.activeJob.startedAt;
            emit('tick');
        }
    }, 250);
}

function stopTimer() {
    if (timerHandle) {
        clearInterval(timerHandle);
        timerHandle = null;
    }
}

function recordScriptUsage(scriptId) {
    const settings = loadSettings();
    const script = settings.scripts.find((s) => s.id === scriptId);
    if (script) {
        script.usageCount = (script.usageCount || 0) + 1;
        script.lastUsedAt = Date.now();
        saveSettings();
    }
}

async function executeJob(jobSpec) {
    const {
        script,
        tempInstruction = '',
        isContinue = false,
        baseRecord = null,
        continueInstruction = '',
        queueIndex = 0,
        queueTotal = 0,
    } = jobSpec;

    const chatKey = getCurrentChatKey();
    const { char } = getParticipantNames();
    const apiInfo = getActiveApiInfo();
    const history = loadHistory(chatKey);

    const chainId = isContinue && baseRecord ? (baseRecord.chainId || baseRecord.id) : uid('chain');
    const chainRecords = isContinue
        ? history.filter((r) => (r.chainId || r.id) === chainId)
        : [];

    const record = {
        id: uid('rec'),
        chainId,
        scriptId: script?.id || baseRecord?.scriptId || '',
        scriptName: script?.name || baseRecord?.scriptName || '自由演绎',
        charName: char,
        model: apiInfo.modelName,
        content: '',
        tempInstruction: isContinue ? '' : tempInstruction,
        continueInstruction: isContinue ? continueInstruction : '',
        isContinue,
        round: isContinue ? chainRecords.length + 1 : 1,
        status: 'streaming', // 'streaming' | 'done' | 'aborted' | 'error'
        errorMessage: '',
        createdAt: Date.now(),
        elapsedMs: 0,
    };

    history.push(record);
    saveHistory(history, chatKey);

    if (script?.id) recordScriptUsage(script.id);

    const controller = new AbortController();
    state.isRunning = true;
    state.abortController = controller;
    state.activeJob = {
        recordId: record.id,
        chatKey,
        scriptName: record.scriptName,
        startedAt: Date.now(),
        elapsedMs: 0,
        partialText: '',
        isContinue,
        queueIndex,
        queueTotal,
    };

    startTimer();
    emit('job-start', { record });

    try {
        const built = await buildTheaterMessages({
            script: script || { id: record.scriptId, name: record.scriptName, content: '' },
            tempInstruction,
            chainRecords,
            continueInstruction,
            isContinue,
        });

        const result = await generateCompletion(built.messages, {
            signal: controller.signal,
            onChunk: (_piece, fullText) => {
                if (state.activeJob) {
                    state.activeJob.partialText = fullText;
                }
                record.content = fullText;
                emit('job-chunk', { recordId: record.id, chatKey, text: fullText });
            },
        });

        record.content = result.text || state.activeJob?.partialText || '';
        record.model = result.model || record.model;
        record.status = 'done';
        record.elapsedMs = Date.now() - (state.activeJob?.startedAt || record.createdAt);

        addLog('info', `生成完成: ${record.scriptName}`, {
            chars: record.content.length,
            elapsedMs: record.elapsedMs,
            model: record.model,
        });
    } catch (err) {
        const isAbort = err?.name === 'AbortError' || controller.signal.aborted;
        record.content = state.activeJob?.partialText || record.content || '';
        record.elapsedMs = Date.now() - (state.activeJob?.startedAt || record.createdAt);
        if (isAbort) {
            record.status = 'aborted';
            record.errorMessage = '已中止（已保留部分生成内容）';
        } else {
            record.status = 'error';
            record.errorMessage = err?.message || String(err);
            addLog('error', `生成失败: ${record.scriptName}`, record.errorMessage);
        }
    } finally {
        stopTimer();
        // 持久化最终记录（重新读取防覆盖）
        const latestHistory = loadHistory(chatKey);
        const idx = latestHistory.findIndex((r) => r.id === record.id);
        if (idx >= 0) {
            latestHistory[idx] = record;
        } else {
            latestHistory.push(record);
        }
        saveHistory(latestHistory, chatKey);

        state.isRunning = false;
        state.abortController = null;
        state.activeJob = null;
        state.lastNotification = {
            recordId: record.id,
            chatKey,
            scriptName: record.scriptName,
            status: record.status,
            time: Date.now(),
        };

        emit('job-end', { record });
    }

    return record;
}

export async function runSingleScript({ script, tempInstruction = '' }) {
    if (state.isRunning) {
        throw new Error('当前已有任务正在生成，请先等待完成或点击中止。');
    }
    return executeJob({ script, tempInstruction, isContinue: false });
}

export async function runContinueRecord({ baseRecord, continueInstruction = '' }) {
    if (state.isRunning) {
        throw new Error('当前已有任务正在生成，请先等待完成或点击中止。');
    }
    const settings = loadSettings();
    const script = settings.scripts.find((s) => s.id === baseRecord.scriptId) || {
        id: baseRecord.scriptId,
        name: baseRecord.scriptName,
        content: '',
    };
    return executeJob({
        script,
        baseRecord,
        continueInstruction,
        isContinue: true,
    });
}

export async function runScriptQueue(scripts, tempInstruction = '') {
    if (state.isRunning) {
        throw new Error('当前已有任务正在生成，请先等待完成或点击中止。');
    }
    if (!Array.isArray(scripts) || !scripts.length) {
        throw new Error('请至少选择一个剧本加入队列。');
    }

    state.queue = scripts.slice();
    const total = state.queue.length;
    let index = 0;

    while (state.queue.length > 0) {
        const nextScript = state.queue.shift();
        index++;
        const rec = await executeJob({
            script: nextScript,
            tempInstruction,
            isContinue: false,
            queueIndex: index,
            queueTotal: total,
        });
        if (rec.status === 'aborted') {
            state.queue = [];
            break;
        }
    }
}
