function safeCount(selector) {
    try {
        return document.querySelectorAll(selector).length;
    } catch (error) {
        return 0;
    }
}

function describeMediaElement(element) {
    if (!element) {
        return '';
    }

    const tag = element.tagName ? element.tagName.toLowerCase() : 'unknown';
    const source = element.currentSrc || element.src || '';
    return source ? `${tag}: ${source}` : `${tag} (可能由 MSE/Blob 驱动)`;
}

function findMediaElement() {
    const directMedia = Array.from(document.querySelectorAll('audio, video'));
    for (const element of directMedia) {
        if (element.currentSrc || element.src || element.readyState > 0) {
            return element;
        }
    }

    const playerSelectors = [
        '#bilibili-player video',
        '.video-js video',
        '.plyr video',
        '.jwplayer video',
        '.flowplayer video',
        '#player video',
        '.player video'
    ];

    for (const selector of playerSelectors) {
        const nested = document.querySelector(selector);
        if (nested) {
            return nested;
        }
    }

    return null;
}

function inspectPage() {
    const mediaElement = findMediaElement();
    return {
        summary: {
            title: document.title,
            url: location.href,
            videoCount: safeCount('video'),
            audioCount: safeCount('audio'),
            iframeCount: safeCount('iframe'),
            selectedMedia: describeMediaElement(mediaElement)
        }
    };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'inspectPage') {
        sendResponse(inspectPage());
        return;
    }

    sendResponse({ ok: false, error: 'unknown_action' });
});
