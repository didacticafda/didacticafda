(() => {
    const galleryEl = document.getElementById('gallery');
    if (!galleryEl) return;

    const SUBDIR = 'img/gallery/';
    const MANIFEST_FILE = 'galeria.json';
    const REPO_RAW = 'https://raw.githubusercontent.com/didacticafda/didacticafda/main/';
    const REPO_API = 'https://api.github.com/repos/didacticafda/didacticafda/contents/' + MANIFEST_FILE + '?ref=main';
    const LIVE_HOSTS = ['didacticafda.com.ar', 'www.didacticafda.com.ar', 'didacticafda.github.io'];
    const DEFAULT_ALT = 'Registro de actividades de la cátedra';

    const SLIDE_DURATION = 6000;
    const MAX_WIDTH = 1600;
    const MAX_HEIGHT = 1080;
    const TARGET_MAX_BYTES = 360 * 1024;
    const MAX_INPUT_BYTES = 30 * 1024 * 1024;
    const MAX_BATCH_FILES = 20;

    const panelEl = document.getElementById('gallery-editor-panel');
    const gridEl = document.getElementById('gallery-editor-grid');
    const countEl = document.getElementById('gallery-editor-count');
    const statusEl = document.getElementById('gallery-editor-status');
    const fileInput = document.getElementById('gallery-file-input');

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const isLiveHost = LIVE_HOSTS.includes(location.hostname);

    function createFallbackList() {
        return Array.from({ length: 19 }, (_, idx) => {
            const num = String(idx + 1).padStart(3, '0');
            return { id: 'gallery' + num, file: 'gallery' + num + '.jpg', alt: DEFAULT_ALT };
        });
    }

    function normalizeList(raw) {
        if (!Array.isArray(raw)) return [];
        return raw
            .filter(item => item && typeof item.file === 'string' && item.file.trim())
            .map(item => ({
                id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : item.file.replace(/\.[^.]+$/, ''),
                file: item.file.trim().replace(/^\/+/, ''),
                alt: typeof item.alt === 'string' && item.alt.trim() ? item.alt.trim() : DEFAULT_ALT
            }));
    }

    // Estado de datos
    let publishedItems = createFallbackList();
    let draftItems = publishedItems.slice();
    // Fotos nuevas pendientes de guardar: id -> { file, base64, previewUrl, sizeBytes, origBytes }
    const pendingUploads = new Map();
    // Caché local para fotos recién publicadas (mientras GitHub Pages termina de desplegar)
    const savedPreviews = new Map();

    let isEditing = false;
    let isSaving = false;
    let isCompressing = false;
    let syncedFromEditor = false;
    let changeListener = null;
    let lastRemoved = null;

    // Estado del slideshow
    let playlist = [];
    let playlistIndex = 0;
    let currentItemId = null;
    let manualPaused = prefersReducedMotion.matches;
    let hoverPaused = false;
    let visibleOnScreen = true;
    let tabHidden = document.hidden;
    let remainingMs = SLIDE_DURATION;
    let timerStartedAt = 0;
    let slideTimer = null;
    let renderToken = 0;

    // Construcción del DOM del visor
    const stageEl = document.createElement('div');
    stageEl.className = 'gallery-stage';

    function buildLayer() {
        const layer = document.createElement('div');
        layer.className = 'gallery-layer';
        const backdrop = document.createElement('img');
        backdrop.className = 'gallery-backdrop';
        backdrop.alt = '';
        backdrop.setAttribute('aria-hidden', 'true');
        backdrop.decoding = 'async';
        const slide = document.createElement('img');
        slide.className = 'gallery-slide';
        slide.decoding = 'async';
        layer.append(backdrop, slide);
        return { layer, backdrop, slide };
    }

    const layers = [buildLayer(), buildLayer()];
    let activeLayerIdx = 0;
    stageEl.append(layers[0].layer, layers[1].layer);

    const emptyStateEl = document.createElement('div');
    emptyStateEl.className = 'gallery-empty';
    emptyStateEl.hidden = true;
    emptyStateEl.innerHTML = '<i class="fa-regular fa-images" aria-hidden="true"></i><span>No hay fotos cargadas en la galería.</span>';

    // Barra de controles frosted glass
    const controlsEl = document.createElement('div');
    controlsEl.className = 'gallery-controls';
    controlsEl.setAttribute('role', 'group');
    controlsEl.setAttribute('aria-label', 'Controles de la galería');

    function createControlBtn(icon, label, cls = '') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gallery-ctrl-btn' + (cls ? ' ' + cls : '');
        btn.title = label;
        btn.setAttribute('aria-label', label);
        const i = document.createElement('i');
        i.className = 'fa-solid fa-' + icon;
        i.setAttribute('aria-hidden', 'true');
        btn.append(i);
        return btn;
    }

    const prevBtn = createControlBtn('chevron-left', 'Foto anterior');
    const pauseBtn = createControlBtn('pause', 'Pausar presentación', 'gallery-ctrl-pause');
    const nextBtn = createControlBtn('chevron-right', 'Foto siguiente');

    const counterEl = document.createElement('span');
    counterEl.className = 'gallery-counter';
    counterEl.setAttribute('aria-live', 'off');

    const progressTrack = document.createElement('span');
    progressTrack.className = 'gallery-progress-track';
    progressTrack.setAttribute('aria-hidden', 'true');
    const progressFill = document.createElement('span');
    progressFill.className = 'gallery-progress-fill';
    progressTrack.append(progressFill);

    const dividerEl = document.createElement('span');
    dividerEl.className = 'gallery-ctrl-divider';
    dividerEl.setAttribute('aria-hidden', 'true');

    controlsEl.append(prevBtn, pauseBtn, nextBtn, dividerEl, counterEl, progressTrack);
    galleryEl.replaceChildren(stageEl, emptyStateEl, controlsEl);

    function getActiveItems() {
        return isEditing ? draftItems : publishedItems;
    }

    function getImageUrl(item) {
        if (!item) return '';
        if (pendingUploads.has(item.id)) return pendingUploads.get(item.id).previewUrl;
        if (savedPreviews.has(item.file)) return savedPreviews.get(item.file);
        return SUBDIR + encodeURIComponent(item.file);
    }

    function getFallbackRawUrl(item) {
        return REPO_RAW + SUBDIR + encodeURIComponent(item.file);
    }

    function shuffle(arr, avoidFirstId) {
        const copy = arr.slice();
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [copy[i], copy[j]] = [copy[j], copy[i]];
        }
        if (avoidFirstId && copy.length > 1 && copy[0].id === avoidFirstId) {
            const swapIdx = 1 + Math.floor(Math.random() * (copy.length - 1));
            [copy[0], copy[swapIdx]] = [copy[swapIdx], copy[0]];
        }
        return copy;
    }

    function rebuildPlaylist(keepCurrentId) {
        const items = getActiveItems();
        if (!items.length) {
            playlist = [];
            playlistIndex = 0;
            currentItemId = null;
            return;
        }
        playlist = isEditing ? items.slice() : shuffle(items, null);
        if (keepCurrentId) {
            const foundIdx = playlist.findIndex(item => item.id === keepCurrentId);
            if (foundIdx !== -1) {
                playlistIndex = foundIdx;
                return;
            }
        }
        playlistIndex = 0;
    }

    function isAutoplayBlocked() {
        return manualPaused || hoverPaused || tabHidden || !visibleOnScreen || isEditing || playlist.length <= 1;
    }

    function updatePauseButton() {
        const icon = pauseBtn.querySelector('i');
        const label = manualPaused ? 'Reanudar presentación automática' : 'Pausar presentación automática';
        pauseBtn.title = label;
        pauseBtn.setAttribute('aria-label', label);
        pauseBtn.setAttribute('aria-pressed', String(manualPaused));
        icon.className = manualPaused ? 'fa-solid fa-play' : 'fa-solid fa-pause';
    }

    function stopTimer(captureRemaining) {
        if (slideTimer) {
            clearTimeout(slideTimer);
            slideTimer = null;
        }
        if (captureRemaining && timerStartedAt) {
            const elapsed = Date.now() - timerStartedAt;
            remainingMs = Math.max(250, remainingMs - elapsed);
        }
        timerStartedAt = 0;
        const pct = Math.max(0, Math.min(100, ((SLIDE_DURATION - remainingMs) / SLIDE_DURATION) * 100));
        progressFill.style.transition = 'none';
        progressFill.style.width = pct + '%';
    }

    function startTimer(resetDuration) {
        if (resetDuration) remainingMs = SLIDE_DURATION;
        stopTimer(false);
        if (isAutoplayBlocked()) {
            const pct = resetDuration ? 0 : Math.max(0, Math.min(100, ((SLIDE_DURATION - remainingMs) / SLIDE_DURATION) * 100));
            progressFill.style.transition = 'none';
            progressFill.style.width = pct + '%';
            return;
        }
        const startPct = Math.max(0, Math.min(100, ((SLIDE_DURATION - remainingMs) / SLIDE_DURATION) * 100));
        progressFill.style.transition = 'none';
        progressFill.style.width = startPct + '%';
        void progressFill.offsetWidth;
        progressFill.style.transition = `width ${remainingMs}ms linear`;
        progressFill.style.width = '100%';

        timerStartedAt = Date.now();
        slideTimer = setTimeout(() => {
            slideTimer = null;
            timerStartedAt = 0;
            goStep(1, true);
        }, remainingMs);
    }

    function preloadNext() {
        if (playlist.length <= 1) return;
        const nextIdx = (playlistIndex + 1) % playlist.length;
        const nextItem = playlist[nextIdx];
        if (!nextItem) return;
        const img = new Image();
        img.src = getImageUrl(nextItem);
    }

    function loadIntoImage(imgEl, url, fallbackUrl) {
        return new Promise(resolve => {
            let triedFallback = false;
            const finish = () => {
                imgEl.onload = null;
                imgEl.onerror = null;
                resolve(true);
            };
            imgEl.onload = finish;
            imgEl.onerror = () => {
                if (!triedFallback && fallbackUrl && imgEl.src !== fallbackUrl) {
                    triedFallback = true;
                    imgEl.src = fallbackUrl;
                } else {
                    imgEl.onload = null;
                    imgEl.onerror = null;
                    resolve(false);
                }
            };
            imgEl.src = url;
            if (imgEl.complete && imgEl.naturalWidth > 0) finish();
        });
    }

    async function showCurrent(resetTimer = true) {
        const myToken = ++renderToken;
        if (!playlist.length) {
            emptyStateEl.hidden = false;
            controlsEl.hidden = true;
            layers.forEach(l => l.layer.classList.remove('is-active'));
            stopTimer(false);
            return;
        }
        emptyStateEl.hidden = true;
        controlsEl.hidden = false;

        const item = playlist[playlistIndex];
        currentItemId = item.id;
        counterEl.textContent = `${playlistIndex + 1} / ${playlist.length}`;
        prevBtn.disabled = nextBtn.disabled = pauseBtn.disabled = playlist.length <= 1;

        const nextLayerIdx = 1 - activeLayerIdx;
        const target = layers[nextLayerIdx];
        const previous = layers[activeLayerIdx];

        const src = getImageUrl(item);
        const fallback = isLiveHost && !pendingUploads.has(item.id) ? getFallbackRawUrl(item) : '';

        target.slide.alt = `${item.alt} (${playlistIndex + 1} de ${playlist.length})`;
        await loadIntoImage(target.slide, src, fallback);
        if (myToken !== renderToken) return;

        const isPortrait = target.slide.naturalHeight > target.slide.naturalWidth * 1.05;
        target.layer.classList.toggle('is-portrait', isPortrait);
        target.backdrop.src = isPortrait ? target.slide.currentSrc || target.slide.src : '';

        target.layer.classList.add('is-active');
        previous.layer.classList.remove('is-active');
        activeLayerIdx = nextLayerIdx;

        if (isEditing) highlightActiveThumbnail();
        preloadNext();
        if (resetTimer) startTimer(true);
    }

    function goStep(delta, fromAutoplay = false) {
        if (playlist.length <= 1) return;
        const lastId = currentItemId;
        let nextIdx = playlistIndex + delta;
        if (nextIdx >= playlist.length) {
            if (!isEditing) playlist = shuffle(getActiveItems(), lastId);
            nextIdx = 0;
        } else if (nextIdx < 0) {
            nextIdx = playlist.length - 1;
        }
        playlistIndex = nextIdx;
        showCurrent(true);
        if (!fromAutoplay && isEditing) highlightActiveThumbnail();
    }

    // Eventos de controles
    prevBtn.addEventListener('click', () => goStep(-1));
    nextBtn.addEventListener('click', () => goStep(1));
    pauseBtn.addEventListener('click', () => {
        manualPaused = !manualPaused;
        updatePauseButton();
        if (manualPaused) stopTimer(true);
        else startTimer(false);
    });

    galleryEl.addEventListener('mouseenter', () => {
        if (isEditing) return;
        hoverPaused = true;
        stopTimer(true);
    });
    galleryEl.addEventListener('mouseleave', () => {
        if (isEditing) return;
        hoverPaused = false;
        startTimer(false);
    });

    galleryEl.addEventListener('keydown', e => {
        if (e.key === 'ArrowLeft') {
            e.preventDefault();
            goStep(-1);
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            goStep(1);
        } else if (e.key === ' ' && e.target === galleryEl) {
            e.preventDefault();
            pauseBtn.click();
        }
    });

    // Swipe táctil para celulares
    let touchStartX = null;
    let touchStartY = null;
    galleryEl.addEventListener('touchstart', e => {
        if (e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
    }, { passive: true });
    galleryEl.addEventListener('touchend', e => {
        if (touchStartX === null || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        touchStartX = touchStartY = null;
        if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
            goStep(dx < 0 ? 1 : -1);
        }
    }, { passive: true });

    document.addEventListener('visibilitychange', () => {
        tabHidden = document.hidden;
        if (tabHidden) stopTimer(true);
        else startTimer(false);
    });

    if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver(entries => {
            visibleOnScreen = Boolean(entries[0]?.isIntersecting);
            if (visibleOnScreen) startTimer(false);
            else stopTimer(true);
        }, { threshold: 0.15 });
        io.observe(galleryEl);
    }

    // =========================================
    // COMPRESIÓN AUTOMÁTICA DE IMÁGENES
    // =========================================
    function formatBytes(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
    }

    async function decodeImageSource(file) {
        if (typeof createImageBitmap === 'function') {
            try {
                const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
                return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
            } catch {
                // Fallback a HTMLImageElement
            }
        }
        const url = URL.createObjectURL(file);
        try {
            const img = new Image();
            img.decoding = 'async';
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = () => reject(new Error('No se pudo leer la imagen.'));
                img.src = url;
            });
            return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
        } catch (err) {
            URL.revokeObjectURL(url);
            throw err;
        }
    }

    function canvasToBlob(canvas, quality) {
        return new Promise((resolve, reject) => {
            canvas.toBlob(blob => {
                if (blob) resolve(blob);
                else reject(new Error('No se pudo comprimir la imagen.'));
            }, 'image/jpeg', quality);
        });
    }

    function blobToBase64(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                const result = String(reader.result || '');
                const comma = result.indexOf(',');
                resolve(comma >= 0 ? result.slice(comma + 1) : result);
            };
            reader.onerror = () => reject(new Error('No se pudo codificar la imagen.'));
            reader.readAsDataURL(blob);
        });
    }

    async function compressImageFile(file) {
        if (file.size > MAX_INPUT_BYTES) {
            throw new Error(`«${file.name}» supera los 30 MB.`);
        }
        const decoded = await decodeImageSource(file);
        const canvas = document.createElement('canvas');
        try {
            const scale = Math.min(1, MAX_WIDTH / decoded.width, MAX_HEIGHT / decoded.height);
            const targetW = Math.max(1, Math.round(decoded.width * scale));
            const targetH = Math.max(1, Math.round(decoded.height * scale));
            canvas.width = targetW;
            canvas.height = targetH;

            const ctx = canvas.getContext('2d', { alpha: false });
            ctx.fillStyle = '#eef3f8';
            ctx.fillRect(0, 0, targetW, targetH);
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(decoded.source, 0, 0, targetW, targetH);

            let blob = await canvasToBlob(canvas, 0.82);
            if (blob.size > TARGET_MAX_BYTES) blob = await canvasToBlob(canvas, 0.74);
            if (blob.size > TARGET_MAX_BYTES) blob = await canvasToBlob(canvas, 0.66);

            const base64 = await blobToBase64(blob);
            const previewUrl = URL.createObjectURL(blob);
            return {
                blob,
                base64,
                previewUrl,
                width: targetW,
                height: targetH,
                sizeBytes: blob.size,
                origBytes: file.size
            };
        } finally {
            decoded.close();
            canvas.width = 0;
            canvas.height = 0;
        }
    }

    function generatePhotoFileName() {
        const now = new Date();
        const stamp = [
            now.getFullYear(),
            String(now.getMonth() + 1).padStart(2, '0'),
            String(now.getDate()).padStart(2, '0')
        ].join('');
        const rand = (crypto.randomUUID ? crypto.randomUUID().slice(0, 6) : Math.random().toString(36).slice(2, 8));
        const id = `foto-${stamp}-${rand}`;
        return { id, file: `${id}.jpg` };
    }

    // =========================================
    // PANEL DE EDICIÓN DOCENTE
    // =========================================
    function isDirty() {
        if (draftItems.length !== publishedItems.length) return true;
        for (let i = 0; i < draftItems.length; i++) {
            if (draftItems[i].id !== publishedItems[i].id || draftItems[i].file !== publishedItems[i].file) {
                return true;
            }
        }
        return false;
    }

    function notifyChange(summary = '') {
        if (typeof changeListener === 'function') changeListener(summary);
    }

    function setEditorStatus(message, undoCallback) {
        if (!statusEl) return;
        statusEl.replaceChildren();
        if (!message) return;
        statusEl.append(document.createTextNode(message));
        if (undoCallback) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'gallery-undo-btn';
            btn.textContent = 'Deshacer';
            btn.onclick = undoCallback;
            statusEl.append(' ', btn);
        }
    }

    function highlightActiveThumbnail() {
        if (!gridEl) return;
        gridEl.querySelectorAll('.gallery-thumb').forEach(node => {
            node.classList.toggle('is-current', node.dataset.id === currentItemId);
        });
    }

    function renderEditorGrid() {
        if (!panelEl || !gridEl) return;
        panelEl.hidden = !isEditing;
        if (!isEditing) return;

        const total = draftItems.length;
        countEl.textContent = total === 1 ? '1 foto' : `${total} fotos`;
        gridEl.replaceChildren();

        if (!total) {
            const note = document.createElement('p');
            note.className = 'gallery-editor-empty';
            note.textContent = 'No quedan fotos en el borrador. Agregá nuevas o cancelá los cambios.';
            gridEl.append(note);
            return;
        }

        const frag = document.createDocumentFragment();
        draftItems.forEach((item, index) => {
            const card = document.createElement('div');
            card.className = 'gallery-thumb';
            card.dataset.id = item.id;
            if (item.id === currentItemId) card.classList.add('is-current');

            const previewBtn = document.createElement('button');
            previewBtn.type = 'button';
            previewBtn.className = 'gallery-thumb-preview';
            previewBtn.title = `Ver foto ${index + 1}`;
            previewBtn.setAttribute('aria-label', `Ver foto ${index + 1} en el visor`);

            const img = document.createElement('img');
            img.src = getImageUrl(item);
            img.alt = `Miniatura ${index + 1}`;
            if (!pendingUploads.has(item.id)) img.loading = 'lazy';
            img.decoding = 'async';
            img.onerror = () => {
                if (isLiveHost && !pendingUploads.has(item.id) && img.dataset.fb !== '1') {
                    img.dataset.fb = '1';
                    img.src = getFallbackRawUrl(item);
                }
            };
            previewBtn.append(img);
            previewBtn.onclick = () => {
                const idx = playlist.findIndex(p => p.id === item.id);
                if (idx !== -1) {
                    playlistIndex = idx;
                    showCurrent(false);
                }
            };

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'gallery-thumb-remove';
            removeBtn.title = `Quitar foto ${index + 1}`;
            removeBtn.setAttribute('aria-label', `Quitar foto ${index + 1}`);
            removeBtn.disabled = isSaving || isCompressing;
            removeBtn.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
            removeBtn.onclick = () => removePhoto(item.id);

            card.append(previewBtn, removeBtn);

            if (pendingUploads.has(item.id)) {
                const upload = pendingUploads.get(item.id);
                const badge = document.createElement('span');
                badge.className = 'gallery-thumb-badge';
                badge.textContent = `Nueva · ${formatBytes(upload.sizeBytes)}`;
                card.append(badge);
            }

            frag.append(card);
        });
        gridEl.append(frag);
    }

    function removePhoto(id) {
        if (isSaving || isCompressing) return;
        const idx = draftItems.findIndex(item => item.id === id);
        if (idx === -1) return;
        const [removed] = draftItems.splice(idx, 1);
        lastRemoved = { item: removed, index: idx };

        rebuildPlaylist(currentItemId === id ? null : currentItemId);
        showCurrent(false);
        renderEditorGrid();

        setEditorStatus('Foto quitada del borrador.', () => {
            if (!lastRemoved) return;
            const insertAt = Math.min(lastRemoved.index, draftItems.length);
            draftItems.splice(insertAt, 0, lastRemoved.item);
            const restoredId = lastRemoved.item.id;
            lastRemoved = null;
            rebuildPlaylist(restoredId);
            showCurrent(false);
            renderEditorGrid();
            setEditorStatus('Foto restaurada.');
            notifyChange();
        });
        notifyChange();
    }

    async function handleFiles(fileList) {
        if (!isEditing || isSaving || isCompressing) return;
        const files = Array.from(fileList || []).filter(f => f && f.type.startsWith('image/'));
        if (!files.length) {
            setEditorStatus('Seleccioná archivos de imagen (JPG, PNG o WebP).');
            return;
        }
        const batch = files.slice(0, MAX_BATCH_FILES);
        const skippedCount = files.length - batch.length;

        isCompressing = true;
        if (fileInput) fileInput.disabled = true;
        renderEditorGrid();

        let totalOrig = 0;
        let totalNew = 0;
        let addedCount = 0;
        let lastAddedId = null;
        const errors = [];

        try {
            for (let i = 0; i < batch.length; i++) {
                const file = batch[i];
                setEditorStatus(`Optimizando foto ${i + 1} de ${batch.length}…`);
                try {
                    const compressed = await compressImageFile(file);
                    const { id, file: safeName } = generatePhotoFileName();
                    pendingUploads.set(id, {
                        file: safeName,
                        base64: compressed.base64,
                        previewUrl: compressed.previewUrl,
                        sizeBytes: compressed.sizeBytes,
                        origBytes: compressed.origBytes
                    });
                    draftItems.push({ id, file: safeName, alt: DEFAULT_ALT });
                    totalOrig += compressed.origBytes;
                    totalNew += compressed.sizeBytes;
                    addedCount++;
                    lastAddedId = id;
                } catch {
                    errors.push(file.name);
                }
            }
        } finally {
            isCompressing = false;
            if (fileInput) {
                fileInput.value = '';
                fileInput.disabled = false;
            }
        }

        if (addedCount > 0) {
            lastRemoved = null;
            rebuildPlaylist(lastAddedId);
            showCurrent(false);
        }
        renderEditorGrid();

        const msgs = [];
        if (addedCount > 0) {
            const label = addedCount === 1 ? '1 foto agregada y optimizada' : `${addedCount} fotos agregadas y optimizadas`;
            msgs.push(`${label} (${formatBytes(totalOrig)} → ${formatBytes(totalNew)}).`);
        }
        if (skippedCount > 0) {
            msgs.push(`Se tomaron las primeras ${MAX_BATCH_FILES} fotos.`);
        }
        if (errors.length > 0) {
            msgs.push(`No se pudieron leer: ${errors.join(', ')} (usá JPG, PNG o WebP).`);
        }
        const summary = msgs.join(' ');
        setEditorStatus(summary);
        notifyChange(addedCount > 0 ? 'Cambios pendientes de guardar en la galería.' : '');
    }

    if (fileInput) {
        fileInput.addEventListener('change', e => handleFiles(e.target.files));
    }

    if (panelEl) {
        let dragDepth = 0;
        panelEl.addEventListener('dragenter', e => {
            if (!isEditing) return;
            e.preventDefault();
            dragDepth++;
            panelEl.classList.add('is-dragover');
        });
        panelEl.addEventListener('dragover', e => {
            if (!isEditing) return;
            e.preventDefault();
        });
        panelEl.addEventListener('dragleave', e => {
            if (!isEditing) return;
            e.preventDefault();
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) panelEl.classList.remove('is-dragover');
        });
        panelEl.addEventListener('drop', e => {
            if (!isEditing) return;
            e.preventDefault();
            dragDepth = 0;
            panelEl.classList.remove('is-dragover');
            if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
        });
    }

    function clearPendingUploads(keepIds = new Set()) {
        for (const [id, data] of pendingUploads.entries()) {
            if (!keepIds.has(id)) {
                URL.revokeObjectURL(data.previewUrl);
                pendingUploads.delete(id);
            }
        }
    }

    // =========================================
    // API INTEGRADA CON editor.js
    // =========================================
    window.galleryEditor = {
        onChange(fn) {
            changeListener = fn;
        },
        setEditing(editing) {
            const next = Boolean(editing);
            if (isEditing === next) {
                renderEditorGrid();
                return;
            }
            isEditing = next;
            hoverPaused = false;
            rebuildPlaylist(currentItemId);
            showCurrent(!isEditing);
            renderEditorGrid();
            if (!isEditing) setEditorStatus('');
        },
        setPublished(items) {
            syncedFromEditor = true;
            const normalized = normalizeList(items);
            clearPendingUploads();
            publishedItems = normalized;
            draftItems = normalized.slice();
            lastRemoved = null;
            rebuildPlaylist(currentItemId);
            showCurrent(!isEditing);
            renderEditorGrid();
        },
        isDirty,
        getPendingChanges() {
            const nextItems = draftItems.map(({ id, file, alt }) => ({ id, file, alt: alt || DEFAULT_ALT }));
            const nextIds = new Set(nextItems.map(item => item.id));
            const nextFiles = new Set(nextItems.map(item => item.file));

            const added = [];
            for (const item of nextItems) {
                if (pendingUploads.has(item.id)) {
                    const upload = pendingUploads.get(item.id);
                    added.push({ id: item.id, file: upload.file, base64: upload.base64 });
                }
            }
            const removed = publishedItems
                .filter(item => !nextFiles.has(item.file))
                .map(item => item.file);

            // Limpia subidas que fueron agregadas y luego eliminadas antes de guardar
            clearPendingUploads(nextIds);
            return { nextItems, added, removed };
        },
        markSaved(savedItems) {
            // Conserva vistas previas locales para fotos recién publicadas mientras Pages actualiza
            for (const [id, data] of pendingUploads.entries()) {
                savedPreviews.set(data.file, data.previewUrl);
                pendingUploads.delete(id);
            }
            publishedItems = normalizeList(savedItems);
            draftItems = publishedItems.slice();
            lastRemoved = null;
            rebuildPlaylist(currentItemId);
            showCurrent(!isEditing);
            renderEditorGrid();
            setEditorStatus('Galería publicada en GitHub.');
        },
        discard() {
            clearPendingUploads();
            draftItems = publishedItems.slice();
            lastRemoved = null;
            rebuildPlaylist(currentItemId);
            showCurrent(!isEditing);
            renderEditorGrid();
            setEditorStatus('');
        },
        setSaving(saving, message) {
            isSaving = Boolean(saving);
            if (fileInput) fileInput.disabled = isSaving || isCompressing;
            if (message) setEditorStatus(message);
            renderEditorGrid();
        }
    };

    // =========================================
    // CARGA INICIAL DEL MANIFIESTO
    // =========================================
    async function loadManifest() {
        try {
            let response;
            if (isLiveHost) {
                try {
                    response = await fetch(REPO_API, {
                        cache: 'no-store',
                        credentials: 'omit',
                        headers: { Accept: 'application/vnd.github.raw+json' }
                    });
                    if (!response.ok) throw new Error();
                } catch {
                    response = await fetch(MANIFEST_FILE, { cache: 'no-cache' });
                }
            } else {
                response = await fetch(MANIFEST_FILE, { cache: 'no-cache' });
            }
            if (!response.ok) throw new Error();
            const data = await response.json();
            if (syncedFromEditor) return;
            const normalized = normalizeList(data);
            if (normalized.length || Array.isArray(data)) {
                publishedItems = normalized;
                if (!isDirty()) draftItems = publishedItems.slice();
            }
        } catch {
            if (syncedFromEditor) return;
            // Mantiene el fallback inicial de las 19 fotos existentes
        }
        updatePauseButton();
        rebuildPlaylist(null);
        showCurrent(!isEditing);
        renderEditorGrid();
    }

    loadManifest();
})();
