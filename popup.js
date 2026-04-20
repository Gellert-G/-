const backendUrlInput = document.getElementById('backendUrl');
const chunkSelect = document.getElementById('chunkMs');
const languageInput = document.getElementById('language');
const promptInput = document.getElementById('prompt');
const saveBtn = document.getElementById('saveBtn');
const pingBtn = document.getElementById('pingBtn');
const inspectBtn = document.getElementById('inspectBtn');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const clearBtn = document.getElementById('clearBtn');
const copyNotesBtn = document.getElementById('copyNotesBtn');
const statusEl = document.getElementById('status');
const diagnosticsEl = document.getElementById('diagnostics');
const transcriptionEl = document.getElementById('transcription');
const notesEl = document.getElementById('notes');

function setStatus(text, isError = false) {
    statusEl.textContent = text;
    statusEl.style.color = isError ? '#b42318' : '#101828';
}

function renderParagraphs(container, lines, emptyText) {
    container.innerHTML = '';
    if (!lines || lines.length === 0) {
        container.textContent = emptyText;
        return;
    }

    const fragment = document.createDocumentFragment();
    lines.forEach((line) => {
        const p = document.createElement('p');
        p.textContent = line;
        fragment.appendChild(p);
    });
    container.appendChild(fragment);
}

function renderTranscript(items) {
    const lines = (items || []).map((item) => `[${item.timeLabel || '--:--'}] ${item.text}`);
    renderParagraphs(transcriptionEl, lines, '暂无字幕');
    transcriptionEl.scrollTop = transcriptionEl.scrollHeight;
}

function renderNotes(items) {
    const lines = (items || []).map((item) => item.text);
    renderParagraphs(notesEl, lines, '暂无笔记');
    notesEl.scrollTop = notesEl.scrollHeight;
}

function applySession(session) {
    if (!session) {
        return;
    }

    startBtn.disabled = Boolean(session.active);
    stopBtn.disabled = !session.active;
    renderParagraphs(diagnosticsEl, session.diagnostics, '暂无诊断信息');
    renderTranscript(session.transcript);
    renderNotes(session.notes);

    if (session.lastError) {
        setStatus(session.lastError, true);
        return;
    }

    if (session.active) {
        setStatus(`正在转写: ${session.tabTitle || '当前标签页'}`);
    } else {
        setStatus('等待开始');
    }
}

async function getActiveTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0] || null;
}

async function saveSettings() {
    await chrome.runtime.sendMessage({
        type: 'save-settings',
        payload: {
            backendUrl: backendUrlInput.value.trim(),
            chunkMs: Number(chunkSelect.value),
            language: languageInput.value.trim() || 'zh',
            prompt: promptInput.value.trim()
        }
    });
}

async function loadSettings() {
    const stored = await chrome.storage.local.get([
        'backendUrl',
        'chunkMs',
        'language',
        'prompt'
    ]);

    backendUrlInput.value = stored.backendUrl || 'http://127.0.0.1:8765';
    chunkSelect.value = String(stored.chunkMs || 8000);
    languageInput.value = stored.language || 'zh';
    promptInput.value = stored.prompt || '这是网课课堂内容，请尽量准确识别专有名词、老师姓名和课程术语。';
}

async function inspectPage() {
    const tab = await getActiveTab();
    if (!tab || !tab.id) {
        throw new Error('没有找到活动标签页');
    }

    const response = await chrome.tabs.sendMessage(tab.id, { action: 'inspectPage' });
    const summary = response.summary;
    renderParagraphs(diagnosticsEl, [
        `页面标题: ${summary.title || '未知'}`,
        `页面地址: ${summary.url || '未知'}`,
        `检测到 video 数量: ${summary.videoCount}`,
        `检测到 audio 数量: ${summary.audioCount}`,
        `检测到 iframe 数量: ${summary.iframeCount}`,
        `命中的媒体元素: ${summary.selectedMedia || '无'}`,
        '即使这里没有 video 标签，只要当前标签页能正常播放声音，实时转写也依然可以工作。'
    ], '暂无诊断信息');
    setStatus('页面检查完成');
}

async function pingBackend() {
    await saveSettings();
    const response = await chrome.runtime.sendMessage({
        type: 'ping-backend',
        payload: {
            backendUrl: backendUrlInput.value.trim()
        }
    });

    if (!response.ok) {
        throw new Error(response.error || '本地服务不可用');
    }

    const data = response.data || {};
    renderParagraphs(diagnosticsEl, [
        `本地服务状态: ${data.status || 'ok'}`,
        `模型: ${data.model_name || '未知'}`,
        `设备: ${data.device || '未知'}`,
        `计算类型: ${data.compute_type || '未知'}`
    ], '暂无诊断信息');
    setStatus('本地服务连接正常');
}

async function startCapture() {
    await saveSettings();

    const tab = await getActiveTab();
    if (!tab || !tab.id) {
        throw new Error('没有找到活动标签页');
    }

    const response = await chrome.runtime.sendMessage({
        type: 'start-capture',
        payload: {
            tabId: tab.id
        }
    });

    if (!response.ok) {
        throw new Error(response.error || '启动失败');
    }

    applySession(response.session);
}

async function stopCapture() {
    const response = await chrome.runtime.sendMessage({ type: 'stop-capture' });
    if (!response.ok) {
        throw new Error(response.error || '停止失败');
    }
    applySession(response.session);
}

async function clearTranscript() {
    const response = await chrome.runtime.sendMessage({ type: 'clear-transcript' });
    if (response.ok) {
        applySession(response.session);
    }
}

async function copyNotes() {
    const response = await chrome.runtime.sendMessage({ type: 'get-session-state' });
    if (!response.ok) {
        throw new Error('无法读取当前笔记');
    }

    const notesText = (response.session.notes || []).map((item) => item.text).join('\n');
    await navigator.clipboard.writeText(notesText);
    setStatus('课堂笔记已复制');
}

saveBtn.addEventListener('click', async () => {
    try {
        await saveSettings();
        setStatus('设置已保存');
    } catch (error) {
        setStatus(error.message, true);
    }
});

pingBtn.addEventListener('click', async () => {
    try {
        await pingBackend();
    } catch (error) {
        setStatus(error.message, true);
    }
});

inspectBtn.addEventListener('click', async () => {
    try {
        await inspectPage();
    } catch (error) {
        setStatus(error.message, true);
    }
});

startBtn.addEventListener('click', async () => {
    try {
        await startCapture();
    } catch (error) {
        setStatus(error.message, true);
    }
});

stopBtn.addEventListener('click', async () => {
    try {
        await stopCapture();
    } catch (error) {
        setStatus(error.message, true);
    }
});

clearBtn.addEventListener('click', async () => {
    try {
        await clearTranscript();
    } catch (error) {
        setStatus(error.message, true);
    }
});

copyNotesBtn.addEventListener('click', async () => {
    try {
        await copyNotes();
    } catch (error) {
        setStatus(error.message, true);
    }
});

chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'session-updated' || message.type === 'transcript-appended') {
        applySession(message.session);
    }
});

(async () => {
    try {
        await loadSettings();
        const response = await chrome.runtime.sendMessage({ type: 'get-session-state' });
        if (response.ok) {
            applySession(response.session);
        }
    } catch (error) {
        setStatus(error.message, true);
    }
})();
