(() => {
    const el = id => document.getElementById(id);
    const dialog = el('resource-dialog');
    const form = el('resource-form');
    const fields = form.elements;
    const config = window.recursosConfig;
    const page = createPageEditor({ el, fields, make, action, normalizeUrl });
    const gallery = window.galleryEditor || null;
    const sessionKey = 'didactica.editor';
    const repoApi = 'https://api.github.com/repos/didacticafda/didacticafda/';
    const fileApi = repoApi + 'contents/' + page.file;
    const galleryFile = 'galeria.json';
    let items = page.fallback;
    const vacationButton = el('vacation-toggle');
    const vacationDisableButton = el('vacation-disable-btn');
    let vacation = false;
    let publishedVacation = false;
    let publishedItems;
    let conflict = false;
    let revision, galleryRevision = null, selected, mode;
    let token = '';
    let busy = false;
    let failedAttempts = 0;
    let toastTimer = 0;
    const safeGalleryFile = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

    function setStatus(message, { persist = false, tone = 'info' } = {}) {
        const node = el('resource-status');
        if (!node) return;
        if (toastTimer) {
            clearTimeout(toastTimer);
            toastTimer = 0;
        }
        node.textContent = message || '';
        node.dataset.tone = tone;
        node.classList.toggle('is-visible', Boolean(message));
        if (message && !persist) {
            toastTimer = setTimeout(() => {
                toastTimer = 0;
                node.classList.remove('is-visible');
            }, 5500);
        }
    }

    function normalizeUrl(input) {
        const value = typeof input === 'string' ? input.trim() : '';
        if (!value || /[\s\\\u0000-\u001f]/.test(value)) return '';
        if (/^mailto:.+/i.test(value)) return value;
        // Las páginas del sitio conservan sus rutas relativas.
        if (!value.startsWith('//') && /^(?:(?:\.{0,2}\/)|(?:[\w%-]+\/))*[\w%-]+\.html(?:[?#].*)?$/i.test(value)) return value;

        const explicit = /^https?:\/\//i.test(value);
        try {
            const url = new URL(explicit ? value : 'https://' + value.replace(/^\/\//, ''));
            if (url.username || url.password) return '';
            if (!explicit && (!url.hostname.includes('.') || !/^(?:\/\/)?[^/?#:]+(?:[/?#:]|$)/.test(value))) return '';
            return url.href;
        } catch { return ''; }
    }

    function make(tag, className, text) {
        const node = document.createElement(tag);
        node.className = className;
        if (text) node.textContent = text;
        return node;
    }
    function action(label, icon, cls, run) {
        const btn = make('button', cls);
        btn.type = 'button';
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.append(make('i', 'fa-solid fa-' + icon));
        btn.onclick = run;
        return btn;
    }
    function bytes64(value) {
        return Uint8Array.from(atob(String(value).replace(/\s+/g, '')), char => char.charCodeAt(0));
    }
    function toBase64Utf8(text) {
        const bytes = new TextEncoder().encode(text);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        return btoa(binary);
    }
    async function unlock(username, password) {
        if (!config) throw new Error('Falta activar el acceso docente en GitHub.');
        if (failedAttempts > 0) {
            await new Promise(resolve => setTimeout(resolve, Math.min(8000, failedAttempts * 1500)));
        }
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(username));
        const userHash = btoa(String.fromCharCode(...new Uint8Array(digest)));
        const validUser = userHash === '1gyX99DYjRI0okWv/2VX4FgyTlSfcKWqh1Xhz6+ijpg=';
        const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
        const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: bytes64(config.salt),
            iterations: 600000, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
        try {
            const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes64(config.iv) }, key, bytes64(config.data));
            if (!validUser) throw new Error();
            failedAttempts = 0;
            return new TextDecoder().decode(plain);
        } catch {
            failedAttempts++;
            throw new Error('Revisá el usuario y la clave.');
        }
    }
    async function githubRequest(auth, url, options = {}, allowStatuses = []) {
        const response = await fetch(url, {
            ...options, cache: 'no-store', redirect: 'error', credentials: 'omit',
            headers: {
                Authorization: 'Bearer ' + auth,
                Accept: 'application/vnd.github+json',
                'Content-Type': 'application/json',
                ...(options.headers || {})
            }
        });
        if (!response.ok && !allowStatuses.includes(response.status)) {
            throw new Error('GitHub no pudo completar la operación (' + response.status + '). Revisá la autorización y los permisos de la rama main.');
        }
        return response;
    }
    async function github(auth, options = {}) {
        return githubRequest(auth, fileApi + (options.method ? '' : '?ref=main'), options, [409]);
    }
    function readPublished(data) {
        const withSettings = vacationButton && !Array.isArray(data);
        const records = withSettings ? data?.cards : data;
        if (!Array.isArray(records) || (withSettings && typeof data.vacation !== 'boolean')) {
            throw new Error('El archivo de datos tiene un formato incorrecto.');
        }
        publishedVacation = vacation = withSettings ? data.vacation : false;
        publishedItems = items = records;
    }
    async function loadLatestGallery(auth) {
        if (!gallery) return;
        const response = await githubRequest(auth, repoApi + 'contents/' + galleryFile + '?ref=main', {}, [404]);
        if (response.status === 404) {
            galleryRevision = null;
            return;
        }
        const file = await response.json();
        const latest = JSON.parse(new TextDecoder().decode(bytes64(file.content)));
        if (!Array.isArray(latest)) {
            throw new Error('El archivo de galería tiene un formato incorrecto.');
        }
        galleryRevision = file.sha;
        gallery.setPublished(latest);
    }
    async function loadLatest(auth) {
        const response = await github(auth);
        if (!response.ok) throw new Error('GitHub no pudo cargar los datos.');
        const file = await response.json();
        const latest = JSON.parse(new TextDecoder().decode(bytes64(file.content)));
        readPublished(latest);
        revision = file.sha;
        if (gallery) await loadLatestGallery(auth);
    }

    function isResourcesDirty() {
        return Boolean(token) && (items !== publishedItems || vacation !== publishedVacation);
    }
    function isGalleryDirty() {
        return Boolean(token && gallery && gallery.isDirty());
    }
    function isDirty() {
        return isResourcesDirty() || isGalleryDirty();
    }

    async function saveResourcesOnly(next) {
        const bytes = new TextEncoder().encode(JSON.stringify(vacationButton ? { vacation, cards: next } : next, null, 2) + '\n');
        if (bytes.length >= 1000000) throw new Error('El archivo supera el tamaño admitido por el editor.');
        const content = toBase64Utf8(new TextDecoder().decode(bytes));
        const response = await github(token, { method: 'PUT', body: JSON.stringify({
            message: 'Actualizar ' + page.label + ' de la cátedra', content, sha: revision, branch: 'main'
        }) });
        if (response.status === 409) {
            const draft = items;
            const draftVacation = vacation;
            await loadLatest(token);
            items = draft;
            vacation = draftVacation;
            conflict = true;
            throw new Error('Otra persona guardó una versión más reciente. Tu borrador sigue visible. Cancelá los cambios para cargar esa versión.');
        }
        revision = (await response.json()).content.sha;
        publishedItems = items = next;
        publishedVacation = vacation;
        return 'Guardado en GitHub. El cambio aparecerá cuando Pages termine de publicar.';
    }

    async function findExistingGalleryFiles(baseTreeEntries) {
        const existing = new Set();
        const imgEntry = baseTreeEntries.find(e => e.path === 'img' && e.type === 'tree');
        if (!imgEntry) return existing;
        const imgTree = await (await githubRequest(token, repoApi + 'git/trees/' + imgEntry.sha)).json();
        const galleryEntry = (imgTree.tree || []).find(e => e.path === 'gallery' && e.type === 'tree');
        if (!galleryEntry) return existing;
        const galleryTree = await (await githubRequest(token, repoApi + 'git/trees/' + galleryEntry.sha)).json();
        for (const entry of galleryTree.tree || []) {
            if (entry.type === 'blob') existing.add(entry.path);
        }
        return existing;
    }

    async function saveWithGallery(nextResources, saveResources) {
        const pending = gallery.getPendingChanges();
        const setProgress = text => {
            if (gallery.setSaving) gallery.setSaving(true, text);
            setStatus(text, { persist: true });
            if (dialog.open) el('delete-prompt').textContent = text;
        };

        try {
            setProgress('Preparando publicación en GitHub…');
            const ref = await (await githubRequest(token, repoApi + 'git/ref/heads/main')).json();
            const headSha = ref.object.sha;
            const headCommit = await (await githubRequest(token, repoApi + 'git/commits/' + headSha)).json();
            const baseTreeSha = headCommit.tree.sha;
            const rootTree = await (await githubRequest(token, repoApi + 'git/trees/' + baseTreeSha)).json();
            const rootEntries = rootTree.tree || [];

            const remoteResources = rootEntries.find(e => e.path === page.file && e.type === 'blob');
            const remoteGallery = rootEntries.find(e => e.path === galleryFile && e.type === 'blob');
            const resourcesConflict = saveResources && revision && remoteResources && remoteResources.sha !== revision;
            const galleryConflict = galleryRevision && remoteGallery && remoteGallery.sha !== galleryRevision;

            if (resourcesConflict || galleryConflict) {
                conflict = true;
                throw new Error('Otra persona guardó una versión más reciente. Tu borrador sigue visible. Cancelá los cambios para cargar esa versión.');
            }

            const treeEntries = [];

            if (pending.added.length) {
                for (let i = 0; i < pending.added.length; i++) {
                    const photo = pending.added[i];
                    if (!safeGalleryFile.test(photo.file) || photo.file.includes('..')) {
                        throw new Error('Nombre de archivo de imagen no válido.');
                    }
                    setProgress(`Subiendo foto ${i + 1} de ${pending.added.length}…`);
                    const blobRes = await githubRequest(token, repoApi + 'git/blobs', {
                        method: 'POST',
                        body: JSON.stringify({ content: photo.base64, encoding: 'base64' })
                    });
                    const blob = await blobRes.json();
                    treeEntries.push({
                        path: 'img/gallery/' + photo.file,
                        mode: '100644',
                        type: 'blob',
                        sha: blob.sha
                    });
                }
            }

            if (pending.removed.length) {
                setProgress('Eliminando fotos quitadas…');
                const existingFiles = await findExistingGalleryFiles(rootEntries);
                for (const filename of pending.removed) {
                    if (safeGalleryFile.test(filename) && !filename.includes('..') && existingFiles.has(filename)) {
                        treeEntries.push({
                            path: 'img/gallery/' + filename,
                            mode: '100644',
                            type: 'blob',
                            sha: null
                        });
                    }
                }
            }

            setProgress('Guardando cambios en GitHub…');
            const galleryJson = JSON.stringify(pending.nextItems, null, 2) + '\n';
            const galleryBlob = await (await githubRequest(token, repoApi + 'git/blobs', {
                method: 'POST',
                body: JSON.stringify({ content: toBase64Utf8(galleryJson), encoding: 'base64' })
            })).json();
            treeEntries.push({
                path: galleryFile,
                mode: '100644',
                type: 'blob',
                sha: galleryBlob.sha
            });

            let newResourcesSha = revision;
            if (saveResources) {
                const resourcesJson = JSON.stringify(vacationButton ? { vacation, cards: nextResources } : nextResources, null, 2) + '\n';
                if (new TextEncoder().encode(resourcesJson).length >= 1000000) {
                    throw new Error('El archivo supera el tamaño admitido por el editor.');
                }
                const resBlob = await (await githubRequest(token, repoApi + 'git/blobs', {
                    method: 'POST',
                    body: JSON.stringify({ content: toBase64Utf8(resourcesJson), encoding: 'base64' })
                })).json();
                newResourcesSha = resBlob.sha;
                treeEntries.push({
                    path: page.file,
                    mode: '100644',
                    type: 'blob',
                    sha: resBlob.sha
                });
            }

            const newTree = await (await githubRequest(token, repoApi + 'git/trees', {
                method: 'POST',
                body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries })
            })).json();

            const message = saveResources
                ? 'Actualizar ' + page.label + ' y galería de fotos de la cátedra'
                : 'Actualizar galería de fotos de la cátedra';

            const newCommit = await (await githubRequest(token, repoApi + 'git/commits', {
                method: 'POST',
                body: JSON.stringify({ message, tree: newTree.sha, parents: [headSha] })
            })).json();

            const patchRes = await githubRequest(token, repoApi + 'git/refs/heads/main', {
                method: 'PATCH',
                body: JSON.stringify({ sha: newCommit.sha, force: false })
            }, [422]);

            if (patchRes.status === 422) {
                conflict = true;
                throw new Error('Otra persona guardó una versión más reciente mientras se subían los cambios. Tu borrador sigue visible. Cancelá los cambios para cargar esa versión.');
            }

            galleryRevision = galleryBlob.sha;
            gallery.markSaved(pending.nextItems);
            if (saveResources) {
                revision = newResourcesSha;
                publishedItems = items = nextResources;
                publishedVacation = vacation;
            }
            return 'Guardado en GitHub. Los cambios aparecerán cuando Pages termine de publicar.';
        } finally {
            if (gallery.setSaving) gallery.setSaving(false, '');
        }
    }

    async function save(next) {
        const resourcesDirty = isResourcesDirty();
        const galleryDirty = isGalleryDirty();
        if (galleryDirty) {
            return saveWithGallery(next, resourcesDirty);
        }
        return saveResourcesOnly(next);
    }

    function render() {
        page.render(items, Boolean(token), openForm, vacation);
        const editing = Boolean(token);
        const root = document.documentElement;
        if (root.classList.contains('editing') !== editing) {
            root.classList.toggle('editing', editing);
            document.dispatchEvent(new Event('editingchange'));
        }
        if (gallery) gallery.setEditing(editing);
        const tools = document.querySelector('.resource-tools');
        if (tools && !vacationButton) tools.hidden = !editing;
        const access = el('access');
        if (access) {
            document.querySelector('.nav-draft-actions').hidden = !editing;
            updateDraftButtons();
            access.title = token ? 'Terminar edición' : 'Acceso para Docentes';
            access.setAttribute('aria-label', access.title);
            access.setAttribute('aria-pressed', String(Boolean(token)));
            access.firstElementChild.className = token ? 'fa-solid fa-lock-open' : 'fa-solid fa-lock';
        }
    }

    function updateDraftButtons() {
        const dirty = isDirty();
        if (el('save-draft')) el('save-draft').disabled = !dirty || conflict;
        if (el('discard-draft')) el('discard-draft').disabled = !dirty;
        const indicator = el('draft-indicator');
        if (indicator) {
            const label = indicator.querySelector('.draft-indicator-text');
            indicator.dataset.state = conflict ? 'conflict' : dirty ? 'dirty' : 'clean';
            if (label) {
                label.textContent = conflict
                    ? 'Versión desactualizada'
                    : dirty ? 'Cambios sin guardar' : 'Modo edición';
            }
        }
    }

    if (gallery) {
        gallery.onChange(summary => {
            updateDraftButtons();
            if (summary) setStatus(summary);
        });
    }

    function buildSaveSummary() {
        const parts = [];
        if (isResourcesDirty()) parts.push(page.label);
        if (isGalleryDirty()) {
            const { added, removed } = gallery.getPendingChanges();
            const details = [];
            if (added.length) details.push(added.length === 1 ? '1 foto nueva' : `${added.length} fotos nuevas`);
            if (removed.length) details.push(removed.length === 1 ? '1 foto quitada' : `${removed.length} fotos quitadas`);
            parts.push('galería' + (details.length ? ` (${details.join(', ')})` : ''));
        }
        return parts.length
            ? `¿Confirmás publicar en GitHub los cambios en ${parts.join(' y ')}?`
            : '¿Confirmás el guardado de los cambios de esta página?';
    }

    function openForm(next, item) {
        mode = next;
        selected = item;
        form.reset();
        el('dialog-error').textContent = '';
        el('login-fields').disabled = el('login-fields').hidden = mode !== 'login';
        el('item-fields').disabled = el('item-fields').hidden = !['add', 'edit'].includes(mode);
        const prompts = {
            vacation: 'El modo vacaciones oculta todas las tarjetas interactivas. ¿Deseás continuar?',
            save: buildSaveSummary(),
            discard: '¿Querés cancelar todos los cambios pendientes en esta página?',
            exit: conflict ? 'Hay una versión más reciente. Podés seguir editando o descartar el borrador y salir.' : 'Hay cambios pendientes en esta página. ¿Querés guardarlos antes de salir?',
            remove: item ? '¿Querés quitar «' + page.name(item) + '» del borrador?' : ''
        };
        el('delete-prompt').hidden = !prompts[mode];
        el('delete-prompt').textContent = prompts[mode] || '';
        if (mode === 'add' || mode === 'edit') page.fill(item);
        el('dialog-title').textContent = { login: 'Acceso para Docentes', add: 'Agregar ' + page.singular,
            edit: 'Editar ' + page.singular, remove: 'Eliminar ' + page.singular,
            vacation: 'Activar modo vacaciones', save: 'Guardar cambios', discard: 'Cancelar cambios', exit: 'Terminar edición' }[mode];
        el('cancel').textContent = ['save', 'discard', 'exit'].includes(mode) ? 'Seguir editando' : 'Cancelar';
        el('submit-resource').textContent = { login: 'Ingresar', add: page.submitLabel ?? 'Agregar al borrador', edit: page.submitLabel ?? 'Aplicar al borrador',
            remove: 'Quitar del borrador', vacation: 'Activar', save: 'Confirmar guardado', discard: 'Descartar cambios', exit: 'Guardar y salir' }[mode];
        el('discard-exit').hidden = mode !== 'exit';
        el('submit-resource').disabled = mode === 'exit' && conflict;
        dialog.showModal();
    }

    function accessClick() {
        if (!token) return openForm('login');
        if (isDirty()) return openForm('exit');
        endSession();
    }
    function endSession(message = 'Edición finalizada.') {
        sessionStorage.removeItem(sessionKey);
        token = '';
        items = publishedItems;
        vacation = publishedVacation;
        conflict = false;
        if (gallery) gallery.discard();
        render();
        setStatus(message);
    }
    function setVacation(value) {
        vacation = value;
        setStatus(value ? 'Modo vacaciones activado en el borrador. Tocá Guardar para publicar.' : 'Modo vacaciones desactivado en el borrador. Tocá Guardar para publicar.');
        render();
    }
    function toggleVacation() {
        if (!token) return;
        if (vacation) setVacation(false);
        else openForm('vacation');
    }
    if (vacationButton) vacationButton.onclick = toggleVacation;
    if (vacationDisableButton) vacationDisableButton.onclick = toggleVacation;
    const addGroup = el('add-item');
    if (addGroup) addGroup.onclick = () => openForm('add');
    window.addEventListener('beforeunload', event => {
        if (isDirty()) {
            event.preventDefault();
            event.returnValue = '';
        }
    });
    el('cancel').onclick = () => dialog.close();
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.onclose = () => { fields.password.value = ''; };
    form.onsubmit = async event => {
        event.preventDefault();
        if (busy) return;
        const discardOnExit = mode === 'exit' && event.submitter === el('discard-exit');
        busy = el('discard-exit').disabled = el('cancel').disabled = el('submit-resource').disabled = true;
        el('dialog-error').textContent = '';
        try {
            if (mode === 'login') {
                const auth = await unlock(fields.username.value.trim(), fields.password.value);
                fields.password.value = '';
                await loadLatest(auth);
                sessionStorage.setItem(sessionKey, auth);
                token = auth;
                setStatus('Modo edición habilitado.');
            } else if (mode === 'vacation') {
                setVacation(true);
            } else if (mode === 'save' || (mode === 'exit' && !discardOnExit)) {
                if (conflict) throw new Error('Revisá la versión más reciente antes de guardar.');
                const message = await save(items);
                if (mode === 'exit') endSession(message);
                else setStatus(message, { tone: 'success' });
            } else if (mode === 'discard' || mode === 'exit') {
                if (conflict && token) {
                    try { await loadLatest(token); } catch {}
                }
                items = publishedItems;
                vacation = publishedVacation;
                conflict = false;
                if (gallery) gallery.discard();
                setStatus('Cambios descartados.');
                if (mode === 'exit') endSession('Cambios descartados. Edición finalizada.');
            } else {
                let next;
                if (mode === 'remove') next = items.filter(item => item.id !== selected.id);
                else {
                    const item = { id: selected?.id ?? crypto.randomUUID(), ...page.read() };
                    next = mode === 'add' ? [...items, item] : items.map(old => old.id === item.id ? item : old);
                }
                items = JSON.stringify(next) === JSON.stringify(publishedItems) ? publishedItems : next;
                setStatus(isDirty() ? 'Cambios en el borrador. Tocá Guardar arriba para publicar.' : 'Sin cambios pendientes.');
            }
            dialog.close();
            render();
            const focusTarget = token ? (el('add-item') || (vacation ? vacationDisableButton : vacationButton) || el('access')) : el('access');
            focusTarget?.focus({ preventScroll: true });
        } catch (error) {
            if (conflict) {
                dialog.close();
                render();
                setStatus(error.message, { persist: true, tone: 'error' });
                return;
            }
            el('dialog-error').textContent = error instanceof TypeError ? 'No se pudo conectar. Intentá nuevamente.' : error.message;
        } finally {
            busy = el('discard-exit').disabled = el('cancel').disabled = el('submit-resource').disabled = false;
        }
    };

    async function initialize() {
        const auth = sessionStorage.getItem(sessionKey);
        if (auth) {
            try {
                await loadLatest(auth);
                token = auth;
                render();
                return;
            } catch {
                sessionStorage.removeItem(sessionKey);
                setStatus('No se pudo recuperar la edición. Volvé a ingresar.', { tone: 'error' });
            }
        }
        try {
            // En producción, la portada lee la misma revisión de main que guarda el editor.
            // Pages puede seguir sirviendo el JSON anterior durante un despliegue.
            const liveHome = vacationButton && ['didacticafda.com.ar', 'www.didacticafda.com.ar', 'didacticafda.github.io'].includes(location.hostname);
            const response = liveHome
                ? await fetch(fileApi + '?ref=main', { cache: 'no-store', credentials: 'omit', headers: { Accept: 'application/vnd.github.raw+json' } })
                : await fetch(page.file, { cache: 'no-cache' });
            if (!response.ok) throw new Error();
            const published = await response.json();
            readPublished(published);
        } catch {
            setStatus(vacationButton ? 'No se pudieron cargar los recursos.' : 'No se pudo cargar la última versión. Se muestran los datos iniciales.', { tone: 'error' });
        }
        render();
    }
    Promise.all([navbarReady, initialize()]).then(() => {
        render();
        el('save-draft').onclick = () => openForm('save');
        el('discard-draft').onclick = () => openForm('discard');
        el('access').onclick = accessClick;
        el('access').disabled = false;
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted) location.reload();
    });
})();
