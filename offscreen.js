let mediaStream = null;
let audioContext = null;
let sourceNode = null;
let keepAliveNode = null;
let processorNode = null;
let stopRequested = false;
let currentSettings = null;
let uploadQueue = Promise.resolve();
let chunkBuffers = [];
let chunkSampleCount = 0;
let flushIntervalId = null;

function sendToBackground(type, payload = {}) {
    return chrome.runtime.sendMessage({ type, payload });
}

async function sendStatus(text) {
    await sendToBackground('offscreen-status', { text });
}

async function sendError(error) {
    await sendToBackground('offscreen-error', {
        error: error instanceof Error ? error.message : String(error)
    });
}

function clearChunkState() {
    chunkBuffers = [];
    chunkSampleCount = 0;
}

function mergeFloat32Chunks(chunks, totalLength) {
    const merged = new Float32Array(totalLength);
    let offset = 0;

    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
    }

    return merged;
}

function encodeWav(samples, sampleRate) {
    const bytesPerSample = 2;
    const blockAlign = bytesPerSample;
    const buffer = new ArrayBuffer(44 + samples.length * bytesPerSample);
    const view = new DataView(buffer);

    function writeString(offset, value) {
        for (let i = 0; i < value.length; i += 1) {
            view.setUint8(offset + i, value.charCodeAt(i));
        }
    }

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * bytesPerSample, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, samples.length * bytesPerSample, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i += 1) {
        const sample = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
    }

    return new Blob([buffer], { type: 'audio/wav' });
}

function buildWavBlob() {
    if (!audioContext || chunkSampleCount === 0) {
        return null;
    }

    const samples = mergeFloat32Chunks(chunkBuffers, chunkSampleCount);
    clearChunkState();
    return encodeWav(samples, audioContext.sampleRate);
}

async function cleanupCapture() {
    stopRequested = true;

    if (flushIntervalId) {
        clearInterval(flushIntervalId);
        flushIntervalId = null;
    }

    if (processorNode) {
        processorNode.disconnect();
        processorNode.onaudioprocess = null;
        processorNode = null;
    }

    if (sourceNode) {
        sourceNode.disconnect();
        sourceNode = null;
    }

    if (keepAliveNode) {
        keepAliveNode.disconnect();
        keepAliveNode = null;
    }

    if (mediaStream) {
        mediaStream.getTracks().forEach((track) => track.stop());
        mediaStream = null;
    }

    if (audioContext) {
        await audioContext.close();
        audioContext = null;
    }

    clearChunkState();
}

async function transcribeChunk(blob) {
    if (!currentSettings || !currentSettings.backendUrl) {
        throw new Error('缺少本地服务地址');
    }

    if (!blob || blob.size === 0) {
        return;
    }

    const formData = new FormData();
    formData.append('audio', new File([blob], 'chunk.wav', { type: 'audio/wav' }));
    formData.append('language', currentSettings.language || 'zh');
    formData.append('prompt', currentSettings.prompt || '');

    const backendUrl = currentSettings.backendUrl.replace(/\/$/, '');
    const response = await fetch(`${backendUrl}/transcribe`, {
        method: 'POST',
        body: formData
    });

    if (!response.ok) {
        const rawText = await response.text();
        let errorMessage = rawText;

        try {
            const parsed = JSON.parse(rawText);
            errorMessage = parsed.error
                ? `${parsed.error_type || 'Error'}: ${parsed.error}`
                : rawText;
        } catch (error) {
            // 保留原始文本
        }

        throw new Error(`本地转写失败: ${response.status} ${errorMessage}`);
    }

    const data = await response.json();
    const text = (data.text || '').trim();
    if (text) {
        await sendToBackground('offscreen-transcript', {
            text,
            segments: data.segments || []
        });
    }
}

function enqueueUpload(blob) {
    uploadQueue = uploadQueue
        .then(() => transcribeChunk(blob))
        .catch((error) => sendError(error));
}

function flushChunk() {
    if (stopRequested || chunkSampleCount === 0) {
        return;
    }

    const wavBlob = buildWavBlob();
    if (wavBlob) {
        enqueueUpload(wavBlob);
    }
}

async function startCapture(payload) {
    await cleanupCapture();
    stopRequested = false;
    currentSettings = payload.settings;

    await sendStatus('正在初始化标签页音频流');

    mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
            mandatory: {
                chromeMediaSource: 'tab',
                chromeMediaSourceId: payload.streamId
            }
        },
        video: false
    });

    audioContext = new AudioContext();
    await audioContext.resume();

    sourceNode = audioContext.createMediaStreamSource(mediaStream);
    keepAliveNode = audioContext.createGain();
    keepAliveNode.gain.value = 0;
    processorNode = audioContext.createScriptProcessor(4096, 1, 1);

    processorNode.onaudioprocess = (event) => {
        if (stopRequested) {
            return;
        }

        const input = event.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        chunkBuffers.push(copy);
        chunkSampleCount += copy.length;
    };

    sourceNode.connect(processorNode);
    processorNode.connect(keepAliveNode);
    keepAliveNode.connect(audioContext.destination);

    flushIntervalId = setInterval(() => {
        flushChunk();
    }, currentSettings.chunkMs || 8000);

    await sendStatus('已开始捕获标签页音频');
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.target !== 'offscreen') {
        return undefined;
    }

    (async () => {
        if (message.type === 'offscreen-start') {
            await startCapture(message.payload);
            sendResponse({ ok: true });
            return;
        }

        if (message.type === 'offscreen-stop') {
            flushChunk();
            await cleanupCapture();
            sendResponse({ ok: true });
            return;
        }

        sendResponse({ ok: false, error: 'unknown_offscreen_message' });
    })().catch(async (error) => {
        await sendError(error);
        sendResponse({ ok: false, error: error.message });
    });

    return true;
});
