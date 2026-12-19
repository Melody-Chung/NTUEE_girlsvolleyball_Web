// ==========================================
// 5. Application Feature Functions (Mocks & Tools)
// ==========================================
async function uploadPhotos() {
    const fileInput = document.getElementById('photo-upload');
    const uploadBtn = fileInput.nextElementSibling;

    if (!fileInput || !fileInput.files || fileInput.files.length === 0) {
        alert('請先選擇要上傳的照片。');
        return;
    }

    // Prepare files to be sent to the backend
    const formData = new FormData();
    Array.from(fileInput.files).forEach(file => {
        formData.append('file', file);
    });
    
    // Attach uploader name from LocalStorage
    const uploader = getCurrentUsername() || '訪客';
    formData.append('uploader', uploader);

    // Update UI to show loading state
    const originalText = uploadBtn.innerText;
    uploadBtn.innerText = '上傳中...';
    uploadBtn.disabled = true;

    try {
        const response = await fetch('/api/upload-photo', {
            method: 'POST',
            body: formData // No Headers needed, browser handles FormData boundary automatically
        });
        
        const data = await response.json();
        
        if (response.ok) {
            fileInput.value = ''; 
            document.getElementById('file-chosen-text').innerText = '尚未選擇檔案';
            document.getElementById('file-chosen-text').style.color = '#666';
            loadGallery();
        } else {                alert(data.message || '系統拒絕存取。請登入台大場地系統後，再試著重新爬取。');
        }
    } catch (error) {
        console.error('Upload error:', error);
        alert('上傳時發生伺服器錯誤。');
    } finally {
        uploadBtn.innerText = originalText;
        uploadBtn.disabled = false;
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
        if (!card || event.target.closest('button')) {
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

    const role = currentRole();
    const canDelete = role === 'member' || role === 'captain';
    const canSelect = role === 'member' || role === 'captain'; // 隊長跟隊員都可以決定輪播照片

    try {
        // 同時抓取所有照片，以及「被選中」的照片名單
        const [galleryRes, selectedRes] = await Promise.all([
            fetch('/api/gallery'),
            fetch('/api/showcase_photos')
        ]);
        
        const photos = await galleryRes.json();
        const selectedPhotos = await selectedRes.json();
        
        gallery.innerHTML = ''; 
        if (photos.length === 0) {
            gallery.innerHTML = '<p style="color:#999; grid-column: 1 / -1;">目前還沒有照片。來上傳第一張照片吧！</p>';
            return;
        }

        photos.forEach((photo) => {
            const filename = photo.filename;
            const card = document.createElement('div');
            card.className = 'photo-card';
            card.draggable = true;
            card.dataset.filename = filename;
            const imgPath = photo.src;
            const isSelected = selectedPhotos.includes(filename);
            
            if (isSelected) {
                card.classList.add('selected');
            }
            
            let actionBtnsHtml = '';
            if (canDelete) {
                actionBtnsHtml += `<button class="photo-delete-btn" onclick="deletePhoto('${filename}', this)">刪除</button>`;
            }
            // 新增：加入輪播圖的按鈕
            if (canSelect) {
                const btnText = isSelected ? '★ 輪播中' : '☆ 選擇';
                actionBtnsHtml += `<button class="photo-toggle-btn" onclick="toggleShowcasePhoto('${filename}', this)">${btnText}</button>`;
            }
            card.innerHTML = `
                ${actionBtnsHtml}
                <img src="${photo.thumb || imgPath}" alt="${filename}" class="gallery-img" loading="lazy" onclick="openLightbox('${imgPath}')">
            `;
            gallery.appendChild(card);
        });
        updateShowcaseCropGuide();
    } catch (error) {
        console.error('Error loading gallery:', error);
    }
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
        alert('載入裁切圖片失敗。');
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
                alert('建立裁切圖片失敗。');
                return;
            }

            const formData = new FormData();
            formData.append('filename', showcaseCropState.filename);
            formData.append('crop', blob, `${showcaseCropState.filename.replace(/\.[^.]+$/, '')}_showcase.jpg`);
            const response = await fetch('/api/showcase_photo_crop', { method: 'POST', body: formData });
            if (!response.ok) {
                alert('儲存輪播裁切圖片失敗。');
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
            alert('儲存輪播裁切圖片失敗。');
        }
    };
    img.onerror = () => {
        alert('載入裁切圖片資料失敗。');
    };
    img.src = showcaseCropState.imageSrc;
}

// 處理點擊「加入/移除輪播」的邏輯
async function toggleShowcasePhoto(filename, btnElement) {
    const card = btnElement.parentElement;
    const isCurrentlySelected = card.classList.contains('selected');

    const response = await fetch('/api/showcase_photos');
    let selectedPhotos = await response.json();

    if (isCurrentlySelected) {
        selectedPhotos = selectedPhotos.filter(p => p !== filename);
        card.classList.remove('selected');
        btnElement.innerText = '☆ 選擇';

        await fetch('/api/showcase_photos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ photos: selectedPhotos })
        });

        loadShowcaseSlider();
        return;
    }

    openShowcaseCropModal(filename, btnElement);
}

/**
 * Handle deleting a photo from the gallery
 */
async function deletePhoto(filename, btnElement) {
    if (!confirm('確定要刪除這張照片嗎？')) return;
    
    // Remove from UI immediately for better user experience
    const card = btnElement.parentElement;
    const gallery = card ? card.parentElement : null;
    card.remove();

    try {
        const response = await fetch('/api/delete-photo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: filename })
        });

        if (!response.ok) {
            alert('從伺服器刪除照片失敗。');
            loadGallery(); // Reload from DB to sync UI if deletion failed
            return;
        }
        if (gallery && gallery.children.length === 0) {
            gallery.innerHTML = '<p style="color:#999; grid-column: 1 / -1;">目前還沒有照片。來上傳第一張照片吧！</p>';
        }
        await loadShowcaseSlider();
    } catch (error) {
        console.error('Error deleting photo:', error);
        loadGallery();
    }
}

function updateFileCount(input) {
    const textSpan = document.getElementById('file-chosen-text');
    if (input.files && input.files.length > 0) {
        textSpan.innerText = `已選擇 ${input.files.length} 個檔案`;
        textSpan.style.color = 'var(--accent-color)';
        textSpan.style.fontWeight = 'bold';
    } else {
        textSpan.innerText = '尚未選擇檔案';
        textSpan.style.color = '#666';
        textSpan.style.fontWeight = 'normal';
    }
}

/**
 * Lightbox Functions
 */
function openLightbox(src) {
    const lightbox = document.getElementById('lightbox-overlay');
    const lightboxImg = document.getElementById('lightbox-img');
    lightboxImg.src = src;
    lightbox.style.display = 'flex';
}

function closeLightbox() {
    const lightbox = document.getElementById('lightbox-overlay');
    lightbox.style.display = 'none';
}

// Ensure gallery loads automatically on page startup
window.addEventListener('load', updateShowcaseCropGuide);
window.addEventListener('resize', updateShowcaseCropGuide);
window.addEventListener('resize', () => {
    if (!readFrameAnalysisOrientationPreference()) {
        syncFrameAnalysisOrientation(true);
    }
});
