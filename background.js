const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8765';
const DEFAULT_CHUNK_MS = 8000;

const sessionState = {
    active: false,
    tabId: null,
    tabTitle: '',
    transcript: [],
    notes: [],
    partialCount: 0,
    startedAt: null,
    diagnostics: ['等待开始'],
    lastError: '',
    config: null
};

async function getSettings() {
    const stored = await chrome.storage.local.get([
        'backendUrl',
        'chunkMs',
        'language',
        'prompt'
    ]);

    return {
        backendUrl: stored.backendUrl || DEFAULT_BACKEND_URL,
        chunkMs: Number(stored.chunkMs) || DEFAULT_CHUNK_MS,
        language: stored.language || 'zh',
        prompt: stored.prompt || '这是网课课堂内容，请尽量准确识别专有名词、老师姓名和课程术语。'
    };
}

async function setSessionState(patch) {
    Object.assign(sessionState, patch);
    await chrome.storage.local.set({
        sessionState: {
            ...sessionState
        }
    });
}

function getSessionSnapshot() {
    return {
        ...sessionState,
        transcript: [...sessionState.transcript],
        notes: [...sessionState.notes],
        diagnostics: [...sessionState.diagnostics]
    };
}

function formatElapsed(startedAt) {
    if (!startedAt) {
        return '00:00';
    }

    const elapsedMs = Math.max(0, Date.now() - new Date(startedAt).getTime());
    const totalSeconds = Math.floor(elapsedMs / 1000);
    const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
    const seconds = String(totalSeconds % 60).padStart(2, '0');
    return `${minutes}:${seconds}`;
}

async function notifyPopup(message) {
    try {
        await chrome.runtime.sendMessage(message);
    } catch (error) {
        // Popup 关闭时会失败，这里忽略。
    }
}

async function ensureOffscreenDocument() {
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
    const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl]
    });

    if (contexts.length > 0) {
        return;
    }

    await chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: ['USER_MEDIA'],
        justification: 'Capture tab audio and send chunks to a local Whisper service.'
    });
}

async function closeOffscreenDocument() {
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
    const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl]
    });

    if (contexts.length > 0) {
        await chrome.offscreen.closeDocument();
    }
}

async function pingBackend(backendUrl) {
    const response = await fetch(`${backendUrl.replace(/\/$/, '')}/health`);
    if (!response.ok) {
        throw new Error(`本地服务不可用: HTTP ${response.status}`);
    }

    return response.json();
}

async function startCapture(tab) {
    if (!tab || !tab.id) {
        throw new Error('没有找到可用的标签页');
    }

    const settings = await getSettings();
    await pingBackend(settings.backendUrl);

    if (sessionState.active) {
        return getSessionSnapshot();
    }

    await ensureOffscreenDocument();

    const streamId = await chrome.tabCapture.getMediaStreamId({
        targetTabId: tab.id
    });

    await setSessionState({
        active: true,
        tabId: tab.id,
        tabTitle: tab.title || '',
        transcript: [],
        notes: [],
        partialCount: 0,
        startedAt: new Date().toISOString(),
        diagnostics: [
            '已连接本地 Whisper 服务',
            `正在抓取标签页音频，分片时长 ${Math.round(settings.chunkMs / 1000)} 秒`
        ],
        lastError: '',
        config: {
            backendUrl: settings.backendUrl,
            chunkMs: settings.chunkMs,
            language: settings.language
        }
    });

    await chrome.runtime.sendMessage({
        type: 'offscreen-start',
        target: 'offscreen',
        payload: {
            streamId,
            tabId: tab.id,
            settings
        }
    });

    await notifyPopup({ type: 'session-updated', session: getSessionSnapshot() });
    return getSessionSnapshot();
}

async function stopCapture() {
    if (!sessionState.active) {
        return getSessionSnapshot();
    }

    try {
        await chrome.runtime.sendMessage({
            type: 'offscreen-stop',
            target: 'offscreen'
        });
    } catch (error) {
        // Offscreen 已关闭时忽略。
    }

    await setSessionState({
        active: false,
        tabId: null,
        diagnostics: [...sessionState.diagnostics.slice(-5), '已停止捕获']
    });

    await closeOffscreenDocument();
    await notifyPopup({ type: 'session-updated', session: getSessionSnapshot() });
    return getSessionSnapshot();
}

async function appendTranscript(payload) {
    const text = (payload.text || '').trim();
    if (!text) {
        return;
    }

    const timeLabel = formatElapsed(sessionState.startedAt);
    const transcriptItem = {
        id: `${Date.now()}-${sessionState.partialCount + 1}`,
        text,
        createdAt: new Date().toISOString(),
        timeLabel
    };

    const nextTranscript = [...sessionState.transcript, transcriptItem];
    const nextNotes = [
        ...sessionState.notes,
        {
            id: transcriptItem.id,
            text: `[${timeLabel}] ${text}`
        }
    ];

    await setSessionState({
        transcript: nextTranscript,
        notes: nextNotes,
        partialCount: sessionState.partialCount + 1,
        diagnostics: [...sessionState.diagnostics.slice(-5), `已收到 ${nextTranscript.length} 段字幕`]
    });

    await notifyPopup({
        type: 'transcript-appended',
        item: transcriptItem,
        session: getSessionSnapshot()
    });
}

async function setError(errorText) {
    await setSessionState({
        active: false,
        tabId: null,
        lastError: errorText,
        diagnostics: [...sessionState.diagnostics.slice(-5), `错误: ${errorText}`]
    });
    await closeOffscreenDocument();
    await notifyPopup({ type: 'session-updated', session: getSessionSnapshot() });
}

chrome.runtime.onInstalled.addListener(async () => {
    await chrome.storage.local.set({
        sessionState: getSessionSnapshot()
    });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    (async () => {
        if (message.target === 'offscreen') {
            sendResponse({ ok: true, ignored: true });
            return;
        }

        if (message.type === 'get-session-state') {
            sendResponse({ ok: true, session: getSessionSnapshot() });
            return;
        }

        if (message.type === 'save-settings') {
            await chrome.storage.local.set({
                backendUrl: message.payload.backendUrl,
                chunkMs: message.payload.chunkMs,
                language: message.payload.language,
                prompt: message.payload.prompt
            });
            sendResponse({ ok: true });
            return;
        }

        if (message.type === 'ping-backend') {
            const data = await pingBackend(message.payload.backendUrl);
            sendResponse({ ok: true, data });
            return;
        }

        if (message.type === 'start-capture') {
            const tab = await chrome.tabs.get(message.payload.tabId);
            const session = await startCapture(tab);
            sendResponse({ ok: true, session });
            return;
        }

        if (message.type === 'stop-capture') {
            const session = await stopCapture();
            sendResponse({ ok: true, session });
            return;
        }

        if (message.type === 'clear-transcript') {
            await setSessionState({
                transcript: [],
                notes: [],
                partialCount: 0,
                diagnostics: ['字幕与笔记已清空'],
                lastError: ''
            });
            sendResponse({ ok: true, session: getSessionSnapshot() });
            return;
        }

        if (message.type === 'offscreen-transcript') {
            await appendTranscript(message.payload);
            sendResponse({ ok: true });
            return;
        }

        if (message.type === 'offscreen-status') {
            await setSessionState({
                diagnostics: [...sessionState.diagnostics.slice(-5), message.payload.text]
            });
            await notifyPopup({ type: 'session-updated', session: getSessionSnapshot() });
            sendResponse({ ok: true });
            return;
        }

        if (message.type === 'offscreen-error') {
            await setError(message.payload.error);
            sendResponse({ ok: true });
            return;
        }

        sendResponse({ ok: false, error: 'unknown_message_type' });
    })().catch(async (error) => {
        await setError(error.message);
        sendResponse({ ok: false, error: error.message });
    });

    return true;
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
    if (sessionState.tabId === tabId && sessionState.active) {
        await stopCapture();
    }
});
