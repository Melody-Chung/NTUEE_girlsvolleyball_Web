// ==========================================
// 5. Application Feature Functions (Mocks & Tools)
// ==========================================
// Pick photos -> they upload right away (a few per request, with progress on the button).
async function uploadPhotos(input) {
    const files = [...(input?.files || [])];
    if (!files.length) return;
    const label = document.querySelector('#photo-upload-btn span');
    const original = label.textContent;
    input.disabled = true;
    document.getElementById('photo-upload-btn').classList.add('is-busy');
    let saved = 0;
    const rejected = [];
    try {
        for (let i = 0; i < files.length; i += 4) {
            label.textContent = `上傳中 ${Math.min(i + 4, files.length)}/${files.length}`;
            const form = new FormData();
            const batch = files.slice(i, i + 4);
            batch.forEach((file) => form.append('file', file));
            const data = await apiJson('/api/upload-photo', { method: 'POST', body: form });
            rejected.push(...(data.rejected || []));
            saved += batch.length - (data.rejected || []).length;
        }
        if (saved) showToast(`已新增 ${saved} 張照片`, 'success');
        if (rejected.length) showToast(`有 ${rejected.length} 張沒有上傳：${rejected[0]}`, 'error', 7000);
    } catch (error) {
        showToast(`${saved ? `已上傳 ${saved} 張，其他的沒有成功：` : ''}${error.message || '上傳失敗，請再試一次。'}`, 'error', 7000);
    } finally {
        input.value = '';
        input.disabled = false;
        label.textContent = original;
        document.getElementById('photo-upload-btn').classList.remove('is-busy');
        loadGallery();
    }
}

const GALLERY_TOUCH_HOLD_MS = 220;
const GALLERY_TOUCH_MOVE_TOLERANCE = 12;
const SHOWCASE_SWIPE_THRESHOLD = 42;

const gallerySortState = {
    draggingElement: null,
    placeholder: null,
    pointerId: null,
    holdTimer: null,
    touchDragging: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    offsetX: 0,
    offsetY: 0,
    suppressClickUntil: 0,
};

function clearGallerySortHold() {
    window.clearTimeout(gallerySortState.holdTimer);
    gallerySortState.holdTimer = null;
}

function getGalleryElement() {
    return document.querySelector('.photo-gallery');
}

function setGallerySortingState(isSorting) {
    const gallery = getGalleryElement();
    if (!gallery) return;
    gallery.classList.toggle('is-sorting', Boolean(isSorting));
}

function getGalleryOrderedFilenames() {
    return Array.from(document.querySelectorAll('.photo-gallery .photo-card[data-filename]'))
        .map((card) => card.dataset.filename || '')
        .filter(Boolean);
}

async function persistGalleryOrder() {
    const photos = getGalleryOrderedFilenames();
    if (!photos.length) return;
    await fetch('/api/gallery/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photos })
    });
    await loadShowcaseSlider();
}

function createGallerySortPlaceholder(sourceCard) {
    const placeholder = document.createElement('div');
    placeholder.className = 'photo-card photo-card--placeholder';
    placeholder.style.height = `${sourceCard.offsetHeight}px`;
    return placeholder;
}

function getGalleryTargetCard(clientX, clientY) {
    const target = document.elementFromPoint(clientX, clientY);
    const card = target ? target.closest('.photo-card') : null;
    if (!card || card === gallerySortState.draggingElement || card.classList.contains('photo-card--placeholder')) return null;
    return card.closest('.photo-gallery') ? card : null;
}

function moveGalleryPlaceholder(clientX, clientY) {
    const gallery = getGalleryElement();
    const placeholder = gallerySortState.placeholder;
    if (!gallery || !placeholder) return;

    const targetCard = getGalleryTargetCard(clientX, clientY);
    if (!targetCard) {
        if (gallery.lastElementChild !== placeholder) {
            gallery.appendChild(placeholder);
        }
        return;
    }

    const rect = targetCard.getBoundingClientRect();
    const isUpperHalf = clientY < rect.top + (rect.height / 2);
    const isLeftHalf = clientX < rect.left + (rect.width / 2);
    const shouldInsertBefore = isUpperHalf || (Math.abs(clientY - (rect.top + rect.height / 2)) < rect.height * 0.2 && isLeftHalf);
    const referenceNode = shouldInsertBefore ? targetCard : targetCard.nextSibling;
    if (referenceNode === placeholder || placeholder.nextSibling === referenceNode) return;
    gallery.insertBefore(placeholder, referenceNode);
}

function finalizeGalleryDragPosition() {
    const placeholder = gallerySortState.placeholder;
    const draggingElement = gallerySortState.draggingElement;
    if (!placeholder || !draggingElement || !placeholder.parentElement) return false;
    placeholder.parentElement.insertBefore(draggingElement, placeholder);
    return true;
}

function resetGalleryDraggingStyles() {
    const draggingElement = gallerySortState.draggingElement;
    if (draggingElement) {
        draggingElement.classList.remove('is-dragging', 'is-touch-dragging');
        draggingElement.style.removeProperty('width');
        draggingElement.style.removeProperty('height');
        draggingElement.style.removeProperty('left');
        draggingElement.style.removeProperty('top');
    }
    if (gallerySortState.placeholder) {
        gallerySortState.placeholder.remove();
    }
}

function resetGallerySortState() {
    clearGallerySortHold();
    resetGalleryDraggingStyles();
    setGallerySortingState(false);
    gallerySortState.draggingElement = null;
    gallerySortState.placeholder = null;
    gallerySortState.pointerId = null;
    gallerySortState.touchDragging = false;
}

function startGalleryDesktopDrag(card) {
    gallerySortState.draggingElement = card;
    gallerySortState.placeholder = createGallerySortPlaceholder(card);
    setGallerySortingState(true);
    card.classList.add('is-dragging');
    card.parentElement.insertBefore(gallerySortState.placeholder, card.nextSibling);
}

function startGalleryTouchDrag(card) {
    const rect = card.getBoundingClientRect();
    gallerySortState.touchDragging = true;
    gallerySortState.placeholder = createGallerySortPlaceholder(card);
    setGallerySortingState(true);
    card.parentElement.insertBefore(gallerySortState.placeholder, card.nextSibling);
    card.classList.add('is-touch-dragging');
    card.style.width = `${rect.width}px`;
    card.style.height = `${rect.height}px`;
    card.style.left = `${rect.left}px`;
    card.style.top = `${rect.top}px`;
    gallerySortState.offsetX = gallerySortState.lastX - rect.left;
    gallerySortState.offsetY = gallerySortState.lastY - rect.top;
    moveGalleryTouchCard(gallerySortState.lastX, gallerySortState.lastY);
}

function moveGalleryTouchCard(clientX, clientY) {
    const draggingElement = gallerySortState.draggingElement;
    if (!draggingElement) return;
    draggingElement.style.left = `${clientX - gallerySortState.offsetX}px`;
    draggingElement.style.top = `${clientY - gallerySortState.offsetY}px`;
}

async function finishGallerySort(shouldPersist = true) {
    const moved = finalizeGalleryDragPosition();
    resetGallerySortState();
    if (moved && shouldPersist) {
        await persistGalleryOrder();
    }
}

function initGallerySortInteractions() {
    const gallery = getGalleryElement();
    if (!gallery || gallery.dataset.sortBound === 'true') return;
    gallery.dataset.sortBound = 'true';

    gallery.addEventListener('dragstart', (event) => {
        const card = event.target.closest('.photo-card');
        if (!card || !isCaptainRole() || event.target.closest('button')) {
            event.preventDefault();
            return;
        }
        startGalleryDesktopDrag(card);
        if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', card.dataset.filename || '');
        }
    });

    gallery.addEventListener('dragover', (event) => {
        if (!gallerySortState.draggingElement || gallerySortState.touchDragging) return;
        event.preventDefault();
        moveGalleryPlaceholder(event.clientX, event.clientY);
    });

    gallery.addEventListener('drop', (event) => {
        if (!gallerySortState.draggingElement || gallerySortState.touchDragging) return;
        event.preventDefault();
    });

    gallery.addEventListener('dragend', async () => {
        if (!gallerySortState.draggingElement || gallerySortState.touchDragging) return;
        await finishGallerySort(true);
    });

    gallery.addEventListener('pointerdown', (event) => {
        if (!isCaptainRole()) return;
        if (!window.PointerEvent || event.pointerType === 'mouse' || !event.isPrimary) return;
        if (event.target.closest('button, input, textarea, select, a, label')) return;
        const card = event.target.closest('.photo-card');
        if (!card) return;

        clearGallerySortHold();
        gallerySortState.draggingElement = card;
        gallerySortState.pointerId = event.pointerId;
        gallerySortState.startX = event.clientX;
        gallerySortState.startY = event.clientY;
        gallerySortState.lastX = event.clientX;
        gallerySortState.lastY = event.clientY;
        gallerySortState.touchDragging = false;
        gallerySortState.holdTimer = window.setTimeout(() => {
            gallerySortState.suppressClickUntil = Date.now() + 400;
            startGalleryTouchDrag(card);
            moveGalleryPlaceholder(gallerySortState.lastX, gallerySortState.lastY);
        }, GALLERY_TOUCH_HOLD_MS);
    }, { passive: true });

    gallery.addEventListener('pointermove', (event) => {
        if (event.pointerId !== gallerySortState.pointerId) return;
        gallerySortState.lastX = event.clientX;
        gallerySortState.lastY = event.clientY;

        if (!gallerySortState.touchDragging) {
            const distanceX = Math.abs(event.clientX - gallerySortState.startX);
            const distanceY = Math.abs(event.clientY - gallerySortState.startY);
            if (distanceX > GALLERY_TOUCH_MOVE_TOLERANCE || distanceY > GALLERY_TOUCH_MOVE_TOLERANCE) {
                clearGallerySortHold();
                gallerySortState.draggingElement = null;
                gallerySortState.pointerId = null;
            }
            return;
        }

        event.preventDefault();
        moveGalleryTouchCard(event.clientX, event.clientY);
        moveGalleryPlaceholder(event.clientX, event.clientY);
    }, { passive: false });

    const finishPointerSort = async (event, shouldPersist) => {
        if (event.pointerId !== gallerySortState.pointerId) return;
        clearGallerySortHold();
        const isDragging = gallerySortState.touchDragging;
        gallerySortState.pointerId = null;
        if (!isDragging) {
            gallerySortState.draggingElement = null;
            return;
        }
        await finishGallerySort(shouldPersist);
    };

    gallery.addEventListener('pointerup', (event) => {
        finishPointerSort(event, true);
    }, { passive: false });

    gallery.addEventListener('pointercancel', (event) => {
        finishPointerSort(event, false);
    }, { passive: false });

    gallery.addEventListener('click', (event) => {
        if (Date.now() > gallerySortState.suppressClickUntil) return;
        if (!event.target.closest('.photo-card')) return;
        event.preventDefault();
        event.stopPropagation();
    }, true);
}

async function loadGallery() {
    const gallery = document.querySelector('.photo-gallery');
    if (!gallery) return;
    initGallerySortInteractions();

    const captain = isCaptainRole(); // order and the home slider are the captain's
    try {
        const [photos, selectedPhotos] = await Promise.all([apiJson('/api/gallery'), apiJson('/api/showcase_photos').catch(() => [])]);
        const count = document.getElementById('album-count');
        if (count) count.textContent = photos.length ? `${photos.length} 張` : '';
        gallery.innerHTML = photos.length ? '' : galleryEmptyHtml();
        photos.forEach((photo) => {
            const filename = photo.filename;
            const isSelected = selectedPhotos.includes(filename);
            const card = document.createElement('div');
            card.className = `photo-card${isSelected ? ' selected' : ''}`;
            card.draggable = captain;
            card.dataset.filename = filename;
            card.innerHTML = `
                <img src="${escapeHtml(photo.thumb || photo.src)}" data-full="${escapeHtml(photo.src)}" alt="" class="gallery-img" loading="lazy" tabindex="0" role="button" aria-label="放大照片"
                    onclick="openLightbox(this.dataset.full)" onkeydown="if (event.key === 'Enter') openLightbox(this.dataset.full)">
                <div class="photo-card__tools">
                    ${captain ? `<button type="button" class="photo-tool photo-tool--star" title="${isSelected ? '從首頁輪播拿掉' : '放到首頁輪播'}" aria-pressed="${isSelected}" onclick="toggleShowcasePhoto('${filename}', this)"><i class="${isSelected ? 'fas' : 'far'} fa-star"></i></button>` : ''}
                    ${photo.can_delete ? `<button type="button" class="photo-tool" title="刪除照片" onclick="deletePhoto('${filename}', this)"><i class="far fa-trash-alt"></i></button>` : ''}
                </div>`;
            gallery.appendChild(card);
        });
        updateShowcaseCropGuide();
    } catch (error) {
        console.error('Error loading gallery:', error);
        gallery.innerHTML = '<p class="muted album__empty">相簿載入失敗，請重新整理。</p>';
    }
}

function galleryEmptyHtml() {
    return `<p class="muted album__empty">還沒有照片${currentRole() ? '，按「新增照片」上傳第一張' : ''}。</p>`;
}

function updateShowcaseCropGuide() {
    const root = document.documentElement;
    if (!root) return;
    const mainApp = document.getElementById('main-app');
    const showcase = document.getElementById('showcase-slider-container');
    const mainContent = document.querySelector('.main-content');
    if (!mainApp || !showcase || !mainContent) return;

    const originalToggled = mainApp.classList.contains('sidebar-toggled');
    const originalDisplay = showcase.style.display;
    const originalVisibility = showcase.style.visibility;
    if (getComputedStyle(showcase).display === 'none') {
        showcase.style.visibility = 'hidden';
        showcase.style.display = 'block';
    }

    const measureInsets = (toggled) => {
        mainApp.classList.toggle('sidebar-toggled', toggled);
        const showcaseRect = showcase.getBoundingClientRect();
        const mainRect = mainContent.getBoundingClientRect();
        const visibleLeft = Math.max(showcaseRect.left, mainRect.left);
        const visibleRight = Math.min(showcaseRect.right, mainRect.right);
        const width = showcaseRect.width || 1;
        return {
            left: Math.max(0, ((visibleLeft - showcaseRect.left) / width) * 100),
            right: Math.max(0, ((showcaseRect.right - visibleRight) / width) * 100),
        };
    };

    const openInsets = measureInsets(false);
    const closedInsets = measureInsets(true);

    mainApp.classList.toggle('sidebar-toggled', originalToggled);
    showcase.style.display = originalDisplay;
    showcase.style.visibility = originalVisibility;

    root.style.setProperty('--showcase-open-left-inset', `${openInsets.left}%`);
    root.style.setProperty('--showcase-open-right-inset', `${openInsets.right}%`);
    root.style.setProperty('--showcase-closed-left-inset', `${closedInsets.left}%`);
    root.style.setProperty('--showcase-closed-right-inset', `${closedInsets.right}%`);
}

const showcaseCropState = {
    filename: null,
    imageSrc: null,
    naturalWidth: 0,
    naturalHeight: 0,
    baseScale: 1,
    scaleMultiplier: 1,
    offsetX: 0,
    offsetY: 0,
    dragStartX: 0,
    dragStartY: 0,
    startOffsetX: 0,
    startOffsetY: 0,
    pointerId: null,
    triggerButton: null,
};

function getShowcaseCropElements() {
    return {
        modal: document.getElementById('showcase-crop-modal'),
        stage: document.getElementById('showcase-crop-stage'),
        image: document.getElementById('showcase-crop-image'),
        zoom: document.getElementById('showcase-crop-zoom'),
    };
}

function applyShowcaseCropTransform() {
    const { stage, image } = getShowcaseCropElements();
    if (!stage || !image || !showcaseCropState.naturalWidth || !showcaseCropState.naturalHeight) return;
    const stageWidth = stage.clientWidth;
    const stageHeight = stage.clientHeight;
    const scale = showcaseCropState.baseScale * showcaseCropState.scaleMultiplier;
    const displayWidth = showcaseCropState.naturalWidth * scale;
    const displayHeight = showcaseCropState.naturalHeight * scale;
    const maxOffsetX = Math.max(0, (displayWidth - stageWidth) / 2);
    const maxOffsetY = Math.max(0, (displayHeight - stageHeight) / 2);
    showcaseCropState.offsetX = Math.min(maxOffsetX, Math.max(-maxOffsetX, showcaseCropState.offsetX));
    showcaseCropState.offsetY = Math.min(maxOffsetY, Math.max(-maxOffsetY, showcaseCropState.offsetY));
    image.style.transform = `translate(-50%, -50%) translate(${showcaseCropState.offsetX}px, ${showcaseCropState.offsetY}px) scale(${scale})`;
}

function nudgeShowcaseCrop(deltaX, deltaY) {
    if (!showcaseCropState.filename) return;
    showcaseCropState.offsetX += deltaX;
    showcaseCropState.offsetY += deltaY;
    applyShowcaseCropTransform();
}

function initShowcaseCropInteractions() {
    const { stage, zoom } = getShowcaseCropElements();
    if (!stage || stage.dataset.bound === 'true') return;
    stage.dataset.bound = 'true';

    stage.addEventListener('pointerdown', (event) => {
        if (!showcaseCropState.filename) return;
        showcaseCropState.pointerId = event.pointerId;
        showcaseCropState.dragStartX = event.clientX;
        showcaseCropState.dragStartY = event.clientY;
        showcaseCropState.startOffsetX = showcaseCropState.offsetX;
        showcaseCropState.startOffsetY = showcaseCropState.offsetY;
        stage.classList.add('is-dragging');
        stage.setPointerCapture(event.pointerId);
    });

    stage.addEventListener('pointermove', (event) => {
        if (showcaseCropState.pointerId !== event.pointerId) return;
        showcaseCropState.offsetX = showcaseCropState.startOffsetX + (event.clientX - showcaseCropState.dragStartX);
        showcaseCropState.offsetY = showcaseCropState.startOffsetY + (event.clientY - showcaseCropState.dragStartY);
        applyShowcaseCropTransform();
    });

    const endDrag = (event) => {
        if (showcaseCropState.pointerId !== event.pointerId) return;
        showcaseCropState.pointerId = null;
        stage.classList.remove('is-dragging');
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    if (zoom) {
        zoom.addEventListener('input', () => {
            showcaseCropState.scaleMultiplier = Number.parseFloat(zoom.value) || 1;
            applyShowcaseCropTransform();
        });
    }
}

async function openShowcaseCropModal(filename, btnElement) {
    const { modal, stage, image, zoom } = getShowcaseCropElements();
    if (!modal || !stage || !image || !zoom) return;
    initShowcaseCropInteractions();
    updateShowcaseCropGuide();

    showcaseCropState.filename = filename;
    const galleryResponse = await fetch('/api/gallery');
    const galleryPhotos = await galleryResponse.json();
    const selectedPhoto = galleryPhotos.find((photo) => photo.filename === filename);
    if (!selectedPhoto) return;

    showcaseCropState.imageSrc = selectedPhoto.src;
    showcaseCropState.triggerButton = btnElement || null;
    showcaseCropState.offsetX = 0;
    showcaseCropState.offsetY = 0;
    showcaseCropState.scaleMultiplier = 1.12;
    zoom.value = '1.12';
    modal.style.display = 'flex';

    const loader = new Image();
    loader.crossOrigin = 'anonymous';
    loader.onload = () => {
        showcaseCropState.naturalWidth = loader.naturalWidth;
        showcaseCropState.naturalHeight = loader.naturalHeight;
        image.crossOrigin = 'anonymous';
        image.src = showcaseCropState.imageSrc;
        requestAnimationFrame(() => {
            showcaseCropState.baseScale = Math.max(stage.clientWidth / loader.naturalWidth, stage.clientHeight / loader.naturalHeight);
            applyShowcaseCropTransform();
        });
    };
    loader.onerror = () => {
        showToast('載入裁切圖片失敗。', 'error');
        closeShowcaseCropModal();
    };
    loader.src = showcaseCropState.imageSrc;
}

function closeShowcaseCropModal() {
    const { modal } = getShowcaseCropElements();
    if (modal) modal.style.display = 'none';
    showcaseCropState.filename = null;
    showcaseCropState.triggerButton = null;
    showcaseCropState.pointerId = null;
}

async function saveShowcaseCrop() {
    const { stage } = getShowcaseCropElements();
    if (!stage || !showcaseCropState.filename || !showcaseCropState.naturalWidth || !showcaseCropState.naturalHeight) return;

    const stageWidth = stage.clientWidth;
    const stageHeight = stage.clientHeight;
    const outputWidth = 1600;
    const outputHeight = Math.round(outputWidth * (stageHeight / stageWidth));
    const scale = showcaseCropState.baseScale * showcaseCropState.scaleMultiplier;
    const displayWidth = showcaseCropState.naturalWidth * scale;
    const displayHeight = showcaseCropState.naturalHeight * scale;
    const imageLeft = (stageWidth / 2) - (displayWidth / 2) + showcaseCropState.offsetX;
    const imageTop = (stageHeight / 2) - (displayHeight / 2) + showcaseCropState.offsetY;

    const canvas = document.createElement('canvas');
    canvas.width = outputWidth;
    canvas.height = outputHeight;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outputWidth, outputHeight);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = async () => {
        try {
            const ratioX = outputWidth / stageWidth;
            const ratioY = outputHeight / stageHeight;
            ctx.drawImage(img, imageLeft * ratioX, imageTop * ratioY, displayWidth * ratioX, displayHeight * ratioY);
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
            if (!blob) {
                showToast('建立裁切圖片失敗。', 'error');
                return;
            }

            const formData = new FormData();
            formData.append('filename', showcaseCropState.filename);
            formData.append('crop', blob, `${showcaseCropState.filename.replace(/\.[^.]+$/, '')}_showcase.jpg`);
            const response = await fetch('/api/showcase_photo_crop', { method: 'POST', body: formData });
            if (!response.ok) {
                showToast('儲存輪播裁切圖片失敗。', 'error');
                return;
            }

            const selectedResponse = await fetch('/api/showcase_photos');
            let selectedPhotos = await selectedResponse.json();
            if (!selectedPhotos.includes(showcaseCropState.filename)) {
                selectedPhotos.push(showcaseCropState.filename);
                await fetch('/api/showcase_photos', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ photos: selectedPhotos }),
                });
            }

            closeShowcaseCropModal();
            await loadGallery();
            loadShowcaseSlider();
        } catch (error) {
            console.error('Failed to save showcase crop:', error);
            showToast('儲存輪播裁切圖片失敗。', 'error');
        }
    };
    img.onerror = () => {
        showToast('載入裁切圖片資料失敗。', 'error');
    };
    img.src = showcaseCropState.imageSrc;
}

// 處理點擊「加入/移除輪播」的邏輯
async function toggleShowcasePhoto(filename, btnElement) {
    if (!btnElement.closest('.photo-card').classList.contains('selected')) {
        openShowcaseCropModal(filename, btnElement);
        return;
    }
    try {
        const selected = await apiJson('/api/showcase_photos');
        await apiJson('/api/showcase_photos', { method: 'POST', body: { photos: selected.filter((p) => p !== filename) } });
        showToast('已從首頁輪播拿掉', 'success');
        await loadGallery();
        loadShowcaseSlider();
    } catch (error) {
        showToast(error.message || '更新失敗。', 'error');
    }
}

/**
 * Handle deleting a photo from the gallery
 */
async function deletePhoto(filename, btnElement) {
    if (!(await uiConfirm('刪除這張照片？'))) return;
    
    // Remove from UI immediately for better user experience
    const card = btnElement.closest('.photo-card');
    const gallery = card?.parentElement;
    card?.remove();

    try {
        const response = await fetch('/api/delete-photo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: filename })
        });

        if (!response.ok) {
            showToast('從伺服器刪除照片失敗。', 'error');
            loadGallery(); // Reload from DB to sync UI if deletion failed
            return;
        }
        if (gallery && gallery.children.length === 0) {
            gallery.innerHTML = galleryEmptyHtml();
        }
        await loadShowcaseSlider();
    } catch (error) {
        console.error('Error deleting photo:', error);
        loadGallery();
    }
}

// ---- full-screen viewer: ← → keys, swipe, or the arrows go through the same set of photos ----
const lightboxState = { list: [], index: 0, startX: 0 };

function openLightbox(src, list = null) {
    if (!list) {
        const album = [...document.querySelectorAll('.photo-gallery .gallery-img')].map((img) => img.dataset.full);
        const slides = [...document.querySelectorAll('.showcase-slide')].map((img) => img.src);
        list = album.includes(src) ? album : (slides.includes(src) ? slides : [src]);
    }
    lightboxState.list = list;
    lightboxState.index = Math.max(0, list.indexOf(src));
    document.getElementById('lightbox-overlay').style.display = 'flex';
    renderLightbox();
}

function renderLightbox() {
    const { list, index } = lightboxState;
    const image = document.getElementById('lightbox-img');
    image.classList.add('is-loading');
    image.onload = () => image.classList.remove('is-loading');
    image.src = list[index];
    document.getElementById('lightbox-overlay').classList.toggle('lightbox--single', list.length < 2);
    document.getElementById('lightbox-count').textContent = list.length > 1 ? `${index + 1} / ${list.length}` : '';
    if (list[index + 1]) new Image().src = list[index + 1]; // the next one is ready when asked for
}

function stepLightbox(delta) {
    const { list } = lightboxState;
    if (list.length < 2) return;
    lightboxState.index = (lightboxState.index + delta + list.length) % list.length;
    renderLightbox();
}

function closeLightbox() {
    document.getElementById('lightbox-overlay').style.display = 'none';
    document.getElementById('lightbox-img').removeAttribute('src');
}

document.addEventListener('keydown', (event) => {
    if (document.getElementById('lightbox-overlay').style.display !== 'flex') return;
    if (event.key === 'ArrowLeft') stepLightbox(-1);
    else if (event.key === 'ArrowRight') stepLightbox(1);
});
document.addEventListener('DOMContentLoaded', () => {
    const box = document.getElementById('lightbox-overlay');
    box.addEventListener('touchstart', (event) => { lightboxState.startX = event.changedTouches[0].clientX; }, { passive: true });
    box.addEventListener('touchend', (event) => {
        const dx = event.changedTouches[0].clientX - lightboxState.startX;
        if (Math.abs(dx) > 48) stepLightbox(dx < 0 ? 1 : -1);
    }, { passive: true });
});

// Ensure gallery loads automatically on page startup
window.addEventListener('load', updateShowcaseCropGuide);
window.addEventListener('resize', updateShowcaseCropGuide);
window.addEventListener('resize', () => {
    if (!readFrameAnalysisOrientationPreference()) {
        syncFrameAnalysisOrientation(true);
    }
});
