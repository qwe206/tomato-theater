// 🍅小剧场 — 主入口（挂载应用外壳、悬浮球、酒馆扩展抽屉与事件监听）

import { clearNotification, onRunnerEvent } from './src/runner.js';
import { addLog, getSTContext, loadSettings, saveSettings } from './src/storage.js';
import { initFloatingBall, refreshFloatingBall, resetFloatingBallPosition } from './src/ui-ball.js';
import { createFavoritesController } from './src/ui-favorites.js';
import { createScriptsController } from './src/ui-scripts.js';
import { createSettingsController } from './src/ui-settings.js';
import { createStageController } from './src/ui-theater.js';

let rootEl = null;
let mainSlotEl = null;
let toastWrapEl = null;
let customStyleEl = null;
let activeNav = 'stage'; // 'stage' | 'scripts' | 'favorites' | 'settings'
let lastOpenedAt = 0;

let stageCtrl = null;
let scriptsCtrl = null;
let favoritesCtrl = null;
let settingsCtrl = null;

function toast(message, type = 'info') {
    if (!toastWrapEl) {
        toastWrapEl = document.createElement('div');
        toastWrapEl.className = 'tt-toast-wrap';
        document.body.appendChild(toastWrapEl);
    }
    const item = document.createElement('div');
    item.className = `tt-toast ${type === 'error' ? 'is-error' : type === 'ok' ? 'is-ok' : ''}`;
    item.textContent = message;
    toastWrapEl.appendChild(item);
    setTimeout(() => {
        item.style.opacity = '0';
        item.style.transition = 'opacity 0.25s';
        setTimeout(() => item.remove(), 260);
    }, 2600);
}

function applyAppearance() {
    const settings = loadSettings();
    if (rootEl) {
        rootEl.dataset.theme = settings.ui.theme === 'light' ? 'light' : 'dark';
        rootEl.style.setProperty('--tt-prose-size', `${settings.ui.fontSize || 15}px`);
        if (settings.ui.fontFamily) {
            rootEl.style.setProperty('--tt-font-prose', `${settings.ui.fontFamily}, "PingFang SC", "Microsoft YaHei", serif`);
        } else {
            rootEl.style.removeProperty('--tt-font-prose');
        }
        rootEl.classList.toggle('is-zen', Boolean(settings.ui.zenMode));
    }

    if (!customStyleEl) {
        customStyleEl = document.createElement('style');
        customStyleEl.id = 'tt-custom-css';
        document.head.appendChild(customStyleEl);
    }
    customStyleEl.textContent = settings.ui.customCss || '';

    const themeBtn = rootEl?.querySelector('[data-rail-act="toggle-theme"]');
    if (themeBtn) {
        themeBtn.querySelector('.tt-nav-icon').textContent = settings.ui.theme === 'light' ? '🌙' : '☀️';
        themeBtn.querySelector('span:last-child').textContent = settings.ui.theme === 'light' ? '夜间' : '日间';
    }
}

function renderActiveNav() {
    if (!rootEl || !mainSlotEl) return;
    rootEl.querySelectorAll('[data-nav]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.nav === activeNav);
    });

    if (activeNav === 'stage') stageCtrl.mount(mainSlotEl);
    else if (activeNav === 'scripts') scriptsCtrl.mount(mainSlotEl);
    else if (activeNav === 'favorites') favoritesCtrl.mount(mainSlotEl);
    else if (activeNav === 'settings') settingsCtrl.mount(mainSlotEl);
}

function openModal(tab = null) {
    try {
        if (!rootEl) mountAppShell();
        if (tab) activeNav = tab;
        lastOpenedAt = Date.now();
        clearNotification();
        rootEl.classList.add('is-open');
        rootEl.style.display = 'flex';
        applyAppearance();
        renderActiveNav();
        refreshFloatingBall();
        console.log('[🍅小剧场] 已打开面板');
    } catch (err) {
        console.error('[🍅小剧场] openModal error:', err);
        toast(`打开小剧场失败：${err.message || err}`, 'error');
    }
}

function closeModal() {
    if (!rootEl) return;
    const settings = loadSettings();
    if (settings.ui.zenMode) {
        settings.ui.zenMode = false;
        saveSettings();
        applyAppearance();
        return;
    }
    rootEl.classList.remove('is-open');
    rootEl.style.display = 'none';
    refreshFloatingBall();
}

function toggleZen() {
    const settings = loadSettings();
    settings.ui.zenMode = !settings.ui.zenMode;
    saveSettings();
    applyAppearance();
}

function mountAppShell() {
    if (rootEl) return;
    rootEl = document.createElement('div');
    rootEl.id = 'tt-root';
    rootEl.innerHTML = `
        <div class="tt-shell" role="dialog" aria-label="🍅小剧场">
            <nav class="tt-rail" aria-label="主导航">
                <div class="tt-brand" title="🍅小剧场">🍅</div>
                <button class="tt-nav-btn is-active" data-nav="stage">
                    <span class="tt-nav-icon">🎬</span>
                    <span>剧场</span>
                </button>
                <button class="tt-nav-btn" data-nav="scripts">
                    <span class="tt-nav-icon">📝</span>
                    <span>剧本</span>
                </button>
                <button class="tt-nav-btn" data-nav="favorites">
                    <span class="tt-nav-icon">🔖</span>
                    <span>收藏</span>
                </button>
                <button class="tt-nav-btn" data-nav="settings">
                    <span class="tt-nav-icon">⚙️</span>
                    <span>设置</span>
                </button>
                <div class="tt-rail-spacer"></div>
                <button class="tt-nav-btn" data-rail-act="toggle-theme" title="切换日夜主题">
                    <span class="tt-nav-icon">☀️</span>
                    <span>日间</span>
                </button>
                <button class="tt-nav-btn" data-rail-act="close" title="关闭窗口 (Esc)">
                    <span class="tt-nav-icon">✕</span>
                    <span>关闭</span>
                </button>
            </nav>

            <main class="tt-main">
                <button class="tt-btn tt-btn-sm tt-zen-exit" data-rail-act="exit-zen">退出沉浸 (Esc)</button>
                <div id="tt-main-slot" style="flex:1;display:flex;flex-direction:column;min-height:0;"></div>
            </main>
        </div>
    `;
    document.body.appendChild(rootEl);
    mainSlotEl = rootEl.querySelector('#tt-main-slot');

    stageCtrl = createStageController({ toast, onToggleZen: toggleZen });
    scriptsCtrl = createScriptsController({
        toast,
        onUseInStage: () => {
            activeNav = 'stage';
            renderActiveNav();
        },
    });
    favoritesCtrl = createFavoritesController({ toast });
    settingsCtrl = createSettingsController({
        toast,
        onAppearanceChange: applyAppearance,
        onFullReload: () => {
            applyAppearance();
            refreshFloatingBall();
            syncDrawerCheckboxes();
        },
    });

    // 导航切换
    rootEl.querySelectorAll('[data-nav]').forEach((btn) => {
        btn.addEventListener('click', () => {
            activeNav = btn.dataset.nav;
            renderActiveNav();
        });
    });

    // 主题与关闭
    rootEl.querySelector('[data-rail-act="toggle-theme"]')?.addEventListener('click', () => {
        const settings = loadSettings();
        settings.ui.theme = settings.ui.theme === 'light' ? 'dark' : 'light';
        saveSettings();
        applyAppearance();
        if (activeNav === 'stage') stageCtrl.render();
    });
    rootEl.querySelector('[data-rail-act="close"]')?.addEventListener('click', closeModal);
    rootEl.querySelector('[data-rail-act="exit-zen"]')?.addEventListener('click', toggleZen);

    // 点击遮罩关闭（用 pointerdown + 刚打开保护，避免同一次点击误关）
    rootEl.addEventListener('pointerdown', (e) => {
        if (e.target === rootEl && Date.now() - lastOpenedAt > 250) {
            closeModal();
        }
    });

    // Esc 快捷退出沉浸或关闭
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && rootEl.classList.contains('is-open')) {
            closeModal();
        }
    });

    // 订阅后台任务事件
    onRunnerEvent((evt) => {
        if (activeNav === 'stage' && rootEl.classList.contains('is-open')) {
            stageCtrl.onRunnerUpdate(evt);
        }
        if (evt.type === 'job-end' && evt.record?.status === 'done') {
            if (!rootEl.classList.contains('is-open') || activeNav !== 'stage') {
                toast(`🍅「${evt.record.scriptName}」已生成完成`, 'ok');
            }
        }
    });

    applyAppearance();
}

function syncDrawerCheckboxes() {
    const settings = loadSettings();
    const vis = document.getElementById('tt-drawer-ball-visible');
    const tuck = document.getElementById('tt-drawer-ball-tuck');
    if (vis) vis.checked = settings.ui.ball.visible !== false;
    if (tuck) tuck.checked = settings.ui.ball.edgeTuck !== false;
}

async function mountSettingsDrawer() {
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host || document.getElementById('tomato-theater-drawer')) return;

    try {
        const htmlUrl = new URL('./settings.html', import.meta.url);
        const resp = await fetch(htmlUrl);
        if (!resp.ok) return;
        const html = await resp.text();
        const wrap = document.createElement('div');
        wrap.innerHTML = html;
        host.appendChild(wrap.firstElementChild);

        syncDrawerCheckboxes();

        document.getElementById('tt-drawer-ball-visible')?.addEventListener('change', (e) => {
            const settings = loadSettings();
            settings.ui.ball.visible = e.target.checked;
            saveSettings();
            refreshFloatingBall();
        });
        document.getElementById('tt-drawer-ball-tuck')?.addEventListener('change', (e) => {
            const settings = loadSettings();
            settings.ui.ball.edgeTuck = e.target.checked;
            saveSettings();
            refreshFloatingBall();
        });
        document.getElementById('tt-drawer-open-stage')?.addEventListener('click', () => openModal('stage'));
        document.getElementById('tt-drawer-reset-ball')?.addEventListener('click', () => {
            resetFloatingBallPosition();
            toast('悬浮球位置已重置', 'ok');
        });
    } catch (err) {
        addLog('warn', '加载扩展设置抽屉失败', String(err));
    }
}

function bindSillyTavernEvents() {
    const ctx = getSTContext();
    const eventSource = ctx?.eventSource;
    const eventTypes = ctx?.event_types;
    if (!eventSource || !eventTypes) return;

    const refreshOnChatChange = () => {
        if (rootEl?.classList.contains('is-open')) {
            if (activeNav === 'stage') stageCtrl?.jumpToLatest();
            else if (activeNav === 'settings') settingsCtrl?.render();
        }
    };

    if (eventTypes.CHAT_CHANGED) {
        eventSource.on(eventTypes.CHAT_CHANGED, refreshOnChatChange);
    }
}

async function bootstrap() {
    loadSettings();
    mountAppShell();
    initFloatingBall(() => openModal());
    window.__tomatoTheaterOpen = () => openModal();
    await mountSettingsDrawer();
    bindSillyTavernEvents();
    addLog('info', '🍅小剧场已就绪 (v1.0.1)');
    console.log('[🍅小剧场] 已加载 v1.0.1');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
} else {
    bootstrap();
}
