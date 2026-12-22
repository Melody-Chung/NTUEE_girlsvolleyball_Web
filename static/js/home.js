// ==========================================
// 9. Dynamic Announcements Feature
// ==========================================
window.addEventListener('load', loadAnnouncements);

async function loadAnnouncements() {
    try {
        const data = await apiJson('/api/announcements');
        window.currentAnnouncementsRaw = data.content; // 記住純文字，編輯時要用
        renderAnnouncements(data.content);
    } catch (error) {
        console.error('Error loading announcements:', error);
        document.getElementById('announcement-content').innerHTML = '<p class="muted">公告載入失敗。<button type="button" class="link-btn" onclick="loadAnnouncements()">再試一次</button></p>';
    }
}

// One line per item; the words before the first colon are bold; links are clickable.
function renderAnnouncements(rawText) {
    const container = document.getElementById('announcement-content');
    const lines = String(rawText || '').split('\n').map((line) => line.trim()).filter(Boolean);
    if (!lines.length) {
        container.innerHTML = '<p class="muted">目前沒有新公告。</p>';
        return;
    }
    container.innerHTML = `<ul class="home-news__list">${lines.map((line) => {
        const match = line.match(/^([^:：]{1,24})([:：])(?!\/\/)\s*(.*)$/s);
        return `<li>${match ? `<strong>${escapeHtml(match[1])}</strong>${match[2]}${linkify(match[3])}` : linkify(line)}</li>`;
    }).join('')}</ul>`;
}

function openEditAnnouncement() {
    if (window.currentAnnouncementsRaw === undefined) return showToast('公告還沒載入，等一下再試', 'error'); // else saving would blank it
    document.getElementById('announcement-textarea').value = window.currentAnnouncementsRaw || '';
    document.getElementById('edit-announcement-overlay').style.setProperty('display', 'flex', 'important');
}

function closeEditAnnouncement() {
    document.getElementById('edit-announcement-overlay').style.setProperty('display', 'none', 'important');
}

async function submitAnnouncements(event) {
    event.preventDefault();
    const content = document.getElementById('announcement-textarea').value;
    await withButtonLoading(event.target.querySelector('button[type="submit"]'), '儲存中', async () => {
        try {
            await apiJson('/api/announcements', { method: 'POST', body: { content } });
            closeEditAnnouncement();
            showToast('公告已更新', 'success');
            await loadAnnouncements();
        } catch (error) {
            showToast(error.message || '公告儲存失敗。', 'error');
        }
    });
}
// ==========================================
// 10. Showcase Slider Feature (首頁合照輪播)
// ==========================================
window.addEventListener('load', loadShowcaseSlider);

let sliderInterval; // 宣告計時器
let showcaseCurrentIndex = 0;
const showcaseSwipeState = {
    startX: 0,
    startY: 0,
    isPointerDown: false,
    pointerId: null,
    suppressClickUntil: 0,
};

async function loadShowcaseSlider() {
    const container = document.getElementById('showcase-slider-container');
    if (!container) return;

    try {
        const photos = await apiJson('/api/showcase_photo_assets');

        if (!photos || photos.length === 0) {
            clearInterval(sliderInterval);
            container.style.display = 'none';
            container.innerHTML = '';
            return;
        }

        container.style.display = 'block';
        container.innerHTML = ''; 
        showcaseCurrentIndex = 0;

        let slidesHtml = '';
        let dotsHtml = '<div class="slider-dots">';

        photos.forEach((photo, index) => {
            const imgPath = photo.src;
            const activeClass = index === 0 ? 'active' : '';
            slidesHtml += `<img src="${escapeHtml(imgPath)}" class="showcase-slide ${activeClass}" alt="隊伍照片 ${index + 1}" draggable="false" onclick="openLightbox(this.src)">`;
            dotsHtml += `<button type="button" class="dot ${activeClass}" aria-label="第 ${index + 1} 張" onclick="goToSlide(${index})"></button>`;
        });

        dotsHtml += '</div>';
        const arrows = '<button type="button" class="slider-arrow slider-arrow--prev" aria-label="上一張" onclick="prevSlide()"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>'
            + '<button type="button" class="slider-arrow slider-arrow--next" aria-label="下一張" onclick="nextSlide()"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>';
        container.innerHTML = slidesHtml + (photos.length > 1 ? arrows + dotsHtml : '');
        initShowcaseSwipe();

        startSliderTimer();

    } catch (error) {
        if (!container.querySelector('img')) container.style.display = 'none';
        console.error('Error loading showcase slider:', error);
    }
}

function startSliderTimer() {
    clearInterval(sliderInterval);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    sliderInterval = setInterval(() => { if (!document.hidden) nextSlide(); }, 5000);
}

function nextSlide() {
    const slides = document.querySelectorAll('.showcase-slide');
    if (slides.length <= 1) return;

    goToSlide((showcaseCurrentIndex + 1) % slides.length);
}

function prevSlide() {
    const slides = document.querySelectorAll('.showcase-slide');
    if (slides.length <= 1) return;

    goToSlide((showcaseCurrentIndex - 1 + slides.length) % slides.length);
}

function goToSlide(index) {
    const slides = document.querySelectorAll('.showcase-slide');
    const dots = document.querySelectorAll('.slider-dots .dot');
    if (!slides[index]) return;
    
    // 移除舊的 active
    slides.forEach(slide => slide.classList.remove('active'));
    dots.forEach(dot => dot.classList.remove('active'));

    // 加上新的 active
    slides[index].classList.add('active');
    dots[index]?.classList.add('active');
    showcaseCurrentIndex = index;

    // 重新計時 (避免使用者手動點擊後，馬上又跳下一張)
    startSliderTimer();
}

function initShowcaseSwipe() {
    const container = document.getElementById('showcase-slider-container');
    if (!container || container.dataset.swipeBound === 'true') return;
    container.dataset.swipeBound = 'true';

    container.addEventListener('touchstart', (event) => {
        const touch = event.changedTouches[0];
        if (!touch) return;
        showcaseSwipeState.startX = touch.clientX;
        showcaseSwipeState.startY = touch.clientY;
    }, { passive: true });

    container.addEventListener('touchend', (event) => {
        const touch = event.changedTouches[0];
        if (!touch) return;
        const deltaX = touch.clientX - showcaseSwipeState.startX;
        const deltaY = touch.clientY - showcaseSwipeState.startY;
        if (Math.abs(deltaX) < SHOWCASE_SWIPE_THRESHOLD || Math.abs(deltaX) < Math.abs(deltaY)) return;
        showcaseSwipeState.suppressClickUntil = Date.now() + 400;
        if (deltaX < 0) {
            nextSlide();
            return;
        }
        prevSlide();
    }, { passive: true });

    container.addEventListener('pointerdown', (event) => {
        if (event.pointerType !== 'mouse' || !event.isPrimary || event.button !== 0) return;
        if (event.target.closest('button')) return;
        showcaseSwipeState.isPointerDown = true;
        showcaseSwipeState.pointerId = event.pointerId;
        showcaseSwipeState.startX = event.clientX;
        showcaseSwipeState.startY = event.clientY;
        container.classList.add('is-pointer-down');
        event.preventDefault();
    });

    // Only a real drag takes the pointer: taking it on press would swallow the click that opens the photo.
    container.addEventListener('pointermove', (event) => {
        if (!showcaseSwipeState.isPointerDown || event.pointerId !== showcaseSwipeState.pointerId) return;
        if (!(event.buttons & 1)) { // let go outside the photo
            showcaseSwipeState.isPointerDown = false;
            container.classList.remove('is-pointer-down');
            return;
        }
        if (Math.abs(event.clientX - showcaseSwipeState.startX) > 8 && !container.hasPointerCapture(event.pointerId)) container.setPointerCapture(event.pointerId);
    });

    container.addEventListener('pointerup', (event) => {
        if (event.pointerType !== 'mouse' || event.pointerId !== showcaseSwipeState.pointerId || !showcaseSwipeState.isPointerDown) return;
        showcaseSwipeState.isPointerDown = false;
        showcaseSwipeState.pointerId = null;
        container.classList.remove('is-pointer-down');
        const deltaX = event.clientX - showcaseSwipeState.startX;
        const deltaY = event.clientY - showcaseSwipeState.startY;
        if (Math.abs(deltaX) < SHOWCASE_SWIPE_THRESHOLD || Math.abs(deltaX) < Math.abs(deltaY)) return;
        showcaseSwipeState.suppressClickUntil = Date.now() + 400;
        if (deltaX < 0) {
            nextSlide();
            return;
        }
        prevSlide();
    });

    container.addEventListener('pointercancel', (event) => {
        if (event.pointerId !== showcaseSwipeState.pointerId) return;
        showcaseSwipeState.isPointerDown = false;
        showcaseSwipeState.pointerId = null;
        container.classList.remove('is-pointer-down');
    });

    container.addEventListener('lostpointercapture', () => {
        showcaseSwipeState.isPointerDown = false;
        showcaseSwipeState.pointerId = null;
        container.classList.remove('is-pointer-down');
    });

    container.addEventListener('click', (event) => {
        if (Date.now() > showcaseSwipeState.suppressClickUntil) return;
        if (!event.target.closest('.showcase-slide')) return;
        event.preventDefault();
        event.stopPropagation();
    }, true);
}

// ==========================================
// 11. Footer Features
// ==========================================
window.addEventListener('load', renderFooter);

// Footer contacts come from the team settings (系統設定 → 球隊資訊).
function renderFooter() {
    const container = document.getElementById('footer-contacts');
    const copyright = document.getElementById('footer-copyright');
    const contacts = APP_CONFIG.contacts || {};
    const team = APP_CONFIG.team || {};
    if (copyright) {
        copyright.textContent = team.copyright || `© ${new Date().getFullYear()} ${team.name || ''}`;
    }
    if (!container) return;

    const makeLink = (text, link) => {
        if (!text) return '';
        if (!link) return `<span>${escapeHtml(text)}</span>`;
        return `<a href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(text)}</a>`;
    };
    const parts = [];
    if (contacts.captain_name) parts.push(`<span class="footer-contact"><small>隊長</small>${makeLink(contacts.captain_name, contacts.captain_link)}</span>`);
    if (contacts.vice_name) parts.push(`<span class="footer-contact"><small>副隊長</small>${makeLink(contacts.vice_name, contacts.vice_link)}</span>`);
    if (contacts.ig_text) parts.push(`<span class="footer-contact"><i class="fab fa-instagram"></i>${makeLink(contacts.ig_text, contacts.ig_link)}</span>`);
    if (contacts.fb_group_url) parts.push(`<span class="footer-contact"><i class="fab fa-facebook"></i>${makeLink(contacts.fb_group_name || 'FB 社團', contacts.fb_group_url)}</span>`);
    container.innerHTML = parts.join('');
}

function openEditFooter() {
    settingsState.tab = 'team';
    settingsState.showContacts = true;
    showSection('settings');
}
