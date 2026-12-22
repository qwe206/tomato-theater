// 🍅小剧场 — 可拖拽悬浮球（支持贴边半隐藏、后台生成计时与新内容提示点）

import { clearNotification, getRunnerSnapshot, onRunnerEvent } from './runner.js';
import { loadSettings, saveSettings } from './storage.js';

let ballEl = null;
let onOpenCallback = null;

function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
}

function applyBallVisuals() {
    if (!ballEl) return;
    const cfg = loadSettings().ui.ball;
    ballEl.classList.toggle('is-hidden', !cfg.visible);
    ballEl.style.opacity = String(cfg.opacity ?? 0.95);

    const iconSpan = ballEl.querySelector('.tt-ball-icon');
    if (iconSpan) iconSpan.textContent = cfg.icon || '🍅';

    const w = window.innerWidth;
    const h = window.innerHeight;
    const x = cfg.x === null || cfg.x === undefined ? w - 68 : clamp(cfg.x, 8, w - 58);
    const y = cfg.y === null || cfg.y === undefined ? Math.round(h * 0.42) : clamp(cfg.y, 12, h - 62);
    ballEl.style.left = `${x}px`;
    ballEl.style.top = `${y}px`;

    ballEl.classList.remove('is-tucked-left', 'is-tucked-right');
    if (cfg.edgeTuck) {
        if (x <= 18) ballEl.classList.add('is-tucked-left');
        else if (x >= w - 68) ballEl.classList.add('is-tucked-right');
    }
}

function updateRunnerBadge(snap) {
    if (!ballEl) return;
    ballEl.classList.toggle('is-running', Boolean(snap.isRunning));

    let timerEl = ballEl.querySelector('.tt-ball-timer');
    if (snap.isRunning && snap.activeJob) {
        if (!timerEl) {
            timerEl = document.createElement('span');
            timerEl.className = 'tt-ball-timer';
            ballEl.appendChild(timerEl);
        }
        const sec = ((snap.activeJob.elapsedMs || 0) / 1000).toFixed(1);
        timerEl.textContent = snap.activeJob.queueTotal > 1
            ? `${snap.activeJob.queueIndex}/${snap.activeJob.queueTotal} · ${sec}s`
            : `${sec}s`;
    } else if (timerEl) {
        timerEl.remove();
    }

    let dotEl = ballEl.querySelector('.tt-ball-dot');
    const hasUnread = Boolean(snap.lastNotification) && !document.getElementById('tt-root')?.classList.contains('is-open');
    if (hasUnread) {
        if (!dotEl) {
            dotEl = document.createElement('span');
            dotEl.className = 'tt-ball-dot';
            ballEl.appendChild(dotEl);
        }
    } else if (dotEl) {
        dotEl.remove();
    }
}

export function refreshFloatingBall() {
    applyBallVisuals();
    updateRunnerBadge(getRunnerSnapshot());
}

export function resetFloatingBallPosition() {
    const settings = loadSettings();
    settings.ui.ball.x = null;
    settings.ui.ball.y = null;
    saveSettings();
    applyBallVisuals();
}

export function initFloatingBall(onOpen) {
    onOpenCallback = onOpen;
    if (ballEl) {
        refreshFloatingBall();
        return;
    }

    ballEl = document.createElement('div');
    ballEl.id = 'tt-ball';
    ballEl.title = '打开 🍅小剧场（可拖拽）';
    ballEl.innerHTML = `<span class="tt-ball-icon">🍅</span>`;
    document.body.appendChild(ballEl);

    let dragging = false;
    let moved = false;
    let suppressNextClick = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    const onPointerMove = (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
            moved = true;
            ballEl.classList.remove('is-tucked-left', 'is-tucked-right');
        }
        if (!moved) return;
        const nx = clamp(origLeft + dx, 8, window.innerWidth - 58);
        const ny = clamp(origTop + dy, 12, window.innerHeight - 62);
        ballEl.style.left = `${nx}px`;
        ballEl.style.top = `${ny}px`;
    };

    const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', endDrag);
        window.removeEventListener('pointercancel', endDrag);
        if (moved) {
            suppressNextClick = true;
            setTimeout(() => { suppressNextClick = false; }, 180);
            const rect = ballEl.getBoundingClientRect();
            const settings = loadSettings();
            settings.ui.ball.x = Math.round(rect.left);
            settings.ui.ball.y = Math.round(rect.top);
            saveSettings();
            applyBallVisuals();
        }
    };

    ballEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        dragging = true;
        moved = false;
        startX = e.clientX;
        startY = e.clientY;
        const rect = ballEl.getBoundingClientRect();
        origLeft = rect.left;
        origTop = rect.top;
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', endDrag);
        window.addEventListener('pointercancel', endDrag);
    });

    ballEl.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (suppressNextClick) {
            suppressNextClick = false;
            return;
        }
        clearNotification();
        onOpenCallback?.();
    });
    window.addEventListener('resize', applyBallVisuals);

    onRunnerEvent(({ state }) => updateRunnerBadge(state));
    refreshFloatingBall();
}
