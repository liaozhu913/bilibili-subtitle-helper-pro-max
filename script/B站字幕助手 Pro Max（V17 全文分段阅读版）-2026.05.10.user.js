// ==UserScript==
// @name         B站字幕助手 Pro Max（全文分段阅读版）
// @name:zh-CN   B站字幕助手 Pro Max（全文分段阅读版）
// @namespace    http://tampermonkey.net/
// @version      2026.05.10.V17
// @description  一键获取 B 站字幕；字幕模式可选时间戳，全文模式自动分段阅读并隐藏时间戳设置，支持胶囊拖动与窗口自由缩放。
// @description:zh-CN 一键获取 B 站字幕；字幕模式可选时间戳，全文模式自动分段阅读并隐藏时间戳设置，支持胶囊拖动与窗口自由缩放。
// @author       料主（liaozhu913）
// @license      MIT
// @match        *://*.bilibili.com/video/*
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        unsafeWindow
// @run-at       document-idle
// ==/UserScript==

(function() {
    'use strict';

    // ---------------------- 状态管理 ----------------------
    const STORAGE_KEY = 'bilibili_subtitle_settings_v15';
    let currentSettings = {
        includeTimestamp: false,
        mergeToArticle: false,
        selectedLanguage: 'zh-CN',
        isPanelVisible: false,
        panelHeight: '400px',
        panelWidth: '360px',
        floatingButtonPosition: null
    };
    let availableSubtitles = [];

    function loadSettings() {
        const stored = GM_getValue(STORAGE_KEY);
        if (stored) {
            try {
                const loadedSettings = JSON.parse(stored);
                Object.assign(currentSettings, loadedSettings);
            } catch (error) {
                console.warn('字幕助手配置解析失败，已回退默认配置。', error);
            }
        }
        if (!currentSettings.panelHeight) {
            currentSettings.panelHeight = '400px';
        }
        if (!currentSettings.panelWidth) {
            currentSettings.panelWidth = '360px';
        }
        if (
            currentSettings.floatingButtonPosition !== null &&
            (
                typeof currentSettings.floatingButtonPosition !== 'object' ||
                typeof currentSettings.floatingButtonPosition.left !== 'number' ||
                typeof currentSettings.floatingButtonPosition.top !== 'number'
            )
        ) {
            currentSettings.floatingButtonPosition = null;
        }
    }

    function saveSettings() {
        GM_setValue(STORAGE_KEY, JSON.stringify(currentSettings));
    }

    // ---------------------- 工具函数 ----------------------

    function parseBvidFromUrl() {
        const url = window.location.href;
        const match = url.match(/BV([a-zA-Z0-9]+)/);
        return match ? 'BV' + match[1] : null;
    }

    function formatTime(seconds) {
        if (typeof seconds !== 'number' || seconds < 0) return '00:00:00';
        const date = new Date(null);
        date.setSeconds(seconds);
        let result = date.toISOString().substr(11, 8);
        if (seconds < 3600) {
            result = result.substring(3);
        }
        return `[${result}]`;
    }

    function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function normalizeSubtitleLine(content) {
        if (typeof content !== 'string') return '';
        return content.replace(/\s+/g, ' ').trim();
    }

    function hasSentenceEndingPunctuation(content) {
        const stripped = content.replace(/[”’"'）)\]】》」』]+$/g, '');
        return /[。！？!?；;…~～]$/.test(stripped);
    }

    function autoAppendPunctuation(content) {
        if (!content) return '';
        if (hasSentenceEndingPunctuation(content)) return content;
        return /[\u4e00-\u9fff]/.test(content) ? `${content}。` : `${content}.`;
    }

    function formatSegmentedSubtitleLines(body) {
        const PARAGRAPH_GAP_SECONDS = 1.6;
        const MAX_PARAGRAPH_CHARS = 110;
        const paragraphs = [];
        let paragraphBuffer = [];
        let paragraphCharCount = 0;
        let previousEndTime = null;

        const flushParagraph = () => {
            if (paragraphBuffer.length === 0) return;
            const paragraphText = paragraphBuffer.join(' ');
            paragraphs.push(paragraphText.trim());
            paragraphBuffer = [];
            paragraphCharCount = 0;
        };

        for (const item of body) {
            const cleaned = normalizeSubtitleLine(item.content);
            if (!cleaned) continue;

            const sentence = autoAppendPunctuation(cleaned);
            const gap = typeof previousEndTime === 'number' ? item.from - previousEndTime : 0;

            if (paragraphBuffer.length > 0 && gap >= PARAGRAPH_GAP_SECONDS) {
                flushParagraph();
            }

            paragraphBuffer.push(sentence);
            paragraphCharCount += sentence.length;
            previousEndTime = typeof item.to === 'number' ? item.to : item.from;

            if (paragraphCharCount >= MAX_PARAGRAPH_CHARS) {
                flushParagraph();
            }
        }

        flushParagraph();

        return paragraphs.join('\n\n');
    }

    function copyToClipboard(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => {
                showToast("✅ 已复制到剪贴板！");
            }).catch(err => {
                showToast(`❌ 复制失败，请检查浏览器权限。`);
            });
        } else {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            try {
                document.execCommand('copy');
                showToast("✅ 已复制到剪贴板 (回退模式)！");
            } catch (err) {
                showToast(`❌ 复制失败，请手动复制。`);
            }
            document.body.removeChild(textarea);
        }
    }

    function showToast(message) {
        const existingToast = document.getElementById('subtitle-copy-toast');
        if (existingToast) existingToast.remove();

        const toast = document.createElement('div');
        toast.id = 'subtitle-copy-toast';
        toast.textContent = message;
        document.body.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 500);
        }, 3000);
    }

    // ... (核心数据获取函数保持不变) ...

    async function getVideoInfo() {
        let info = { aid: null, bvid: null, cid: null };
        const state = unsafeWindow.__INITIAL_STATE__;
        if (state) {
            info.aid = state.aid;
            info.bvid = state.bvid;
            info.cid = state.videoData?.cid || state.epInfo?.cid || state.cid;
            const pages = state.videoData?.pages;
            const p = parseInt(new URLSearchParams(window.location.search).get('p')) || 1;
            if (pages && p > 0 && p <= pages.length) {
                info.cid = pages[p - 1].cid;
            }
        }
        if (!info.bvid) info.bvid = parseBvidFromUrl();
        if (!info.aid && info.bvid) {
             const videoData = document.querySelector('#bofqi')?.getAttribute('data-video');
             if (videoData) {
                 try {
                     const data = JSON.parse(videoData);
                     info.aid = data.aid || info.aid;
                     info.cid = data.cid || info.cid;
                 } catch (e) { /* ignore */ }
             }
        }
        return info;
    }

    async function fetchAvailableSubtitles() {
        const info = await getVideoInfo();
        if (!info.cid || !info.aid) {
            availableSubtitles = [];
            return [];
        }

        const apis = [
            { url: `https://api.bilibili.com/x/player/v2?cid=${info.cid}&bvid=${info.bvid}`, name: '/x/player/v2' },
            { url: `https://api.bilibili.com/x/v2/dm/view?aid=${info.aid}&oid=${info.cid}&type=1`, name: '/x/v2/dm/view' }
        ];

        for (const api of apis) {
            try {
                const res = await fetch(api.url);
                const data = await res.json();
                if (data.code !== 0) continue;
                const subtitles = data.data?.subtitle?.subtitles;

                if (subtitles && subtitles.length > 0) {
                    availableSubtitles = subtitles;
                    return subtitles;
                }
            } catch (e) {
                console.error(`B站字幕脚本 [诊断]: 请求 ${api.name} 失败:`, e);
            }
        }
        availableSubtitles = [];
        return [];
    }

    async function formatSubtitleText(settings) {
        if (availableSubtitles.length === 0) {
            const subs = await fetchAvailableSubtitles();
            if (subs.length === 0) {
                 return { error: '⚠️ 该视频没有开放 CC 字幕或获取失败。' };
            }
        }

        let subtitleToFetch = availableSubtitles.find(sub => sub.lan === settings.selectedLanguage);
        if (!subtitleToFetch && settings.selectedLanguage.includes('zh')) {
             subtitleToFetch = availableSubtitles.find(sub => sub.lan.includes('zh'));
        }
        if (!subtitleToFetch) {
            subtitleToFetch = availableSubtitles[0];
        }

        const subtitleUrl = subtitleToFetch.subtitle_url;

        try {
            const url = subtitleUrl.replace(/^http:/, 'https:');
            const res = await fetch(url);
            const data = await res.json();

            if (!data || !data.body || data.body.length === 0) {
                return { error: "字幕内容为空或解析失败。" };
            }

            const lines = data.body.map(item => {
                const content = item.content.trim();
                if (content === '') return null;

                let line = content;

                if (settings.includeTimestamp) {
                    line = `${formatTime(item.from)} ${line}`;
                }

                return line;
            }).filter(line => line !== null);

            let finalOutput;

            if (settings.mergeToArticle) {
                // 全文模式：固定分段显示，不包含时间戳
                finalOutput = formatSegmentedSubtitleLines(data.body);
            } else {
                // 字幕模式：逐行显示，可选时间戳
                finalOutput = lines.join('\n');
            }

            return { text: finalOutput };

        } catch (e) {
            return { error: `获取字幕内容时发生错误: ${e.message}` };
        }
    }


    // ---------------------- 浮动窗口操作 ----------------------

    function displaySubtitleInPanel(text) {
        const panel = document.getElementById('bilibili-subtitle-editor');
        if (!panel) return;

        const editor = panel.querySelector('#subtitle-editor-textarea');
        if (editor) {
            editor.value = text;
        }
    }

    function syncWindowButtonState() {
        const windowButton = document.getElementById('toggle-window-btn-floating');
        const panel = document.getElementById('bilibili-subtitle-editor');
        if (!windowButton || !panel) return;
        const isVisible = panel.classList.contains('active');
        windowButton.textContent = isVisible ? '隐藏窗口' : '显示窗口';
    }

    function toggleSidebarPanel(forceClose = false) {
        const panel = document.getElementById('bilibili-subtitle-editor');
        if (!panel) return;

        if (panel.classList.contains('active') || forceClose) {
            panel.classList.remove('active');
            currentSettings.isPanelVisible = false;
        } else {
            panel.classList.add('active');
            currentSettings.isPanelVisible = true;

            if (panel.querySelector('#subtitle-editor-textarea').value.trim() === '') {
                loadAndDisplaySubtitle();
            }

            renderInternalSettings();
        }
        syncWindowButtonState();
        saveSettings();
    }

    async function loadAndDisplaySubtitle() {
        const result = await formatSubtitleText(currentSettings);
        if (result.error) {
            displaySubtitleInPanel(`--- ${result.error} ---`);
            showToast(result.error);
        } else {
            displaySubtitleInPanel(result.text);
        }
    }

    async function handleCopyOnlyButtonClick(button) {
        button.disabled = true;
        button.textContent = '加载中...';

        try {
            const result = await formatSubtitleText(currentSettings);
            if (result.error) {
                 showToast(result.error);
            } else {
                copyToClipboard(result.text);
            }
        } catch (e) {
            console.error("字幕获取过程中发生致命错误:", e);
            showToast('❌ 发生未知错误，请检查控制台。');
        } finally {
            button.textContent = '复制字幕';
            button.disabled = false;
        }
    }

    // ---------------------- 内部设置逻辑 ----------------------

    function renderInternalSettings() {
        const panel = document.getElementById('bilibili-subtitle-editor');
        if (!panel) return;

        // 语言下拉菜单
        const langSelect = panel.querySelector('#editor-language-select');
        let langOptions = availableSubtitles.map(sub => ({
            value: sub.lan,
            text: sub.lan_doc,
            selected: sub.lan === currentSettings.selectedLanguage
        })).map(opt =>
            `<option value="${opt.value}" ${opt.selected ? 'selected' : ''}>${opt.text}</option>`
        ).join('');

        langSelect.innerHTML = langOptions || `<option value="zh-CN">中文 (自动)</option>`;

        // 时间戳和合并按钮状态
        const timestampBtn = panel.querySelector('#editor-toggle-timestamp');
        const mergeBtn = panel.querySelector('#editor-toggle-merge');

        if (currentSettings.mergeToArticle) {
            mergeBtn.classList.add('active');
            mergeBtn.textContent = '📄 全文模式';
            timestampBtn.classList.remove('active', 'disabled');
            timestampBtn.disabled = true;
            timestampBtn.style.display = 'none';
            timestampBtn.textContent = '⏱️ 含时间戳';
        } else {
            mergeBtn.classList.remove('active');
            mergeBtn.textContent = '📝 字幕模式';
            timestampBtn.disabled = false;
            timestampBtn.style.display = '';
            if (currentSettings.includeTimestamp) {
                timestampBtn.classList.add('active');
                timestampBtn.textContent = '⏱️ 含时间戳';
            } else {
                timestampBtn.classList.remove('active');
                timestampBtn.textContent = '⏱️ 不含时间戳';
            }
        }

        // ------------------ 绑定事件 ------------------

        langSelect.onchange = (e) => {
            currentSettings.selectedLanguage = e.target.value;
            saveSettings();
            loadAndDisplaySubtitle();
        };

        timestampBtn.onclick = () => {
            if (currentSettings.mergeToArticle) {
                return;
            }
            currentSettings.includeTimestamp = !currentSettings.includeTimestamp;
            saveSettings();
            renderInternalSettings();
            loadAndDisplaySubtitle();
        };

        mergeBtn.onclick = () => {
            currentSettings.mergeToArticle = !currentSettings.mergeToArticle;
            saveSettings();
            renderInternalSettings();
            loadAndDisplaySubtitle();
        };
    }

    // ---------------------- 拖动与尺寸调整逻辑 ----------------------

    function applyFloatingButtonPosition(container) {
        if (!container || !currentSettings.floatingButtonPosition) return;

        const { left, top } = currentSettings.floatingButtonPosition;
        const maxLeft = Math.max(8, window.innerWidth - container.offsetWidth - 8);
        const maxTop = Math.max(8, window.innerHeight - container.offsetHeight - 8);
        const safeLeft = clamp(left, 8, maxLeft);
        const safeTop = clamp(top, 8, maxTop);

        container.style.left = `${safeLeft}px`;
        container.style.top = `${safeTop}px`;
        container.style.right = 'auto';
        container.style.bottom = 'auto';
    }

    function setupDraggableFloatingButton(container) {
        if (!container) return;

        const DRAG_THRESHOLD = 4;
        let dragState = null;
        let suppressNextClick = false;

        container.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            const rect = container.getBoundingClientRect();
            dragState = {
                startMouseX: e.clientX,
                startMouseY: e.clientY,
                startLeft: rect.left,
                startTop: rect.top,
                moved: false
            };
        });

        document.addEventListener('mousemove', (e) => {
            if (!dragState) return;

            const deltaX = e.clientX - dragState.startMouseX;
            const deltaY = e.clientY - dragState.startMouseY;

            if (!dragState.moved && (Math.abs(deltaX) > DRAG_THRESHOLD || Math.abs(deltaY) > DRAG_THRESHOLD)) {
                dragState.moved = true;
                container.classList.add('dragging');
            }

            if (!dragState.moved) return;

            const maxLeft = Math.max(8, window.innerWidth - container.offsetWidth - 8);
            const maxTop = Math.max(8, window.innerHeight - container.offsetHeight - 8);

            const nextLeft = clamp(dragState.startLeft + deltaX, 8, maxLeft);
            const nextTop = clamp(dragState.startTop + deltaY, 8, maxTop);

            container.style.left = `${nextLeft}px`;
            container.style.top = `${nextTop}px`;
            container.style.right = 'auto';
            container.style.bottom = 'auto';
        });

        document.addEventListener('mouseup', () => {
            if (!dragState) return;

            if (dragState.moved) {
                const rect = container.getBoundingClientRect();
                currentSettings.floatingButtonPosition = {
                    left: Math.round(rect.left),
                    top: Math.round(rect.top)
                };
                saveSettings();
                suppressNextClick = true;
            }

            dragState = null;
            container.classList.remove('dragging');
        });

        container.addEventListener('click', (e) => {
            if (suppressNextClick) {
                e.preventDefault();
                e.stopPropagation();
                suppressNextClick = false;
            }
        }, true);
    }

    function setupResizablePanel() {
        const panel = document.getElementById('bilibili-subtitle-editor');
        const topHandle = document.getElementById('resize-handle');
        const cornerHandle = document.getElementById('resize-corner-handle');
        if (!panel || !topHandle || !cornerHandle) return;

        let resizeMode = null;
        let startMouseX = 0;
        let startMouseY = 0;
        let startWidth = 0;
        let startHeight = 0;

        const startResize = (mode, e) => {
            resizeMode = mode;
            startMouseX = e.clientX;
            startMouseY = e.clientY;
            startWidth = panel.offsetWidth;
            startHeight = panel.offsetHeight;
            panel.style.transition = 'none';
            document.body.style.userSelect = 'none';
            document.body.style.cursor = mode === 'both' ? 'nwse-resize' : 'ns-resize';
            e.preventDefault();
        };

        topHandle.addEventListener('mousedown', (e) => startResize('height', e));
        cornerHandle.addEventListener('mousedown', (e) => startResize('both', e));

        document.addEventListener('mousemove', (e) => {
            if (!resizeMode) return;

            const minHeight = 220;
            const maxHeight = window.innerHeight - 40;
            const minWidth = 320;
            const maxWidth = window.innerWidth - 40;

            if (resizeMode === 'height' || resizeMode === 'both') {
                const deltaY = e.clientY - startMouseY;
                const rawHeight = startHeight - deltaY;
                const newHeight = clamp(rawHeight, minHeight, maxHeight);
                panel.style.height = `${Math.round(newHeight)}px`;
            }

            if (resizeMode === 'both') {
                const deltaX = e.clientX - startMouseX;
                const rawWidth = startWidth - deltaX;
                const newWidth = clamp(rawWidth, minWidth, maxWidth);
                panel.style.width = `${Math.round(newWidth)}px`;
            }
        });

        document.addEventListener('mouseup', () => {
            if (!resizeMode) return;

            resizeMode = null;
            panel.style.transition = '';
            document.body.style.userSelect = '';
            document.body.style.cursor = '';

            const finalHeight = Math.round(panel.offsetHeight);
            const finalWidth = Math.round(panel.offsetWidth);
            currentSettings.panelHeight = `${finalHeight}px`;
            currentSettings.panelWidth = `${finalWidth}px`;
            saveSettings();
        });

        panel.style.height = currentSettings.panelHeight;
        panel.style.width = currentSettings.panelWidth;
    }


    // ---------------------- 界面初始化 ----------------------

    function initFloatingButtonAndSidebar() {
        if (document.getElementById('copy-subtitle-btn-container')) return;

        // --- 1. 浮动按钮容器 (V16: 横向胶囊 + 可拖动定位) ---
        const container = document.createElement('div');
        container.id = 'copy-subtitle-btn-container';

        // 复制按钮 (左侧)
        const copyButton = document.createElement('button');
        copyButton.id = 'copy-subtitle-btn-floating';
        copyButton.textContent = '复制字幕';
        copyButton.title = '使用当前设置获取字幕并复制到剪贴板（不打开窗口）';
        copyButton.addEventListener('click', () => handleCopyOnlyButtonClick(copyButton));

        // 窗口按钮 (右侧)
        const windowButton = document.createElement('button');
        windowButton.id = 'toggle-window-btn-floating';
        windowButton.textContent = '显示窗口';
        windowButton.title = '打开/关闭字幕编辑窗口（胶囊支持拖动定位）';
        windowButton.addEventListener('click', () => toggleSidebarPanel());

        container.appendChild(copyButton);
        container.appendChild(windowButton);
        document.body.appendChild(container);
        applyFloatingButtonPosition(container);
        setupDraggableFloatingButton(container);

        // --- 2. 浮动编辑窗口 (V16: 增强尺寸调节能力) ---
        const editorPanel = document.createElement('div');
        editorPanel.id = 'bilibili-subtitle-editor';
        if (currentSettings.isPanelVisible) {
             editorPanel.classList.add('active');
        }

        editorPanel.innerHTML = `
            <div id="resize-handle" title="拖动调整高度"></div>
            <div id="resize-corner-handle" title="拖动调整宽高"></div>

            <div class="editor-header">
                <span class="editor-title">字幕编辑窗口</span>
                <button class="editor-close-btn" id="editor-close-btn" title="关闭窗口">×</button>
            </div>

            <div class="editor-settings-bar">
                <select id="editor-language-select" class="setting-control"></select>
                <button id="editor-toggle-timestamp" class="setting-btn"></button>
                <button id="editor-toggle-merge" class="setting-btn"></button>
            </div>

            <textarea id="subtitle-editor-textarea" placeholder="字幕内容将显示在这里，您可以直接编辑..."></textarea>

            <div class="editor-footer">
                 <button id="editor-copy-modified">复制编辑后的内容</button>
                 <button id="editor-reload">重新加载字幕</button>
            </div>
        `;

        editorPanel.querySelector('#editor-close-btn').addEventListener('click', () => toggleSidebarPanel(true));
        editorPanel.querySelector('#editor-copy-modified').addEventListener('click', () => {
            const text = document.getElementById('subtitle-editor-textarea').value;
            copyToClipboard(text);
        });
        editorPanel.querySelector('#editor-reload').addEventListener('click', (e) => {
            e.target.textContent = '加载中...';
            loadAndDisplaySubtitle().finally(() => {
                 e.target.textContent = '重新加载字幕';
            });
        });

        document.body.appendChild(editorPanel);
        syncWindowButtonState();

        setupResizablePanel();

        fetchAvailableSubtitles().then(() => {
            renderInternalSettings();
            if (currentSettings.isPanelVisible) {
                loadAndDisplaySubtitle();
            }
        });
    }

    // ---------------------- 样式注入 (V16) ----------------------

    GM_addStyle(`
        /* ------------------ 浮动按钮样式 (V16: 横向胶囊 + 可拖动) ------------------ */
        #copy-subtitle-btn-container {
            position: fixed;
            bottom: 60px;
            right: 20px;
            z-index: 9999;
            display: flex; /* 横向排列 */
            height: 32px; /* 固定高度 */
            user-select: none;
            cursor: move;
        }

        #copy-subtitle-btn-container.dragging {
            opacity: 0.9;
            filter: drop-shadow(0 2px 8px rgba(0, 0, 0, 0.2));
        }

        #copy-subtitle-btn-floating, #toggle-window-btn-floating {
            /* 统一大小和风格 */
            flex-grow: 1;
            font-size: 14px;
            line-height: 32px;
            height: 32px;
            color: #fff;
            border: none;
            cursor: pointer;
            transition: background-color 0.3s;
            white-space: nowrap;
            padding: 0 10px; /* 略微缩减内边距 */
            box-shadow: 0 1px 3px rgba(0,0,0,0.1);
        }

        #copy-subtitle-btn-floating {
            background-color: #f25d8e; /* 复制 (粉色) */
            border-radius: 4px 0 0 4px; /* 左侧圆角 */
        }

        #toggle-window-btn-floating {
            background-color: #00a1d6; /* 窗口 (蓝色) */
            border-radius: 0 4px 4px 0; /* 右侧圆角 */
        }

        /* 移除按钮间的缝隙 */
        #copy-subtitle-btn-floating {
            margin-right: -1px;
            z-index: 1; /* 确保它在重叠时显示在上面 */
        }

        /* Hover 效果 */
        #copy-subtitle-btn-floating:hover:not(:disabled) { background-color: #ff729c; }
        #toggle-window-btn-floating:hover { background-color: #00b0e5; }
        #copy-subtitle-btn-floating:disabled { background-color: #999; cursor: not-allowed; }


        /* ------------------ 浮动编辑窗口 (保持 V14 简洁样式) ------------------ */

        #bilibili-subtitle-editor {
            position: fixed;
            right: 20px;
            bottom: 100px;
            width: 360px;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
            background-color: #fff;
            border-radius: 8px;
            display: flex;
            flex-direction: column;

            transform: translateY(100%);
            opacity: 0;
            transition: transform 0.3s ease-out, opacity 0.3s ease-out;

            z-index: 9997;
            overflow: hidden;

            min-height: 200px;
            max-height: 90vh;
            min-width: 320px;
            max-width: calc(100vw - 40px);
        }

        #bilibili-subtitle-editor.active {
            transform: translateY(0);
            opacity: 1;
        }

        /* 拖动把手 */
        #resize-handle {
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 8px;
            background-color: transparent;
            cursor: ns-resize;
            z-index: 10;
        }

        #resize-corner-handle {
            position: absolute;
            right: 0;
            bottom: 0;
            width: 16px;
            height: 16px;
            cursor: nwse-resize;
            z-index: 11;
            background: linear-gradient(135deg, transparent 0%, transparent 55%, #d0d7de 55%, #d0d7de 100%);
        }

        .editor-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 10px 15px;
            padding-top: 15px;
            font-size: 14px;
            font-weight: bold;
            color: #333;
        }

        .editor-close-btn {
            background: none;
            border: none;
            font-size: 24px;
            cursor: pointer;
            color: #999;
            line-height: 1;
            padding: 0;
            margin: 0;
            transition: color 0.2s;
            pointer-events: auto;
        }

        /* 内部设置栏 */
        .editor-settings-bar {
            display: flex;
            padding: 5px 15px;
            gap: 8px;
            align-items: center;
            border-bottom: 1px solid #eee;
        }

        #editor-language-select {
            font-size: 12px;
            padding: 4px 6px;
            border: 1px solid #ddd;
            border-radius: 4px;
            background-color: #fff;
            cursor: pointer;
        }

        .setting-btn {
            background-color: #f0f0f0;
            color: #666;
            border: 1px solid #ddd;
            padding: 4px 8px;
            border-radius: 4px;
            font-size: 12px;
            cursor: pointer;
            transition: background-color 0.2s;
            white-space: nowrap;
        }

        .setting-btn:hover { background-color: #e5e5e5; }

        .setting-btn.active {
            background-color: #00a1d6;
            color: white;
            border-color: #00a1d6;
        }

        .setting-btn.disabled,
        .setting-btn:disabled {
            opacity: 0.6;
            cursor: not-allowed;
            background-color: #f5f5f5;
            color: #999;
            border-color: #e2e2e2;
        }

        /* 编辑区和底部按钮保持不变 */
        #subtitle-editor-textarea {
            flex-grow: 1;
            width: 100%;
            padding: 10px 15px;
            box-sizing: border-box;
            border: none;
            resize: none;
            font-family: inherit;
            font-size: 14px;
            line-height: 1.6;
            outline: none;
        }

        .editor-footer {
            padding: 10px 15px;
            border-top: 1px solid #eee;
            display: flex;
            justify-content: space-between;
            gap: 10px;
        }

        .editor-footer button {
            flex-grow: 1;
            background-color: #f0f0f0;
            color: #333;
            border: 1px solid #ccc;
            padding: 8px 12px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 13px;
            transition: all 0.2s;
        }

        #editor-copy-modified {
             background-color: #f25d8e;
             color: white;
             border-color: #f25d8e;
        }
    `);

    // ---------------------- 脚本入口 ----------------------
    loadSettings();

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', initFloatingButtonAndSidebar);
    } else {
        initFloatingButtonAndSidebar();
    }
})();
