(action, data) => {
    const visible = el => !!el?.getClientRects().length;
    const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
    const exact = (root, selector, text) => all(root, selector).find(el => (el.innerText || '').trim() === text);
    const click = el => {
        if (!visible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
        el.click();
        return true;
    };
    const setInputVal = (input, value) => {
        const proto = typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null;
        const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
        if (setter) {
            setter.call(input, value);
        } else {
            input.value = value;
        }
        input.dispatchEvent(new Event('input', {bubbles: true}));
        input.dispatchEvent(new Event('change', {bubbles: true}));
    };
    const icon = name => exact(document, 'flow-prompt-box-settings mat-icon', name)?.closest('button, [role="button"]');
    const isChecked = el =>
        el?.getAttribute('aria-checked') === 'true' ||
        el?.getAttribute('aria-pressed') === 'true' ||
        el?.getAttribute('aria-selected') === 'true' ||
        el?.classList?.contains?.('mat-mdc-button-toggle-checked') ||
        el?.classList?.contains?.('side-nav-list-item-active') ||
        el?.classList?.contains?.('active') ||
        el?.classList?.contains?.('selected');
    const findModelItem = name => {
        const cleanModel = s => (s || '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/g, ' ').trim().toLowerCase();
        const target = cleanModel(name);
        const candidates = all(document, 'flow-menu-item .label, [role="menuitem"] .label, button[mat-menu-item], button[role="menuitem"], flow-menu-item.model-select-option');
        return candidates.find(el => cleanModel(el.innerText) === target)
            || candidates.find(el => cleanModel(el.innerText).includes(target))
            || (name.includes('Omni') ? candidates.find(el => /Omni\s*(?:1\.[12]|Flash)/i.test((el.innerText || '').trim())) : null);
    };
    const avatar = () => all(
        document,
        'div.header-user-button[role="button"], [role="button"][aria-label="Account details"], [role="button"][aria-label*="Detail akun" i], flow-header-user-icon, button[aria-label*="Google Account" i], button[aria-label*="Akun Google" i]'
    )[0];
    const creditPanel = () => all(
        document,
        'div.panel[role="dialog"][aria-label="Account settings"], flow-account-panel, [cdktrapfocus][role="dialog"], [role="dialog"]'
    ).find(panel => panel.matches?.('flow-account-panel') || !!panel.querySelector?.('span.credits-count'));
    // Ignore the home-page hero prompt ("Create an ad, short film...") and the Flow Agent
    // panel prompt: both are ProseMirror editors but neither is the project prompt box.
    const outsideProject = el => !el.closest('flow-home-page, flow-agent-banner, flow-agent-panel');
    const editor = [...document.querySelectorAll('flow-rich-text-editor .ProseMirror[contenteditable="true"], .prosemirror-editor .ProseMirror[contenteditable="true"]')]
        .find(outsideProject) || null;
    const settingsTrigger = () => [...document.querySelectorAll('flow-prompt-box button.settings-trigger-button, flow-base-prompt-box button.settings-trigger-button')]
        .find(b => outsideProject(b) && visible(b)) || null;
    const labels = el => [
        el.getAttribute('data-name'),
        el.getAttribute('data-filename'),
        el.getAttribute('title'),
        el.getAttribute('aria-label'),
        ...(el.innerText || '').split('\n')
    ].filter(Boolean).map(value => value.trim().replace(/^@/, ''));
    const norm = str => (str || '')
        .toLowerCase()
        .replace(/\.[^.]+$/, '')
        .replace(/·\s*(video|image|gambar|audio).*$/i, '')
        .replace(/\s+(video|image|gambar|audio)$/i, '')
        .replace(/[…\.\s_-]+$/, '')
        .trim();
    const segmentToken = str => {
        const clean = norm(str);
        const prefix = clean.match(/^seg(\d+)(?:-|_|\b)/i)?.[1];
        if (prefix) return String(Number(prefix));
        const suffix = clean.match(/(?:-|_|\b)(\d{2,5})$/)?.[1];
        return suffix ? String(Number(suffix)) : null;
    };
    const isTruncatedLabel = str => {
        const stripped = (str || '').toLowerCase()
            .replace(/·\s*(video|image|gambar|audio).*$/i, '')
            .replace(/\s+(video|image|gambar|audio)$/i, '')
            .trim();
        return stripped.endsWith('…') || stripped.endsWith('...');
    };
    const hasName = (el, names) => {
        const list = labels(el);
        return names.some(name => {
            const clean = norm(name);
            const nLower = name.toLowerCase().trim();
            const segClean = segmentToken(name);
            return list.some(l => {
                const low = (l || '').toLowerCase().trim().replace(/^@/, '');
                const normL = norm(low);
                if (!low || !normL || !clean) return false;
                if (low === nLower || normL === clean) return true;
                const segNorm = segmentToken(l);
                if (segClean && segNorm && segClean !== segNorm) return false;
                if (segClean && !segNorm && !isTruncatedLabel(l)) return false;
                if (clean.length > 5 && low.includes(clean)) return true;
                if (normL.length > 5 && (clean.startsWith(normL) || normL.startsWith(clean) || clean.includes(normL))) return true;
                return false;
            });
        });
    };
    const assetTiles = names => all(document, 'flow-grid-tile-container').filter(tile =>
        hasName(tile, names) || [...tile.querySelectorAll('[data-name], [data-filename], [title], [aria-label], img[alt]')]
            .some(child => hasName(child, names) || names.includes(child.getAttribute('alt'))));
    const assetReady = (tile, kind) => {
        const hasSpinner = !!tile.querySelector('flow-pending-tile, .loading-percentage, mat-progress-spinner, mat-spinner, mat-mdc-progress-spinner, mat-mdc-spinner, flow-loading-indicator, .spinner:not(.progress-bar), [aria-busy="true"]');
        if (hasSpinner) return false;
        if (tile.classList?.contains?.('pending') || tile.getAttribute?.('data-state') === 'pending') return false;
        if (/uploading|processing|memproses|mengunggah/i.test(tile.innerText || '')) return false;

        const img = tile.querySelector('img.thumbnail, img.image, img.character-tile-thumbnail, img');
        if (img) {
            if (img.complete && img.naturalWidth > 0) return true;
            if (typeof img.complete !== 'boolean' && img.src && !img.src.startsWith('data:,')) return true;
        }

        const video = tile.querySelector('video');
        if (video && video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0) {
            return true;
        }

        return false;
    };
    const assetPoint = tile => {
        tile.scrollIntoView({block: 'center', inline: 'nearest'});
        const r = tile.getBoundingClientRect();
        const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right);
        const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
        if (right <= left || bottom <= top) return null;
        for (const fraction of [0.5, 0.25, 0.75]) {
            const x = left + (right - left) * fraction, y = top + (bottom - top) * fraction;
            if (tile.contains(document.elementFromPoint(x, y))) return {x, y};
        }
        return null;
    };
    const hasMention = (names, count, kind) => {
        if (!editor) return false;
        const targetCount = count || 1;
        const editorChips = [...editor.querySelectorAll('[contenteditable="false"]')]
            .filter(chip => hasName(chip, names));
        if (editorChips.length >= targetCount) return true;

        const promptBox = document.querySelector('flow-base-prompt-box, flow-prompt-box');
        if (!promptBox) return false;
        const rawChips = all(
            promptBox,
            'flow-ingredient-chip, .reference-ingredient-chip, flow-video-ingredient-chip, flow-image-ingredient-chip, flow-ingredient-bar button.chip-container, .attachment-preview'
        ).filter(el =>
            !el.matches('flow-ingredient-bar, .ingredient-bar-container') &&
            !el.classList?.contains?.('chip-container-disabled') &&
            !el.closest?.('.chip-container-disabled') &&
            !el.querySelector?.('.chip-container-disabled, .disabled-error-icon') &&
            el.getAttribute?.('aria-disabled') !== 'true'
        );

        const distinctChips = rawChips.filter(chip => !rawChips.some(other => other !== chip && chip.contains(other)));

        const namedMatches = distinctChips.filter(chip =>
            hasName(chip, names) ||
            all(chip, '[data-name], [data-filename], [title], [aria-label], img[alt], span, div')
                .some(child => hasName(child, names))
        );
        if (namedMatches.length >= targetCount) return true;

        const isVideoAsset = (kind === 'video') || names.some(n => /\.(mp4|webm|mov|mkv|avi|m4v)$/i.test(n) || /video|motion/i.test(n));
        const isImageAsset = (kind === 'image') || names.some(n => /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(n) || /image|gambar|photo|foto|character/i.test(n));

        const isVideoChip = chip => {
            if (chip.matches?.('flow-video-ingredient-chip') || chip.querySelector?.('flow-video-ingredient-chip') || chip.closest?.('flow-video-ingredient-chip')) return true;
            const cls = (chip.getAttribute?.('class') || '') + ' ' + (chip.className || '');
            if (cls.includes('video')) return true;
            if (chip.querySelector?.('video, .chip-video')) return true;
            const icons = [...(chip.querySelectorAll?.('mat-icon, .google-symbols, [data-mat-icon-type], i, span, svg') || [])]
                .map(i => (i.innerText || i.textContent || '').trim().toLowerCase());
            if (icons.some(t => t.includes('videocam') || t.includes('video') || t.includes('play'))) return true;
            if (chip.querySelector?.('[aria-label*="video" i], [title*="video" i]')) return true;
            const imgs = [...(chip.querySelectorAll?.('img') || [])].map(img => (img.getAttribute?.('alt') || '').toLowerCase());
            if (imgs.some(alt => alt.includes('video'))) return true;
            return false;
        };

        const isImageChip = chip => {
            if (isVideoChip(chip)) return false;
            if (chip.matches?.('flow-image-ingredient-chip') || chip.querySelector?.('flow-image-ingredient-chip') || chip.closest?.('flow-image-ingredient-chip')) return true;
            const cls = (chip.getAttribute?.('class') || '') + ' ' + (chip.className || '');
            if (cls.includes('image') || cls.includes('character')) return true;
            if (chip.querySelector?.('img, .chip-image')) return true;
            const icons = [...(chip.querySelectorAll?.('mat-icon, .google-symbols, [data-mat-icon-type], i, span, svg') || [])]
                .map(i => (i.innerText || i.textContent || '').trim().toLowerCase());
            if (icons.some(t => t.includes('image') || t.includes('photo') || t.includes('person') || t.includes('face') || t.includes('accessibility'))) return true;
            const imgs = [...(chip.querySelectorAll?.('img') || [])].map(img => (img.getAttribute?.('alt') || '').toLowerCase());
            if (imgs.some(alt => alt.includes('image') || alt.includes('photo') || alt.includes('user') || alt.includes('character') || alt.includes('ingredient'))) return true;
            return false;
        };

        if (isVideoAsset) {
            return distinctChips.filter(isVideoChip).length >= targetCount;
        }
        if (isImageAsset) {
            return distinctChips.filter(isImageChip).length >= targetCount;
        }
        return (editorChips.length + distinctChips.length) >= targetCount;
    };
    const mentionInput = () => all(
        document,
        '.cdk-overlay-pane input.search-input, #add-menu-input, .cdk-overlay-pane input[aria-label="Search assets"], .cdk-overlay-pane input[aria-label="Telusuri aset"], .cdk-overlay-pane input[placeholder="Search assets"], .cdk-overlay-pane input[placeholder="Telusuri aset"]'
    )[0];
    const controlPoint = button => {
        if (!visible(button) || button.disabled || button.getAttribute('aria-disabled') === 'true') return null;
        button.scrollIntoView({block: 'nearest', inline: 'nearest'});
        const rect = button.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;
        return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    };
    const settings = document.querySelector('flow-prompt-box-settings');
    const isUploadedVideoTile = tile => {
        if (!tile) return false;
        if (tile.hasAttribute?.('data-flowpilot-reference')) return true;
        const hasSubmitMarkers = !!document.querySelector('[data-flowpilot-previous], [data-flowpilot-reference]');
        if (hasSubmitMarkers && !tile.hasAttribute?.('data-flowpilot-previous')) return false;
        const thumb = tile.querySelector?.('img.thumbnail');
        const thumbSrc = thumb?.getAttribute?.('src') || thumb?.src || '';
        if (thumbSrc.startsWith('https://flow-content.google/image/') && !tile.querySelector?.('.resolution-badge')) {
            return true;
        }
        return false;
    };
    const resultTiles = () => all(document, 'flow-a2ui-message-renderer flow-a2ui-video-option, flow-grid-tile-container')
        .filter(tile => !isUploadedVideoTile(tile));
    const videoKey = url => {
        try {
            const u = new URL(url);
            if (u.pathname.includes('/asb/')) {
                return u.pathname.replace(/=[^/]*$/, '');
            }
            if (u.hostname === 'flow-content.google') {
                return u.pathname;
            }
            return u.pathname + u.search;
        } catch {
            return url;
        }
    };
    const normalizeAsbStreamUrl = raw => {
        try {
            const u = new URL(raw);
            if (!u.pathname.includes('/asb/')) return u.href;
            const basePath = u.pathname.replace(/=[^/]*$/, '');
            return `${u.origin}${basePath}=mm,22,15`;
        } catch {
            return raw;
        }
    };
    const tileMediaInfo = tile => {
        if (!tile) return null;
        if (tile.matches?.('flow-character-tile, flow-image-tile, flow-image-ingredient-chip') ||
            tile.querySelector?.('flow-character-tile, flow-image-tile, flow-image-ingredient-chip') ||
            tile.classList?.contains?.('image')) {
            return null;
        }
        if (!tile.matches?.('flow-video-tile') && !tile.querySelector?.('flow-video-tile') &&
            tile.querySelector?.('img[alt*="image" i], img[alt*="gambar" i]')) {
            return null;
        }

        const hasVideo = tile.matches?.('flow-video-tile') ||
            !!tile.querySelector?.('flow-video-tile, .grid-tile-contents.video, video, .resolution-badge') ||
            [...(tile.querySelectorAll?.('mat-icon, .google-symbols, [data-mat-icon-type], i') || [])]
                .some(i => (i.innerText || i.textContent || '').trim().toLowerCase().includes('play')) ||
            (tile.getAttribute?.('aria-label') || '').toLowerCase().includes('video');
        if (!hasVideo) return null;

        let media = tile.querySelector('video[src], video source[src]');
        let raw = media?.currentSrc || media?.src || media?.getAttribute?.('src');
        if (!raw || raw.startsWith('blob:')) {
            const img = tile.querySelector('img.thumbnail, img');
            const imgSrc = img?.src || img?.getAttribute?.('src');
            if (imgSrc && imgSrc.includes('/asb/')) {
                raw = normalizeAsbStreamUrl(imgSrc);
            } else if (imgSrc && /^https:\/\/(flow-content\.google|storage\.googleapis\.com|[^/]*\.googleusercontent\.com)\//i.test(imgSrc)) {
                raw = imgSrc;
            } else if (!raw) {
                try {
                    if (typeof MouseEvent !== 'undefined') {
                        tile.dispatchEvent(new MouseEvent('mouseenter', {bubbles: true}));
                        tile.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
                    }
                } catch (_) {}
                media = tile.querySelector('video[src], video source[src]');
                raw = media?.currentSrc || media?.src || media?.getAttribute?.('src');
            }
        }
        if (!raw) return null;
        try {
            const url = new URL(raw);
            const isGoogleFlow = url.protocol === 'https:' && (
                url.hostname === 'flow-content.google' ||
                url.hostname === 'flow.google.com' ||
                url.hostname.endsWith('.flow.google.com') ||
                url.hostname.endsWith('.googlevideo.com') ||
                url.hostname.endsWith('.google.com') ||
                url.hostname === 'storage.googleapis.com' ||
                url.hostname.endsWith('.googleusercontent.com')
            );
            if (!isGoogleFlow) return null;
            return {url: url.href, mediaId: videoKey(url.href)};
        } catch {
            return null;
        }
    };
    const videoUrl = tile => tileMediaInfo(tile)?.url || null;
    const findTileByMediaId = targetId => {
        if (!targetId) return null;
        const targetKey = targetId.startsWith('http') ? videoKey(targetId) : targetId;
        return resultTiles().find(tile => tileMediaInfo(tile)?.mediaId === targetKey) || null;
    };
    const imageTileContainers = () => all(document, 'flow-grid-tile-container, flow-tile-container')
        .filter(tile => !tile.parentElement?.closest?.('flow-grid-tile-container'));
    const imageTileInfo = tile => {
        if (!tile) return null;
        if (tile.matches?.('flow-video-tile') || tile.querySelector?.('flow-video-tile, .grid-tile-contents.video, video, .resolution-badge')) {
            return null;
        }
        const isImageTile = tile.matches?.('flow-image-tile, flow-character-tile') ||
            !!tile.querySelector?.('flow-image-tile, flow-character-tile, img.image, img[alt*="image" i], img[alt*="gambar" i]');
        if (!isImageTile) return null;
        const pendingSel = 'flow-pending-tile, .loading-percentage, mat-progress-spinner, mat-spinner, mat-mdc-progress-spinner, mat-mdc-spinner, [aria-busy="true"], .spinner:not(.progress-bar), flow-image-generation-tile, .generating';
        if (tile.matches(pendingSel) || tile.querySelector(pendingSel)) return null;
        const img = tile.querySelector('img.image, img.thumbnail, img.character-tile-thumbnail, img');
        if (!img) return null;
        if (typeof img.complete === 'boolean' && (!img.complete || img.naturalWidth <= 0)) return null;
        const raw = img.currentSrc || img.src || img.getAttribute('src');
        if (!raw || raw.startsWith('data:,')) return null;
        if (/^https?:/i.test(raw)) {
            try {
                const url = new URL(raw);
                const allowedHost = url.protocol === 'https:' && (
                    url.hostname === 'flow-content.google' ||
                    url.hostname === 'flow.google.com' ||
                    url.hostname.endsWith('.flow.google.com') ||
                    url.hostname.endsWith('.google.com') ||
                    url.hostname === 'storage.googleapis.com' ||
                    url.hostname.endsWith('.googleusercontent.com')
                );
                if (!allowedHost) return null;
            } catch {
                return null;
            }
        }
        const attrMediaId = img.getAttribute('data-media-id') || tile.getAttribute('data-media-id');
        const mediaId = attrMediaId || videoKey(raw);
        return mediaId ? {mediaId, url: raw} : null;
    };
    const findImageTileByMediaId = targetId => {
        if (!targetId) return null;
        const targetKey = targetId.startsWith('http') ? videoKey(targetId) : targetId;
        return imageTileContainers().find(tile => {
            const info = imageTileInfo(tile);
            return info && (info.mediaId === targetId || info.mediaId === targetKey);
        }) || null;
    };
    const findTileMoreButton = tile => {
        if (!tile) return null;
        const btn = all(tile, 'button[aria-label="More options"], button[aria-label="Opsi lainnya"], button.mat-mdc-menu-trigger, button')
            .find(b => /^(more options|opsi lainnya)$/i.test(b.getAttribute('aria-label') || '') ||
                (b.querySelector('mat-icon')?.innerText || b.querySelector('mat-icon')?.textContent || '').trim() === 'more_vert');
        return btn ? controlPoint(btn) : null;
    };
    const findRenameInput = () => {
        const isInvalid = el => {
            const type = (el.getAttribute('type') || 'text').toLowerCase();
            if (['hidden', 'file', 'range', 'checkbox', 'radio', 'submit', 'button'].includes(type)) return true;
            if (el.disabled || el.readOnly || el.getAttribute('aria-disabled') === 'true') return true;
            if (el.classList?.contains?.('search-input')) return true;
            if (el.closest?.('flow-base-prompt-box, .prosemirror-editor, flow-account-panel')) return true;
            const meta = [el.getAttribute('aria-label'), el.getAttribute('placeholder')].filter(Boolean).join(' ');
            return /search|telusuri|find/i.test(meta);
        };
        const liveRenameInputs = all(
            document,
            '.rename-tile-overlay input.editable-text-input, flow-editable-text[aria-label="Rename tile"] input.editable-text-input, .cdk-overlay-pane input.editable-text-input'
        ).filter(el => !isInvalid(el));
        if (liveRenameInputs.length) return liveRenameInputs[0];
        const overlayInputs = all(document, '.cdk-overlay-pane [role="dialog"] input, mat-dialog-container input, [role="dialog"] input, .cdk-overlay-pane input, .cdk-overlay-pane textarea')
            .filter(el => !isInvalid(el));
        if (overlayInputs.length) return overlayInputs[0];
        const inlineInputs = all(document, 'flow-tile-hover-footer input, flow-grid-tile-container input, flow-tile-container input')
            .filter(el => !isInvalid(el));
        return inlineInputs[0] || null;
    };
    const isPromptCleared = () => {
        const text = (editor?.innerText || '').replace(/[\u200B\uFEFF]/g, '').trim();
        const chips = all(document, 'flow-base-prompt-box flow-ingredient-chip, flow-prompt-box flow-ingredient-chip');
        return !text && chips.length === 0;
    };
    const readErrorToast = () => {
        const toasts = all(document, 'mat-snack-bar-container, simple-snack-bar, [role="alert"]');
        for (const t of toasts) {
            const txt = (t.innerText || t.textContent || '').trim();
            if (txt && /error|failed|unable|violat|policy|limit|quota|credit|kredit|insufficient|not enough|unusual activity|too many requests|gagal|batas|tidak dapat|aktivitas tidak biasa|terlalu banyak permintaan/i.test(txt)) {
                return txt.slice(0, 200);
            }
        }
        return null;
    };
    const visibleMenuPanels = () => all(document, '.mat-mdc-menu-panel, [role="menu"]');
    const findDownloadTrigger = () => {
        const root = visibleMenuPanels()[0] || document;
        return all(root, '[role="menuitem"], button[mat-menu-item], button')
            .find(el => labels(el).some(l => /^(download|unduh)$/i.test(l)) ||
                (el.querySelector?.('mat-icon')?.innerText || el.querySelector?.('mat-icon')?.textContent || '').trim() === 'download') || null;
    };
    const hasDownloadSubmenu = dl => !!dl && (
        dl.getAttribute?.('aria-haspopup') === 'menu' ||
        !!dl.classList?.contains?.('mat-mdc-menu-item-submenu-trigger') ||
        !!dl.querySelector?.('.mat-mdc-menu-submenu-icon')
    );

    switch (action) {
        case 'openCredits': {
            const panel = creditPanel();
            if (visible(panel)) return true;
            const control = avatar();
            return click(control?.querySelector('button, [role="button"]') || control);
        }
        case 'credits': {
            const balance = creditPanel()?.querySelector('span.credits-count');
            const match = visible(balance) && (balance.innerText || '').trim().match(/^[0-9]+(?:[,.][0-9]{3})*/);
            return match ? Number(match[0].replace(/[,.]/g, '')) : null;
        }
        case 'closeCredits': {
            const panel = creditPanel();
            return !visible(panel) || click(panel.querySelector('button.close-btn, button[aria-label="Close account panel"], button[aria-label*="Close" i]'));
        }
        case 'creditsClosed': return !creditPanel();
        case 'session':
            if (/^\/about\/?$/.test(location.pathname)) return 'login-required';
            return avatar() || visible(editor) || all(document, 'button.new-project-button, flow-projects-page > button[mat-fab][extended], flow-projects-grid button.projects-grid-new-project-button, flow-home-page button.home-tab-pill').length ? 'ready' : null;
        case 'acceptCookies': {
            const acceptBtn = document.querySelector('button.glue-cookie-notification-bar__accept');
            if (visible(acceptBtn)) {
                click(acceptBtn);
                return 'accepted';
            }
            return 'clear';
        }
        case 'dismissBlockingModal': {
            const onboarding = document.querySelector('app-onboarding-dialog, .onboarding-dialog-panel');
            if (visible(onboarding)) {
                const isEnabled = b =>
                    !b.disabled &&
                    b.getAttribute('aria-disabled') !== 'true' &&
                    !b.classList?.contains?.('mat-mdc-button-disabled');
                const obButtons = all(onboarding, 'button, [role="button"]');
                const primaryBtn = obButtons.find(b => {
                    const label = (b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim();
                    return /^(berikutnya|next|lanjutkan|continue|get started|mulai|selesai|done)$/i.test(label);
                });
                if (primaryBtn && isEnabled(primaryBtn)) {
                    click(primaryBtn);
                    return 'dismissed';
                }
                const cue = onboarding.querySelector('button.scroll-cue-button');
                if (cue && visible(cue)) {
                    click(cue);
                }
                const content = onboarding.querySelector('mat-dialog-content, .mdc-dialog__content');
                if (content) {
                    try {
                        content.scrollTop = content.scrollHeight;
                        content.dispatchEvent(new Event('scroll', {bubbles: true}));
                    } catch (_) {}
                }
                return 'onboarding-scroll';
            }
            const isConsentOrAccount = el => {
                if (!el) return true;
                if (el.matches?.('flow-account-panel, flow-upload-consent-dialog') ||
                    el.querySelector?.('flow-account-panel, flow-upload-consent-dialog, span.credits-count')) {
                    return true;
                }
                const aria = (el.getAttribute?.('aria-label') || '').toLowerCase();
                if (/account settings|pengaturan akun|consent|persetujuan/i.test(aria)) return true;
                const txt = (el.innerText || el.textContent || '').toLowerCase();
                if (/do not show again|jangan tampilkan lagi|i agree|saya setuju/i.test(txt)) return true;
                return false;
            };
            const changelogPattern = /view all changelogs|lihat semua log perubahan|log perubahan|changelog|what'?s new|apa yang baru|side-by-side|flow tools|easier-to-reach|flow agent|rolled out a set of updates|pembaruan/i;
            let modal = document.querySelector('flow-change-log-modal');
            if (!visible(modal)) {
                modal = all(document, '.cdk-overlay-pane, mat-dialog-container, .cdk-overlay-pane [role="dialog"], [role="dialog"], dialog')
                    .find(el => {
                        if (!visible(el) || isConsentOrAccount(el)) return false;
                        const txt = (el.innerText || el.textContent || '').trim();
                        return changelogPattern.test(txt);
                    });
            }
            if (!visible(modal)) {
                const changelogLink = all(document, 'button, a, [role="button"]').find(el => {
                    if (!visible(el)) return false;
                    const label = (el.innerText || el.textContent || el.getAttribute?.('aria-label') || '').trim();
                    return /^(view all changelogs|lihat semua log perubahan)$/i.test(label);
                });
                if (changelogLink) {
                    modal = changelogLink.closest?.('.cdk-overlay-pane, mat-dialog-container, [role="dialog"], dialog, flow-change-log-modal')
                        || changelogLink.parentElement?.parentElement
                        || changelogLink.parentElement
                        || changelogLink;
                }
            }
            if (!visible(modal)) return 'clear';
            const buttons = all(modal, 'button, [role="button"]');
            const isEnabled = b =>
                !b.disabled &&
                b.getAttribute('aria-disabled') !== 'true' &&
                !b.classList?.contains?.('mat-mdc-button-disabled');
            const isIgnoredNavBtn = b => {
                const label = (b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim();
                return /log perubahan|changelog|learn more|pelajari|see all|lihat semua/i.test(label);
            };
            const btn = buttons.find(b => {
                if (!isEnabled(b) || isIgnoredNavBtn(b)) return false;
                const label = (b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim();
                return /^(get started|mulai|close|tutup|dismiss|got it|mengerti|skip|lewati|ok|done|selesai)$/i.test(label) ||
                    /^(close|tutup|dismiss)/i.test((b.getAttribute('aria-label') || '').trim());
            });
            if (btn) {
                click(btn);
                return 'dismissed';
            }
            return 'reload-needed';
        }
        case 'normalMode': {
            const panel = document.querySelector('flow-agent-panel');
            if (visible(panel)) {
                const closeBtn = panel.querySelector('.agent-panel-header button[aria-label="Close"], .agent-panel-header button[aria-label="Tutup"]')
                    || all(panel, '.agent-panel-header button').find(b => (b.querySelector('mat-icon')?.innerText || b.querySelector('mat-icon')?.textContent || '').trim() === 'right_panel_close');
                click(closeBtn);
            }
            const agentToggle = all(document, 'button.switch[aria-label="Flow Agent"], button.switch[aria-label="Agen Flow"], button[aria-label="Flow Agent"], button[aria-label="Agen Flow"]')
                .find(b => b.getAttribute('aria-pressed') === 'true');
            if (agentToggle) click(agentToggle);
            const panelGone = !visible(document.querySelector('flow-agent-panel'));
            const toggleOff = !all(document, 'button[aria-label="Flow Agent"], button[aria-label="Agen Flow"]')
                .some(b => b.getAttribute('aria-pressed') === 'true');
            return panelGone && toggleOff;
        }
        case 'normalReady': {
            const panelGone = !visible(document.querySelector('flow-agent-panel'));
            const toggleOff = !all(document, 'button[aria-label="Flow Agent"], button[aria-label="Agen Flow"]')
                .some(b => b.getAttribute('aria-pressed') === 'true');
            return panelGone && toggleOff;
        }
        case 'project': {
            if (editor) return true;
            // Current home page: "New project" is the first card of the Projects tab grid.
            const gridNew = document.querySelector('flow-projects-grid button.projects-grid-new-project-button');
            if (gridNew && visible(gridNew)) return click(gridNew);
            const direct = document.querySelector('button.new-project-button, flow-projects-page > button[mat-fab][extended]:has(mat-icon)');
            if (direct && visible(direct)) return click(direct);
            // The home page opens on "Quick Flows"; switch to the Projects tab and retry on the next poll.
            const projectsTab = all(document, 'flow-home-page button.home-tab-pill, flow-home-page [role="tab"]').find(b =>
                /^(?:grid_view\s*)?(projects|proyek|project)$/i.test((b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim())
            );
            if (projectsTab) {
                click(projectsTab);
                return false;
            }
            const fallback = all(document, 'button, [role="button"]').find(b =>
                /(?:^|\b)(new project|project baru|proyek baru)(?:\b|$)/i.test((b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim())
            );
            return click(fallback);
        }
        case 'settings':
            return visible(settings) || click(settingsTrigger());
        case 'mode': {
            if (data === 'chrome_extension' || data === 'extension') {
                const toggle = icon('chrome_extension') || all(settings || document, 'flow-toggles[aria-label="Video type"] button, button[aria-label], [role="button"][aria-label]')
                    .find(b => /ingredients|bahan/i.test((b.getAttribute('aria-label') || b.innerText || '').trim()));
                if (!toggle) return true;
                return isChecked(toggle) || click(toggle);
            }
            const scope = settings || document;
            const ratioMatch = data === 'crop_9_16'
                ? ['9', '16']
                : data === 'crop_16_9'
                    ? ['16', '9']
                    : String(data || '').trim().match(/^(\d+)\s*:\s*(\d+)$/)?.slice(1, 3) || null;
            if (ratioMatch) {
                const ratioRx = new RegExp(`(?:^|\\D)${ratioMatch[0]}\\s*:\\s*${ratioMatch[1]}(?:\\D|$)`);
                const arTrigger = scope.querySelector('flow-aspect-ratio-menu button.aspect-ratio-menu-trigger, button.aspect-ratio-menu-trigger');
                if (arTrigger && visible(arTrigger)) {
                    const currentLabel = (
                        arTrigger.querySelector('.aspect-ratio-menu-trigger-label')?.textContent
                        || arTrigger.getAttribute('aria-label')
                        || arTrigger.innerText
                        || arTrigger.textContent
                        || ''
                    ).trim();
                    const controlsId = arTrigger.getAttribute('aria-controls');
                    const menuPanel = document.querySelector('.aspect-ratio-menu-panel')
                        || (controlsId ? document.getElementById(controlsId) : null)
                        || all(document, '.mat-mdc-menu-panel, [role="menu"]').find(p =>
                            all(p, 'button[role="menuitemradio"], button[mat-menu-item], [role="menuitem"]').some(b => /\b\d+\s*:\s*\d+\b/.test(b.innerText || b.textContent || ''))
                        );
                    if (ratioRx.test(currentLabel)) {
                        if (menuPanel && visible(menuPanel)) {
                            click(arTrigger);
                            return false;
                        }
                        return true;
                    }
                    if (menuPanel && visible(menuPanel)) {
                        const targetItem = all(menuPanel, 'button[role="menuitemradio"], button[mat-menu-item], [role="menuitem"], button')
                            .find(b => ratioRx.test((b.getAttribute('aria-label') || b.innerText || b.textContent || '').trim()));
                        if (!targetItem) return false;
                        if (isChecked(targetItem)) return true;
                        click(targetItem);
                        return false;
                    }
                    click(arTrigger);
                    return false;
                }
            }
            const scopeButtons = () => all(scope, 'button, [role="button"], [role="radio"], mat-button-toggle button');
            const findByLabel = rx => scopeButtons().find(b =>
                rx.test((b.getAttribute('aria-label') || '').trim()) ||
                rx.test((b.innerText || b.textContent || '').trim())
            );
            let btn = icon(data);
            if (!btn && data === 'image') {
                btn = icon('photo') || icon('add_photo_alternate') || findByLabel(/^(image|gambar)$/i);
            } else if (!btn && data === 'videocam') {
                btn = icon('movie') || findByLabel(/^video$/i);
            } else if (!btn && data === 'crop_9_16') {
                btn = icon('crop_portrait') || findByLabel(/(?:^|\b)(9\s*:\s*16|portrait|potret|vertical|vertikal)(?:\b|$)/i);
            } else if (!btn && data === 'crop_16_9') {
                btn = icon('crop_landscape') || findByLabel(/(?:^|\b)(16\s*:\s*9|landscape|lanskap|horizontal)(?:\b|$)/i);
            }
            if (!btn) {
                btn = all(scope, 'button[aria-label], [role="button"][aria-label]')
                    .find(b => b.getAttribute('aria-label')?.toLowerCase().includes(String(data).toLowerCase()));
            }
            if (!btn) return false;
            return isChecked(btn) || click(btn);
        }
        case 'modelMenu': {
            const item = findModelItem(data);
            if (item && visible(item)) return true;
            return click(settings?.querySelector('button.model-select-button, button[aria-label="Select model family"], button.mat-mdc-menu-trigger:not(.aspect-ratio-menu-trigger), [aria-haspopup="menu"]:not(.aspect-ratio-menu-trigger)'));
        }
        case 'model': {
            const item = findModelItem(data);
            const button = item?.closest('flow-menu-item')?.querySelector('button[mat-menu-item], button[role="menuitem"]') || item?.closest('button[mat-menu-item], button[role="menuitem"]') || item;
            return click(button);
        }
        case 'duration': {
            if (!visible(settings)) return null;
            const slider = settings.querySelector('mat-slider input, input[type="range"], flow-duration-slider input, [aria-label*="duration" i] input, [aria-label*="length" i] input, [aria-label*="durasi" i] input, [aria-label*="detik" i] input');
            if (slider) {
                const minAttr = slider.getAttribute('min');
                const maxAttr = slider.getAttribute('max');
                const min = Number(minAttr ?? slider.min ?? 0);
                const max = Number(maxAttr ?? slider.max ?? 10);
                let targetValue = data;
                let expectedSeconds = data;
                if (min === 0 && (max === 7 || max === 12)) {
                    // the slider counts from 3 s: 0-7 = 3-10 s, 0-12 = 3-15 s (Pro accounts)
                    targetValue = Math.max(0, Math.min(max, data - 3));
                    expectedSeconds = targetValue + 3;
                } else if (maxAttr !== null && max < data && max > 0) {
                    targetValue = Math.min(max, data);
                    expectedSeconds = targetValue;
                }
                const labelEl = settings.querySelector('.duration-slider-value, span.duration-slider-value');
                const matchesDisplay = () => {
                    if (Number(slider.value) !== targetValue) return false;
                    if (labelEl && visible(labelEl)) {
                        const shown = Number((labelEl.innerText || labelEl.textContent || '').match(/\d+/)?.[0]);
                        if (Number.isFinite(shown) && shown !== expectedSeconds) return false;
                    }
                    return true;
                };
                if (matchesDisplay()) return true;
                setInputVal(slider, String(targetValue));
                return matchesDisplay();
            }
            const pattern = /^(\d+)\s*(?:dtk|detik|s|secs?|seconds?)$/i;
            const options = all(settings, 'flow-toggles mat-button-toggle, mat-button-toggle-group mat-button-toggle').flatMap(toggle => {
                const label = toggle.querySelector('.toggle-text')?.textContent.trim() || toggle.textContent.trim();
                const match = label?.match(pattern);
                const button = toggle.querySelector('button[role="radio"], button');
                return match && button ? [{value: Number(match[1]), label, button}] : [];
            });
            const target = options.find(option => option.value === data);
            if (!target) {
                if (data === 10 && all(settings, '.toggle-text, span, div').some(el => /^10\s*(?:dtk|s|secs?)$/i.test(el.textContent.trim()))) {
                    return true;
                }
                return null;
            }
            if (isChecked(target.button)) return true;
            click(target.button);
            return null;
        }
        case 'durationSliderPoint': {
            if (!visible(settings)) return null;
            const sliderHost = settings.querySelector('mat-slider.duration-slider, mat-slider') || settings.querySelector('input[type="range"]');
            const slider = settings.querySelector('mat-slider input[type="range"], input[type="range"]');
            if (!slider || !visible(sliderHost || slider)) return null;
            const min = Number(slider.getAttribute('min') ?? slider.min ?? 0);
            const max = Number(slider.getAttribute('max') ?? slider.max ?? 10);
            if (!(max > min)) return null;
            const targetValue = (min === 0 && (max === 7 || max === 12))
                ? Math.max(0, Math.min(max, data - 3))
                : Math.max(min, Math.min(max, data));
            const ratio = (targetValue - min) / (max - min);
            const targetEl = visible(sliderHost) ? sliderHost : slider;
            targetEl.scrollIntoView({block: 'nearest', inline: 'nearest'});
            const rect = targetEl.getBoundingClientRect();
            if (!rect || rect.width <= 0 || rect.height <= 0) return null;
            return {
                x: rect.left + Math.max(4, Math.min(rect.width - 4, rect.width * ratio)),
                y: rect.top + rect.height / 2
            };
        }
        case 'readDurationState': {
            if (!visible(settings)) return null;
            const parseCost = str => {
                const match = (str || '').trim().match(/(\d+(?:[,.]\d{3})*)\s+(?:(?:google\s+flow\s+)?credits?|kredit)/i);
                return match ? Number(match[1].replace(/[,.]/g, '')) : null;
            };
            const creditLink = settings.querySelector('a[href*="credit"]');
            let cost = creditLink && visible(creditLink)
                ? parseCost(creditLink.innerText || creditLink.textContent || creditLink.getAttribute('aria-label'))
                : null;
            if (cost === null) {
                const costs = all(settings, 'a, [aria-label], span, div, p, button')
                    .flatMap(el => labels(el).map(parseCost).filter(v => v !== null && Number.isSafeInteger(v)));
                if (costs.length >= 1) cost = costs[0];
            }
            const slider = settings.querySelector('mat-slider input, input[type="range"], flow-duration-slider input, [aria-label*="duration" i] input, [aria-label*="length" i] input, [aria-label*="durasi" i] input, [aria-label*="detik" i] input');
            if (slider) {
                const min = Number(slider.getAttribute('min') ?? slider.min ?? 0);
                const max = Number(slider.getAttribute('max') ?? slider.max ?? 10);
                const sliderValue = Number(slider.value);
                const labelEl = settings.querySelector('.duration-slider-value, span.duration-slider-value');
                let seconds = null;
                if (labelEl && visible(labelEl)) {
                    const shown = Number((labelEl.innerText || labelEl.textContent || '').match(/\d+/)?.[0]);
                    if (Number.isFinite(shown)) seconds = shown;
                }
                if (seconds === null) {
                    const ariaTxt = slider.getAttribute('aria-valuetext') || '';
                    const fromAria = Number(ariaTxt.match(/\d+/)?.[0]);
                    if (Number.isFinite(fromAria)) seconds = fromAria;
                }
                if (seconds === null && Number.isFinite(sliderValue)) {
                    seconds = (min === 0 && (max === 7 || max === 12)) ? sliderValue + 3 : sliderValue;
                }
                return { kind: 'slider', seconds, sliderValue, min, max, cost };
            }
            const pattern = /^(\d+)\s*(?:dtk|detik|s|secs?|seconds?)$/i;
            const checkedToggle = all(settings, 'flow-toggles mat-button-toggle, mat-button-toggle-group mat-button-toggle')
                .find(t => isChecked(t.querySelector('button[role="radio"], button') || t));
            if (checkedToggle) {
                const label = checkedToggle.querySelector('.toggle-text')?.textContent.trim() || checkedToggle.textContent.trim();
                const m = label?.match(pattern);
                if (m) return { kind: 'toggle', seconds: Number(m[1]), sliderValue: null, min: 3, max: 10, cost };
            }
            return { kind: 'none', seconds: null, sliderValue: null, min: 3, max: 10, cost };
        }
        case 'focusDurationSlider': {
            if (!visible(settings)) return false;
            const slider = settings.querySelector('mat-slider input, input[type="range"], flow-duration-slider input, [aria-label*="duration" i] input, [aria-label*="length" i] input, [aria-label*="durasi" i] input, [aria-label*="detik" i] input');
            if (!slider) return false;
            slider.focus();
            return document.activeElement === slider || true;
        }
        case 'hasDurationControl': {
            if (!visible(settings)) return false;
            if (settings.querySelector('mat-slider input, input[type="range"], flow-duration-slider input, [aria-label*="duration" i] input, [aria-label*="length" i] input, [aria-label*="durasi" i] input, [aria-label*="detik" i] input')) {
                return true;
            }
            const pattern = /^(\d+)\s*(?:dtk|detik|s|secs?|seconds?)$/i;
            return all(settings, 'flow-toggles mat-button-toggle, mat-button-toggle-group mat-button-toggle')
                .some(toggle => pattern.test((toggle.querySelector('.toggle-text')?.textContent || toggle.textContent || '').trim()));
        }
        case 'videoResolution': {
            if (!visible(settings)) return null;
            const desired = String(data || '720p').toLowerCase();
            const resGroup = settings.querySelector('flow-toggles[aria-label="Video resolution"], flow-toggles[aria-label*="resolution" i], flow-toggles[aria-label*="resolusi" i]');
            const scope = resGroup || settings;
            const options = all(scope, 'mat-button-toggle').flatMap(toggle => {
                const rawText = (toggle.querySelector('.toggle-text')?.textContent || toggle.textContent || '').trim();
                const m = rawText.match(/\b(360p|480p|720p|1080p)\b/i);
                const button = toggle.querySelector('button[role="radio"], button') || toggle;
                return m ? [{res: m[1].toLowerCase(), button}] : [];
            });
            if (options.length === 0) return true;
            const target = options.find(o => o.res === desired)
                || (desired === '1080p' ? options.find(o => o.res === '720p') : null)
                || options.find(o => o.res === '720p')
                || options[0];
            if (!target) return true;
            if (isChecked(target.button)) return true;
            click(target.button);
            return null;
        }
        case 'outputCount': {
            if (!visible(settings)) return null;
            const pattern = /^x(\d+)$/i;
            const options = all(settings, 'flow-toggles mat-button-toggle, mat-button-toggle-group mat-button-toggle').flatMap(toggle => {
                const label = toggle.querySelector('.toggle-text')?.textContent.trim() || toggle.textContent.trim();
                const match = label?.match(pattern);
                const button = toggle.querySelector('button[role="radio"], button');
                return match && button ? [{value: Number(match[1]), label, button}] : [];
            });
            if (options.length === 0) {
                return data === 1 ? true : null;
            }
            const target = options.find(option => option.value === data);
            if (!target) return data === 1 ? true : null;
            if (isChecked(target.button)) return true;
            click(target.button);
            return null;
        }
        case 'generationCost': {
            if (!visible(settings)) return null;
            const parseCost = str => {
                const match = (str || '').trim().match(/(\d+(?:[,.]\d{3})*)\s+(?:(?:google\s+flow\s+)?credits?|kredit)/i);
                return match ? Number(match[1].replace(/[,.]/g, '')) : null;
            };
            const creditLink = settings.querySelector('a[href*="credit"]');
            if (creditLink && visible(creditLink)) {
                const parsed = parseCost(creditLink.innerText || creditLink.textContent || creditLink.getAttribute('aria-label'));
                if (parsed !== null) return parsed;
            }
            const costs = all(settings, 'a, [aria-label], span, div, p, button')
                .flatMap(el => labels(el).map(parseCost).filter(v => v !== null && Number.isSafeInteger(v)));
            const unique = [...new Set(costs)];
            return unique.length >= 1 ? unique[0] : null;
        }
        case 'toggleOptions':
            return all(settings || document, 'flow-toggles .toggle-text, mat-button-toggle .toggle-text').map(el => el.textContent.trim());
        case 'closeSettings':
            return !visible(settings) || click(settingsTrigger());
        case 'addTarget': {
            const isMenuOpen = () => {
                const headerBtn = document.querySelector('button[aria-label="Add media menu"], header button[aria-label="Add media menu"]');
                if (headerBtn?.getAttribute('aria-expanded') === 'true') return true;
                const panel = document.querySelector('.mat-mdc-menu-panel, [role="menu"], flow-add-menu-popover-content, tablist[aria-label="Category navigation"]');
                if (panel && visible(panel)) return true;
                const uploadItem = all(document, 'flow-menu-item[xapfileselectortrigger] button, [role="menu"] button, .mat-mdc-menu-panel button, button[role="menuitem"]')
                    .find(button => labels(button).some(label => /^(upload|upload media|unggah|unggah media)$/i.test(label)));
                if (uploadItem && visible(uploadItem)) return true;
                return false;
            };
            if (isMenuOpen()) {
                return {x: 0, y: 0, alreadyOpen: true};
            }
            const headerBtn = document.querySelector('button[aria-label="Add media menu"], header button[aria-label="Add media menu"]');
            if (headerBtn && visible(headerBtn)) return controlPoint(headerBtn);
            const promptBtn = document.querySelector('button.add-menu-trigger, button[aria-label="Add ingredients to the prompt box"]');
            if (promptBtn && visible(promptBtn)) return controlPoint(promptBtn);
            const controls = all(document, 'header button[aria-label], flow-base-prompt-box button[aria-label], button[aria-label]')
                .filter(button => /^(Menu tambahkan media|Add media(?: menu)?|Tambahkan media|Add ingredients|Add|Tambah)$/i.test(button.getAttribute('aria-label') || button.getAttribute('title') || ''));
            return controls.length >= 1 ? controlPoint(controls[0]) : null;
        }
        case 'addIngredientTarget': {
            if (visible(mentionInput()) || visible(document.querySelector('.cdk-overlay-pane flow-add-menu-popover-content'))) {
                return {x: 0, y: 0, alreadyOpen: true};
            }
            const promptBtn = document.querySelector(
                'flow-base-prompt-box button.add-menu-trigger, flow-prompt-box button.add-menu-trigger, button.add-menu-trigger, button[aria-label="Add ingredients to the prompt box"], button[aria-label*="Add ingredients" i]'
            );
            if (promptBtn && visible(promptBtn)) return controlPoint(promptBtn);
            const fallback = all(document, 'flow-base-prompt-box button[aria-label], flow-prompt-box button[aria-label]')
                .find(button => /^(Add ingredients|Add media|Add|Tambah)/i.test(button.getAttribute('aria-label') || button.getAttribute('title') || ''));
            return fallback ? controlPoint(fallback) : null;
        }
        case 'uploadMenuReady': {
            if (visible(document.querySelector('flow-upload-consent-dialog'))) return true;
            const directBtn = document.querySelector('button.sidebar-upload-btn');
            if (directBtn && visible(directBtn)) return true;
            const uploadItem = all(document, 'flow-menu-item[xapfileselectortrigger] button, [role="menu"] button, .mat-mdc-menu-panel button, button[role="menuitem"]')
                .find(button => labels(button).some(label => /^(upload|upload media|unggah|unggah media)$/i.test(label)));
            if (uploadItem && visible(uploadItem)) return true;
            const panel = document.querySelector('.mat-mdc-menu-panel, [role="menu"], flow-add-menu-popover-content, tablist[aria-label="Category navigation"]');
            if (panel && visible(panel)) return true;
            const headerBtn = document.querySelector('button[aria-label="Add media menu"], header button[aria-label="Add media menu"]');
            if (headerBtn?.getAttribute('aria-expanded') === 'true') {
                const anyItem = document.querySelector('flow-add-menu, [role="menu"], .mat-mdc-menu-panel');
                if (anyItem) return true;
            }
            return false;
        }
        case 'focusUpload': {
            const directBtn = document.querySelector('button.sidebar-upload-btn');
            if (directBtn && visible(directBtn)) {
                if (directBtn.disabled || directBtn.getAttribute('aria-disabled') === 'true') return false;
                directBtn.focus();
                if (document.activeElement === directBtn) {
                    const trace = {click: 'none', key: 'none', button: directBtn};
                    directBtn.addEventListener('keydown', event => { trace.key = event.key; }, {capture: true, once: true});
                    window.__flowpilotUploadTrace = trace;
                    directBtn.addEventListener('click', event => { trace.click = event.isTrusted ? 'trusted' : 'synthetic'; }, {capture: true, once: true});
                    return true;
                }
            }
            const structural = all(document, 'flow-add-menu flow-menu-item[xapfileselectortrigger] button, [role="menu"] flow-menu-item[xapfileselectortrigger] button, .mat-mdc-menu-panel flow-menu-item[xapfileselectortrigger] button, [role="menu"].add-menu flow-menu-item[xapfileselectortrigger] button, flow-menu-item[xapfileselectortrigger] button');
            const labeled = all(document, 'flow-add-menu button, [role="menu"] button, .mat-mdc-menu-panel button, [role="menu"].add-menu button, button[role="menuitem"]')
                .filter(button => labels(button).some(label => /^(upload|upload media|unggah|unggah media)$/i.test(label)));
            const candidates = structural.length ? structural : labeled;
            if (candidates.length === 0) return null;
            const button = candidates[0];
            if (button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
            button.focus();
            const trace = {click: 'none', key: 'none', button};
            button.addEventListener('keydown', event => {
                trace.key = event.key;
            }, {capture: true, once: true});
            window.__flowpilotUploadTrace = trace;
            button.addEventListener('click', event => {
                trace.click = event.isTrusted ? 'trusted' : 'synthetic';
            }, {capture: true, once: true});
            return true;
        }
        case 'uploadPointerFallback': {
            const directBtn = document.querySelector('button.sidebar-upload-btn');
            if (directBtn && visible(directBtn)) return controlPoint(directBtn);
            const trace = window.__flowpilotUploadTrace;
            let btn = trace && trace.button?.isConnected ? trace.button : null;
            if (!btn) {
                const candidates = all(document, 'flow-menu-item[xapfileselectortrigger] button, [role="menu"] button, .mat-mdc-menu-panel button, button[role="menuitem"]')
                    .filter(button => labels(button).some(label => /^(upload|upload media|unggah|unggah media)$/i.test(label)));
                btn = candidates[0] || null;
            }
            if (!btn || btn.closest?.('.mat-menu-panel-animating')) return null;
            return controlPoint(btn);
        }
        case 'uploadTrace': {
            const hasConsent = visible(document.querySelector('flow-upload-consent-dialog'))
                || all(document, 'flow-upload-consent-dialog button, [role="dialog"] button').some(b =>
                    /do not show again|jangan tampilkan lagi|^(i agree|agree|saya setuju|setuju)$/i.test((b.innerText || b.textContent || '').trim()));
            return {
                click: window.__flowpilotUploadTrace?.click || 'none',
                key: window.__flowpilotUploadTrace?.key || 'none',
                uploadFocused: !!window.__flowpilotUploadTrace?.button && document.activeElement === window.__flowpilotUploadTrace.button,
                consent: hasConsent,
                menuOpen: visible(document.querySelector('.mat-mdc-menu-panel, [role="menu"], flow-add-menu-popover-content, tablist[aria-label="Category navigation"]')),
                visibility: document.visibilityState,
                focused: document.hasFocus()
            };
        }
        case 'approveConsent': {
            const buttons = all(document, 'flow-upload-consent-dialog button, [role="dialog"] button').filter(button => {
                const text = (button.innerText || button.textContent || '').trim().toLowerCase();
                const aria = (button.getAttribute('aria-label') || '').trim().toLowerCase();
                return /do not show again|jangan tampilkan lagi/i.test(text)
                    || /^(i agree|agree|saya setuju|setuju)/i.test(text)
                    || /^(i agree|agree|saya setuju|setuju)/i.test(aria);
            });
            const doNotShowBtn = buttons.find(b => /do not show again|jangan tampilkan lagi/i.test((b.innerText || b.textContent || '').trim()));
            const targetBtn = doNotShowBtn || buttons[0];
            if (targetBtn) {
                targetBtn.focus();
                click(targetBtn);
                return {clicked: true};
            }
            return false;
        }
        case 'submitTarget': {
            const direct = document.querySelector('button.generate-icon-button, button[aria-label="Start generation"]');
            if (direct && visible(direct)) return controlPoint(direct);
            const buttons = all(document, 'flow-base-prompt-box button[aria-label], button[aria-label]')
                .filter(button => /^(Start generation|Mulai pembuatan|Generate(?: video)?|Buat(?: video)?)$/i.test(button.getAttribute('aria-label') || button.getAttribute('title') || ''));
            if (buttons.length >= 1) return controlPoint(buttons[0]);
            const sendBtn = all(document, 'flow-base-prompt-box button:has(mat-icon)')
                .find(b => exact(b, 'mat-icon', 'arrow_forward') || exact(b, 'mat-icon', 'send') || exact(b, 'mat-icon', 'spark'));
            return sendBtn ? controlPoint(sendBtn) : null;
        }
        case 'beforeUpload':
            window.__flowpilotTilesBeforeUpload = new WeakSet(document.querySelectorAll('flow-grid-tile-container'));
            return true;
        case 'assetExists': {
            const tiles = assetTiles(data.names);
            if (tiles.length >= 1) {
                const tile = tiles[0];
                tile.setAttribute('data-flowpilot-reference', '');
                if (assetReady(tile, data.kind)) return data.names[0];
                return 'processing';
            }
            return false;
        }
        case 'assetProgress': {
            const tiles = assetTiles(data.names);
            if (tiles.length === 0) return {status: 'absent', percent: null};
            const tile = tiles[0];
            const ready = assetReady(tile, data.kind);
            if (ready) return {status: 'ready', percent: 100};
            const pctText = tile.querySelector('.loading-percentage, .progress-text')?.innerText
                || (tile.innerText || '').match(/\b(\d{1,3})%\b/)?.[1] || null;
            const pct = pctText ? parseInt(pctText, 10) : null;
            return {status: 'processing', percent: pct};
        }
        case 'assetState': {
            const tiles = assetTiles(data.names);
            const hasConsent = visible(document.querySelector('flow-upload-consent-dialog'))
                || all(document, 'flow-upload-consent-dialog button, [role="dialog"] button').some(b => /do not show again|jangan tampilkan lagi|^(i agree|agree|saya setuju|setuju)$/i.test((b.innerText || b.textContent || '').trim()));
            const tile = tiles[0];
            const video = tile?.querySelector('video');
            const tileDetail = tile ? {
                selector: 'flow-grid-tile-container',
                isFlowVideoTile: !!tile.querySelector('flow-video-tile'),
                isFlowCharacterTile: !!tile.querySelector('flow-character-tile'),
                isFlowImageTile: !!tile.querySelector('flow-image-tile'),
                hasPendingSpinner: !!tile.querySelector('flow-pending-tile, .loading-percentage, mat-progress-spinner, mat-spinner, mat-mdc-progress-spinner, mat-mdc-spinner, flow-loading-indicator, .spinner:not(.progress-bar), [aria-busy="true"]'),
                pendingState: tile.classList?.contains?.('pending') || tile.getAttribute?.('data-state') === 'pending',
                videoTagFound: !!video,
                videoReadyState: video ? video.readyState : null,
                videoDuration: video ? (Number.isFinite(video.duration) ? video.duration : 'NaN') : null,
                hasImage: !!tile.querySelector('img'),
                textSnippet: (tile.innerText || '').slice(0, 80).replace(/\n/g, ' ')
            } : null;
            return {
                visibleTiles: all(document, 'flow-grid-tile-container').length,
                matchingTiles: tiles.length,
                consent: hasConsent,
                mediaReady: tiles.length === 1 && assetReady(tiles[0], data.kind),
                hoverReachable: tiles.length === 1 && !!assetPoint(tiles[0]),
                tileDetail
            };
        }
        case 'assetHover':
        case 'asset': {
            const consentButtons = all(document, 'flow-upload-consent-dialog button, [role="dialog"] button').filter(button => {
                const text = (button.innerText || button.textContent || '').trim().toLowerCase();
                return /do not show again|jangan tampilkan lagi/i.test(text)
                    || /^(i agree|agree|saya setuju|setuju)$/i.test(text);
            });
            if (consentButtons.length > 0) {
                const doNotShow = consentButtons.find(b => /do not show again|jangan tampilkan lagi/i.test((b.innerText || b.textContent || '').trim()));
                const btn = doNotShow || consentButtons[0];
                if (btn) {
                    btn.focus();
                    click(btn);
                }
                return 'consent-required';
            }
            if (visible(document.querySelector('flow-upload-consent-dialog'))) return 'consent-required';
            const tiles = assetTiles(data.names);
            if (tiles.length !== 1) {
                if (action !== 'assetHover' || tiles.length || !window.__flowpilotTilesBeforeUpload) return null;
                const added = all(document, 'flow-grid-tile-container')
                    .filter(tile => !window.__flowpilotTilesBeforeUpload.has(tile));
                return added.length === 1 ? assetPoint(added[0]) : null;
            }
            const tile = tiles[0];
            tile.setAttribute('data-flowpilot-reference', '');
            if (assetReady(tile, data.kind)) return data.names[0];
            return action === 'assetHover' ? assetPoint(tile) : null;
        }
        case 'clearPrompt': {
            const clearBtn = document.querySelector('button.clear-button, button[aria-label="Clear prompt"], button[aria-label="Hapus perintah"], button.clear-prompt-btn');
            if (clearBtn && visible(clearBtn)) {
                click(clearBtn);
            }
            const promptButtons = all(document, 'flow-base-prompt-box flow-ingredient-bar button, flow-ingredient-chip button, .ingredient-bar-container button');
            for (const b of promptButtons) {
                const aria = (b.getAttribute('aria-label') || '').toLowerCase();
                const title = (b.getAttribute('title') || '').toLowerCase();
                const iconText = (b.querySelector('mat-icon')?.innerText || b.querySelector('mat-icon')?.textContent || '').trim().toLowerCase();
                if (
                    aria.includes('remove') || aria.includes('clear') || aria.includes('hapus') ||
                    title.includes('remove') || title.includes('clear') || title.includes('hapus') ||
                    iconText === 'close' || iconText === 'clear' || iconText === 'cancel'
                ) {
                    click(b);
                }
            }
            if (editor && editor.innerText && editor.innerText.trim()) {
                editor.innerHTML = '<p><br class="ProseMirror-trailingBreak"></p>';
                try { editor.dispatchEvent(new Event('input', {bubbles: true})); } catch (_) {}
            }
            return true;
        }
        case 'promptCleared':
            return isPromptCleared();
        case 'focus': {
            if (!editor) return false;
            editor.focus();
            try {
                const selection = window.getSelection();
                if (selection) {
                    const lastP = editor.lastElementChild?.tagName === 'P' ? editor.lastElementChild : editor;
                    const onlyTrailingBr = lastP.childNodes.length === 1 && lastP.firstChild?.tagName === 'BR';
                    const range = document.createRange();
                    range.selectNodeContents(lastP);
                    range.collapse(onlyTrailingBr);
                    selection.removeAllRanges();
                    selection.addRange(range);
                }
            } catch (_) {}
            return true;
        }
        case 'pasteText': {
            if (!visible(editor) || typeof data !== 'string' || !data) return false;
            const beforeHtml = editor.innerHTML;
            try {
                if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
                    const dt = new DataTransfer();
                    dt.setData('text/plain', data);
                    editor.dispatchEvent(new ClipboardEvent('paste', {
                        bubbles: true,
                        cancelable: true,
                        clipboardData: dt
                    }));
                    return editor.innerHTML !== beforeHtml;
                }
            } catch (_) {}
            return false;
        }
        case 'insertLineBreak': {
            if (!visible(editor)) return 'space';
            const beforeP = editor.querySelectorAll('p').length;
            const beforeHtml = editor.innerHTML;
            try {
                document.execCommand?.('insertParagraph', false);
            } catch (_) {}
            if (editor.querySelectorAll('p').length > beforeP || editor.innerHTML !== beforeHtml) {
                return 'paragraph';
            }
            return 'space';
        }
        case 'mentionSearch': {
            const input = mentionInput();
            if (!visible(input)) return false;
            input.focus();
            if (typeof data === 'string' && data.length > 0 && input.value !== data) {
                setInputVal(input, data);
            }
            return true;
        }
        case 'mentionSelect': {
            const input = mentionInput();
            const root = input?.closest('.cdk-overlay-pane, [role="dialog"]') || document;
            if (!visible(input) && root === document) return false;
            const names = Array.isArray(data) ? data : (data?.names || []);
            const kind = !Array.isArray(data) && data?.kind ? data.kind :
                (names.some(n => /\.(mp4|webm|mov|mkv)$/i.test(n) || /video|motion/i.test(n)) ? 'video' : 'image');
            const allowTypeFallback = !Array.isArray(data) && Boolean(data?.allowTypeFallback);

            const tabSel = 'mat-list-item[role="tab"], button[role="tab"], [role="tab"], .mat-mdc-tab, button.tab';
            let switchedTab = false;
            let activeTabMatchesKind = false;
            if (kind === 'video') {
                const videoTab = all(root, tabSel)
                    .find(t => /video/i.test(t.innerText || t.getAttribute('aria-label') || ''));
                if (videoTab) {
                    if (!isChecked(videoTab)) {
                        click(videoTab);
                        switchedTab = true;
                    }
                    activeTabMatchesKind = isChecked(videoTab);
                }
            } else if (kind === 'image') {
                const imageTab = all(root, tabSel)
                    .find(t => /image|gambar|foto|photo/i.test(t.innerText || t.getAttribute('aria-label') || ''));
                if (imageTab) {
                    if (!isChecked(imageTab)) {
                        click(imageTab);
                        switchedTab = true;
                    }
                    activeTabMatchesKind = isChecked(imageTab);
                }
            }

            const allItems = all(root, '[role="option"].asset-item, [role="option"], flow-menu-item, button.asset-item, .mat-mdc-menu-item, .mention-item, flow-grid-tile-container');
            let matching = allItems.filter(el => hasName(el, names));
            if (matching.length === 0) {
                if (switchedTab) return false;
                let kindMatches = kind === 'video'
                    ? allItems.filter(el => el.querySelector?.('flow-video-tile, video, mat-icon') || labels(el).some(l => /video/i.test(l)))
                    : allItems.filter(el => el.querySelector?.('flow-image-tile, flow-character-tile, img') || labels(el).some(l => /image|gambar/i.test(l)));
                if (activeTabMatchesKind && kindMatches.length === 0 && allowTypeFallback) {
                    kindMatches = allItems;
                }
                if (allowTypeFallback || kindMatches.length === 1) {
                    matching = kindMatches;
                }
            }

            const options = matching.filter(el => !matching.some(other => other !== el && el.contains(other)));
            let target = null;
            if (options.length >= 1) {
                target = options[0].querySelector('button, [role="option"]') || options[0];
            } else if (allowTypeFallback) {
                const leafItems = allItems.filter(el => !allItems.some(other => other !== el && el.contains(other)));
                if (leafItems.length === 1) {
                    target = leafItems[0].querySelector('button, [role="option"]') || leafItems[0];
                }
            }
            if (target) {
                target.focus();
                click(target);
                const addBtn = root.querySelector('button.detail-add-to-prompt-btn, button[aria-label="Add to prompt"], button[aria-label="Tambahkan ke perintah"]');
                if (addBtn && visible(addBtn) && !addBtn.disabled && addBtn.getAttribute('aria-disabled') !== 'true') {
                    click(addBtn);
                }
                const pt = controlPoint(target);
                return {x: pt?.x ?? 0, y: pt?.y ?? 0, clicked: true};
            }
            return false;
        }
        case 'mentionClosed':
            return !visible(mentionInput()) && !visible(document.querySelector('.cdk-overlay-pane flow-add-menu-popover-content'));
        case 'mentionAttached':
            return hasMention(data?.names || data, data?.count, data?.kind);
        case 'submitReady': {
            if (!visible(editor) || visible(mentionInput())) return false;
            const normalize = text => (text || '').replace(/[\u200B\uFEFF]/g, '').replace(/\s+/gu, ' ').trim();
            const text = node => {
                if (!node) return '';
                if (node.nodeType === 3) return node.nodeValue || '';
                if (node.nodeType !== 1 || node.matches('[contenteditable="false"]')) return ' ';
                if (node.tagName === 'BR') return ' ';
                const content = [...node.childNodes].map(text).join('');
                return /^(DIV|P|LI)$/.test(node.tagName) ? ' ' + content + ' ' : content;
            };
            const expectedText = normalize(data.body);
            const actualText = normalize(text(editor));
            if (!actualText) return false;
            const mentionsOk = data.mentions.every(mention => hasMention(mention.names, mention.count, mention.kind));
            if (!mentionsOk) return false;
            const submitBtn = document.querySelector('button.generate-icon-button, button[aria-label="Start generation"]');
            if (submitBtn) {
                if (!visible(submitBtn) || submitBtn.disabled || submitBtn.getAttribute('aria-disabled') === 'true' ||
                    submitBtn.classList?.contains?.('mat-mdc-button-disabled')) {
                    return false;
                }
            }
            if (!expectedText) return true;
            return actualText === expectedText || actualText.includes(expectedText);
        }
        case 'existingResult': {
            const refNames = (data?.referenceNames || []).concat(data?.names || []);
            const ignoreKeys = new Set([
                ...(data?.ignoreMediaIds || []),
                ...(data?.ignoreUrls || []).map(videoKey)
            ]);
            const targetId = data?.targetMediaId || null;
            const tiles = resultTiles();
            const hasState = (tile, selector) => tile.matches(selector) || !!tile.querySelector(selector);
            for (const tile of tiles) {
                if (refNames.length && hasName(tile, refNames)) continue;
                const info = tileMediaInfo(tile);
                if (!info) continue;
                const isPending = hasState(tile, 'flow-pending-tile, .loading-percentage, mat-progress-spinner, mat-spinner, mat-mdc-progress-spinner, mat-mdc-spinner, [aria-busy="true"], .spinner:not(.progress-bar)');
                const isError = hasState(tile, '.error-tile, flow-error-tile, .error-message-text');
                if (isPending || isError) continue;
                if (targetId && info.mediaId === targetId) {
                    return {status: 'complete', mediaId: info.mediaId, url: info.url};
                }
                if (!targetId && !ignoreKeys.has(info.mediaId)) {
                    return {status: 'complete', mediaId: info.mediaId, url: info.url};
                }
            }
            return null;
        }
        case 'beforeSubmit': {
            const refNames = Array.isArray(data?.referenceNames) ? data.referenceNames : [];
            if (refNames.length) {
                all(document, 'flow-grid-tile-container').forEach(tile => {
                    if (hasName(tile, refNames)) tile.setAttribute('data-flowpilot-reference', '');
                });
            }
            const tiles = resultTiles();
            tiles.forEach(tile => tile.setAttribute('data-flowpilot-previous', ''));
            return {
                previous: [...new Set(tiles.map(t => tileMediaInfo(t)?.mediaId).filter(Boolean))],
                projectPath: location.pathname
            };
        }
        case 'generationProgress': {
            const containers = data === 'image'
                ? imageTileContainers().filter(tile => !tile.hasAttribute('data-flowpilot-img-previous'))
                : resultTiles().filter(tile => !tile.hasAttribute('data-flowpilot-previous'));
            for (const tile of containers) {
                const pctText = tile.querySelector?.('.loading-percentage, .progress-text')?.innerText
                    || (tile.innerText || '').match(/\b(\d{1,3})%\b/)?.[1];
                if (pctText) {
                    return {percent: parseInt(pctText, 10)};
                }
            }
            return null;
        }
        case 'countAttachedMentions': {
            const editorChips = editor ? editor.querySelectorAll('[contenteditable="false"]').length : 0;
            const promptBox = document.querySelector('flow-base-prompt-box, flow-prompt-box');
            const rawBarChips = promptBox ? all(
                promptBox,
                'flow-ingredient-chip, .reference-ingredient-chip, flow-video-ingredient-chip, flow-image-ingredient-chip'
            ).filter(el =>
                !el.classList?.contains?.('chip-container-disabled') &&
                !el.closest?.('.chip-container-disabled') &&
                !el.querySelector?.('.chip-container-disabled, .disabled-error-icon')
            ) : [];
            const distinctBarChips = rawBarChips.filter(chip => !rawBarChips.some(other => other !== chip && chip.contains(other)));
            return {editorChips, barChips: distinctBarChips.length, total: editorChips + distinctBarChips.length};
        }
        case 'tileHoverPoint': {
            const tile = findTileByMediaId(data?.mediaId || data);
            if (!tile) return null;
            const inner = tile.querySelector('img.thumbnail, flow-video-tile, .container') || tile;
            return assetPoint(inner) || controlPoint(inner) || assetPoint(tile);
        }
        case 'tileMoreButton':
            return findTileMoreButton(findTileByMediaId(data?.mediaId || data));
        case 'imageTileHoverPoint': {
            const tile = findImageTileByMediaId(data?.mediaId || data);
            if (!tile) return null;
            const inner = tile.querySelector('img.image, img.thumbnail, flow-image-tile, .container') || tile;
            return assetPoint(inner) || controlPoint(inner) || assetPoint(tile);
        }
        case 'imageTileMoreButton':
            return findTileMoreButton(findImageTileByMediaId(data?.mediaId || data));
        case 'renameMenuTarget': {
            const panel = visibleMenuPanels().find(p => !p.classList?.contains?.('mat-menu-panel-animating'));
            if (!panel) return null;
            const btn = all(panel, '[role="menuitem"], button[mat-menu-item], button')
                .find(el => labels(el).some(l => /^(rename|ganti nama|ubah nama)$/i.test(l)) ||
                    ['edit', 'drive_file_rename_outline'].includes((el.querySelector?.('mat-icon')?.innerText || el.querySelector?.('mat-icon')?.textContent || '').trim()));
            return btn ? controlPoint(btn) : null;
        }
        case 'renameApply': {
            const input = findRenameInput();
            if (!input) return null;
            const nextName = String(data ?? '').trim();
            if (!nextName) return null;
            try { input.focus(); } catch (_) {}
            try { input.select?.(); } catch (_) {}
            setInputVal(input, nextName);
            const scope = input.closest?.('.rename-tile-overlay, flow-editable-text, mat-dialog-container, [role="dialog"], .cdk-overlay-pane, form, flow-tile-hover-footer, flow-grid-tile-container, flow-tile-container') || document;
            const scopeButtons = all(scope, 'button, [role="button"]').filter(
                b => !b.disabled && b.getAttribute('aria-disabled') !== 'true'
            );
            const confirmBtn =
                scopeButtons.find(b => /^(done|selesai)$/i.test((b.getAttribute('aria-label') || '').trim())) ||
                scopeButtons.find(b => {
                    if (!b.closest?.('.edit-mode-buttons-group')) return false;
                    const iconTxt = (b.querySelector('mat-icon')?.innerText || b.querySelector('mat-icon')?.textContent || '').trim().toLowerCase();
                    return iconTxt === 'done' || iconTxt === 'check';
                }) ||
                scopeButtons.find(b =>
                    /^(save|rename|confirm|ok|done|apply|simpan|ganti nama|ubah|selesai)$/i.test((b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim())
                );
            if (confirmBtn) {
                click(confirmBtn);
                return {applied: true, method: 'button'};
            }
            return {applied: true, method: 'enter'};
        }
        case 'renameDone': {
            const toastErr = readErrorToast();
            if (toastErr) return {closed: false, error: toastErr};
            if (visible(document.querySelector('.rename-tile-overlay')) || findRenameInput()) return false;
            let nameMatched = false;
            if (data?.expectedName) {
                const tile = data?.mediaId ? findImageTileByMediaId(data.mediaId) : null;
                if (tile) {
                    const expected = [data.expectedName];
                    nameMatched = hasName(tile, expected) ||
                        [...tile.querySelectorAll('[aria-label], [title], .footer-title, span')].some(el => hasName(el, expected));
                }
            }
            return {closed: true, nameMatched};
        }
        case 'downloadMenuTarget': {
            const dl = findDownloadTrigger();
            if (!dl || dl.closest?.('.mat-menu-panel-animating')) return null;
            const pt = controlPoint(dl);
            if (!pt) return null;
            return {
                x: pt.x,
                y: pt.y,
                hasSubmenu: hasDownloadSubmenu(dl),
                expanded: dl.getAttribute('aria-expanded') === 'true'
            };
        }
        case 'openDownloadSubmenu': {
            const dl = findDownloadTrigger();
            if (!dl) return null;
            try { dl.focus(); } catch (_) {}
            try {
                if (typeof MouseEvent !== 'undefined') {
                    dl.dispatchEvent(new MouseEvent('mouseenter', {bubbles: true}));
                    dl.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
                }
            } catch (_) {}
            return {
                panels: visibleMenuPanels().length,
                expanded: dl.getAttribute('aria-expanded') === 'true',
                hasSubmenu: hasDownloadSubmenu(dl)
            };
        }
        case 'downloadSubmenuReady': {
            const panels = visibleMenuPanels();
            return panels.length >= 2 && !panels[panels.length - 1].classList?.contains?.('mat-menu-panel-animating');
        }
        case 'downloadOriginalOption': {
            const panels = visibleMenuPanels();
            let items;
            if (panels.length >= 2) {
                const submenu = panels[panels.length - 1];
                if (submenu.classList?.contains?.('mat-menu-panel-animating')) return null;
                items = all(submenu, '[role="menuitem"], button[mat-menu-item], a[role="menuitem"], button');
            } else {
                items = all(document, '.mat-mdc-menu-panel [role="menuitem"], .mat-mdc-menu-panel button[mat-menu-item], .mat-mdc-menu-panel a[role="menuitem"], [role="menu"] [role="menuitem"], [role="menu"] button');
            }
            const enabled = items.filter(el => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && !el.classList?.contains?.('mat-mdc-menu-item-disabled'));
            const itemText = el => (el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim();
            const desiredQuality = String(data?.quality || '').toLowerCase();
            const isExcluded = text => !text || /gif|upscal|upgrade|tingkatkan/i.test(text);
            const findPreferred = () => {
                if (desiredQuality === '1080p') {
                    return enabled.find(el => {
                        const t = itemText(el);
                        return t && !/gif/i.test(t) && /\b1080p\b/i.test(t);
                    }) || null;
                }
                if (desiredQuality === '360p') {
                    return enabled.find(el => {
                        const t = itemText(el);
                        return !isExcluded(t) && /\b360p\b/i.test(t);
                    }) || null;
                }
                if (desiredQuality === 'image') {
                    return enabled.find(el => {
                        const t = itemText(el);
                        return !isExcluded(t) && (/original\s*size|ukuran\s*asli|\boriginal\b|\basli\b|\b1k\b|\b2k\b|png|jpe?g|webp/i.test(t));
                    }) || null;
                }
                return null;
            };
            const candidate =
                findPreferred() ||
                enabled.find(el => {
                    const t = itemText(el);
                    return !isExcluded(t) && /original\s*size|ukuran\s*asli|\boriginal\b|\basli\b/i.test(t);
                }) ||
                enabled.find(el => {
                    const t = itemText(el);
                    return !isExcluded(t) && /\b(360p|480p|540p|720p|1080p|2k|4k|mp4|sd|hd)\b/i.test(t);
                }) ||
                (panels.length >= 2
                    ? enabled.find(el => {
                        const t = itemText(el);
                        return !isExcluded(t) && !/^(download|unduh)$/i.test(t);
                    })
                    : null);
            if (!candidate) return null;
            click(candidate);
            return {clicked: true, label: itemText(candidate)};
        }
        case 'downloadMenuDebug': {
            return visibleMenuPanels().map(panel =>
                all(panel, '[role="menuitem"], button[mat-menu-item], a[role="menuitem"], button').map(el => ({
                    text: (el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim(),
                    disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true' || !!el.classList?.contains?.('mat-mdc-menu-item-disabled')
                }))
            );
        }
        case 'prepareBlobFallback': {
            window.__flowpilotAcceptImageBlob = !!data?.acceptImage;
            if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && !window.__flowpilotBlobHookInstalled) {
                window.__flowpilotBlobHookInstalled = true;
                const origCreate = URL.createObjectURL.bind(URL);
                URL.createObjectURL = function(obj) {
                    try {
                        const allowImg = !!window.__flowpilotAcceptImageBlob;
                        const minSize = allowImg ? 1024 : 50_000;
                        const type = obj?.type || '';
                        if (obj && typeof obj.size === 'number' && (type.includes('video') || (allowImg && type.startsWith('image/')) || obj.size > minSize)) {
                            window.__flowpilotMotionDownload = obj;
                        }
                    } catch (_) {}
                    return origCreate(obj);
                };
            }
            delete window.__flowpilotMotionDownload;
            return true;
        }
        case 'blobFallbackReady':
            return window.__flowpilotMotionDownload?.size || null;
        case 'downloadStart':
        case 'downloadImageStart': return (async () => {
            const isImageMode = action === 'downloadImageStart';
            const url = new URL(data);
            const isAllowedOrigin = url.origin === 'https://flow-content.google' ||
                url.origin === 'https://flow.google.com' ||
                url.hostname.endsWith('.google.com') ||
                url.hostname.endsWith('.googlevideo.com') ||
                url.hostname === 'storage.googleapis.com' ||
                url.hostname.endsWith('.googleusercontent.com');
            if (!isAllowedOrigin) throw Error('Unexpected Flow media URL: ' + url.href);
            const fetchMedia = async (withCreds) => {
                const opts = {signal: AbortSignal.timeout(60000)};
                if (withCreds) opts.credentials = 'include';
                return fetch(url, opts);
            };
            let response;
            try {
                response = await fetchMedia(true);
            } catch (_) {
                response = await fetchMedia(false);
            }
            if (!response.ok) throw Error('Flow media download HTTP ' + response.status);
            const contentType = (response.headers.get('content-type') || '').toLowerCase();
            if (contentType.startsWith('text/html') || contentType.startsWith('application/json')) {
                throw Error('Expected media response from Flow, but received ' + contentType);
            }
            if (isImageMode) {
                if (contentType && !/^(image\/|application\/octet-stream|binary\/octet-stream)/i.test(contentType)) {
                    throw Error('Expected image response from Flow, but received ' + contentType);
                }
            } else {
                if (contentType.startsWith('image/')) {
                    throw Error('Expected video response from Flow, but received ' + contentType);
                }
                if (contentType && !/^(video\/|application\/octet-stream|binary\/octet-stream|application\/x-mpegurl)/i.test(contentType) && !url.pathname.includes('/asb/')) {
                    throw Error('Expected a video response, got ' + contentType);
                }
            }
            const reader = response.body.getReader();
            const chunks = [];
            let size = 0;
            const maxBytes = (isImageMode ? 32 : 128) * 1024 * 1024;
            try {
                for (;;) {
                    const {done, value} = await reader.read();
                    if (done) break;
                    size += value.byteLength;
                    if (size > maxBytes) throw Error('Flow download exceeds limit');
                    chunks.push(value);
                }
            } finally {
                await reader.cancel();
            }
            if (!size) throw Error('Empty Flow media response');
            window.__flowpilotMotionDownload = new Blob(chunks, {type: contentType || (isImageMode ? 'image/png' : 'video/mp4')});
            return isImageMode ? {size, contentType} : size;
        })();
        case 'downloadChunk': return (async () => {
            const bytes = new Uint8Array(await window.__flowpilotMotionDownload.slice(data, data + 262144).arrayBuffer());
            let binary = '';
            for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
            return btoa(binary);
        })();
        case 'downloadClear': delete window.__flowpilotMotionDownload; return true;
        case 'beforeImageSubmit': {
            const tiles = imageTileContainers();
            tiles.forEach(tile => tile.setAttribute('data-flowpilot-img-previous', ''));
            return {
                previous: [...new Set(tiles.map(t => imageTileInfo(t)?.mediaId).filter(Boolean))],
                projectPath: location.pathname
            };
        }
        case 'beforeBatchImageSubmit': {
            const tiles = imageTileContainers();
            tiles.forEach(tile => tile.setAttribute('data-flowpilot-batch-seen', '1'));
            return {
                previous: [...new Set(tiles.map(t => imageTileInfo(t)?.mediaId).filter(Boolean))],
                projectPath: location.pathname
            };
        }
        case 'tagNewImageTile': {
            const stem = String(data?.stem || '').trim();
            if (!stem) return false;
            const prevIds = Array.isArray(data?.previous) ? data.previous : [];
            const candidates = imageTileContainers().filter(tile =>
                !tile.hasAttribute('data-flowpilot-batch-seen') &&
                !tile.hasAttribute('data-flowpilot-asset-stem') &&
                !tile.matches?.('flow-video-tile') &&
                !tile.querySelector?.('flow-video-tile')
            );
            const target = candidates.find(tile => {
                const info = imageTileInfo(tile);
                return !info || !prevIds.includes(info.mediaId);
            });
            if (!target) return false;
            target.setAttribute('data-flowpilot-asset-stem', stem);
            target.setAttribute('data-flowpilot-batch-seen', '1');
            const info = imageTileInfo(target);
            return {tagged: true, mediaId: info?.mediaId || null};
        }
        case 'batchImagePoll': {
            const stems = Array.isArray(data?.stems) ? data.stems : [];
            const stemSet = new Set(stems.map(s => String(s.stem || '').toLowerCase()));
            const completedIds = new Set(Array.isArray(data?.completedMediaIds) ? data.completedMediaIds : []);
            const prevIds = new Set(Array.isArray(data?.previous) ? data.previous : []);
            const hasState = (tile, selector) => tile.matches(selector) || !!tile.querySelector(selector);
            const pendingSel = 'flow-pending-tile, .loading-percentage, mat-progress-spinner, mat-spinner, mat-mdc-progress-spinner, mat-mdc-spinner, [aria-busy="true"], .spinner:not(.progress-bar), flow-image-generation-tile, .generating';
            const tiles = imageTileContainers().filter(tile =>
                !tile.matches?.('flow-video-tile') &&
                !tile.querySelector?.('flow-video-tile')
            );

            const ready = [];
            const errors = [];
            let pendingCount = 0;
            let percent = null;

            for (const tile of tiles) {
                const taggedStem = tile.getAttribute('data-flowpilot-asset-stem');
                const isTaggedPending = !!(taggedStem && stemSet.has(taggedStem.toLowerCase()));

                if (hasState(tile, '.error-tile, flow-error-tile, .error-message-text')) {
                    if (isTaggedPending || !tile.hasAttribute('data-flowpilot-img-previous')) {
                        const reason = (tile.querySelector?.('.error-message-text')?.innerText || tile.innerText || '').trim().slice(0, 200);
                        errors.push({stem: isTaggedPending ? taggedStem : null, reason});
                    }
                    continue;
                }

                if (hasState(tile, pendingSel)) {
                    if (isTaggedPending || !tile.hasAttribute('data-flowpilot-img-previous')) {
                        pendingCount++;
                        if (percent === null) {
                            const pctText = tile.querySelector?.('.loading-percentage, .progress-text')?.innerText
                                || (tile.innerText || '').match(/\b(\d{1,3})%\b/)?.[1];
                            if (pctText) percent = parseInt(pctText, 10);
                        }
                    }
                    continue;
                }

                const info = imageTileInfo(tile);
                if (!info) continue;
                if (completedIds.has(info.mediaId) || prevIds.has(info.mediaId)) continue;
                if (!isTaggedPending && tile.hasAttribute('data-flowpilot-img-previous')) continue;

                let matchedStem = isTaggedPending ? taggedStem : null;
                if (!matchedStem && stems.length > 0) {
                    const tileText = labels(tile).join(' ').toLowerCase();
                    const tokenHits = stems.filter(entry => {
                        const sLow = String(entry.stem || '').toLowerCase();
                        if (sLow && tileText.includes(sLow)) return true;
                        const toks = Array.isArray(entry.tokens) ? entry.tokens : [];
                        return toks.some(tok => tok && tileText.includes(String(tok).toLowerCase()));
                    });
                    if (tokenHits.length === 1) {
                        matchedStem = tokenHits[0].stem;
                    } else if (stems.length === 1) {
                        matchedStem = stems[0].stem;
                    }
                }
                ready.push({stem: matchedStem, mediaId: info.mediaId, url: info.url});
            }

            const toastErr = readErrorToast();
            if (toastErr) errors.push({stem: null, reason: toastErr});
            return {ready, errors, pendingCount, percent};
        }
        case 'imageSubmission':
        case 'imageResult': {
            const previousKeys = Array.isArray(data) ? data : (data?.previous || []);
            const refNames = Array.isArray(data) ? [] : (data?.referenceNames || []);
            const newTiles = imageTileContainers().filter(tile =>
                !tile.hasAttribute('data-flowpilot-img-previous') &&
                !(refNames.length > 0 && hasName(tile, refNames)) &&
                !tile.matches?.('flow-video-tile') &&
                !tile.querySelector?.('flow-video-tile')
            );
            const images = new Map();
            const hasState = (tile, selector) => tile.matches(selector) || !!tile.querySelector(selector);
            const pendingSel = 'flow-pending-tile, .loading-percentage, mat-progress-spinner, mat-spinner, mat-mdc-progress-spinner, mat-mdc-spinner, [aria-busy="true"], .spinner:not(.progress-bar), flow-image-generation-tile, .generating';
            for (const tile of newTiles) {
                if (hasState(tile, pendingSel)) continue;
                const info = imageTileInfo(tile);
                if (info && !previousKeys.includes(info.mediaId)) {
                    images.set(info.mediaId, info.url);
                }
            }
            if (images.size === 1) {
                const [mediaId, url] = images.entries().next().value;
                return {status: 'complete', mediaId, url};
            }
            if (images.size > 1) return {status: 'ambiguous'};
            const errorTile = newTiles.find(tile => hasState(tile, '.error-tile, flow-error-tile, .error-message-text'));
            if (errorTile) {
                const reason = (errorTile.querySelector?.('.error-message-text')?.innerText || errorTile.innerText || '').trim().slice(0, 200);
                return {status: 'error', reason};
            }
            const toastErr = readErrorToast();
            if (toastErr) return {status: 'error', reason: toastErr};

            const isTilePending = newTiles.some(tile => {
                if (hasState(tile, pendingSel)) return true;
                const info = imageTileInfo(tile);
                return !info || !previousKeys.includes(info.mediaId);
            }) || all(document, pendingSel).some(el => {
                if (!visible(el)) return false;
                const hostTile = el.closest?.('flow-grid-tile-container, flow-tile-container');
                return !hostTile || (!hostTile.hasAttribute('data-flowpilot-img-previous') && !(refNames.length > 0 && hasName(hostTile, refNames)));
            });
            const isPromptGenerating = !!document.querySelector(
                'flow-base-prompt-box.generating, button.submit-button[disabled], button.send-button[disabled], button[aria-label*="Generating" i], button[aria-label*="Membuat" i]'
            );
            if (isTilePending || isPromptGenerating) return {status: 'pending'};
            if (action === 'imageSubmission') {
                if (isPromptCleared()) return {status: 'pending'};
                return null;
            }
            return null;
        }
        case 'submission':
        case 'result': {
            const previousKeys = Array.isArray(data) ? data : (data?.previous || []);
            const refNames = Array.isArray(data) ? [] : (data?.referenceNames || []);
            const isRefTile = tile => !tile || isUploadedVideoTile(tile) || (refNames.length > 0 && hasName(tile, refNames));
            const hasPreviousMarkers = !!document.querySelector('[data-flowpilot-previous], [data-flowpilot-reference]');
            const newTiles = resultTiles().filter(tile => {
                if (tile.hasAttribute('data-flowpilot-previous')) return false;
                if (tile.hasAttribute('data-flowpilot-reference')) return false;
                if (!hasPreviousMarkers && refNames.length > 0 && hasName(tile, refNames)) return false;
                return true;
            });
            const videos = new Map();
            const hasState = (tile, selector) => tile.matches(selector) || !!tile.querySelector(selector);
            const pendingSel = 'flow-pending-tile, .loading-percentage, mat-progress-spinner, mat-spinner, mat-mdc-progress-spinner, mat-mdc-spinner, [aria-busy="true"], .spinner:not(.progress-bar), flow-video-generation-tile, .generating';
            for (const tile of newTiles) {
                if (hasState(tile, pendingSel)) continue;
                const info = tileMediaInfo(tile);
                if (info && !previousKeys.includes(info.mediaId)) {
                    videos.set(info.mediaId, info.url);
                }
            }
            if (videos.size === 1) {
                const [mediaId, url] = videos.entries().next().value;
                return {status: 'complete', mediaId, url};
            }
            if (videos.size > 1) return {status: 'ambiguous'};
            const errorTile = newTiles.find(tile => hasState(tile, '.error-tile, flow-error-tile, .error-message-text'));
            if (errorTile) {
                const reason = (errorTile.querySelector?.('.error-message-text')?.innerText || errorTile.innerText || '').trim().slice(0, 200);
                return {status: 'error', reason};
            }
            const toastErr = readErrorToast();
            if (toastErr) return {status: 'error', reason: toastErr};

            const isTilePending = newTiles.some(tile => {
                if (hasState(tile, pendingSel)) return true;
                if (tile.matches?.('flow-image-tile, flow-character-tile') || tile.querySelector?.('flow-image-tile, flow-character-tile')) {
                    return false;
                }
                const info = tileMediaInfo(tile);
                return !info || !previousKeys.includes(info.mediaId);
            }) || all(document, pendingSel).some(el => {
                if (!visible(el)) return false;
                const hostTile = el.closest?.('flow-grid-tile-container');
                return !hostTile || !isRefTile(hostTile);
            });
            const isPromptGenerating = !!document.querySelector(
                'flow-base-prompt-box.generating, button.submit-button[disabled], button.send-button[disabled], button[aria-label*="Generating" i], button[aria-label*="Membuat" i]'
            );
            if (isTilePending || isPromptGenerating) return {status: 'pending'};
            if (action === 'submission') {
                if (isPromptCleared()) return {status: 'pending'};
                return null;
            }
            return null;
        }
        default: throw Error('Unknown Flow action');
    }
}
