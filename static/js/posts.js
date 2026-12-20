// ==========================================
// 貼文：像 FB 社團一樣「寫點什麼」+ 照片，下面可以留言。
// 首頁發文、看最新動態；「資料 → 貼文」搜尋、按年月翻舊貼文。
// 練球文由系統自動發布，請假會自動變成練球文底下的留言。
// ==========================================

const postsState = {
    feed: [], feedPage: 1, feedTotal: 0,
};
const composerFiles = new WeakMap();
const postCache = new Map();
const expandedComments = new Set();
const COMMENTS_SHOWN = 3;

// --- shared helpers ---------------------------------------------------------

function postAvatar(post) {
    if (post.auto) return '<span class="member-avatar fb-avatar fb-avatar--bot"><i class="fas fa-volleyball-ball"></i></span>';
    return userAvatar(post.author, '');
}

function userAvatar(name, size = 'sm') {
    return `<span class="member-avatar fb-avatar${size ? ` fb-avatar--${size}` : ''}">${escapeHtml(String(name || '?').charAt(0).toUpperCase())}</span>`;
}

function roleBadge(role) {
    return role === 'captain' ? '<span class="fb-badge">隊長</span>' : '';
}

function postTime(value) {
    const dateObj = new Date(String(value || '').replace(' ', 'T'));
    if (Number.isNaN(dateObj.getTime())) return escapeHtml(value || '');
    const diff = (Date.now() - dateObj.getTime()) / 60000;
    if (diff >= 0 && diff < 1) return '剛剛';
    if (diff >= 0 && diff < 60) return `${Math.floor(diff)} 分鐘`;
    if (diff >= 0 && diff < 60 * 24) return `${Math.floor(diff / 60)} 小時`;
    const pad = (n) => String(n).padStart(2, '0');
    const sameYear = dateObj.getFullYear() === new Date().getFullYear();
    return `${sameYear ? '' : `${dateObj.getFullYear()}年`}${dateObj.getMonth() + 1}月${dateObj.getDate()}日 ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`;
}

function linkify(text) {
    return escapeHtml(text || '').replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
}

function derivedTitle(body) {
    const line = String(body || '').split('\n').map((l) => l.replace(/https?:\/\/\S+/g, '').trim()).find(Boolean) || '';
    return line ? line.slice(0, 60) + (line.length > 60 ? '…' : '') : '分享了照片';
}

function showsTitle(post) {
    return post.auto || (post.title && post.title !== derivedTitle(post.body));
}

function renderPostPhotos(post) {
    const photos = post.photos || [];
    if (!photos.length) return '';
    const shown = photos.slice(0, 5);
    const more = photos.length - shown.length;
    return `<div class="fb-photos fb-photos--${shown.length}">${shown.map((photo, index) => `
        <figure class="fb-photo">
            <a href="${escapeHtml(photo.url)}" target="_blank" rel="noopener"><img src="${escapeHtml(photo.thumb_url || photo.url)}" alt="" loading="lazy"></a>
            ${index === shown.length - 1 && more > 0 ? `<span class="fb-photo__more">+${more}</span>` : ''}
            ${post.can_edit ? `<button type="button" class="fb-photo__remove" title="刪除照片" onclick="deletePostPhoto(${post.id}, ${photo.id})">&times;</button>` : ''}
        </figure>`).join('')}</div>`;
}

function renderPostVideos(post) {
    const videos = post.videos || [];
    if (!videos.length) return '';
    return `<div class="fb-videos">${videos.map((id) => `
        <a class="post-video" href="https://www.youtube.com/watch?v=${encodeURIComponent(id)}" target="_blank" rel="noopener">
            <img src="https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg" alt="YouTube 影片" loading="lazy"><i class="fas fa-play"></i>
        </a>`).join('')}</div>`;
}

function renderComments(post) {
    if (!currentRole()) return '';
    const all = post.comments || [];
    const expanded = expandedComments.has(post.id) || all.length <= COMMENTS_SHOWN;
    const visible = expanded ? all : all.slice(-COMMENTS_SHOWN);
    const comments = visible.map((c) => `
        <div class="fb-comment${c.attendance_id ? ' fb-comment--leave' : ''}">
            ${userAvatar(c.username)}
            <div class="fb-comment__main">
                <div class="fb-comment__bubble">
                    <div class="fb-comment__who"><strong>${escapeHtml(c.username)}</strong>${roleBadge(c.role)}<small>${postTime(c.created_at)}</small></div>
                    <div class="fb-comment__text">${linkify(c.body).replace(/\n/g, '<br>')}</div>
                </div>
                ${c.can_delete ? `<div class="fb-comment__meta"><button type="button" class="link-btn" onclick="deleteComment(${post.id}, ${c.id}, ${c.attendance_id ? 'true' : 'false'})">${c.attendance_id ? '取消請假' : '刪除'}</button></div>` : ''}
            </div>
        </div>`).join('');
    return `
        <div class="fb-comments">
            ${expanded ? '' : `<button type="button" class="fb-comments__more" onclick="expandComments(${post.id})">查看更多留言（${all.length - COMMENTS_SHOWN}）</button>`}
            ${comments}
            <form class="fb-comment-form" onsubmit="submitComment(event, ${post.id})">
                ${userAvatar(getCurrentUsername())}
                <input type="text" maxlength="2000" placeholder="留言……" aria-label="留言">
                <button type="submit" class="fb-comment-form__send" title="送出"><i class="fas fa-paper-plane"></i></button>
            </form>
        </div>`;
}

function expandComments(postId) {
    expandedComments.add(postId);
    const post = postCache.get(postId);
    if (post) updatePostEverywhere(post);
}

function renderPostCard(post) {
    postCache.set(post.id, post);
    const lines = (post.body || '').split('\n').length;
    const long = post.auto ? lines > 2 : ((post.body || '').length > 320 || lines > 9);
    const commentCount = (post.comments || []).length;
    return `
        <article class="fb-post${post.auto ? ' fb-post--practice' : ''}" data-post-id="${post.id}">
            <header class="fb-post__head">
                ${postAvatar(post)}
                <div class="fb-post__who">
                    <strong>${post.auto ? '練球小幫手' : escapeHtml(post.author || '')}</strong>
                    <small>${roleBadge(post.author_role)}${postTime(post.created_at)} · <i class="fas ${post.visibility === 'public' ? 'fa-globe-asia' : 'fa-user-friends'}" title="${post.visibility === 'public' ? '公開' : '只有隊員'}"></i></small>
                </div>
                <div class="fb-post__actions">
                    <button type="button" class="icon-btn" title="複製內文（貼到 FB 社團）" onclick="copyPostText(${post.id})"><i class="far fa-copy"></i></button>
                    ${post.can_edit ? `
                        <label class="icon-btn" title="加照片"><i class="far fa-image"></i><input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden onchange="uploadPostPhotos(${post.id}, this)"></label>
                        <button type="button" class="icon-btn" title="編輯" onclick="editPost(${post.id})"><i class="fas fa-pen"></i></button>
                        <button type="button" class="icon-btn icon-btn--danger" title="刪除" onclick="deletePost(${post.id})"><i class="far fa-trash-alt"></i></button>` : ''}
                </div>
            </header>
            <div class="fb-post__content">
                ${showsTitle(post) ? `<h5 class="fb-post__title">${escapeHtml(post.title)}</h5>` : ''}
                ${post.body ? `<div class="fb-post__body${long ? ' is-clamped' : ''}${post.auto ? ' fb-post__body--practice' : ''}">${linkify(post.body)}</div>
                ${long ? `<button type="button" class="fb-post__more" onclick="this.previousElementSibling.classList.toggle('is-clamped'); this.textContent = this.textContent === '顯示更多' ? '收合' : '顯示更多'">顯示更多</button>` : ''}` : ''}
            </div>
            ${renderPostVideos(post)}
            ${renderPostPhotos(post)}
            ${currentRole() ? `<div class="fb-post__stats"><i class="far fa-comment"></i> ${commentCount}</div>` : ''}
            ${renderComments(post)}
        </article>`;
}

// Re-render one post everywhere it is shown.
function updatePostEverywhere(post) {
    postCache.set(post.id, post);
    document.querySelectorAll(`.fb-post[data-post-id="${post.id}"]`).forEach((el) => {
        el.outerHTML = renderPostCard(post);
    });
    postsState.feed = postsState.feed.map((p) => (p.id === post.id ? post : p));
}

function removePostEverywhere(postId) {
    document.querySelectorAll(`.fb-post[data-post-id="${postId}"]`).forEach((el) => el.remove());
    postsState.feed = postsState.feed.filter((p) => p.id !== postId);
    postCache.delete(postId);
}

// Called after a leave is submitted / cancelled: the practice post's comments changed.
async function refreshPracticePost(postId) {
    if (!postId) {
        await loadHomeFeed();
        return;
    }
    try {
        const post = await apiJson(`/api/posts/${postId}`);
        if (postsState.feed.some((p) => p.id === postId)) updatePostEverywhere(post);
        else await loadHomeFeed();
    } catch (error) {
        loadHomeFeed();
    }
}

// --- composer (首頁) -------------------------------------------------------------

function renderHomeComposer() {
    const root = document.getElementById('mh-compose');
    if (!root) return;
    const visibility = APP_CONFIG.posts?.default_visibility || 'members';
    root.innerHTML = `
        <form class="fb-composer" onsubmit="submitComposer(event)">
            <div class="fb-composer__row">
                ${userAvatar(getCurrentUsername(), '')}
                <textarea name="body" rows="1" maxlength="20000" placeholder="寫點什麼……" aria-label="貼文內容" oninput="autoGrowTextarea(this)" onfocus="this.closest('form').classList.add('is-open')"></textarea>
            </div>
            <div class="fb-composer__previews"></div>
            <div class="fb-composer__bar">
                <label class="fb-tool" title="加照片"><i class="far fa-image"></i><span>照片</span>
                    <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden onchange="addComposerPhotos(this)"></label>
                <select name="visibility" class="fb-visibility" aria-label="誰看得到">
                    <option value="members" ${visibility === 'members' ? 'selected' : ''}>只有隊員</option>
                    <option value="public" ${visibility === 'public' ? 'selected' : ''}>公開</option>
                </select>
                <button type="submit" class="court-btn court-btn--primary">發布</button>
            </div>
        </form>`;
}

function autoGrowTextarea(el) {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 420)}px`;
}

function addComposerPhotos(input) {
    const form = input.closest('form');
    const files = composerFiles.get(form) || [];
    files.push(...Array.from(input.files));
    composerFiles.set(form, files.slice(0, 60));
    input.value = '';
    form.classList.add('is-open');
    renderComposerPreviews(form);
}

function removeComposerPhoto(button, index) {
    const form = button.closest('form');
    const files = composerFiles.get(form) || [];
    files.splice(index, 1);
    renderComposerPreviews(form);
}

function renderComposerPreviews(form) {
    const box = form.querySelector('.fb-composer__previews');
    box.querySelectorAll('img').forEach((img) => URL.revokeObjectURL(img.src));
    const files = composerFiles.get(form) || [];
    box.innerHTML = files.map((file, index) => `
        <figure class="fb-preview"><img src="${URL.createObjectURL(file)}" alt="">
            <button type="button" title="移除" onclick="removeComposerPhoto(this, ${index})">&times;</button></figure>`).join('');
}

async function submitComposer(event) {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('button[type="submit"]');
    const files = composerFiles.get(form) || [];
    const body = form.body.value.trim();
    if (!body && !files.length) {
        form.body.focus();
        return;
    }
    await withButtonLoading(button, '發布中', async () => {
        try {
            let post = await apiJson('/api/posts', {
                method: 'POST',
                body: { body, visibility: form.visibility.value, with_photos: files.length > 0 },
            });
            if (files.length) post = (await sendPostPhotos(post.id, files)).post || post;
            composerFiles.delete(form);
            renderHomeComposer();
            showToast('已發布', 'success');
            postsState.feed = [post, ...postsState.feed];
            postsState.feedTotal += 1;
            renderHomeFeed();
        } catch (error) {
            showToast(error.message, 'error', 6000);
        }
    });
}

// --- home feed ----------------------------------------------------------------

async function loadHomeFeed(more = false) {
    const box = document.getElementById('mh-feed');
    if (!box || !currentRole()) return;
    const page = more ? postsState.feedPage + 1 : 1;
    try {
        const data = await apiJson(`/api/posts?page=${page}`);
        postsState.feed = more ? [...postsState.feed, ...data.posts] : data.posts;
        postsState.feedPage = page;
        postsState.feedTotal = data.total;
        renderHomeFeed();
    } catch (error) {
        box.innerHTML = `<p class="strategy-note">${escapeHtml(error.message)}</p>`;
    }
}

function renderHomeFeed() {
    const box = document.getElementById('mh-feed');
    if (!box) return;
    if (!postsState.feed.length) {
        box.innerHTML = '<p class="panel-placeholder">還沒有貼文，寫第一篇吧！</p>';
        return;
    }
    const hasMore = postsState.feed.length < postsState.feedTotal;
    box.innerHTML = `${postsState.feed.map(renderPostCard).join('')}
        ${hasMore ? '<div class="fb-feed__more"><button type="button" class="court-btn" onclick="loadHomeFeed(true)">看更多</button></div>' : ''}`;
}

// --- actions --------------------------------------------------------------------

async function submitComment(event, postId) {
    event.preventDefault();
    const input = event.target.querySelector('input');
    const body = input.value.trim();
    if (!body) return;
    input.disabled = true;
    try {
        const post = await apiJson(`/api/posts/${postId}/comments`, { method: 'POST', body: { body } });
        expandedComments.add(postId);
        updatePostEverywhere(post);
        document.querySelector(`.fb-post[data-post-id="${postId}"] .fb-comment-form input`)?.focus();
    } catch (error) {
        showToast(error.message, 'error');
        input.disabled = false;
    }
}

async function deleteComment(postId, commentId, isLeave) {
    if (!confirm(isLeave ? '取消這筆請假？' : '刪除這則留言？')) return;
    try {
        updatePostEverywhere(await apiJson(`/api/post_comments/${commentId}`, { method: 'DELETE' }));
        if (isLeave && typeof loadMemberHome === 'function') loadMemberHome({ keepFeed: true });
    } catch (error) {
        showToast(error.message, 'error');
    }
}

function editPost(postId) {
    const post = postCache.get(postId);
    const card = document.querySelector(`.fb-post[data-post-id="${postId}"] .fb-post__content`);
    if (!post || !card) return;
    card.innerHTML = `
        <form class="fb-edit" onsubmit="saveEditedPost(event, ${postId})">
            ${post.auto ? `<input name="title" maxlength="120" value="${escapeHtml(post.title)}" aria-label="標題">` : ''}
            <textarea name="body" rows="5" maxlength="20000" oninput="autoGrowTextarea(this)">${escapeHtml(post.body || '')}</textarea>
            <div class="fb-composer__bar">
                <select name="visibility" class="fb-visibility" aria-label="誰看得到">
                    <option value="members" ${post.visibility === 'members' ? 'selected' : ''}>只有隊員</option>
                    <option value="public" ${post.visibility === 'public' ? 'selected' : ''}>公開</option>
                </select>
                <button type="button" class="court-btn court-btn--ghost" onclick="updatePostEverywhere(postCache.get(${postId}))">取消</button>
                <button type="submit" class="court-btn court-btn--primary">儲存</button>
            </div>
        </form>`;
    const textarea = card.querySelector('textarea');
    autoGrowTextarea(textarea);
    textarea.focus();
}

async function saveEditedPost(event, postId) {
    event.preventDefault();
    const form = event.target;
    const post = postCache.get(postId);
    const body = { body: form.body.value, visibility: form.visibility.value, with_photos: (post.photos || []).length > 0 };
    if (form.title) body.title = form.title.value;
    await withButtonLoading(form.querySelector('button[type="submit"]'), '儲存中', async () => {
        try {
            updatePostEverywhere(await apiJson(`/api/posts/${postId}`, { method: 'PUT', body }));
            showToast('已更新', 'success');
        } catch (error) {
            showToast(error.message, 'error', 6000);
        }
    });
}

async function sendPostPhotos(postId, files) {
    const list = Array.from(files);
    let saved = 0;
    let post = null;
    const rejected = [];
    // small batches keep each request well under the upload size limit
    for (let i = 0; i < list.length; i += 6) {
        const form = new FormData();
        list.slice(i, i + 6).forEach((file) => form.append('file', file));
        const data = await apiJson(`/api/posts/${postId}/photos`, { method: 'POST', body: form });
        saved += data.saved || 0;
        post = data.post || post;
        rejected.push(...(data.rejected || []));
    }
    if (rejected.length) showToast(`有 ${rejected.length} 張沒有上傳：${rejected[0]}`, 'error', 7000);
    return { saved, post };
}

async function uploadPostPhotos(postId, input) {
    if (!input.files.length) return;
    showToast('照片上傳中...', 'info');
    try {
        const { saved, post } = await sendPostPhotos(postId, input.files);
        if (saved) showToast(`已上傳 ${saved} 張`, 'success');
        if (post) updatePostEverywhere(post);
    } catch (error) {
        showToast(error.message, 'error', 6000);
    }
    input.value = '';
}

async function deletePost(postId) {
    if (!confirm('刪除這篇貼文？照片和留言也會一起刪除。')) return;
    try {
        await apiJson(`/api/posts/${postId}`, { method: 'DELETE' });
        removePostEverywhere(postId);
        showToast('已刪除', 'success');
        postsState.feedTotal = Math.max(0, postsState.feedTotal - 1);
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function deletePostPhoto(postId, photoId) {
    if (!confirm('刪除這張照片？')) return;
    try {
        const data = await apiJson(`/api/post_photos/${photoId}`, { method: 'DELETE' });
        if (data.post) updatePostEverywhere(data.post);
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function copyPostText(postId) {
    const post = postCache.get(postId);
    if (!post) return;
    const videoLines = (post.videos || []).map((id) => `https://youtu.be/${id}`).filter((url) => !(post.body || '').includes(url));
    const text = [showsTitle(post) ? post.title : '', post.body, ...videoLines].filter(Boolean).join('\n\n').trim();
    try {
        await navigator.clipboard.writeText(text);
        showToast('已複製，可以貼到 FB 社團', 'success');
    } catch (error) {
        showToast('無法複製，請手動選取文字', 'error');
    }
}
