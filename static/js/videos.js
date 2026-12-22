// ==========================================
// 資料 (videos, documents) and 動作分析 (frame-by-frame player)
// ==========================================

let videoSectionsState = [];
let teamResourceSectionsState = [];
let sectionDragState = null;
let videoCardDragState = null;
const FRAME_ANALYSIS_FPS = 30;
const frameAnalysisState = {
    mode: 'none', // none | local | youtube
    localObjectUrl: '', name: '', youtubePlayer: null, youtubeApiReady: false, youtubeApiPromise: null, rate: 1, timer: 0, seeking: false,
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
        } else if (/^\/(shorts|live)\//.test(parsed.pathname)) {
            videoId = parsed.pathname.split('/')[2] || null;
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

// ---- 動作分析: the player ----
function frameEl(name) {
    return document.getElementById(`frame-${name}`);
}

function formatFrameTime(seconds) {
    const total = Math.max(0, Math.round((Number(seconds) || 0) * 100));
    const pad = (value) => String(value).padStart(2, '0');
    const hours = Math.floor(total / 360000);
    const minutes = Math.floor((total % 360000) / 6000);
    return `${hours ? `${hours}:${pad(minutes)}` : minutes}:${pad(Math.floor((total % 6000) / 100))}.${pad(total % 100)}`;
}

function frameCurrentTime() {
    if (frameAnalysisState.mode === 'local') return Number(frameEl('video').currentTime || 0);
    return Number(frameAnalysisState.youtubePlayer?.getCurrentTime?.() || 0);
}

function frameDuration() {
    if (frameAnalysisState.mode === 'local') return Number.isFinite(frameEl('video').duration) ? frameEl('video').duration : 0;
    return Number(frameAnalysisState.youtubePlayer?.getDuration?.() || 0);
}

function framePlaying() {
    if (frameAnalysisState.mode === 'local') return !frameEl('video').paused;
    return Number(frameAnalysisState.youtubePlayer?.getPlayerState?.()) === 1;
}

function paintFramePlayer() {
    const mode = frameAnalysisState.mode;
    frameEl('open').hidden = mode !== 'none';
    frameEl('player').hidden = mode === 'none';
    frameEl('name').textContent = frameAnalysisState.name;
    if (mode === 'none') return;
    frameEl('video').hidden = mode !== 'local';
    frameEl('youtube').hidden = mode !== 'youtube';
    const playing = framePlaying();
    const duration = frameDuration();
    const now = frameCurrentTime();
    frameEl('time').textContent = `${formatFrameTime(now)} / ${duration ? formatFrameTime(duration) : '--:--'}`;
    if (!frameAnalysisState.seeking) {
        frameEl('seek').max = duration || 1;
        frameEl('seek').value = now;
    }
    frameEl('play').innerHTML = `<i class="fas fa-${playing ? 'pause' : 'play'}"></i>`;
    frameEl('play').setAttribute('aria-label', playing ? '暫停' : '播放');
    frameEl('play').title = playing ? '暫停（空白鍵）' : '播放（空白鍵）';
    document.querySelectorAll('#frame-rates button').forEach((button) => {
        const active = Number(button.dataset.rate) === frameAnalysisState.rate;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
    });
}

function closeFrameVideo() {
    const video = frameEl('video');
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (frameAnalysisState.localObjectUrl) URL.revokeObjectURL(frameAnalysisState.localObjectUrl);
    try { frameAnalysisState.youtubePlayer?.destroy?.(); } catch (error) { console.warn('youtube player', error); }
    frameEl('youtube').innerHTML = '';
    clearInterval(frameAnalysisState.timer);
    Object.assign(frameAnalysisState, { mode: 'none', localObjectUrl: '', youtubePlayer: null, name: '', rate: 1, timer: 0 });
    paintFramePlayer();
}

function startFramePlayer(mode, name) {
    Object.assign(frameAnalysisState, { mode, name });
    // YouTube has no time events, so the clock is polled; leaving the page pauses the video
    clearInterval(frameAnalysisState.timer);
    frameAnalysisState.timer = setInterval(() => {
        if (document.getElementById('videos').style.display === 'none') {
            if (framePlaying()) toggleFramePlayback();
            return;
        }
        paintFramePlayer();
    }, 200);
    paintFramePlayer();
}

function openFrameFile(file) {
    if (!file) return;
    if (!file.type.startsWith('video/')) return showToast('這不是影片檔，請選 MP4 或 MOV。', 'error');
    closeFrameVideo();
    const video = frameEl('video');
    frameAnalysisState.localObjectUrl = URL.createObjectURL(file);
    video.src = frameAnalysisState.localObjectUrl;
    startFramePlayer('local', file.name);
}

async function openFrameYouTube(url, name = '') {
    const { videoId } = parseYouTubeResource(url);
    if (!videoId) return showToast(parseYouTubeResource(url).playlistId ? '播放清單不能逐幀看，請貼單支影片的連結。' : '請貼 YouTube 影片的連結。', 'error');
    closeFrameVideo();
    try {
        await ensureYouTubeIframeApi();
    } catch (error) {
        return showToast(error.message, 'error');
    }
    frameEl('youtube').innerHTML = '<div id="frame-youtube-player"></div>';
    frameEl('youtube').classList.toggle('is-tall', /\/shorts\//.test(url));
    startFramePlayer('youtube', name || 'YouTube 影片');
    frameAnalysisState.youtubePlayer = new window.YT.Player('frame-youtube-player', {
        videoId,
        playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
        events: {
            onReady: (event) => {
                if (!name) frameAnalysisState.name = event.target.getVideoData?.().title || 'YouTube 影片';
                paintFramePlayer();
            },
            onStateChange: paintFramePlayer,
            onError: () => showToast('這部影片不能在網站裡播放，可能設成私人或不開放嵌入。', 'error'),
        },
    });
}

// From a video card in 資料: open it here straight away.
function analyseVideo(videoId) {
    const video = videoSectionsState.flatMap((section) => section.videos || []).find((item) => Number(item.id) === Number(videoId));
    if (!video) return;
    showSection('videos');
    openFrameYouTube(video.url, video.title || '');
}

function ensureYouTubeIframeApi() {
    if (window.YT && typeof window.YT.Player === 'function') {
        frameAnalysisState.youtubeApiReady = true;
        return Promise.resolve();
    }

    if (frameAnalysisState.youtubeApiPromise) return frameAnalysisState.youtubeApiPromise;

    frameAnalysisState.youtubeApiPromise = new Promise((resolve, reject) => {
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
            script.onerror = () => {
                script.remove();
                frameAnalysisState.youtubeApiPromise = null;
                reject(new Error('連不上 YouTube，請檢查網路後再試一次。'));
            };
            script.dataset.youtubeIframeApi = 'true';
            document.head.appendChild(script);
        }
    });

    return frameAnalysisState.youtubeApiPromise;
}

function seekFrameTo(seconds) {
    const next = Math.max(0, Math.min(frameDuration() || Number.MAX_SAFE_INTEGER, Number(seconds) || 0));
    if (frameAnalysisState.mode === 'local') frameEl('video').currentTime = next;
    else frameAnalysisState.youtubePlayer?.seekTo?.(next, true);
    paintFramePlayer();
}

function skipFrameTime(delta) {
    seekFrameTo(frameCurrentTime() + delta);
}

function stepFrame(direction) {
    if (framePlaying()) toggleFramePlayback();
    skipFrameTime(direction / FRAME_ANALYSIS_FPS);
}

function toggleFramePlayback() {
    const playing = framePlaying();
    if (frameAnalysisState.mode === 'local') {
        if (playing) frameEl('video').pause();
        else frameEl('video').play().catch(() => showToast('這個影片格式瀏覽器播不出來，換成 MP4 試試。', 'error'));
    } else if (playing) frameAnalysisState.youtubePlayer?.pauseVideo?.();
    else frameAnalysisState.youtubePlayer?.playVideo?.();
    paintFramePlayer();
}

function setFrameRate(rate) {
    frameAnalysisState.rate = rate;
    if (frameAnalysisState.mode === 'local') frameEl('video').playbackRate = rate;
    else frameAnalysisState.youtubePlayer?.setPlaybackRate?.(rate);
    paintFramePlayer();
}

function initFramePlayer() {
    const zone = frameEl('open');
    const video = frameEl('video');
    ['loadedmetadata', 'play', 'pause', 'seeked', 'ended'].forEach((name) => video.addEventListener(name, paintFramePlayer));
    video.addEventListener('error', () => { if (video.getAttribute('src')) showToast('這個影片格式瀏覽器播不出來，換成 MP4 試試。', 'error'); });
    video.addEventListener('click', toggleFramePlayback);
    frameEl('file').addEventListener('change', (event) => { openFrameFile(event.target.files[0]); event.target.value = ''; });
    zone.addEventListener('dragover', (event) => { event.preventDefault(); zone.classList.add('is-over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('is-over'));
    zone.addEventListener('drop', (event) => { event.preventDefault(); zone.classList.remove('is-over'); openFrameFile(event.dataTransfer.files[0]); });
    const seek = frameEl('seek');
    seek.addEventListener('input', () => { frameAnalysisState.seeking = true; seekFrameTo(seek.value); });
    seek.addEventListener('change', () => { frameAnalysisState.seeking = false; });
    document.addEventListener('keydown', (event) => {
        if (frameAnalysisState.mode === 'none' || document.getElementById('videos').style.display === 'none') return;
        if (event.target.closest('input:not([type="range"]), textarea, select, dialog') || event.ctrlKey || event.metaKey || event.altKey) return;
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (event.key === ' ') toggleFramePlayback();
        else if (step && event.shiftKey) skipFrameTime(step);
        else if (step) stepFrame(step);
        else return;
        event.preventDefault();
    });
    paintFramePlayer();
}

// ---- 我的動作筆記 ----
const FRAME_NOTE_FIELDS = [
    ['receive', '接球', '例如：接發時肩膀容易歪，球會偏'],
    ['set', '舉球', '例如：出手點太低，球太流'],
    ['spike', '扣球', '例如：手沒有伸直就擊球'],
    ['serve', '發球', '例如：拋球再往右前一點'],
    ['other', '其他', '例如：步伐、溝通、判斷'],
];

async function openFrameNotes() {
    let goals = {};
    try {
        goals = (await apiJson('/api/video_improvement_goals')).goals || {};
    } catch (error) {
        return showToast(error.message, 'error');
    }
    uiSheet({
        title: '我的動作筆記',
        lead: goals.updated_at ? `上次修改 ${shortDateLabel(goals.updated_at.slice(0, 10))}` : '看影片時記下要改進的地方。',
        html: FRAME_NOTE_FIELDS.map(([key, label, hint]) => `
            <label class="sheet-field"><span>${label}</span><textarea name="${key}" rows="2" placeholder="${hint}">${escapeHtml(goals[key] || '')}</textarea></label>`).join(''),
        onSubmit: async (form) => {
            const body = { username: getCurrentUsername() };
            FRAME_NOTE_FIELDS.forEach(([key]) => { body[key] = form.elements[key].value.trim(); });
            await apiJson('/api/video_improvement_goals', { method: 'POST', body });
            showToast('筆記已儲存', 'success');
        },
    });
}

// ---- 資料: shelves of videos and documents ----
// scope: 'video' (any member may add) | 'team_resource' (captain only)
const SHELF_SHOWN = 10; // the rest behind 「顯示全部」
const shelfOpen = new Set();
const SHELF = {
    video: { root: 'video-sections-container', sections: () => videoSectionsState, items: 'videos', api: '/api/video_sections', load: () => loadVideoSections() },
    team_resource: { root: 'team-resource-sections-container', sections: () => teamResourceSectionsState, items: 'resources', api: '/api/team_resources/sections', load: () => loadTeamResources() },
};

function shelfSection(scope, id) {
    return SHELF[scope].sections().find((section) => String(section.id) === String(id));
}

function shelfMenu(buttons) {
    const list = buttons.filter(Boolean);
    if (!list.length) return '';
    return `<details class="ui-pop shelf-more"><summary class="icon-btn icon-btn--plain" aria-label="更多" title="更多"><i class="fas fa-ellipsis-h"></i></summary>
        <div class="ui-pop__panel ui-pop__panel--menu" onclick="this.closest('details').open = false">${list.map(([icon, label, action, danger]) => `
            <button type="button"${danger ? ' class="is-danger"' : ''} onclick="${action}"><i class="${icon}"></i><span>${label}</span></button>`).join('')}</div></details>`;
}

function renderVideoCard(video, section, index) {
    const { kind, videoId } = parseYouTubeResource(video.url);
    const playlist = kind === 'playlist';
    const title = video.title?.trim() || (playlist ? 'YouTube 播放清單' : '比賽影片');
    const captain = isCaptainRole();
    const drag = captain ? `draggable="true" ondragstart="handleVideoCardDragStart(event, ${video.id}, ${section.id})" ondragend="handleVideoCardDragEnd()" ondragover="handleVideoCardDragOver(event, ${video.id}, ${section.id})" ondrop="handleVideoCardDrop(event, ${video.id}, ${section.id})" ondragleave="handleVideoCardDragLeave(event)"` : '';
    return `
        <li class="clip" data-item-id="${escapeHtml(video.id)}" ${drag}>
            <a class="clip__shot" href="${escapeHtml(video.url)}" target="_blank" rel="noopener noreferrer" draggable="false" aria-label="${escapeHtml(title)}（在 YouTube 開啟）">
                <i class="fas fa-${playlist ? 'list' : 'play'}"></i>
                ${videoId ? `<img src="https://img.youtube.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg" alt="" loading="lazy" draggable="false" onerror="this.remove()">` : ''}
                ${playlist ? '<span class="clip__badge">播放清單</span>' : ''}
            </a>
            <div class="clip__info"><strong>${escapeHtml(title)}</strong>
                ${shelfMenu([
                    videoId && ['fas fa-film', '逐幀分析', `analyseVideo(${video.id})`],
                    ['fas fa-pen', '編輯', `editShelfItem('video', '${video.id}')`],
                    captain && index > 0 && ['fas fa-arrow-left', '往前移', `moveVideo(${section.id}, ${video.id}, -1)`],
                    captain && index < section.videos.length - 1 && ['fas fa-arrow-right', '往後移', `moveVideo(${section.id}, ${video.id}, 1)`],
                    ['far fa-trash-alt', '刪除影片', `deleteVideoItem(${video.id})`, true],
                ])}</div>
        </li>`;
}

function renderDocCard(item) {
    const kind = getTeamResourceKind(item.url);
    return `
        <li class="doc" data-item-id="${escapeHtml(item.id)}">
            <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">
                <i class="${kind.icon} doc__icon doc__icon--${kind.key}"></i>
                <span><strong>${escapeHtml(item.title?.trim() || kind.label)}</strong><small>${escapeHtml(kind.label)}</small></span>
            </a>
            ${isCaptainRole() ? shelfMenu([['fas fa-pen', '編輯', `editShelfItem('team_resource', '${item.id}')`], ['far fa-trash-alt', '刪除連結', `deleteTeamResourceItem('${item.id}')`, true]]) : ''}
        </li>`;
}

function renderShelf(scope, section, index, count) {
    const video = scope === 'video';
    const captain = isCaptainRole();
    const items = section[SHELF[scope].items] || [];
    const notes = (section.notes || []).length;
    const shown = shelfOpen.has(`${scope}:${section.id}`) || items.length <= SHELF_SHOWN + 2 ? items : items.slice(0, SHELF_SHOWN);
    const canWrite = video || captain;
    const locked = !video && section.visibility !== 'all';
    const id = `'${scope}', '${section.id}'`;
    const drop = captain ? `ondragover="handleSectionDragOver(event, ${id})" ondrop="handleSectionDrop(event, ${id})" ondragleave="handleSectionDragLeave(event)"` : '';
    return `
        <section class="card shelf" ${drop}>
            <div class="shelf__head">
                ${captain && count > 1 ? `<button type="button" class="shelf__grip" draggable="true" title="拖曳調整順序" aria-hidden="true" tabindex="-1" ondragstart="handleSectionDragStart(event, ${id})" ondragend="handleSectionDragEnd()"><i class="fas fa-grip-vertical"></i></button>` : ''}
                <h5>${escapeHtml(section.title)}</h5>
                ${captain && locked ? '<span class="shelf__lock" title="只有隊長看得到"><i class="fas fa-lock"></i> 隊長</span>' : ''}
                <div class="shelf__actions">
                    ${notes || canWrite ? `<button type="button" class="link-btn" onclick="openShelfNotes(${id})">筆記${notes ? ` ${notes}` : ''}</button>` : ''}
                    ${canWrite ? shelfMenu([
                        ['fas fa-plus', video ? '加影片' : '加連結', video ? `openAddVideo('${section.id}')` : `openAddDoc('${section.id}')`],
                        captain && ['fas fa-pen', '改名字', `renameSection(${id})`],
                        captain && !video && [locked ? 'fas fa-eye' : 'fas fa-lock', locked ? '開放給所有隊員' : '改成只有隊長看得到', `setDocVisibility('${section.id}', '${locked ? 'all' : 'captain'}')`],
                        captain && index > 0 && ['fas fa-arrow-up', '往上移', `moveSection(${id}, -1)`],
                        captain && index < count - 1 && ['fas fa-arrow-down', '往下移', `moveSection(${id}, 1)`],
                        captain && ['far fa-trash-alt', '刪除分類', `deleteShelf(${id})`, true],
                    ]) : ''}
                </div>
            </div>
            ${items.length ? `<ul class="${video ? 'clips' : 'docs'}">${shown.map((item, i) => (video ? renderVideoCard(item, section, i) : renderDocCard(item))).join('')}</ul>${shown.length < items.length ? `<button type="button" class="link-btn shelf__all" onclick="shelfOpen.add('${scope}:${section.id}'); renderShelves('${scope}')">顯示全部 ${items.length} 個</button>` : ''}` : `<p class="shelf__empty">${video ? '這裡還沒有影片。' : '這裡還沒有連結。'}</p>`}
        </section>`;
}

function renderShelves(scope) {
    const root = document.getElementById(SHELF[scope].root);
    if (!root) return;
    const sections = SHELF[scope].sections() || [];
    const video = scope === 'video';
    root.innerHTML = sections.length
        ? sections.map((section, index) => renderShelf(scope, section, index, sections.length)).join('')
        : `<div class="card empty-state"><i class="fas fa-${video ? 'video' : 'folder-open'}"></i><strong>${video ? '還沒有影片' : '還沒有文件'}</strong><p>${video ? '貼上 YouTube 連結，把比賽影片收在一起。' : (isCaptainRole() ? '把常用的 Google 文件、表單或 Notion 放在這裡，大家不用再翻訊息。' : '隊長加了連結就會出現在這裡。')}</p>
            ${video || isCaptainRole() ? `<button type="button" class="court-btn" onclick="${video ? 'openAddVideo()' : 'openAddDoc()'}">${video ? '加影片' : '加連結'}</button>` : ''}</div>`;
}

function renderVideoSections() { renderShelves('video'); }
function renderTeamResourceSections() { renderShelves('team_resource'); }

async function loadShelves(scope, url, store) {
    const root = document.getElementById(SHELF[scope].root);
    if (root && !root.children.length) root.innerHTML = '<div class="skeleton skeleton--card"></div>';
    try {
        const rows = await apiJson(url);
        store(Array.isArray(rows) ? rows : []);
        renderShelves(scope);
    } catch (error) {
        console.error('Failed to load', scope, error);
        if (root) root.innerHTML = `<div class="card empty-state"><i class="fas fa-cloud"></i><strong>載入失敗</strong><button type="button" class="court-btn" onclick="SHELF.${scope}.load()">再試一次</button></div>`;
    }
}

function loadVideoSections() { return loadShelves('video', '/api/video_sections', (rows) => { videoSectionsState = rows; }); }
function loadTeamResources() { return loadShelves('team_resource', '/api/team_resources', (rows) => { teamResourceSectionsState = rows; }); }

// 影片 / 文件與連結 (the sidebar links open one of them directly)
function switchDataTab(tab) {
    const page = document.getElementById('team-data');
    page.dataset.tab = tab;
    page.querySelectorAll('#data-tabs button').forEach((button) => {
        button.classList.toggle('is-active', button.dataset.tab === tab);
        button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
    });
}

// Every change below: do it, reload that shelf, say so. Errors land in a toast.
async function shelfChange(scope, task, done = '') {
    try {
        await task();
        await SHELF[scope].load();
        if (done) showToast(done, 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}

// ---- add ----
function shelfPicker(scope, selected) {
    const sections = SHELF[scope].sections();
    return `
        <label class="sheet-field"${sections.length ? '' : ' hidden'}><span>放在哪個分類</span><select name="section" onchange="this.form.querySelector('[data-new-section]').hidden = this.value !== 'new'">
            ${sections.map((section) => `<option value="${escapeHtml(section.id)}" ${String(section.id) === String(selected) ? 'selected' : ''}>${escapeHtml(section.title)}</option>`).join('')}
            <option value="new" ${sections.length ? '' : 'selected'}>＋ 新的分類</option></select></label>
        <div data-new-section class="sheet-group" ${sections.length ? 'hidden' : ''}>
            <label class="sheet-field"><span>新分類的名稱</span><input name="section_title" maxlength="80" placeholder="${scope === 'video' ? '例如：大電盃' : '例如：比賽資訊'}"></label>
            ${scope === 'video' ? '' : '<label class="switch-row"><span>所有隊員都看得到</span><input type="checkbox" class="switch" name="visible" checked></label>'}
        </div>`;
}

async function resolveShelf(scope, form) {
    if (form.elements.section.value !== 'new') return form.elements.section.value;
    const title = form.elements.section_title.value.trim();
    if (!title) throw new Error('幫新的分類取個名字。');
    const before = new Set(SHELF[scope].sections().map((section) => String(section.id)));
    await apiJson(SHELF[scope].api, { method: 'POST', body: { title, visibility: form.elements.visible?.checked ? 'all' : 'captain' } });
    await SHELF[scope].load();
    const added = SHELF[scope].sections().find((section) => !before.has(String(section.id)));
    if (!added) throw new Error('分類沒有建立成功，請再試一次。');
    // a retry after a bad link must not make the same category twice
    form.elements.section.insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(added.id)}">${escapeHtml(added.title)}</option>`);
    form.elements.section.value = added.id;
    form.querySelector('[data-new-section]').hidden = true;
    return added.id;
}

function shelfItemIds(scope) {
    return new Set(SHELF[scope].sections().flatMap((section) => (section[SHELF[scope].items] || []).map((item) => String(item.id))));
}

// What was just added may be further down or behind 「顯示全部」: open that shelf, go there and flash it.
function showNewShelfItem(scope, before) {
    const { root, sections, items } = SHELF[scope];
    let added = null;
    const shelf = sections().find((section) => (added = (section[items] || []).find((item) => !before.has(String(item.id)))));
    if (!shelf) return;
    shelfOpen.add(`${scope}:${shelf.id}`);
    renderShelves(scope);
    setTimeout(() => {
        const el = document.getElementById(root).querySelector(`[data-item-id="${CSS.escape(String(added.id))}"]`);
        el?.classList.add('is-new');
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 120); // after the dialog has closed and given the focus back
}

function openAddVideo(sectionId = '') {
    uiSheet({
        title: '加影片',
        ok: '加入',
        html: `
            <label class="sheet-field"><span>YouTube 影片或播放清單連結</span><input name="url" type="url" inputmode="url" placeholder="https://youtu.be/…" autofocus></label>
            <label class="sheet-field"><span>標題</span><input name="title" maxlength="120" placeholder="例如：大電盃 vs 資工 第一局"></label>
            ${shelfPicker('video', sectionId)}`,
        onSubmit: async (form) => {
            const url = form.elements.url.value.trim();
            if (!parseYouTubeResource(url).kind) throw new Error('請貼 YouTube 影片或播放清單的連結。');
            const section_id = Number(await resolveShelf('video', form));
            const before = shelfItemIds('video');
            await apiJson('/add_video', { method: 'POST', body: { url, title: form.elements.title.value.trim(), section_id } });
            await loadVideoSections();
            showNewShelfItem('video', before);
            showToast('影片已加入', 'success');
        },
    });
}

function openAddDoc(sectionId = '') {
    uiSheet({
        title: '加連結',
        ok: '加入',
        html: `
            <label class="sheet-field"><span>連結</span><input name="url" type="url" inputmode="url" placeholder="Google 文件、試算表、表單、Notion…" autofocus></label>
            <label class="sheet-field"><span>名稱</span><input name="title" maxlength="120" placeholder="例如：隊費收支表"></label>
            ${shelfPicker('team_resource', sectionId)}`,
        onSubmit: async (form) => {
            let url = form.elements.url.value.trim();
            if (url && !/^[a-z]+:/i.test(url)) url = `https://${url}`;
            if (!/^https:\/\/[^\s/]+\.[^\s/]+/i.test(url)) throw new Error('請貼 https:// 開頭的連結。');
            const section_id = await resolveShelf('team_resource', form);
            const before = shelfItemIds('team_resource');
            await apiJson('/api/team_resources/items', { method: 'POST', body: { url, title: form.elements.title.value.trim(), section_id } });
            await loadTeamResources();
            showNewShelfItem('team_resource', before);
            showToast('連結已加入', 'success');
        },
    });
}

// ---- change / delete ----
function editShelfItem(scope, itemId) {
    const { sections, items } = SHELF[scope];
    const video = scope === 'video';
    const section = sections().find((entry) => (entry[items] || []).some((item) => String(item.id) === String(itemId)));
    const item = section?.[items].find((entry) => String(entry.id) === String(itemId));
    if (!item) return;
    uiSheet({
        title: video ? '編輯影片' : '編輯連結',
        html: `
            <label class="sheet-field"><span>標題</span><input name="title" maxlength="120" value="${escapeHtml(item.title || '')}" autofocus></label>
            <label class="sheet-field"><span>${video ? 'YouTube 影片或播放清單連結' : '連結'}</span><input name="url" type="url" inputmode="url" value="${escapeHtml(item.url)}"></label>
            ${shelfPicker(scope, section.id)}`,
        onSubmit: async (form) => {
            const url = form.elements.url.value.trim();
            const title = form.elements.title.value.trim();
            if (video ? !parseYouTubeResource(url).kind : !/^https:\/\/[^\s/]+\.[^\s/]+/i.test(url)) throw new Error(video ? '請貼 YouTube 影片或播放清單的連結。' : '請貼 https:// 開頭的連結。');
            const section_id = await resolveShelf(scope, form);
            const moved = String(section_id) !== String(section.id);
            const before = shelfItemIds(scope);
            before.delete(String(itemId));
            await apiJson(video ? `/api/videos/${itemId}` : `/api/team_resources/items/${itemId}`, { method: 'PUT', body: { url, title, section_id } });
            await SHELF[scope].load();
            if (moved) showNewShelfItem(scope, before);
            showToast('已儲存', 'success');
        },
    });
}

async function deleteVideoItem(videoId) {
    if (!(await uiConfirm('刪除這部影片？只是從網站移除，YouTube 上的影片還在。'))) return;
    await shelfChange('video', () => apiJson('/delete_video', { method: 'POST', body: { id: videoId } }), '影片已移除');
}

async function deleteTeamResourceItem(itemId) {
    if (!(await uiConfirm('刪除這個連結？原本的文件不會被刪掉。'))) return;
    await shelfChange('team_resource', () => apiJson(`/api/team_resources/items/${itemId}`, { method: 'DELETE' }), '連結已移除');
}

async function deleteShelf(scope, sectionId) {
    const section = shelfSection(scope, sectionId);
    if (!section || !(await uiConfirm(`刪除「${section.title}」？裡面的${scope === 'video' ? '影片' : ''}連結和筆記也會一起刪除，原本的${scope === 'video' ? '影片' : '文件'}不受影響。`))) return;
    await shelfChange(scope, () => apiJson(`${SHELF[scope].api}/${sectionId}`, { method: 'DELETE' }), '分類已刪除');
}

async function renameSection(scope, sectionId) {
    const section = shelfSection(scope, sectionId);
    const title = ((await uiPrompt('分類名稱', { value: section?.title || '' })) || '').trim();
    if (!title || title === section.title) return;
    await shelfChange(scope, () => apiJson(`${SHELF[scope].api}/${sectionId}`, { method: 'PUT', body: { title } }));
}

async function setDocVisibility(sectionId, visibility) {
    const section = shelfSection('team_resource', sectionId);
    await shelfChange('team_resource', () => apiJson(`/api/team_resources/sections/${sectionId}`, { method: 'PUT', body: { title: section.title, visibility } }),
        visibility === 'all' ? '所有隊員都看得到了' : '現在只有隊長看得到');
}

async function moveSection(scope, sectionId, direction) {
    const sections = SHELF[scope].sections();
    const target = sections[sections.findIndex((section) => String(section.id) === String(sectionId)) + direction];
    if (!target) return;
    const next = reorderSectionState(scope, sectionId, target.id, direction < 0);
    renderShelves(scope);
    persistSectionOrder(scope, next).catch(() => { showToast('順序沒有存成功', 'error'); SHELF[scope].load(); });
}

function moveVideo(sectionId, videoId, direction) {
    const videos = shelfSection('video', sectionId).videos;
    const target = videos[videos.findIndex((video) => Number(video.id) === Number(videoId)) + direction];
    if (!target) return;
    reorderVideoCardsInState(sectionId, videoId, target.id, direction < 0);
    renderVideoSections();
    persistVideoCardOrder(sectionId).catch(() => { showToast('順序沒有存成功', 'error'); loadVideoSections(); });
}

// ---- notes of one category ----
function shelfNoteRow(note = {}, readOnly = false) {
    if (readOnly) return `<li class="note-row">${note.match_name || note.score ? `<strong>${escapeHtml([note.match_name, note.score].filter(Boolean).join('　'))}</strong>` : ''}<p>${escapeHtml(note.notes || '')}</p></li>`;
    return `
        <li class="note-row">
            <div class="note-row__top">
                <input name="match_name" maxlength="80" placeholder="哪一場" aria-label="哪一場" value="${escapeHtml(note.match_name || '')}">
                <input name="score" maxlength="40" placeholder="比分" aria-label="比分" value="${escapeHtml(note.score || '')}">
                <button type="button" class="icon-btn icon-btn--plain" aria-label="移除這則" onclick="const list = this.closest('ul'); this.closest('li').remove(); markSheetEdited(list)"><i class="fas fa-times"></i></button>
            </div>
            <textarea name="notes" rows="3" placeholder="筆記" aria-label="筆記">${escapeHtml(note.notes || '')}</textarea>
        </li>`;
}

function openShelfNotes(scope, sectionId) {
    const section = shelfSection(scope, sectionId);
    if (!section) return;
    const notes = section.notes || [];
    const video = scope === 'video';
    if (!video && !isCaptainRole()) {
        uiSheet({ title: section.title, ok: null, html: `<ul class="note-rows">${notes.map((note) => shelfNoteRow(note, true)).join('')}</ul>` });
        return;
    }
    uiSheet({
        title: `${section.title}的筆記`,
        html: video
            ? `<ul class="note-rows">${(notes.length ? notes : [{}]).map((note) => shelfNoteRow(note)).join('')}</ul>
               <button type="button" class="link-btn" onclick="this.previousElementSibling.insertAdjacentHTML('beforeend', shelfNoteRow()); this.previousElementSibling.lastElementChild.querySelector('input').focus()">＋ 加一則</button>`
            : `<label class="sheet-field"><span>大家在這個分類看得到的說明</span><textarea name="text" rows="6">${escapeHtml(notes.map((note) => note.notes).filter(Boolean).join('\n\n'))}</textarea></label>`,
        onSubmit: async (form) => {
            const rows = video
                ? [...form.querySelectorAll('.note-row')].map((row) => Object.fromEntries(['match_name', 'score', 'notes'].map((name) => [name, row.querySelector(`[name="${name}"]`).value.trim()])))
                : [{ match_name: '', score: '', notes: form.elements.text.value.trim() }];
            await apiJson(`${SHELF[scope].api}/${sectionId}/notes`, { method: 'POST', body: { notes: rows.filter((row) => row.match_name || row.score || row.notes) } });
            await SHELF[scope].load();
            showToast('筆記已儲存', 'success');
        },
    });
}

// ---- drag to reorder (captain; the ⋯ menus do the same with a tap) ----
function clearSectionDragIndicators() {
    document.querySelectorAll('.shelf.section-drop-before, .shelf.section-drop-after, .shelf.is-section-dragging').forEach((card) => {
        card.classList.remove('section-drop-before', 'section-drop-after', 'is-section-dragging');
    });
}

function handleSectionDragStart(event, scope, sectionId) {
    if (!isCaptainRole()) return;
    sectionDragState = { scope, sectionId: String(sectionId) };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', JSON.stringify(sectionDragState));
    const card = event.target.closest('.shelf');
    if (card) card.classList.add('is-section-dragging');
}

function handleSectionDragEnd() {
    sectionDragState = null;
    clearSectionDragIndicators();
}

function clearVideoCardDragIndicators() {
    document.querySelectorAll('.clip.video-drop-before, .clip.video-drop-after, .clip.is-video-dragging').forEach((card) => {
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

switchDataTab('team-videos');
window.addEventListener('load', initFramePlayer);
window.addEventListener('load', initCourtWeekdayFilters);
