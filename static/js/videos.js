// ==========================================
// 4. Match Analysis & Videos
// ==========================================

let videoSectionsState = [];
let activeVideoNotesSectionId = null;
let teamResourceSectionsState = [];
let activeTeamResourceNotesSectionId = null;
let activeNotesScope = 'video';
let sectionDragState = null;
let videoCardDragState = null;
const FRAME_ANALYSIS_FPS = 30;
const FRAME_ANALYSIS_ORIENTATION_KEY = 'vbt_frame_analysis_orientation';
const frameAnalysisState = {
    mode: 'none',
    localObjectUrl: '',
    youtubePlayer: null,
    youtubeApiReady: false,
    youtubeApiPromise: null,
    viewerScale: 100,
    viewerOrientation: 'landscape',
};

function getYouTubeVideoId(url) {
    return parseYouTubeResource(url).videoId;
}

function parseYouTubeResource(url) {
    let rawUrl = String(url || '').trim();
    if (!rawUrl) {
        return { kind: null, videoId: null, playlistId: null };
    }
    if (!rawUrl.includes('://') && /^(www\.youtube\.com|youtube\.com|m\.youtube\.com|youtu\.be)\//.test(rawUrl)) {
        rawUrl = `https://${rawUrl}`;
    }

    let videoId = null;
    let playlistId = null;

    try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.toLowerCase();
        const isYouTubeHost = host.endsWith('youtube.com') || host.endsWith('youtu.be') || host.endsWith('youtube-nocookie.com');
        if (!isYouTubeHost) {
            return { kind: null, videoId: null, playlistId: null };
        }

        playlistId = parsed.searchParams.get('list') || null;
        if (host.endsWith('youtu.be')) {
            videoId = parsed.pathname.replace(/^\/+/, '').split('/')[0] || null;
        } else if (parsed.pathname.includes('/embed/')) {
            videoId = parsed.pathname.split('/embed/')[1]?.split('/')[0] || null;
        } else {
            videoId = parsed.searchParams.get('v') || null;
        }
    } catch (error) {
        const videoMatch = rawUrl.match(/^.*(youtu\.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=)([^#&?]*).*/);
        const playlistMatch = rawUrl.match(/[?&]list=([^#&?]+)/);
        videoId = (videoMatch && videoMatch[2] && videoMatch[2].length === 11) ? videoMatch[2] : null;
        playlistId = playlistMatch && playlistMatch[1] ? playlistMatch[1] : null;
    }

    if (videoId && videoId.length !== 11) videoId = null;
    if (!playlistId) playlistId = null;

    return {
        kind: playlistId ? 'playlist' : (videoId ? 'video' : null),
        videoId,
        playlistId,
    };
}

function getFrameAnalysisElements() {
    return {
        fileInput: document.getElementById('frame-analysis-file'),
        urlInput: document.getElementById('frame-analysis-url'),
        empty: document.getElementById('frame-analysis-empty'),
        status: document.getElementById('frame-analysis-status'),
        video: document.getElementById('frame-analysis-video'),
        youtube: document.getElementById('frame-analysis-youtube'),
        viewer: document.getElementById('frame-analysis-viewer'),
        scaleInput: document.getElementById('frame-analysis-scale'),
        scaleValue: document.getElementById('frame-analysis-scale-value'),
        orientationButton: document.getElementById('frame-analysis-orientation-btn'),
    };
}

function getDefaultFrameAnalysisOrientation() {
    return window.matchMedia('(max-width: 768px)').matches ? 'portrait' : 'landscape';
}

function readFrameAnalysisOrientationPreference() {
    const saved = localStorage.getItem(FRAME_ANALYSIS_ORIENTATION_KEY);
    return saved === 'portrait' || saved === 'landscape' ? saved : '';
}

function applyFrameAnalysisOrientation(orientation) {
    const { viewer, orientationButton } = getFrameAnalysisElements();
    const normalized = orientation === 'portrait' ? 'portrait' : 'landscape';
    frameAnalysisState.viewerOrientation = normalized;
    if (viewer) {
        viewer.classList.toggle('is-portrait', normalized === 'portrait');
        viewer.classList.toggle('is-landscape', normalized === 'landscape');
    }
    if (orientationButton) {
        orientationButton.textContent = normalized === 'portrait' ? '切換為橫式' : '切換為直式';
        orientationButton.setAttribute('aria-label', normalized === 'portrait' ? '切換為橫式' : '切換為直式');
        orientationButton.title = normalized === 'portrait' ? '目前為直式' : '目前為橫式';
    }
}

function syncFrameAnalysisOrientation(force = false) {
    const preferred = readFrameAnalysisOrientationPreference();
    if (preferred && !force) {
        applyFrameAnalysisOrientation(preferred);
        return;
    }
    applyFrameAnalysisOrientation(getDefaultFrameAnalysisOrientation());
}

function setFrameAnalysisOrientation(orientation, savePreference = true) {
    applyFrameAnalysisOrientation(orientation);
    if (savePreference) {
        localStorage.setItem(FRAME_ANALYSIS_ORIENTATION_KEY, frameAnalysisState.viewerOrientation);
    }
}

function toggleFrameAnalysisOrientation() {
    const nextOrientation = frameAnalysisState.viewerOrientation === 'portrait' ? 'landscape' : 'portrait';
    setFrameAnalysisOrientation(nextOrientation, true);
}

function applyFrameAnalysisViewerScale(scalePercent) {
    const { viewer, scaleInput, scaleValue } = getFrameAnalysisElements();
    const nextScale = Math.max(70, Math.min(100, Number(scalePercent) || 100));
    frameAnalysisState.viewerScale = nextScale;
    if (viewer) viewer.style.setProperty('--frame-analysis-viewer-width', `${nextScale}%`);
    if (scaleInput) scaleInput.value = String(nextScale);
    if (scaleValue) scaleValue.textContent = `${nextScale}%`;
}

function setFrameAnalysisViewerScale(scalePercent) {
    applyFrameAnalysisViewerScale(scalePercent);
}

function formatFrameAnalysisTime(seconds) {
    const safeSeconds = Math.max(0, Number(seconds) || 0);
    const hours = Math.floor(safeSeconds / 3600);
    const minutes = Math.floor((safeSeconds % 3600) / 60);
    const wholeSeconds = Math.floor(safeSeconds % 60);
    const fraction = Math.round((safeSeconds % 1) * 100);
    const base = `${String(minutes).padStart(hours ? 2 : 1, '0')}:${String(wholeSeconds).padStart(2, '0')}.${String(fraction).padStart(2, '0')}`;
    return hours ? `${hours}:${base}` : base;
}

function updateFrameAnalysisStatus() {
    const { status, video } = getFrameAnalysisElements();
    if (!status) return;
    syncFrameAnalysisToggleButton();

    if (frameAnalysisState.mode === 'local' && video) {
        const duration = Number.isFinite(video.duration) ? video.duration : 0;
        const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        const stateLabel = video.paused ? '暫停中' : '播放中';
        status.textContent = `本機影片｜${stateLabel}｜${formatFrameAnalysisTime(current)} / ${duration ? formatFrameAnalysisTime(duration) : '--:--.--'}`;
        return;
    }

    if (frameAnalysisState.mode === 'youtube' && frameAnalysisState.youtubePlayer && frameAnalysisState.youtubeApiReady) {
        const player = frameAnalysisState.youtubePlayer;
        const current = Number(player.getCurrentTime?.() || 0);
        const duration = Number(player.getDuration?.() || 0);
        const playerState = Number(player.getPlayerState?.());
        const stateLabel = playerState === 1 ? '播放中' : '暫停中';
        status.textContent = `YouTube｜${stateLabel}｜${formatFrameAnalysisTime(current)} / ${duration ? formatFrameAnalysisTime(duration) : '--:--.--'}`;
        return;
    }

    status.textContent = '尚未載入影片';
}

function isFrameAnalysisPlaying() {
    const { video } = getFrameAnalysisElements();
    if (frameAnalysisState.mode === 'local' && video) return !video.paused;
    if (frameAnalysisState.mode === 'youtube' && frameAnalysisState.youtubePlayer) {
        return Number(frameAnalysisState.youtubePlayer.getPlayerState?.()) === 1;
    }
    return false;
}

function syncFrameAnalysisToggleButton() {
    const toggleButton = document.getElementById('frame-analysis-play-toggle');
    if (!toggleButton) return;
    const icon = toggleButton.querySelector('i');
    const label = toggleButton.querySelector('span');
    const isPlaying = isFrameAnalysisPlaying();

    toggleButton.title = isPlaying ? '暫停' : '播放';
    toggleButton.setAttribute('aria-label', isPlaying ? '暫停' : '播放');

    if (icon) {
        icon.classList.toggle('fa-play', !isPlaying);
        icon.classList.toggle('fa-pause', isPlaying);
    }
    if (label) {
        label.textContent = isPlaying ? '暫停' : '播放';
    }
}

function setFrameAnalysisMode(mode) {
    const { empty, video, youtube } = getFrameAnalysisElements();
    frameAnalysisState.mode = mode;
    if (empty) empty.style.display = mode === 'none' ? 'flex' : 'none';
    if (video) {
        video.style.display = mode === 'local' ? 'block' : 'none';
    }
    if (youtube) {
        youtube.style.display = mode === 'youtube' ? 'block' : 'none';
    }
    updateFrameAnalysisStatus();
}

function cleanupFrameAnalysisLocalVideo() {
    const { video, fileInput } = getFrameAnalysisElements();
    if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
    }
    if (frameAnalysisState.localObjectUrl) {
        URL.revokeObjectURL(frameAnalysisState.localObjectUrl);
        frameAnalysisState.localObjectUrl = '';
    }
    if (fileInput) fileInput.value = '';
}

function stopFrameAnalysisYouTube() {
    if (!frameAnalysisState.youtubePlayer) return;
    try {
        frameAnalysisState.youtubePlayer.pauseVideo?.();
        frameAnalysisState.youtubePlayer.stopVideo?.();
        frameAnalysisState.youtubePlayer.destroy?.();
    } catch (error) {
        console.error('Failed to stop YouTube frame analysis player', error);
    } finally {
        frameAnalysisState.youtubePlayer = null;
    }
}

function resetFrameAnalysisPlayback(nextMode = 'none') {
    if (nextMode !== 'local') cleanupFrameAnalysisLocalVideo();
    if (nextMode !== 'youtube') stopFrameAnalysisYouTube();
    setFrameAnalysisMode(nextMode);
}

function attachFrameAnalysisVideoEvents() {
    const { video } = getFrameAnalysisElements();
    if (!video || video.dataset.bound === 'true') return;
    video.dataset.bound = 'true';
    ['loadedmetadata', 'play', 'pause', 'timeupdate', 'seeked', 'ended'].forEach((eventName) => {
        video.addEventListener(eventName, updateFrameAnalysisStatus);
    });
}

function loadFrameAnalysisLocalVideo(file) {
    const { video, empty, urlInput } = getFrameAnalysisElements();
    if (!video || !file) return;
    cleanupFrameAnalysisLocalVideo();
    resetFrameAnalysisPlayback('local');
    if (urlInput) urlInput.value = '';
    if (empty) empty.style.display = 'none';
    frameAnalysisState.localObjectUrl = URL.createObjectURL(file);
    video.src = frameAnalysisState.localObjectUrl;
    video.currentTime = 0;
    video.load();
    setFrameAnalysisMode('local');
    updateFrameAnalysisStatus();
}

function handleFrameAnalysisFileChange(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    loadFrameAnalysisLocalVideo(file);
}

function ensureYouTubeIframeApi() {
    if (window.YT && typeof window.YT.Player === 'function') {
        frameAnalysisState.youtubeApiReady = true;
        return Promise.resolve();
    }

    if (frameAnalysisState.youtubeApiPromise) return frameAnalysisState.youtubeApiPromise;

    frameAnalysisState.youtubeApiPromise = new Promise((resolve) => {
        const previousReady = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
            frameAnalysisState.youtubeApiReady = true;
            if (typeof previousReady === 'function') previousReady();
            resolve();
        };
        if (!document.querySelector('script[data-youtube-iframe-api="true"]')) {
            const script = document.createElement('script');
            script.src = 'https://www.youtube.com/iframe_api';
            script.async = true;
            script.dataset.youtubeIframeApi = 'true';
            document.head.appendChild(script);
        }
    });

    return frameAnalysisState.youtubeApiPromise;
}

async function loadFrameAnalysisYouTube() {
    const { urlInput, youtube, empty } = getFrameAnalysisElements();
    const url = urlInput ? urlInput.value.trim() : '';
    const videoId = getYouTubeVideoId(url);
    if (!videoId) {
        showToast('請輸入有效的 YouTube 連結。', 'error');
        return;
    }

    resetFrameAnalysisPlayback('youtube');
    await ensureYouTubeIframeApi();
    if (!youtube) return;
    if (empty) empty.style.display = 'none';
    youtube.innerHTML = '<div id="frame-analysis-youtube-player"></div>';

    frameAnalysisState.youtubePlayer = new window.YT.Player('frame-analysis-youtube-player', {
        videoId,
        playerVars: {
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
        },
        events: {
            onReady: () => {
                setFrameAnalysisMode('youtube');
                updateFrameAnalysisStatus();
            },
            onStateChange: updateFrameAnalysisStatus,
        },
    });
}

function getFrameAnalysisCurrentTime() {
    const { video } = getFrameAnalysisElements();
    if (frameAnalysisState.mode === 'local' && video) return Number(video.currentTime || 0);
    if (frameAnalysisState.mode === 'youtube' && frameAnalysisState.youtubePlayer) {
        return Number(frameAnalysisState.youtubePlayer.getCurrentTime?.() || 0);
    }
    return 0;
}

function getFrameAnalysisDuration() {
    const { video } = getFrameAnalysisElements();
    if (frameAnalysisState.mode === 'local' && video) return Number.isFinite(video.duration) ? video.duration : 0;
    if (frameAnalysisState.mode === 'youtube' && frameAnalysisState.youtubePlayer) {
        return Number(frameAnalysisState.youtubePlayer.getDuration?.() || 0);
    }
    return 0;
}

function seekFrameAnalysisTo(timeInSeconds) {
    const nextTime = Math.max(0, Math.min(getFrameAnalysisDuration() || Number.MAX_SAFE_INTEGER, Number(timeInSeconds) || 0));
    const { video } = getFrameAnalysisElements();

    if (frameAnalysisState.mode === 'local' && video) {
        video.currentTime = nextTime;
        updateFrameAnalysisStatus();
        return;
    }

    if (frameAnalysisState.mode === 'youtube' && frameAnalysisState.youtubePlayer) {
        frameAnalysisState.youtubePlayer.seekTo(nextTime, true);
        updateFrameAnalysisStatus();
    }
}

function playFrameAnalysisVideo() {
    const { video } = getFrameAnalysisElements();
    if (frameAnalysisState.mode === 'local' && video) {
        video.play().catch((error) => console.error('Failed to play local frame analysis video', error));
        return;
    }
    if (frameAnalysisState.mode === 'youtube' && frameAnalysisState.youtubePlayer) {
        frameAnalysisState.youtubePlayer.playVideo?.();
        updateFrameAnalysisStatus();
    }
}

function pauseFrameAnalysisVideo() {
    const { video } = getFrameAnalysisElements();
    if (frameAnalysisState.mode === 'local' && video) {
        video.pause();
        updateFrameAnalysisStatus();
        return;
    }
    if (frameAnalysisState.mode === 'youtube' && frameAnalysisState.youtubePlayer) {
        frameAnalysisState.youtubePlayer.pauseVideo?.();
        updateFrameAnalysisStatus();
    }
}

function toggleFrameAnalysisPlayback() {
    if (isFrameAnalysisPlaying()) {
        pauseFrameAnalysisVideo();
        return;
    }
    playFrameAnalysisVideo();
}

function stepFrameAnalysisFrame(direction) {
    const frameOffset = (Number(direction) || 0) / FRAME_ANALYSIS_FPS;
    pauseFrameAnalysisVideo();
    seekFrameAnalysisTo(getFrameAnalysisCurrentTime() + frameOffset);
}

function adjustFrameAnalysisTime(deltaSeconds) {
    seekFrameAnalysisTo(getFrameAnalysisCurrentTime() + (Number(deltaSeconds) || 0));
}

function initFrameAnalysisDashboard() {
    const { fileInput } = getFrameAnalysisElements();
    attachFrameAnalysisVideoEvents();
    if (fileInput && fileInput.dataset.bound !== 'true') {
        fileInput.dataset.bound = 'true';
        fileInput.addEventListener('change', handleFrameAnalysisFileChange);
    }
    syncFrameAnalysisOrientation();
    applyFrameAnalysisViewerScale(frameAnalysisState.viewerScale);
    setFrameAnalysisMode('none');
}

function getVideoImprovementElements() {
    return {
        receive: document.getElementById('video-improvement-receive'),
        set: document.getElementById('video-improvement-set'),
        spike: document.getElementById('video-improvement-spike'),
        serve: document.getElementById('video-improvement-serve'),
        other: document.getElementById('video-improvement-other'),
        status: document.getElementById('video-improvement-status'),
        saveButton: document.getElementById('video-improvement-save-btn'),
        count: document.getElementById('frame-analysis-notes-count'),
    };
}

function setVideoImprovementStatus(message) {
    const { status } = getVideoImprovementElements();
    if (status) status.textContent = message;
}

function normalizeVideoImprovementPanelText() {
    const elements = getVideoImprovementElements();
    if (elements.receive) {
        elements.receive.previousElementSibling.textContent = '接球';
        elements.receive.placeholder = '例如：接發時肩膀容易歪掉會接歪';
    }
    if (elements.set) {
        elements.set.previousElementSibling.textContent = '舉球';
        elements.set.placeholder = '例如：出手點太低導致球太流';
    }
    if (elements.spike) {
        elements.spike.previousElementSibling.textContent = '扣球';
        elements.spike.placeholder = '例如：手沒有伸直擊中球';
    }
    if (elements.serve) {
        elements.serve.previousElementSibling.textContent = '發球';
        elements.serve.placeholder = '例如：拋球位置要再右邊再往前一點';
    }
    if (elements.other) {
        elements.other.previousElementSibling.textContent = '其他';
        elements.other.placeholder = '例如：步伐、溝通、判斷或其他想補充的記錄。';
    }
    if (elements.saveButton) elements.saveButton.textContent = '儲存筆記';
}

function updateFrameAnalysisNotesCount(goals = {}) {
    const { count } = getVideoImprovementElements();
    if (!count) return;
    const filled = ['receive', 'set', 'spike', 'serve', 'other'].filter((key) => String(goals?.[key] || '').trim()).length;
    count.textContent = String(filled);
}

function applyVideoImprovementGoals(goals = {}) {
    const elements = getVideoImprovementElements();
    if (elements.receive) elements.receive.value = goals.receive || '';
    if (elements.set) elements.set.value = goals.set || '';
    if (elements.spike) elements.spike.value = goals.spike || '';
    if (elements.serve) elements.serve.value = goals.serve || '';
    if (elements.other) elements.other.value = goals.other || '';
    updateFrameAnalysisNotesCount(goals);
}

function updateVideoImprovementEditability() {
    const canEdit = !!getCurrentUsername();
    const { receive, set, spike, serve, other, saveButton } = getVideoImprovementElements();
    [receive, set, spike, serve, other].forEach((field) => {
        if (!field) return;
        field.disabled = !canEdit;
        field.readOnly = !canEdit;
    });
    if (saveButton) saveButton.disabled = !canEdit;
}

async function loadVideoImprovementGoals() {
    const viewerUsername = getCurrentUsername();
    if (!viewerUsername) {
        applyVideoImprovementGoals({});
        setVideoImprovementStatus('登入後可儲存自己的筆記。');
        return;
    }

    updateVideoImprovementEditability();
    setVideoImprovementStatus('載入中...');

    try {
        const params = new URLSearchParams({
            viewer_username: viewerUsername,
            username: viewerUsername,
        });
        const response = await fetch(`/api/video_improvement_goals?${params.toString()}`);
        const data = await response.json();
        if (!response.ok) {
            setVideoImprovementStatus(data.error || '載入失敗');
            return;
        }
        applyVideoImprovementGoals(data.goals || {});
        setVideoImprovementStatus('');
        updateVideoImprovementEditability();
    } catch (error) {
        console.error('Failed to load video improvement goals', error);
        setVideoImprovementStatus('載入失敗');
    }
}

async function saveVideoImprovementGoals() {
    const username = getCurrentUsername();
    if (!username) {
        showToast('請先登入。', 'error');
        return;
    }

    const { receive, set, spike, serve, other } = getVideoImprovementElements();
    setVideoImprovementStatus('儲存中...');

    try {
        const response = await fetch('/api/video_improvement_goals', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username,
                receive: receive ? receive.value.trim() : '',
                set: set ? set.value.trim() : '',
                spike: spike ? spike.value.trim() : '',
                serve: serve ? serve.value.trim() : '',
                other: other ? other.value.trim() : '',
            }),
        });
        const data = await response.json();
        if (!response.ok) {
            setVideoImprovementStatus(data.error || '儲存失敗');
            return;
        }
        updateFrameAnalysisNotesCount({
            receive: receive ? receive.value.trim() : '',
            set: set ? set.value.trim() : '',
            spike: spike ? spike.value.trim() : '',
            serve: serve ? serve.value.trim() : '',
            other: other ? other.value.trim() : '',
        });
        const updatedAt = data.goals?.updated_at ? `，上次儲存 ${String(data.goals.updated_at).replace('T', ' ')}` : '';
        setVideoImprovementStatus(`已儲存自己的筆記${updatedAt}`);
    } catch (error) {
        console.error('Failed to save video improvement goals', error);
        setVideoImprovementStatus('儲存失敗');
    }
}

function initVideoImprovementPanel() {
    normalizeVideoImprovementPanelText();
    updateVideoImprovementEditability();
    loadVideoImprovementGoals();
}

function openFrameAnalysisNotesModal() {
    const modal = document.getElementById('frame-analysis-notes-modal');
    if (!modal) return;
    normalizeVideoImprovementPanelText();
    updateVideoImprovementEditability();
    loadVideoImprovementGoals();
    modal.style.display = 'flex';
}

function closeFrameAnalysisNotesModal() {
    const modal = document.getElementById('frame-analysis-notes-modal');
    if (modal) modal.style.display = 'none';
}

function buildSectionReorderHandle(scope, sectionId) {
    if (!isCaptainRole()) return '';
    return `
        <button
            type="button"
            class="section-reorder-handle"
            draggable="true"
            title="拖曳調整順序"
            ondragstart="handleSectionDragStart(event, '${scope}', '${sectionId}')"
            ondragend="handleSectionDragEnd()"
        >
            <i class="fas fa-grip-vertical"></i>
        </button>
    `;
}

function buildSectionCardDndAttrs(scope, sectionId) {
    if (!isCaptainRole()) return '';
    return `ondragover="handleSectionDragOver(event, '${scope}', '${sectionId}')" ondrop="handleSectionDrop(event, '${scope}', '${sectionId}')" ondragleave="handleSectionDragLeave(event)"`;
}

function buildSectionRenameButton(scope, sectionId, currentTitle) {
    if (!isCaptainRole()) return '';
    const encodedTitle = encodeURIComponent(String(currentTitle || ''));
    return `
        <button
            type="button"
            class="video-section-card__icon-btn"
            title="更改 session 名稱"
            onclick="renameSection('${scope}', '${sectionId}', decodeURIComponent('${encodedTitle}'))"
        >
            <i class="fas fa-pen"></i>
        </button>
    `;
}

function updateVideoSectionSelect() {
    const select = document.getElementById('video-section-select');
    if (!select) return;
    const sections = Array.isArray(videoSectionsState) ? videoSectionsState : [];
    if (!sections.length) {
        select.innerHTML = '<option value="">請先建立分類</option>';
        return;
    }
    select.innerHTML = '<option value="">選擇分類</option>' + sections.map((section) => `
        <option value="${section.id}">${escapeHtml(section.title)}</option>
    `).join('');
}

function renderVideoThumbnailCard(video, sectionId) {
    const resource = parseYouTubeResource(video.url);
    const isPlaylist = resource.kind === 'playlist';
    const thumbnailUrl = resource.videoId ? `https://img.youtube.com/vi/${resource.videoId}/mqdefault.jpg` : '';
    const title = video.title && video.title.trim()
        ? video.title.trim()
        : (isPlaylist ? 'YouTube 播放清單' : '比賽影片');
    const previewClass = `video-preview${isPlaylist ? ' video-preview--playlist' : ''}`;
    const preview = thumbnailUrl
        ? `<div class="${previewClass}" style="background-image: url('${thumbnailUrl}'); height: 160px; background-size: cover;">
                <span class="video-preview__badge">${isPlaylist ? '播放清單' : '影片'}</span>
           </div>`
        : `<div class="${previewClass}" style="height: 160px;">
                <span class="video-preview__badge">${isPlaylist ? '播放清單' : '影片'}</span>
                <span class="play-label">${isPlaylist ? '開啟播放清單' : '開啟影片'}</span>
           </div>`;
    const urlLabel = isPlaylist ? 'YouTube 播放清單' : 'YouTube 影片';
    const dragAttrs = isCaptainRole()
        ? `draggable="true" ondragstart="handleVideoCardDragStart(event, ${video.id}, ${sectionId})" ondragend="handleVideoCardDragEnd()" ondragover="handleVideoCardDragOver(event, ${video.id}, ${sectionId})" ondrop="handleVideoCardDrop(event, ${video.id}, ${sectionId})" ondragleave="handleVideoCardDragLeave(event)"`
        : '';
    return `
        <div class="video-card" data-video-id="${video.id}" data-section-id="${sectionId}" ${dragAttrs}>
            <button class="delete-btn" onclick="deleteVideoItem(${video.id}, ${sectionId})">刪除</button>
            <a href="${escapeHtml(video.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration: none; color: inherit;">
                ${preview}
                <div class="video-info">
                    <h5>${escapeHtml(title)}</h5>
                    <p>${escapeHtml(urlLabel)}</p>
                </div>
            </a>
        </div>
    `;
}

function renderVideoSections() {
    const container = document.getElementById('video-sections-container');
    if (!container) return;
    const sections = Array.isArray(videoSectionsState) ? videoSectionsState : [];
    if (!sections.length) {
        container.innerHTML = '<div class="card"><p style="color:#7b8c9b; margin:0;">目前還沒有比賽分類，請先在上方建立分類。</p></div>';
        updateVideoSectionSelect();
        return;
    }

    container.innerHTML = sections.map((section) => `
        <div class="video-section-card" data-section-scope="video" data-section-id="${section.id}" ${buildSectionCardDndAttrs('video', section.id)}>
            <div class="video-section-card__header">
                <div class="video-section-card__title">
                    ${buildSectionReorderHandle('video', section.id)}
                    <h4>${escapeHtml(section.title)}</h4>
                    <button type="button" class="video-section-card__meta" onclick="openVideoNotesModal(${section.id})">
                        <i class="fas fa-file-alt"></i>
                        <span>筆記</span>
                        <small>${Array.isArray(section.notes) ? section.notes.length : 0}</small>
                    </button>
                </div>
                <div class="video-section-card__actions">
                    ${buildSectionRenameButton('video', section.id, section.title)}
                    ${isCaptainRole() ? `<button type="button" class="video-section-card__delete" onclick="deleteVideoSection(${section.id})">刪除</button>` : ''}
                </div>
            </div>
            <div class="video-section-card__body">
                ${section.videos && section.videos.length
                    ? `<div class="video-section-card__scroller">${section.videos.map((video) => renderVideoThumbnailCard(video, section.id)).join('')}</div>`
                    : '<div class="video-section-card__empty">這個分類目前沒有影片或播放清單。</div>'}
            </div>
        </div>
    `).join('');
    updateVideoSectionSelect();
}

async function loadVideoSections() {
    try {
        const response = await fetch('/api/video_sections');
        videoSectionsState = await response.json();
        renderVideoSections();
    } catch (error) {
        console.error('Failed to load video sections', error);
    }
}

function updateTeamResourceSectionSelect() {
    const select = document.getElementById('team-resource-section-select');
    if (!select) return;
    const sections = Array.isArray(teamResourceSectionsState) ? teamResourceSectionsState : [];
    if (!sections.length) {
        select.innerHTML = '<option value="">請先建立資料分類</option>';
        return;
    }
    select.innerHTML = '<option value="">選擇資料分類</option>' + sections.map((section) => `
        <option value="${section.id}">${escapeHtml(section.title)}</option>
    `).join('');
}

function renderTeamResourceSections() {
    const container = document.getElementById('team-resource-sections-container');
    if (!container) return;
    const sections = Array.isArray(teamResourceSectionsState) ? teamResourceSectionsState : [];
    if (!sections.length) {
        container.innerHTML = '<div class="card"><p style="color:#7b8c9b; margin:0;">目前還沒有球隊資料，隊長可以先建立分類並加入 Google 文件、Google 表單或 Notion 連結。</p></div>';
        updateTeamResourceSectionSelect();
        return;
    }

    container.innerHTML = sections.map((section) => `
        <div class="video-section-card" data-section-scope="team_resource" data-section-id="${section.id}" ${buildSectionCardDndAttrs('team_resource', section.id)}>
            <div class="video-section-card__header">
                <div class="video-section-card__title">
                    ${buildSectionReorderHandle('team_resource', section.id)}
                    <h4>${escapeHtml(section.title)}</h4>
                    <button type="button" class="video-section-card__meta" onclick="openTeamResourceNotesModal('${section.id}')">
                        <i class="fas fa-file-alt"></i>
                        <span>筆記</span>
                        <small>${Array.isArray(section.notes) ? section.notes.length : 0}</small>
                    </button>
                    ${isCaptainRole() ? `<span class="resource-visibility-chip">${section.visibility === 'all' ? '隊長隊員可見' : '只有隊長可見'}</span>` : ''}
                </div>
                <div class="video-section-card__actions">
                    ${buildSectionRenameButton('team_resource', section.id, section.title)}
                    ${isCaptainRole() ? `<button type="button" class="video-section-card__delete" onclick="deleteTeamResourceSection('${section.id}')">刪除</button>` : ''}
                </div>
            </div>
            <div class="video-section-card__body">
                ${section.resources && section.resources.length
                    ? `<div class="video-section-card__scroller">${section.resources.map((item) => renderTeamResourceCard(item, section.id)).join('')}</div>`
                    : '<div class="video-section-card__empty">這個分類目前沒有檔案。</div>'}
            </div>
        </div>
    `).join('');
    updateTeamResourceSectionSelect();
}

async function loadTeamResources() {
    try {
        const response = await fetch('/api/team_resources');
        teamResourceSectionsState = await response.json();
        renderTeamResourceSections();
    } catch (error) {
        console.error('Failed to load team resources', error);
    }
}

async function createTeamResourceSection() {
    const input = document.getElementById('team-resource-section-title');
    const visibilityInput = document.getElementById('team-resource-section-visibility');
    const title = input ? input.value.trim() : '';
    const visibility = visibilityInput ? visibilityInput.value : 'captain';
    if (!title) {
        showToast('請輸入分類名稱。', 'error');
        return;
    }

    const response = await fetch('/api/team_resources/sections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, visibility }),
    });
    if (!response.ok) {
        showToast('建立分類失敗。', 'error');
        return;
    }

    if (input) input.value = '';
    if (visibilityInput) visibilityInput.value = 'captain';
    await loadTeamResources();
}

async function addTeamResourceItem() {
    const urlInput = document.getElementById('team-resource-url');
    const titleInput = document.getElementById('team-resource-title');
    const sectionSelect = document.getElementById('team-resource-section-select');
    const url = urlInput ? urlInput.value.trim() : '';
    const title = titleInput ? titleInput.value.trim() : '';
    const sectionId = sectionSelect ? sectionSelect.value : '';

    if (!sectionId) return showToast('請先選擇資料分類。', 'error');
    if (!url) return showToast('請先貼上 Google Docs、Google Sheets、Google Forms 或 Notion 連結。', 'error');

    const response = await fetch('/api/team_resources/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, title, section_id: sectionId }),
    });

    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        showToast(data.error || '新增資料失敗。', 'error');
        return;
    }

    if (urlInput) urlInput.value = '';
    if (titleInput) titleInput.value = '';
    await loadTeamResources();
}

async function deleteTeamResourceItem(itemId, sectionId) {
    if (!(await uiConfirm('刪除這個連結？原本的文件不會被刪掉。'))) return;
    const response = await fetch(`/api/team_resources/items/${itemId}`, { method: 'DELETE' });
    if (!response.ok) {
        showToast('刪除資料失敗。', 'error');
        return;
    }
    await loadTeamResources();
    if (activeTeamResourceNotesSectionId === sectionId) {
        openTeamResourceNotesModal(sectionId);
    }
}

async function deleteTeamResourceSection(sectionId) {
    if (!(await uiConfirm('刪除這個分類？裡面的連結和筆記也會一起刪除，原本的文件不受影響。'))) return;
    const response = await fetch(`/api/team_resources/sections/${sectionId}`, { method: 'DELETE' });
    if (!response.ok) {
        showToast('刪除資料分類失敗。', 'error');
        return;
    }
    if (activeTeamResourceNotesSectionId === sectionId) closeVideoNotesModal();
    await loadTeamResources();
}

async function renameSection(scope, sectionId, currentTitle) {
    if (!isCaptainRole()) return;
    const nextTitle = await uiPrompt('重新命名', { value: currentTitle || '', label: '分類名稱' });
    if (nextTitle === null) return;
    const title = nextTitle.trim();
    if (!title || title === String(currentTitle || '').trim()) return;

    const endpoint = scope === 'video'
        ? `/api/video_sections/${sectionId}`
        : `/api/team_resources/sections/${sectionId}`;

    const response = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
    });
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        showToast(data.error || '改名失敗。', 'error');
        return;
    }

    if (scope === 'video') await loadVideoSections();
    else await loadTeamResources();
}

function clearSectionDragIndicators() {
    document.querySelectorAll('.video-section-card.section-drop-before, .video-section-card.section-drop-after, .video-section-card.is-section-dragging').forEach((card) => {
        card.classList.remove('section-drop-before', 'section-drop-after', 'is-section-dragging');
    });
}

function handleSectionDragStart(event, scope, sectionId) {
    if (!isCaptainRole()) return;
    sectionDragState = { scope, sectionId: String(sectionId) };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', JSON.stringify(sectionDragState));
    const card = event.target.closest('.video-section-card');
    if (card) card.classList.add('is-section-dragging');
}

function handleSectionDragEnd() {
    sectionDragState = null;
    clearSectionDragIndicators();
}

function clearVideoCardDragIndicators() {
    document.querySelectorAll('.video-card.video-drop-before, .video-card.video-drop-after, .video-card.is-video-dragging').forEach((card) => {
        card.classList.remove('video-drop-before', 'video-drop-after', 'is-video-dragging');
    });
}

function handleVideoCardDragStart(event, videoId, sectionId) {
    if (!isCaptainRole()) return;
    videoCardDragState = { kind: 'video_card', videoId: Number(videoId), sectionId: Number(sectionId) };
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', JSON.stringify(videoCardDragState));
    const card = event.currentTarget;
    if (card) card.classList.add('is-video-dragging');
}

function handleVideoCardDragEnd() {
    videoCardDragState = null;
    clearVideoCardDragIndicators();
}

function handleVideoCardDragOver(event, targetVideoId, sectionId) {
    if (!isCaptainRole()) return;
    if (!videoCardDragState || videoCardDragState.kind !== 'video_card') return;
    if (videoCardDragState.sectionId !== Number(sectionId) || videoCardDragState.videoId === Number(targetVideoId)) return;
    event.preventDefault();
    event.stopPropagation();
    clearVideoCardDragIndicators();
    const card = event.currentTarget;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const before = event.clientX < rect.left + (rect.width / 2);
    card.classList.add(before ? 'video-drop-before' : 'video-drop-after');
}

function handleVideoCardDragLeave(event) {
    const card = event.currentTarget;
    const relatedTarget = event.relatedTarget;
    if (card && relatedTarget && card.contains(relatedTarget)) return;
    if (card) card.classList.remove('video-drop-before', 'video-drop-after');
}

function reorderVideoCardsInState(sectionId, draggedVideoId, targetVideoId, insertBefore) {
    const nextSections = videoSectionsState.map((section) => {
        if (Number(section.id) !== Number(sectionId)) return section;
        const nextVideos = [...(section.videos || [])];
        const fromIndex = nextVideos.findIndex((video) => Number(video.id) === Number(draggedVideoId));
        const targetIndex = nextVideos.findIndex((video) => Number(video.id) === Number(targetVideoId));
        if (fromIndex < 0 || targetIndex < 0) return section;
        const [moved] = nextVideos.splice(fromIndex, 1);
        let insertIndex = targetIndex;
        if (!insertBefore && fromIndex < targetIndex) insertIndex = targetIndex;
        else if (!insertBefore) insertIndex = targetIndex + 1;
        else if (insertBefore && fromIndex < targetIndex) insertIndex = targetIndex - 1;
        insertIndex = Math.max(0, Math.min(insertIndex, nextVideos.length));
        nextVideos.splice(insertIndex, 0, moved);
        return { ...section, videos: nextVideos };
    });
    videoSectionsState = nextSections;
    return nextSections;
}

async function persistVideoCardOrder(sectionId) {
    const section = videoSectionsState.find((item) => Number(item.id) === Number(sectionId));
    if (!section) return;
    const order = (section.videos || []).map((video) => video.id);
    const response = await fetch(`/api/video_sections/${sectionId}/videos/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order }),
    });
    if (!response.ok) throw new Error('Failed to reorder videos');
}

async function handleVideoCardDrop(event, targetVideoId, sectionId) {
    if (!isCaptainRole()) return;
    event.preventDefault();
    event.stopPropagation();
    try {
        const payload = JSON.parse(event.dataTransfer.getData('text/plain'));
        if (!payload || payload.kind !== 'video_card') return;
        if (Number(payload.sectionId) !== Number(sectionId) || Number(payload.videoId) === Number(targetVideoId)) return;
        const card = event.currentTarget;
        const rect = card.getBoundingClientRect();
        const insertBefore = event.clientX < rect.left + (rect.width / 2);
        reorderVideoCardsInState(sectionId, payload.videoId, targetVideoId, insertBefore);
        renderVideoSections();
        await persistVideoCardOrder(sectionId);
    } catch (error) {
        console.error('Failed to reorder video cards', error);
        await loadVideoSections();
    } finally {
        handleVideoCardDragEnd();
    }
}

function handleSectionDragOver(event, scope, sectionId) {
    if (!isCaptainRole()) return;
    event.preventDefault();
    const card = event.currentTarget;
    if (!card || !sectionDragState || sectionDragState.scope !== scope || sectionDragState.sectionId === String(sectionId)) return;
    clearSectionDragIndicators();
    const rect = card.getBoundingClientRect();
    const before = event.clientY < rect.top + (rect.height / 2);
    card.classList.add(before ? 'section-drop-before' : 'section-drop-after');
}

function handleSectionDragLeave(event) {
    const card = event.currentTarget;
    const relatedTarget = event.relatedTarget;
    if (card && relatedTarget && card.contains(relatedTarget)) return;
    if (card) card.classList.remove('section-drop-before', 'section-drop-after');
}

function reorderSectionState(scope, draggedId, targetId, insertBefore) {
    const sourceState = scope === 'video' ? videoSectionsState : teamResourceSectionsState;
    const nextState = [...sourceState];
    const fromIndex = nextState.findIndex((section) => String(section.id) === String(draggedId));
    const targetIndex = nextState.findIndex((section) => String(section.id) === String(targetId));
    if (fromIndex < 0 || targetIndex < 0) return null;
    const [moved] = nextState.splice(fromIndex, 1);
    let insertIndex = targetIndex;
    if (!insertBefore && fromIndex < targetIndex) insertIndex = targetIndex;
    else if (!insertBefore) insertIndex = targetIndex + 1;
    else if (insertBefore && fromIndex < targetIndex) insertIndex = targetIndex - 1;
    insertIndex = Math.max(0, Math.min(insertIndex, nextState.length));
    nextState.splice(insertIndex, 0, moved);
    if (scope === 'video') videoSectionsState = nextState;
    else teamResourceSectionsState = nextState;
    return nextState;
}

async function persistSectionOrder(scope, sections) {
    const endpoint = scope === 'video' ? '/api/video_sections/reorder' : '/api/team_resources/reorder';
    const order = (sections || []).map((section) => section.id);
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order }),
    });
    if (!response.ok) throw new Error(`Failed to reorder ${scope} sections`);
}

async function handleSectionDrop(event, scope, targetId) {
    if (!isCaptainRole()) return;
    event.preventDefault();
    const card = event.currentTarget;
    try {
        const payload = JSON.parse(event.dataTransfer.getData('text/plain'));
        if (!payload || payload.scope !== scope || String(payload.sectionId) === String(targetId)) return;
        const rect = card.getBoundingClientRect();
        const insertBefore = event.clientY < rect.top + (rect.height / 2);
        const nextState = reorderSectionState(scope, payload.sectionId, targetId, insertBefore);
        if (!nextState) return;
        if (scope === 'video') renderVideoSections();
        else renderTeamResourceSections();
        await persistSectionOrder(scope, nextState);
    } catch (error) {
        console.error('Failed to reorder sections', error);
        if (scope === 'video') await loadVideoSections();
        else await loadTeamResources();
    } finally {
        handleSectionDragEnd();
    }
}

async function createVideoSection() {
    const input = document.getElementById('video-section-title');
    const title = input ? input.value.trim() : '';
    if (!title) {
        showToast('請輸入分類名稱。', 'error');
        return;
    }

    const response = await fetch('/api/video_sections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
    });
    if (!response.ok) {
        showToast('建立分類失敗。', 'error');
        return;
    }

    if (input) input.value = '';
    await loadVideoSections();
}

async function addVideo() {
    const urlInput = document.getElementById('video-url');
    const titleInput = document.getElementById('video-title');
    const sectionSelect = document.getElementById('video-section-select');
    const url = urlInput ? urlInput.value.trim() : '';
    const title = titleInput ? titleInput.value.trim() : '';
    const sectionId = sectionSelect ? sectionSelect.value : '';

    if (!sectionId) return showToast('請先選擇一個分類。', 'error');
    if (!url) return showToast('請輸入 YouTube 影片或播放清單連結。', 'error');

    const response = await fetch('/add_video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, title, section_id: Number(sectionId) }),
    });

    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        showToast(data.error || '影片資料儲存失敗。', 'error');
        return;
    }

    if (urlInput) urlInput.value = '';
    if (titleInput) titleInput.value = '';
    await loadVideoSections();
}

async function deleteVideoItem(videoId, sectionId) {
    if (!(await uiConfirm('刪除這部影片？只是從網站移除，YouTube 上的影片還在。'))) return;
    try {
        const response = await fetch('/delete_video', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: videoId }),
        });
        if (!response.ok) {
            showToast('從資料庫刪除影片失敗。', 'error');
            return;
        }
        await loadVideoSections();
        if (activeVideoNotesSectionId === sectionId) {
            openVideoNotesModal(sectionId);
        }
    } catch (error) {
        console.error('Error deleting video:', error);
    }
}

async function deleteVideoSection(sectionId) {
    if (!(await uiConfirm('刪除這個分類？底下的影片連結和筆記也會一起刪除。'))) return;
    const response = await fetch(`/api/video_sections/${sectionId}`, { method: 'DELETE' });
    if (!response.ok) {
        showToast('刪除分類失敗。', 'error');
        return;
    }
    if (activeVideoNotesSectionId === sectionId) closeVideoNotesModal();
    await loadVideoSections();
}

function buildVideoNoteRow(note = {}) {
    if (activeNotesScope === 'team_resource') {
        return `
            <div class="video-note-row video-note-row--simple">
                <div class="video-note-row__top">
                    <button type="button" class="video-note-row__remove" onclick="removeVideoNoteRow(this)">移除</button>
                </div>
                <textarea class="video-note-content" placeholder="筆記">${escapeHtml(note.notes || '')}</textarea>
            </div>
        `;
    }
    return `
        <div class="video-note-row">
            <div class="video-note-row__top">
                <input type="text" class="video-note-match" placeholder="比賽名稱" value="${escapeHtml(note.match_name || '')}">
                <input type="text" class="video-note-score" placeholder="比分" value="${escapeHtml(note.score || '')}">
                <button type="button" class="video-note-row__remove" onclick="removeVideoNoteRow(this)">移除</button>
            </div>
            <textarea class="video-note-content" placeholder="筆記">${escapeHtml(note.notes || '')}</textarea>
        </div>
    `;
}

function addVideoNoteRow(note = {}) {
    const list = document.getElementById('video-notes-list');
    if (!list) return;
    list.insertAdjacentHTML('beforeend', buildVideoNoteRow(note));
    applyNotesModalMode();
}

function removeVideoNoteRow(button) {
    const row = button.closest('.video-note-row');
    if (row) row.remove();
}

function applyNotesModalMode() {
    const isTeamResource = activeNotesScope === 'team_resource';
    const readOnly = isTeamResource && !isCaptainRole();
    const addButton = document.querySelector('#video-notes-modal .video-notes-modal__toolbar .court-btn');
    const saveButton = document.querySelector('#video-notes-modal .video-notes-modal__actions .court-btn:last-child');
    const removeButtons = document.querySelectorAll('#video-notes-list .video-note-row__remove');
    const inputs = document.querySelectorAll('#video-notes-list .video-note-match, #video-notes-list .video-note-score, #video-notes-list .video-note-content');
    if (addButton) addButton.style.display = isTeamResource || readOnly ? 'none' : 'inline-flex';
    if (saveButton) saveButton.style.display = readOnly ? 'none' : 'inline-flex';
    removeButtons.forEach((button) => {
        button.style.display = isTeamResource || readOnly ? 'none' : 'inline-flex';
    });
    inputs.forEach((input) => {
        input.disabled = readOnly;
        if (input.tagName === 'TEXTAREA') {
            input.readOnly = readOnly;
        }
    });
}

function openNotesModal(titleText, notes) {
    const modal = document.getElementById('video-notes-modal');
    const title = document.getElementById('video-notes-modal-title');
    const list = document.getElementById('video-notes-list');
    if (!modal || !title || !list) return;

    title.textContent = titleText;
    list.innerHTML = '';
    const nextNotes = activeNotesScope === 'team_resource'
        ? [Array.isArray(notes) && notes.length ? notes[0] : {}]
        : (Array.isArray(notes) && notes.length ? notes : [{}]);
    nextNotes.forEach((note) => addVideoNoteRow(note));
    applyNotesModalMode();
    modal.style.display = 'flex';
}

function openVideoNotesModal(sectionId) {
    const section = videoSectionsState.find((item) => item.id === sectionId);
    if (!section) return;

    activeNotesScope = 'video';
    activeVideoNotesSectionId = sectionId;
    activeTeamResourceNotesSectionId = null;
    openNotesModal(section.title, section.notes);
}

function openTeamResourceNotesModal(sectionId) {
    const section = teamResourceSectionsState.find((item) => item.id === sectionId);
    if (!section) return;

    activeNotesScope = 'team_resource';
    activeTeamResourceNotesSectionId = sectionId;
    activeVideoNotesSectionId = null;
    openNotesModal(section.title, section.notes);
}

function closeVideoNotesModal() {
    const modal = document.getElementById('video-notes-modal');
    if (modal) modal.style.display = 'none';
    activeVideoNotesSectionId = null;
    activeTeamResourceNotesSectionId = null;
    activeNotesScope = 'video';
}

async function saveVideoNotes() {
    if (activeNotesScope === 'team_resource' && !isCaptainRole()) return;
    const currentScope = activeNotesScope;
    const targetId = currentScope === 'team_resource' ? activeTeamResourceNotesSectionId : activeVideoNotesSectionId;
    if (!targetId) return;
    const rows = Array.from(document.querySelectorAll('#video-notes-list .video-note-row'));
    const notes = rows.map((row) => ({
        match_name: currentScope === 'team_resource' ? '' : (row.querySelector('.video-note-match')?.value.trim() || ''),
        score: currentScope === 'team_resource' ? '' : (row.querySelector('.video-note-score')?.value.trim() || ''),
        notes: row.querySelector('.video-note-content')?.value.trim() || '',
    })).filter((item) => item.match_name || item.score || item.notes);

    const endpoint = currentScope === 'team_resource'
        ? `/api/team_resources/sections/${targetId}/notes`
        : `/api/video_sections/${targetId}/notes`;

    const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes }),
    });
    if (!response.ok) {
        showToast('儲存筆記失敗。', 'error');
        return;
    }

    closeVideoNotesModal();
    if (currentScope === 'team_resource') await loadTeamResources();
    else await loadVideoSections();
}

window.addEventListener('load', initFrameAnalysisDashboard);
window.addEventListener('load', initVideoImprovementPanel);
window.addEventListener('load', initCourtWeekdayFilters);
