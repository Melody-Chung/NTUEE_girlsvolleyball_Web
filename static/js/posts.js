// ==========================================
// 貼文：像 FB 社團一樣「寫點什麼」+ 照片，下面可以留言。
// 首頁：發文框、置頂的練球文（本身就是練球卡，member_home.js 畫內容；請假變成它的留言）、最新一篇貼文。
// 「貼文」頁：全部貼文和練球文，往下滑自動載入更早的。
// ==========================================

const postsState = {
    feed: [], feedTotal: 0,                                  // home: the latest free post
    all: [], allPage: 0, allTotal: 0, allLoading: false,     // 貼文 page
};
const HOME_LATEST = 1;
const composerFiles = new WeakMap();
const postCache = new Map();
const expandedComments = new Set();
const COMMENTS_SHOWN = 3;

// --- shared helpers ---------------------------------------------------------

// The same post can be on the home page, the 貼文 page and in a dialog: the one on screen.
function visiblePost(postId) {
    const cards = [...document.querySelectorAll(`.fb-post[data-post-id="${postId}"]`)];
    return cards.find((el) => el.closest('dialog[open]')) || cards.find((el) => el.offsetParent !== null) || cards[0] || null;
}

function isMatchPost(post) {
    return post.auto && post.category === 'match';
}

function postAvatar(post) {
    if (isMatchPost(post)) return '<span class="member-avatar fb-avatar fb-avatar--match"><i class="fas fa-trophy"></i></span>';
    if (post.auto) return '<span class="member-avatar fb-avatar fb-avatar--bot"><i class="fas fa-volleyball-ball"></i></span>';
    return userAvatar(post.author, '');
}

// 暱稱 if they set one (the roster may arrive after this is drawn: team.js fills it in then).
function displayName(name) {
    return typeof teamDisplayName === 'function' ? teamDisplayName(name) : (name || '');
}

function nameTag(name) {
    return `<span data-name="${escapeHtml(name || '')}">${escapeHtml(displayName(name))}</span>`;
}

function userAvatar(name, size = 'sm') {
    if (typeof teamAvatar === 'function' && name) return teamAvatar(name, size); // 頭貼 + online dot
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
            <a href="${escapeHtml(photo.url)}" onclick="event.preventDefault(); openPostPhoto(${post.id}, ${index})"><img src="${escapeHtml(photo.thumb_url || photo.url)}" alt="照片 ${index + 1}" loading="lazy"></a>
            ${index === shown.length - 1 && more > 0 ? `<span class="fb-photo__more">+${more}</span>` : ''}
            ${post.can_edit ? `<button type="button" class="fb-photo__remove" title="刪除照片" onclick="deletePostPhoto(${post.id}, ${photo.id})">&times;</button>` : ''}
        </figure>`).join('')}</div>`;
}

function openPostPhoto(postId, index) {
    const urls = (postCache.get(postId)?.photos || []).map((photo) => photo.url);
    closePostDialog(); // the viewer sits below native dialogs
    if (urls.length) openLightbox(urls[index], urls);
}

function renderPostVideos(post) {
    const videos = post.videos || [];
    if (!videos.length) return '';
    return `<div class="fb-videos">${videos.map((id) => `
        <a class="post-video" href="https://www.youtube.com/watch?v=${encodeURIComponent(id)}" target="_blank" rel="noopener">
            <img src="https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg" alt="YouTube 影片" loading="lazy"><i class="fas fa-play"></i>
        </a>`).join('')}</div>`;
}

// Comments come as threads: a top comment with its replies (one level) indented under it.
const expandedReplies = new Set();      // thread (top comment id) showing all its replies
let replyTarget = null;                 // { postId, threadId, commentId, username } while replying
const REPLIES_SHOWN = 2;

function commentThreads(post) {
    const all = post.comments || [];
    const tops = all.filter((c) => !c.parent_id || !all.some((p) => p.id === c.parent_id));
    return tops.map((top) => ({ top, replies: all.filter((c) => c.parent_id === top.id) }));
}

function renderComment(post, c, threadId, isReply, threadAuthor) {
    const replyTo = isReply && c.reply_to && c.reply_to !== threadAuthor ? `<span class="fb-comment__to"><i class="fas fa-caret-right"></i> ${nameTag(c.reply_to)}</span>` : '';
    const reply = `<button type="button" class="link-btn" onclick="startReply(${post.id}, ${threadId}, ${c.id})">回覆</button>`;
    const remove = c.can_delete ? `<button type="button" class="link-btn" onclick="deleteComment(${post.id}, ${c.id}, ${c.attendance_id ? 'true' : 'false'})">${c.attendance_id ? '取消請假' : '刪除'}</button>` : '';
    return `
        <div class="fb-comment${c.attendance_id ? ' fb-comment--leave' : ''}${isReply ? ' fb-comment--reply' : ''}" data-comment-id="${c.id}">
            ${userAvatar(c.username)}
            <div class="fb-comment__main">
                <div class="fb-comment__bubble">
                    <div class="fb-comment__who"><strong>${nameTag(c.username)}</strong>${roleBadge(c.role)}${replyTo}<small>${postTime(c.created_at)}</small></div>
                    <div class="fb-comment__text">${linkify(c.body).replace(/\n/g, '<br>')}</div>
                </div>
                <div class="fb-comment__meta">${reply}${remove}</div>
            </div>
        </div>`;
}

function renderReplyForm(post, threadId) {
    if (!replyTarget || replyTarget.postId !== post.id || replyTarget.threadId !== threadId) return '';
    return `
        <form class="fb-comment-form fb-comment-form--reply" onsubmit="submitComment(event, ${post.id}, ${replyTarget.commentId})">
            ${userAvatar(getCurrentUsername())}
            <input type="text" maxlength="2000" placeholder="回覆 ${escapeHtml(displayName(replyTarget.username))}……" aria-label="回覆 ${escapeHtml(displayName(replyTarget.username))}">
            <button type="button" class="fb-comment-form__cancel" title="取消" onclick="cancelReply(${post.id})"><i class="fas fa-times"></i></button>
            <button type="submit" class="fb-comment-form__send" title="送出"><i class="fas fa-paper-plane"></i></button>
        </form>`;
}

function renderThread(post, { top, replies }) {
    const open = expandedReplies.has(top.id) || replies.length <= REPLIES_SHOWN
        || (replyTarget && replyTarget.threadId === top.id);
    const shown = open ? replies : replies.slice(-REPLIES_SHOWN);
    const hidden = replies.length - shown.length;
    return `
        <div class="fb-thread">
            ${renderComment(post, top, top.id, false)}
            ${replies.length ? `<div class="fb-thread__replies">
                ${hidden ? `<button type="button" class="fb-comments__more fb-thread__more" onclick="toggleReplies(${post.id}, ${top.id}, true)"><i class="fas fa-level-up-alt fa-rotate-90"></i> 查看另外 ${hidden} 則回覆</button>` : ''}
                ${shown.map((c) => renderComment(post, c, top.id, true, top.username)).join('')}
                ${replies.length > REPLIES_SHOWN && open && expandedReplies.has(top.id) ? `<button type="button" class="fb-comments__more fb-thread__more" onclick="toggleReplies(${post.id}, ${top.id}, false)"><i class="fas fa-chevron-up"></i> 收起回覆</button>` : ''}
            </div>` : ''}
            ${renderReplyForm(post, top.id) ? `<div class="fb-thread__replies">${renderReplyForm(post, top.id)}</div>` : ''}
        </div>`;
}

function renderComments(post) {
    if (!currentRole()) return '';
    const threads = commentThreads(post);
    const expanded = expandedComments.has(post.id) || threads.length <= COMMENTS_SHOWN
        || (replyTarget && replyTarget.postId === post.id && threads.slice(0, -COMMENTS_SHOWN).some((t) => t.top.id === replyTarget.threadId));
    const visible = expanded ? threads : threads.slice(-COMMENTS_SHOWN);
    return `
        <div class="fb-comments">
            ${threads.length > COMMENTS_SHOWN ? (expanded
                ? `<button type="button" class="fb-comments__more" onclick="toggleComments(${post.id}, false)"><i class="fas fa-chevron-up"></i> 收起留言</button>`
                : `<button type="button" class="fb-comments__more" onclick="toggleComments(${post.id}, true)"><i class="fas fa-chevron-down"></i> 查看全部 ${threads.length} 則留言</button>`) : ''}
            ${visible.map((t) => renderThread(post, t)).join('')}
            <form class="fb-comment-form" onsubmit="submitComment(event, ${post.id})">
                ${userAvatar(getCurrentUsername())}
                <input type="text" maxlength="2000" placeholder="留言……" aria-label="留言">
                <button type="submit" class="fb-comment-form__send" title="送出"><i class="fas fa-paper-plane"></i></button>
            </form>
        </div>`;
}

function toggleReplies(postId, threadId, open) {
    if (open) expandedReplies.add(threadId);
    else expandedReplies.delete(threadId);
    const post = postCache.get(postId);
    if (post) updatePostEverywhere(post);
}

function startReply(postId, threadId, commentId) {
    const post = postCache.get(postId);
    const target = (post?.comments || []).find((c) => c.id === commentId);
    if (!post || !target) return;
    replyTarget = { postId, threadId, commentId, username: target.username };
    updatePostEverywhere(post);
    visiblePost(postId)?.querySelector('.fb-comment-form--reply input')?.focus();
}

function cancelReply(postId) {
    replyTarget = null;
    const post = postCache.get(postId);
    if (post) updatePostEverywhere(post);
}

// More than COMMENTS_SHOWN comments: show the latest few, or all of them (toggle).
function toggleComments(postId, open) {
    if (open) expandedComments.add(postId);
    else expandedComments.delete(postId);
    const post = postCache.get(postId);
    if (post) updatePostEverywhere(post);
    if (!open) visiblePost(postId)?.querySelector('.fb-comments')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function isPinnedPractice(post) {
    return typeof mhIsPinned === 'function' && mhIsPinned(post);
}

// pinned: drawn as the home page's practice card (only there; elsewhere it is a normal post).
function renderPostCard(post, { pinned = false } = {}) {
    postCache.set(post.id, post);
    const lines = (post.body || '').split('\n').length;
    const long = post.auto ? lines > 2 : ((post.body || '').length > 320 || lines > 9);
    const commentCount = (post.comments || []).length;
    return `
        <article class="fb-post${post.auto && !isMatchPost(post) ? ' fb-post--practice' : ''}${isMatchPost(post) ? ' fb-post--match' : ''}${pinned ? ' fb-post--pinned' : ''}" data-post-id="${post.id}">
            <header class="fb-post__head">
                ${postAvatar(post)}
                <div class="fb-post__who">
                    <strong>${isMatchPost(post) ? '比賽小幫手' : (post.auto ? '練球小幫手' : nameTag(post.author || ''))}</strong>
                    <small>${pinned ? '<span class="fb-pin"><i class="fas fa-thumbtack"></i> 置頂</span>' : ''}${roleBadge(post.author_role)}${postTime(post.created_at)} · <i class="fas ${post.visibility === 'public' ? 'fa-globe-asia' : 'fa-user-friends'}" title="${post.visibility === 'public' ? '公開' : '只有隊員'}"></i></small>
                </div>
                <div class="fb-post__actions">
                    ${currentRole() ? `<button type="button" class="icon-btn fb-follow${post.following ? ' is-on' : ''}" title="${post.following ? '已開啟留言通知（按一下關閉）' : '開啟留言通知'}" aria-pressed="${post.following ? 'true' : 'false'}" onclick="togglePostFollow(${post.id})"><i class="${post.following ? 'fas' : 'far'} fa-bell"></i></button>` : ''}
                    <details class="ui-pop">
                        <summary class="icon-btn" aria-label="更多" title="更多"><i class="fas fa-ellipsis-h"></i></summary>
                        <div class="ui-pop__panel ui-pop__panel--menu" onclick="this.closest('details').open = false">
                            ${post.can_edit && !pinned ? `
                                <button type="button" onclick="editPost(${post.id})"><i class="fas fa-pen"></i><span>編輯</span></button>
                                <button type="button" onclick="pickPostPhotos(${post.id})"><i class="far fa-image"></i><span>加照片</span></button>` : ''}
                            <button type="button" onclick="copyPostText(${post.id})"><i class="far fa-copy"></i><span>複製內文</span></button>
                            ${post.can_edit && !pinned ? `<button type="button" class="is-danger" onclick="deletePost(${post.id})"><i class="far fa-trash-alt"></i><span>刪除貼文</span></button>` : ''}
                        </div>
                    </details>
                </div>
            </header>
            <div class="fb-post__content">
                ${pinned ? mhPracticeContent(post) : `
                ${showsTitle(post) ? `<h5 class="fb-post__title">${post.auto && post.category === 'practice' ? practiceHeading(post) : escapeHtml(post.title)}${isMatchPost(post) ? matchCountdown(post) : ''}</h5>` : ''}
                ${post.body ? `<div class="fb-post__body${long ? ' is-clamped' : ''}${post.auto ? ' fb-post__body--practice' : ''}">${linkify(post.body)}</div>
                ${long ? `<button type="button" class="fb-post__more" onclick="this.previousElementSibling.classList.toggle('is-clamped'); this.textContent = this.textContent === '顯示更多' ? '收合' : '顯示更多'">顯示更多</button>` : ''}` : ''}`}
            </div>
            ${renderPostVideos(post)}
            ${renderPostPhotos(post)}
            ${currentRole() ? `<div class="fb-post__stats"><i class="far fa-comment"></i> ${commentCount}</div>` : ''}
            ${renderComments(post)}
        </article>`;
}

// Auto 練球文 titles are stored FB-style ("[W16]", "[寒訓]") for copying; on the site they show
// as a week badge + the date. A title the captain changed is shown as written.
function practiceWeekBadge(post) {
    const match = /^\[(W(\d+)|寒訓|暑訓)\]$/.exec(post.title || '');
    if (!match) return '';
    const text = match[2] ? `第 ${match[2]} 週` : match[1];
    return `<span class="fb-week${match[2] ? '' : ' is-break'}">${text}</span>`;
}

function practiceHeading(post) {
    const badge = practiceWeekBadge(post);
    if (!badge) return escapeHtml(post.title || '');
    const d = new Date(`${post.event_date}T00:00:00`);
    const weekday = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return `${badge}<span class="fb-week-date">${d.getMonth() + 1}/${d.getDate()}（${weekday}）練球</span>`;
}

function matchCountdown(post) {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const days = Math.round((new Date(`${post.event_date}T00:00:00`) - start) / 86400000);
    const text = days < 0 ? '已結束' : days === 0 ? '今天' : days === 1 ? '明天' : `還有 ${days} 天`;
    return `<span class="fb-countdown${days <= 1 && days >= 0 ? ' is-soon' : ''}">${text}</span>`;
}

// Re-render one post everywhere it is shown.
function updatePostEverywhere(post) {
    const pinned = isPinnedPractice(post);
    if (pinned) {
        mhSaveDraft();
        memberHomeState.practicePost = post;
    }
    postCache.set(post.id, post);
    document.querySelectorAll(`.fb-post[data-post-id="${post.id}"]`).forEach((el) => {
        const draft = el.querySelector('.fb-comments > .fb-comment-form input')?.value;
        const fresh = document.createElement('template');
        fresh.innerHTML = renderPostCard(post, { pinned: el.classList.contains('fb-post--pinned') }).trim();
        const card = fresh.content.firstElementChild;
        const input = card.querySelector('.fb-comments > .fb-comment-form input');
        if (draft && input) input.value = draft; // a half-written comment survives
        el.replaceWith(card);
    });
    ['feed', 'all'].forEach((key) => {
        postsState[key] = postsState[key].map((p) => (p.id === post.id ? post : p));
    });
    if (typeof memberHomeState !== 'undefined') {
        memberHomeState.matchPosts = memberHomeState.matchPosts.map((item) => (item.post?.id === post.id ? { ...item, post } : item));
    }
    if (pinned) mhAfterRender();
}

function removePostEverywhere(postId) {
    document.querySelectorAll(`.fb-post[data-post-id="${postId}"]`).forEach((el) => el.remove());
    const wasLatest = postsState.feed.some((p) => p.id === postId);
    postsState.feed = postsState.feed.filter((p) => p.id !== postId);
    if (postsState.all.some((p) => p.id === postId)) postsState.allTotal = Math.max(0, postsState.allTotal - 1);
    postsState.all = postsState.all.filter((p) => p.id !== postId);
    postCache.delete(postId);
    if (wasLatest) loadHomeFeed(); // the next newest post moves up
}

// Called after a leave is submitted / cancelled: the practice post's comments changed.
async function refreshPracticePost(postId) {
    if (!postId) {
        await loadHomeFeed();
        return;
    }
    try {
        const post = await apiJson(`/api/posts/${postId}`);
        if (isPinnedPractice(post) || postCache.has(postId)) updatePostEverywhere(post);
        else await loadHomeFeed();
    } catch (error) {
        loadHomeFeed();
    }
}

// --- composer (首頁) -------------------------------------------------------------

function renderHomeComposer() {
    document.querySelectorAll('#mh-compose, #posts-compose').forEach(renderComposer);
}

function renderComposer(root) {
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
            <button type="button" title="移除" aria-label="移除這張" onclick="removeComposerPhoto(this, ${index})">&times;</button></figure>`).join('');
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
            renderComposer(form.parentElement);
            showToast('已發布', 'success');
            postsState.feed = [post];
            postsState.feedTotal += 1;
            renderHomeFeed();
            if (postsState.allPage && ['', 'plain', undefined].includes(postsState.filter) && !postsState.query) {
                postsState.all = [post, ...postsState.all];
                postsState.allTotal += 1;
                renderAllPosts();
            }
        } catch (error) {
            showToast(error.message, 'error', 6000);
        }
    });
}

// --- home feed: pinned 練球文 + the latest free post ----------------------------------------

async function loadHomeFeed() {
    if (!document.getElementById('mh-feed') || !currentRole()) return;
    try {
        const data = await apiJson('/api/posts?category=general&page=1');
        postsState.feed = data.posts.slice(0, HOME_LATEST);
        postsState.feedTotal = data.total;
        postsState.feedError = '';
    } catch (error) {
        postsState.feedError = error.message;
    }
    // while the whole page is loading, loadMemberHome draws once with the 練球文 on top
    if (!memberHomeState.loading) renderHomeFeed();
}

function renderHomeFeed() {
    const box = document.getElementById('mh-feed');
    if (!box) return;
    const pinned = typeof mhPinnedPost === 'function' ? mhPinnedPost() : null;
    if (pinned) mhSaveDraft();
    const latest = postsState.feed.filter((p) => !pinned || p.id !== pinned.id);
    const matches = typeof mhMatchPosts === 'function' ? mhMatchPosts() : [];
    box.innerHTML = `${pinned ? renderPostCard(pinned, { pinned: true }) : (typeof mhNoPracticeCard === 'function' ? mhNoPracticeCard() : '')}
        ${matches.map((p) => renderPostCard(p)).join('')}
        ${latest.length ? `<div class="fb-feed__label">最新貼文</div>${latest.map((p) => renderPostCard(p)).join('')}`
        : (postsState.feedError ? loadFailedHtml(postsState.feedError, 'loadHomeFeed()') : '<p class="panel-placeholder">還沒有貼文，寫第一篇吧！</p>')}
        <div class="fb-feed__more"><button type="button" class="court-btn" onclick="showSection('posts')">看全部貼文${postsState.feedTotal > latest.length ? `（還有 ${postsState.feedTotal - latest.length} 篇）` : ''} <i class="fas fa-arrow-right"></i></button></div>`;
    if (pinned) mhAfterRender();
}

// --- 貼文 page: every post, newest first; more load as you scroll down ------------------------

let postsObserver = null;

async function loadAllPosts(more = false) {
    const box = document.getElementById('posts-feed');
    if (!box || !currentRole() || postsState.allLoading) return;
    if (more && postsState.all.length >= postsState.allTotal) return;
    const composer = document.getElementById('posts-compose');
    if (composer && !composer.firstElementChild) renderComposer(composer);
    postsState.allLoading = true;
    const page = more ? postsState.allPage + 1 : 1;
    try {
        const filter = postsState.filter || '';
        const query = postsState.query || '';
        const data = await apiJson(`/api/posts?page=${page}${filter ? `&category=${filter}` : ''}${query ? `&q=${encodeURIComponent(query)}` : ''}`);
        if (filter !== (postsState.filter || '') || query !== (postsState.query || '')) return; // changed while loading
        const seen = new Set(more ? postsState.all.map((p) => p.id) : []);
        postsState.all = [...(more ? postsState.all : []), ...data.posts.filter((p) => !seen.has(p.id))];
        postsState.allPage = page;
        postsState.allTotal = data.total;
        renderAllPosts();
    } catch (error) {
        if (!more) box.innerHTML = loadFailedHtml(error.message, 'reloadPosts()');
        else showToast(error.message, 'error');
    } finally {
        postsState.allLoading = false;
    }
    watchPostsSentinel();
}

// 全部 / 練球文 / 比賽文 / 一般貼文 on the 貼文 page.
function setPostsFilter(filter) {
    postsState.filter = filter;
    document.querySelectorAll('#posts-filter [data-filter]').forEach((btn) => {
        const on = btn.dataset.filter === filter;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    reloadPosts();
}

function reloadPosts() {
    postsState.all = [];
    postsState.allTotal = 0;
    postsState.allLoading = false;
    const box = document.getElementById('posts-feed');
    if (box) box.innerHTML = '<div class="skeleton skeleton--card"></div>';
    loadAllPosts();
}

let postsSearchTimer = 0;
function searchPosts(value) {
    clearTimeout(postsSearchTimer);
    postsSearchTimer = setTimeout(() => {
        if (value.trim() === (postsState.query || '')) return;
        postsState.query = value.trim();
        reloadPosts();
    }, 300);
}

function renderAllPosts() {
    const box = document.getElementById('posts-feed');
    const sentinel = document.getElementById('posts-sentinel');
    if (!box) return;
    const empty = postsState.query ? `找不到「${escapeHtml(postsState.query)}」。` : { practice: '還沒有練球文。', match: '還沒有比賽文。', plain: '還沒有一般貼文。' }[postsState.filter] || '還沒有貼文。';
    box.innerHTML = postsState.all.length ? postsState.all.map((p) => renderPostCard(p)).join('') : `<p class="panel-placeholder">${empty}</p>`;
    if (sentinel) {
        const more = postsState.all.length < postsState.allTotal;
        sentinel.innerHTML = more
            ? '<button type="button" class="court-btn" onclick="loadAllPosts(true)">載入更早的貼文</button>'
            : (postsState.all.length ? '<p class="strategy-note">沒有更早的貼文了</p>' : '');
    }
}

// Load the next page when the bottom of the list scrolls into view (the button stays as a fallback).
function watchPostsSentinel() {
    const sentinel = document.getElementById('posts-sentinel');
    if (!sentinel || !('IntersectionObserver' in window)) return;
    if (!postsObserver) {
        postsObserver = new IntersectionObserver((entries) => {
            const section = document.getElementById('posts');
            if (entries.some((e) => e.isIntersecting) && section && section.style.display !== 'none') loadAllPosts(true);
        }, { root: document.querySelector('.content-wrapper'), rootMargin: '0px 0px 400px 0px' });
        postsObserver.observe(sentinel);
    }
}

// --- actions --------------------------------------------------------------------

async function submitComment(event, postId, parentId = 0) {
    event.preventDefault();
    const input = event.target.querySelector('input');
    const body = input.value.trim();
    if (!body) return;
    input.disabled = true;
    input.value = ''; // so the redraw below doesn't keep it as a draft
    try {
        const post = await apiJson(`/api/posts/${postId}/comments`, { method: 'POST', body: parentId ? { body, parent_id: parentId } : { body } });
        if (parentId) {
            if (replyTarget) expandedReplies.add(replyTarget.threadId);
            replyTarget = null;
        } else {
            expandedComments.add(postId);
        }
        updatePostEverywhere(post);
        if (!parentId) visiblePost(postId)?.querySelector('.fb-comments > .fb-comment-form input')?.focus();
    } catch (error) {
        showToast(error.message, 'error');
        input.disabled = false;
        input.value = body;
    }
}

async function deleteComment(postId, commentId, isLeave) {
    if (!(await (isLeave ? uiConfirm('取消這筆請假？', { ok: '取消請假', cancel: '保留', danger: true }) : uiConfirm('刪除這則留言？')))) return;
    try {
        updatePostEverywhere(await apiJson(`/api/post_comments/${commentId}`, { method: 'DELETE' }));
        if (isLeave && typeof loadMemberHome === 'function') loadMemberHome({ keepFeed: true });
    } catch (error) {
        showToast(error.message, 'error');
    }
}

function editPost(postId) {
    const post = postCache.get(postId);
    const card = visiblePost(postId)?.querySelector('.fb-post__content');
    if (!post || !card) return;
    card.innerHTML = `
        <form class="fb-edit" onsubmit="saveEditedPost(event, ${postId})">
            ${post.auto ? `<input name="title" maxlength="120" value="${escapeHtml(post.title)}" aria-label="標題">` : ''}
            <textarea name="body" rows="2" maxlength="20000" oninput="autoGrowTextarea(this)">${escapeHtml(post.body || '')}</textarea>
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
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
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

function pickPostPhotos(postId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/webp,image/gif';
    input.multiple = true;
    input.onchange = () => uploadPostPhotos(postId, input);
    input.click();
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
    if (!(await uiConfirm('刪除這篇貼文？照片和留言也會一起刪除。'))) return;
    try {
        await apiJson(`/api/posts/${postId}`, { method: 'DELETE' });
        const wasPinned = isPinnedPractice({ id: postId });
        removePostEverywhere(postId);
        showToast('已刪除', 'success');
        if (wasPinned && typeof loadPracticePost === 'function') loadPracticePost();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function deletePostPhoto(postId, photoId) {
    if (!(await uiConfirm('刪除這張照片？'))) return;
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
