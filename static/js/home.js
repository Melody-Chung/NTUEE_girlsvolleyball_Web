// ==========================================
// 9. Dynamic Announcements Feature
// ==========================================
window.addEventListener('load', loadAnnouncements);

async function loadAnnouncements() {
    try {
        const response = await fetch('/api/announcements');
        if (response.ok) {
            const data = await response.json();
            window.currentAnnouncementsRaw = data.content; // 記住純文字，編輯時要用
            renderAnnouncements(data.content);
        }
    } catch (error) {
        console.error('Error loading announcements:', error);
    }
}

function renderAnnouncements(rawText) {
    const container = document.getElementById('announcement-content');
    if (!rawText || !rawText.trim()) {
        container.innerHTML = '<p style="color:#999; margin: 0;">目前沒有新公告。</p>';
        return;
    }
    
    // 把文字依照換行符號切開
    const lines = rawText.split('\n').filter(line => line.trim() !== '');
    
    let html = '<ul class="announcement-list">';
    lines.forEach(line => { 
        let formattedLine = line;
        // 如果有冒號，就把冒號前面的字加粗
        if (line.includes(':')) {
            const parts = line.split(/:(.*)/s); 
            formattedLine = `<strong>${parts[0]}</strong>:${parts[1]}`;
        } else if (line.includes('：')) {
            const parts = line.split(/：(.*)/s);
            formattedLine = `<strong>${parts[0]}</strong>：${parts[1]}`;
        }
        html += `<li class="announcement-item">${formattedLine}</li>`;
    });
    html += '</ul>';
    container.innerHTML = html;
}

function openEditAnnouncement() {
    document.getElementById('edit-announcement-overlay').style.setProperty('display', 'flex', 'important');
    document.getElementById('announcement-textarea').value = window.currentAnnouncementsRaw || '';
}

function closeEditAnnouncement() {
    document.getElementById('edit-announcement-overlay').style.setProperty('display', 'none', 'important');
}

async function submitAnnouncements(trigger) {
    const newContent = document.getElementById('announcement-textarea').value;
    const btn = getActionButton(trigger);
    const originalText = btn ? btn.innerText : '';
    if (btn) {
        btn.innerText = '儲存中...';
        btn.disabled = true;
    }

    try {
        const response = await fetch('/api/announcements', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: newContent })
        });

        if (response.ok) {
            closeEditAnnouncement();
            loadAnnouncements(); // 儲存成功後，重新讀取並刷新畫面
        } else {
            alert('公告儲存失敗。');
        }
    } catch (error) {
        console.error('Error:', error);
        alert('伺服器連線失敗。');
    } finally {
        if (btn) {
            btn.innerText = originalText;
            btn.disabled = false;
        }
    }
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
        const response = await fetch('/api/showcase_photo_assets');
        const photos = await response.json();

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
            slidesHtml += `<img src="${imgPath}" class="showcase-slide ${activeClass}" draggable="false" onclick="openLightbox('${imgPath}')">`;
            dotsHtml += `<div class="dot ${activeClass}" onclick="goToSlide(${index})"></div>`;
        });

        dotsHtml += '</div>';
        container.innerHTML = slidesHtml + dotsHtml;
        initShowcaseSwipe();

        startSliderTimer();

    } catch (error) {
        console.error('Error loading showcase slider:', error);
    }
}

function startSliderTimer() {
    clearInterval(sliderInterval);
    sliderInterval = setInterval(() => {
        nextSlide();
    }, 4500); // 4500 毫秒 = 4.5 秒換一張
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
    const dots = document.querySelectorAll('.dot');
    if (!slides.length || !dots.length || !slides[index] || !dots[index]) return;
    
    // 移除舊的 active
    slides.forEach(slide => slide.classList.remove('active'));
    dots.forEach(dot => dot.classList.remove('active'));

    // 加上新的 active
    slides[index].classList.add('active');
    dots[index].classList.add('active');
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
        showcaseSwipeState.isPointerDown = true;
        showcaseSwipeState.pointerId = event.pointerId;
        showcaseSwipeState.startX = event.clientX;
        showcaseSwipeState.startY = event.clientY;
        container.classList.add('is-pointer-down');
        container.setPointerCapture(event.pointerId);
        event.preventDefault();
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
    showSection('settings');
}
