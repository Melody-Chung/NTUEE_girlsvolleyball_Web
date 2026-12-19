// ==========================================
// 貼文：練球文（自動）/ 比賽文 / 寒暑訓文 / 隊遊文，可翻找歷史紀錄
// ==========================================

const POST_CATEGORIES = { practice: '練球', match: '比賽', camp: '寒暑訓', trip: '隊遊', other: '其他' };
const postsState = { category: '', page: 1, total: 0, pageSize: 12, archive: null, posts: [], editing: null, searchTimer: null };

async function initPostsPanel() {
    renderPostsChips();
    await Promise.all([loadPostsArchive(), loadPosts(1)]);
}

async function loadPostsArchive() {
    try {
        postsState.archive = await apiJson('/api/posts/archive');
    } catch (error) {
        postsState.archive = { years: {} };
    }
    renderPostsChips();
    renderPostsYearOptions();
}

function postsCategoryCount(category) {
    const years = postsState.archive?.years || {};
    let total = 0;
    Object.values(years).forEach((months) => Object.values(months).forEach((cats) => {
        Object.entries(cats).forEach(([cat, n]) => { if (!category || cat === category) total += n; });
    }));
    return total;
}

function renderPostsChips() {
    const root = document.getElementById('posts-chips');
    if (!root) return;
    const items = [['', '全部'], ...Object.entries(POST_CATEGORIES)];
    root.innerHTML = items.map(([key, label]) => {
        const count = postsState.archive ? postsCategoryCount(key) : null;
        if (key === 'other' && !count) return '';
        return `<button type="button" role="tab" aria-selected="${postsState.category === key}" class="posts-chip${postsState.category === key ? ' is-active' : ''}${key ? ` posts-chip--${key}` : ''}" onclick="setPostsCategory('${key}')">${label}${count != null ? `<span>${count}</span>` : ''}</button>`;
    }).join('');
}

function renderPostsYearOptions() {
    const select = document.getElementById('posts-year');
    if (!select) return;
    const current = select.value;
    const years = Object.keys(postsState.archive?.years || {}).sort().reverse();
    select.innerHTML = '<option value="">所有年份</option>' + years.map((y) => `<option value="${escapeHtml(y)}">${escapeHtml(y)}</option>`).join('');
    select.value = years.includes(current) ? current : '';
    renderPostsMonthOptions();
}

function renderPostsMonthOptions() {
    const year = document.getElementById('posts-year')?.value || '';
    const select = document.getElementById('posts-month');
    if (!select) return;
    const months = Object.keys(postsState.archive?.years?.[year] || {}).sort();
    select.disabled = !year;
    select.innerHTML = '<option value="">整年</option>' + months.map((m) => `<option value="${Number(m)}">${Number(m)} 月</option>`).join('');
}

function setPostsCategory(category) {
    postsState.category = category;
    renderPostsChips();
    loadPosts(1);
}

function changePostsYear() {
    renderPostsMonthOptions();
    loadPosts(1);
}

function schedulePostsSearch() {
    clearTimeout(postsState.searchTimer);
    postsState.searchTimer = setTimeout(() => loadPosts(1), 300);
}

async function loadPosts(page = 1) {
    const list = document.getElementById('posts-list');
    if (!list) return;
    const params = new URLSearchParams({ page: String(page) });
    if (postsState.category) params.set('category', postsState.category);
    const q = document.getElementById('posts-search')?.value.trim();
    if (q) params.set('q', q);
    const year = document.getElementById('posts-year')?.value;
    if (year) params.set('year', year);
    const month = document.getElementById('posts-month')?.value;
    if (year && month) params.set('month', month);
    try {
        const data = await apiJson(`/api/posts?${params}`);
        Object.assign(postsState, { posts: data.posts, total: data.total, page: data.page, pageSize: data.page_size });
        renderPostsList();
    } catch (error) {
        list.innerHTML = `<p class="panel-placeholder panel-placeholder--error">${escapeHtml(error.message)}</p>`;
    }
}

function formatPostDate(post) {
    const fmt = (iso) => {
        const [y, m, d] = String(iso || '').split('-').map(Number);
        if (!y) return '';
        const weekday = '日一二三四五六'[new Date(y, m - 1, d).getDay()];
        return `${y}/${m}/${d}（${weekday}）`;
    };
    return post.end_date && post.end_date !== post.event_date ? `${fmt(post.event_date)} – ${fmt(post.end_date)}` : fmt(post.event_date);
}

function renderPostBody(text) {
    const escaped = escapeHtml(text || '');
    return escaped.replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
}

function renderPostCard(post) {
    const photos = (post.photos || []).map((photo) => `
        <figure class="post-photo">
            <a href="${escapeHtml(photo.url)}" target="_blank" rel="noopener"><img src="${escapeHtml(photo.thumb_url || photo.url)}" alt="" loading="lazy"></a>
            ${post.can_edit ? `<button type="button" class="post-photo__remove" title="刪除照片" onclick="deletePostPhoto(${photo.id})">&times;</button>` : ''}
        </figure>`).join('');
    const videos = (post.videos || []).map((id) => `
        <a class="post-video" href="https://www.youtube.com/watch?v=${encodeURIComponent(id)}" target="_blank" rel="noopener">
            <img src="https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg" alt="YouTube 影片" loading="lazy"><i class="fas fa-play"></i>
        </a>`).join('');
    const long = (post.body || '').length > 280 || (post.body || '').split('\n').length > 8;
    return `
        <article class="post-card post-card--${escapeHtml(post.category)}" id="post-${post.id}">
            <header class="post-card__head">
                <span class="post-cat post-cat--${escapeHtml(post.category)}">${escapeHtml(post.category_label)}</span>
                <div class="post-card__titles">
                    <h5>${escapeHtml(post.title)}</h5>
                    <div class="post-card__meta">
                        <span>${escapeHtml(formatPostDate(post))}</span>
                        <span>${post.auto ? '<i class="fas fa-robot"></i> 自動發布' : escapeHtml(post.author || '')}</span>
                        <span title="${post.visibility === 'public' ? '公開：未登入也看得到' : '只有隊員看得到'}"><i class="fas ${post.visibility === 'public' ? 'fa-globe-asia' : 'fa-lock'}"></i></span>
                    </div>
                </div>
                <div class="post-card__actions">
                    <button type="button" class="icon-btn" title="複製內文（貼到 FB 社團）" onclick="copyPostText(${post.id})"><i class="far fa-copy"></i></button>
                    ${post.can_edit ? `
                        <label class="icon-btn" title="加照片"><i class="far fa-image"></i><input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden onchange="uploadPostPhotos(${post.id}, this)"></label>
                        <button type="button" class="icon-btn" title="編輯" onclick="openPostEditor(${post.id})"><i class="fas fa-pen"></i></button>
                        <button type="button" class="icon-btn icon-btn--danger" title="刪除" onclick="deletePost(${post.id})"><i class="far fa-trash-alt"></i></button>` : ''}
                </div>
            </header>
            ${post.body ? `<div class="post-card__body${long ? ' is-clamped' : ''}">${renderPostBody(post.body)}</div>
            ${long ? `<button type="button" class="link-btn post-card__more" onclick="this.previousElementSibling.classList.toggle('is-clamped'); this.textContent = this.textContent === '展開全文' ? '收合' : '展開全文'">展開全文</button>` : ''}` : ''}
            ${videos ? `<div class="post-videos">${videos}</div>` : ''}
            ${photos ? `<div class="post-photos">${photos}</div>` : ''}
        </article>`;
}

function renderPostsList() {
    const list = document.getElementById('posts-list');
    const pager = document.getElementById('posts-pager');
    if (!list) return;
    if (!postsState.posts.length) {
        const filtered = postsState.category || document.getElementById('posts-search')?.value || document.getElementById('posts-year')?.value;
        list.innerHTML = `<p class="panel-placeholder">${filtered ? '找不到符合條件的貼文。' : '還沒有貼文。按「發文」寫第一篇吧！'}</p>`;
    } else {
        list.innerHTML = postsState.posts.map(renderPostCard).join('');
    }
    const pages = Math.max(1, Math.ceil(postsState.total / postsState.pageSize));
    if (pager) {
        pager.innerHTML = pages > 1 ? `
            <button type="button" class="court-btn" ${postsState.page <= 1 ? 'disabled' : ''} onclick="loadPosts(${postsState.page - 1}); scrollToPostsTop()">較新</button>
            <span>第 ${postsState.page} / ${pages} 頁　共 ${postsState.total} 篇</span>
            <button type="button" class="court-btn" ${postsState.page >= pages ? 'disabled' : ''} onclick="loadPosts(${postsState.page + 1}); scrollToPostsTop()">較舊</button>` : '';
    }
}

function scrollToPostsTop() {
    document.getElementById('posts')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function openPostEditor(postId = null) {
    const root = document.getElementById('posts-editor');
    if (!root) return;
    const post = postId ? postsState.posts.find((p) => p.id === postId) : null;
    postsState.editing = post ? post.id : null;
    const category = post?.category || (postsState.category && postsState.category !== 'practice' ? postsState.category : 'match');
    const categoryOptions = Object.entries(POST_CATEGORIES)
        .filter(([key]) => key !== 'practice' || isCaptainRole() || category === 'practice')
        .map(([key, label]) => `<option value="${key}" ${key === category ? 'selected' : ''}>${label}</option>`).join('');
    const defaultVisibility = APP_CONFIG.posts?.default_visibility || 'members';
    root.innerHTML = `
        <form class="card post-editor" onsubmit="event.preventDefault(); savePost(this)">
            <div class="post-editor__grid">
                <label>分類<select name="category" onchange="togglePostEndDate(this.form)">${categoryOptions}</select></label>
                <label class="post-editor__title">標題<input name="title" maxlength="120" required value="${escapeHtml(post?.title || '')}" placeholder="例如：大電盃 vs 機械"></label>
                <label>日期<input type="date" name="event_date" required value="${escapeHtml(post?.event_date || todayIso())}"></label>
                <label class="post-editor__end">結束日期<input type="date" name="end_date" value="${escapeHtml(post?.end_date || '')}"></label>
                <label>誰看得到<select name="visibility">
                    <option value="members" ${(post?.visibility || defaultVisibility) === 'members' ? 'selected' : ''}>只有隊員</option>
                    <option value="public" ${(post?.visibility || defaultVisibility) === 'public' ? 'selected' : ''}>公開</option>
                </select></label>
            </div>
            <label>內容<textarea name="body" rows="7" maxlength="20000" placeholder="比分、心得、行程……">${escapeHtml(post?.body || '')}</textarea></label>
            <label>YouTube 影片（一行一個網址）<textarea name="videos" rows="2" placeholder="https://youtu.be/...">${escapeHtml((post?.videos || []).map((id) => `https://youtu.be/${id}`).join('\n'))}</textarea></label>
            <label>照片<input type="file" name="photos" accept="image/jpeg,image/png,image/webp,image/gif" multiple></label>
            <p class="settings-note">照片會移除 GPS 等拍攝資訊；有連結 Google 時會自動備份到雲端硬碟。</p>
            <div class="post-editor__actions">
                <button type="button" class="court-btn court-btn--ghost" onclick="closePostEditor()">取消</button>
                <button type="submit" class="court-btn court-btn--primary">${post ? '儲存' : '發布'}</button>
            </div>
        </form>`;
    togglePostEndDate(root.querySelector('form'));
    root.scrollIntoView({ behavior: 'smooth', block: 'start' });
    root.querySelector('input[name="title"]').focus({ preventScroll: true });
}

function togglePostEndDate(form) {
    const show = ['camp', 'trip', 'match'].includes(form.category.value);
    form.querySelector('.post-editor__end').hidden = !show;
}

function closePostEditor() {
    const root = document.getElementById('posts-editor');
    if (root) root.innerHTML = '';
    postsState.editing = null;
}

async function savePost(form) {
    const button = form.querySelector('button[type="submit"]');
    const body = {
        category: form.category.value,
        title: form.title.value.trim(),
        event_date: form.event_date.value,
        end_date: form.querySelector('.post-editor__end').hidden ? null : (form.end_date.value || null),
        visibility: form.visibility.value,
        body: form.body.value,
        videos: form.videos.value.split(/\s+/).filter(Boolean),
    };
    await withButtonLoading(button, '儲存中', async () => {
        try {
            const editing = postsState.editing;
            const post = await apiJson(editing ? `/api/posts/${editing}` : '/api/posts', { method: editing ? 'PUT' : 'POST', body });
            if (form.photos.files.length) await sendPostPhotos(post.id, form.photos.files);
            closePostEditor();
            showToast(editing ? '已更新' : '已發布', 'success');
            await Promise.all([loadPostsArchive(), loadPosts(editing ? postsState.page : 1)]);
        } catch (error) {
            showToast(error.message, 'error', 6000);
        }
    });
}

async function sendPostPhotos(postId, files) {
    const list = Array.from(files);
    let saved = 0;
    const rejected = [];
    // small batches keep each request well under the upload size limit
    for (let i = 0; i < list.length; i += 6) {
        const form = new FormData();
        list.slice(i, i + 6).forEach((file) => form.append('file', file));
        const data = await apiJson(`/api/posts/${postId}/photos`, { method: 'POST', body: form });
        saved += data.saved || 0;
        rejected.push(...(data.rejected || []));
    }
    if (rejected.length) showToast(`有 ${rejected.length} 張沒有上傳：${rejected[0]}`, 'error', 7000);
    return saved;
}

async function uploadPostPhotos(postId, input) {
    if (!input.files.length) return;
    showToast('照片上傳中...', 'info');
    try {
        const saved = await sendPostPhotos(postId, input.files);
        if (saved) showToast(`已上傳 ${saved} 張`, 'success');
        await loadPosts(postsState.page);
    } catch (error) {
        showToast(error.message, 'error', 6000);
    }
    input.value = '';
}

async function deletePost(postId) {
    const post = postsState.posts.find((p) => p.id === postId);
    if (!confirm(`刪除「${post?.title || ''}」？照片也會一起從網站刪除（雲端硬碟的備份會保留）。`)) return;
    try {
        await apiJson(`/api/posts/${postId}`, { method: 'DELETE' });
        showToast('已刪除', 'success');
        await Promise.all([loadPostsArchive(), loadPosts(postsState.page)]);
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function deletePostPhoto(photoId) {
    if (!confirm('刪除這張照片？')) return;
    try {
        await apiJson(`/api/post_photos/${photoId}`, { method: 'DELETE' });
        await loadPosts(postsState.page);
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function copyPostText(postId) {
    const post = postsState.posts.find((p) => p.id === postId);
    if (!post) return;
    const videoLines = (post.videos || []).map((id) => `https://youtu.be/${id}`);
    const text = [post.title, formatPostDate(post), '', post.body, ...(videoLines.length ? ['', ...videoLines] : [])].join('\n').trim();
    try {
        await navigator.clipboard.writeText(text);
        showToast('已複製，可以貼到 FB 社團', 'success');
    } catch (error) {
        showToast('無法複製，請手動選取文字', 'error');
    }
}
