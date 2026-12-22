// Notifications: replies to your comments, new comments on posts you follow, and sign-ups (captains).
// The bell (top right) polls the unread count; opening an item shows that post in a dialog.

const notifState = { unread: 0, items: [], open: false, timer: 0 };
const NOTIF_POLL_MS = 60000;

async function refreshNotificationCount() {
    if (!currentRole() || document.hidden) return;
    try {
        const data = await apiJson('/api/notifications?count_only=1');
        notifState.unread = data.unread || 0;
        renderNotificationBadge();
    } catch (error) {
        console.warn('notifications', error);
    }
}

function startNotifications() {
    if (!currentRole()) return;
    refreshNotificationCount();
    clearInterval(notifState.timer);
    notifState.timer = setInterval(refreshNotificationCount, NOTIF_POLL_MS);
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshNotificationCount(); });
document.addEventListener('click', (event) => {
    if (notifState.open && !event.target.closest('.notif')) closeNotifications();
});

function renderNotificationBadge() {
    const badge = document.getElementById('notif-badge');
    if (!badge) return;
    badge.hidden = !notifState.unread;
    badge.textContent = notifState.unread > 99 ? '99+' : String(notifState.unread);
    document.getElementById('notif-btn')?.setAttribute('aria-label', notifState.unread ? `通知（${notifState.unread} 則未讀）` : '通知');
}

async function toggleNotifications(event) {
    event?.stopPropagation();
    if (notifState.open) return closeNotifications();
    notifState.open = true;
    const menu = document.getElementById('notif-menu');
    menu.hidden = false;
    menu.innerHTML = '<p class="notif__empty">載入中…</p>';
    try {
        const data = await apiJson('/api/notifications');
        notifState.items = data.items || [];
        notifState.unread = data.unread || 0;
        renderNotificationBadge();
        renderNotificationMenu();
    } catch (error) {
        menu.innerHTML = `<p class="notif__empty">載入失敗：${escapeHtml(error.message || '')}</p>`;
    }
}

function closeNotifications() {
    notifState.open = false;
    const menu = document.getElementById('notif-menu');
    if (menu) menu.hidden = true;
}

function notificationText(item) {
    const who = `<strong>${nameTag(item.actor)}</strong>`;
    if (item.kind === 'signup') return `<strong>${escapeHtml(item.actor)}</strong> 申請加入，等你通過`;
    if (item.kind === 'welcome') return `歡迎加入！${who} 通過了你的申請，先填一下個人資料吧`;
    const where = `<strong>${escapeHtml(item.post_title)}</strong>`;
    return item.kind === 'reply' ? `${who} 回覆了你在 ${where} 的留言` : `${who} 在 ${where} 留言`;
}

function renderNotificationMenu() {
    const menu = document.getElementById('notif-menu');
    if (!menu) return;
    const items = notifState.items;
    menu.innerHTML = `
        <div class="notif__head">
            <strong>通知</strong>
            ${notifState.unread ? '<button type="button" class="link-btn" onclick="markAllNotificationsRead(event)">全部標為已讀</button>' : ''}
        </div>
        ${items.length ? `<ul class="notif__list">${items.map((item) => `
            <li>
                <button type="button" class="notif__item${item.read ? '' : ' is-unread'}" onclick="openNotification(${item.id})">
                    ${userAvatar(item.actor)}
                    <span class="notif__body">
                        <span class="notif__text">${notificationText(item)}</span>
                        ${item.snippet ? `<span class="notif__snippet">「${escapeHtml(item.snippet)}」</span>` : ''}
                        <small>${postTime(item.created_at)}</small>
                    </span>
                    ${item.read ? '' : '<span class="notif__dot" aria-label="未讀"></span>'}
                </button>
            </li>`).join('')}</ul>`
        : '<p class="notif__empty">還沒有通知。<br><small>有人回覆你的留言、或在你開啟通知的貼文留言時，會出現在這裡。</small></p>'}
        <p class="notif__foot"><i class="far fa-bell"></i> 在貼文右上角按鈴鐺，就能開關那篇的留言通知。</p>`;
}

async function markAllNotificationsRead(event) {
    event?.stopPropagation();
    const data = await apiJson('/api/notifications/read', { method: 'POST', body: {} }).catch(() => null);
    if (!data) return;
    notifState.unread = data.unread || 0;
    notifState.items = notifState.items.map((item) => ({ ...item, read: true }));
    renderNotificationBadge();
    renderNotificationMenu();
}

async function openNotification(id) {
    const item = notifState.items.find((n) => n.id === id);
    if (!item) return;
    closeNotifications();
    if (!item.read) {
        item.read = true;
        apiJson('/api/notifications/read', { method: 'POST', body: { ids: [id] } })
            .then((data) => { notifState.unread = data.unread || 0; renderNotificationBadge(); })
            .catch(() => {});
    }
    if (item.kind === 'welcome') return showSection('profile');
    if (item.kind === 'signup') {
        showSection('settings');
        return switchSettingsTab('members');
    }
    await openPostDialog(item.post_id, item.comment_id);
}

// One post in a dialog (from a notification), comments open, the comment highlighted.
async function openPostDialog(postId, commentId = 0) {
    let post;
    try {
        post = await apiJson(`/api/posts/${postId}`);
    } catch (error) {
        showToast(error.status === 404 ? '這篇貼文已經刪除了。' : error.message, 'error');
        return;
    }
    const comment = (post.comments || []).find((c) => c.id === commentId);
    expandedComments.add(post.id);
    if (comment) expandedReplies.add(comment.parent_id || comment.id);
    const dialog = document.getElementById('post-dialog');
    dialog.querySelector('.post-dialog__body').innerHTML = renderPostCard(post);
    if (!dialog.open) dialog.showModal();
    const target = commentId && dialog.querySelector(`.fb-comment[data-comment-id="${commentId}"]`);
    if (target) {
        target.classList.add('is-highlight');
        target.scrollIntoView({ block: 'center' });
    }
}

function closePostDialog() {
    document.getElementById('post-dialog')?.close();
}

// Bell on each post: notify me of new comments here (the author is on by default).
async function togglePostFollow(postId) {
    const post = postCache.get(postId);
    if (!post) return;
    try {
        const updated = await apiJson(`/api/posts/${postId}/follow`, { method: 'PUT', body: { on: !post.following } });
        updatePostEverywhere(updated);
        showToast(updated.following ? '已開啟通知：這篇有新留言時會通知你' : '已關閉這篇的留言通知', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}
