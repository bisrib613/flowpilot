(action, data) => {
    const visible = el => !!el?.getClientRects().length;
    const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
    const label = el => (el.getAttribute('aria-label') || el.textContent || '').trim().toLowerCase();
    const find = (root, selector, labels) => all(root, selector).find(el => labels.includes(label(el)));
    const click = el => {
        if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
        el.click();
        return true;
    };
    const set = (el, text) => {
        if (!el) return false;
        if (el.isContentEditable && el.innerText.trim() === text.trim()) return true;
        el.focus();
        if (el.isContentEditable) {
            const transfer = new DataTransfer();
            transfer.setData('text/plain', text);
            el.dispatchEvent(new ClipboardEvent('paste', {clipboardData: transfer, bubbles: true, cancelable: true}));
            if (!el.innerText && text) document.execCommand('insertText', false, text);
            return el.innerText.trim() === text.trim();
        }
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
        el.dispatchEvent(new Event('input', {bubbles: true}));
        el.dispatchEvent(new Event('change', {bubbles: true}));
        return el.value === text;
    };
    const dialog = all(document, '[role="dialog"]').at(-1);
    const inputs = dialog ? all(dialog, '[data-lexical-editor="true"][contenteditable="true"]') : [];
    const buttons = 'button, [role="button"]';
    const linkPattern = data?.platform === 'pinterest' ? /^\/pin\/\d+\/?$/ : /^\/@[^/]+\/post\/[^/]+\/?$/;
    const links = () => all(document, 'a[href]').map(a => new URL(a.href))
        .filter(url => url.origin === location.origin && linkPattern.test(url.pathname))
        .map(url => url.origin + url.pathname);
    switch (action) {
        case 'pinReady':
            return !!(
                document.querySelector('#storyboard-upload-input, input[type="file"][data-test-id="storyboard-upload-input"], input[type="file"]')
                || document.querySelector('#storyboard-selector-title, input[data-test-id="storyboard-title-field"]')
            );
        case 'pinLoginWall':
            return /\/login|\/signup/i.test(location.pathname)
                || (all(document, 'input#email, input[name="id"][type="email"]').length > 0 && all(document, 'input[type="password"]').length > 0);
        case 'pinFields': {
            const title = document.querySelector('#storyboard-selector-title, input[data-test-id="storyboard-title-field"], input[data-test-id="editor-title"], textarea[id^="pin-draft-title-"]');
            const description = document.querySelector('[data-test-id="storyboard-description-field-container"] [contenteditable="true"], #storyboard-selector-description [contenteditable="true"], [data-test-id="editor-description"] [contenteditable="true"], [data-test-id="comment-editor-container"] .public-DraftEditor-content[contenteditable="true"], .public-DraftEditor-content[contenteditable="true"]');
            const link = document.querySelector('#WebsiteField, input[data-test-id="website-field"], [data-test-id="editor-link"], textarea[id^="pin-draft-link-"]');
            if (!title || title.disabled) return false;
            return set(title, data.title)
                && (!data.description || (!!description && set(description, data.description)))
                && (!data.url || (!!link && !link.disabled && set(link, data.url)));
        }
        case 'pinAltText': {
            let alt = document.querySelector('#storyboardAltText, textarea[placeholder*="visual details" i]');
            if (!alt || !visible(alt)) {
                const more = document.querySelector('[data-test-id="storyboard-show-more-options-button"]');
                if (more && !more.disabled && more.getAttribute('aria-disabled') !== 'true') click(more);
                alt = document.querySelector('#storyboardAltText, textarea[placeholder*="visual details" i]');
            }
            if (!alt || alt.disabled || !visible(alt)) return false;
            return set(alt, data.altText);
        }
        case 'pinTopicInput': {
            const el = document.querySelector('#combobox-storyboard-interest-tags, input[placeholder*="search for a tag" i]');
            if (!el || el.disabled) return false;
            return set(el, data.topic);
        }
        case 'pinTopicPick': {
            const want = data.topic.trim().toLowerCase();
            const opts = all(document, '[role="option"], [role="listbox"] [role="button"], [role="listbox"] li, [data-test-id*="tag"] [role="button"]');
            const exact = opts.find(el => label(el) === want || (el.textContent || '').trim().toLowerCase() === want);
            const partial = exact || opts.find(el => (el.textContent || '').trim().toLowerCase().includes(want));
            if (!partial) return false;
            return click(partial);
        }
        case 'pinBoard': {
            const trigger = document.querySelector('[data-test-id="board-dropdown-select-button"]');
            if (!trigger) return false;
            const target = trigger.matches('button, [role="button"]') ? trigger : (trigger.querySelector('button, [role="button"]') || trigger);
            return click(target);
        }
        case 'selectBoard': {
            const board = data.board.trim().toLowerCase();
            const search = document.querySelector('#pickerSearchField, input[data-test-id="board-picker-search"]');
            if (search && search.value.trim().toLowerCase() !== board) set(search, data.board);
            const rows = all(document, '[data-test-id^="board-row-"], [data-test-id="boardWithoutSection"], [role="listbox"] [role="option"], [role="option"], [role="menuitem"]');
            const rowName = el => {
                const t = el.getAttribute('data-test-id') || '';
                if (/^board-row-/.test(t)) return t.replace(/^board-row-/, '').trim().toLowerCase();
                return ((el.textContent || '').split('\n')[0] || label(el)).trim().toLowerCase();
            };
            const exact = rows.find(el => rowName(el) === board);
            const starts = exact || rows.find(el => rowName(el).startsWith(board));
            return click(starts);
        }
        case 'pinScheduleOpen': {
            const sw = document.querySelector('#pin-draft-switch-group');
            if (sw && !sw.disabled) {
                if (!sw.checked) sw.click();
                return true;
            }
            const more = all(document, '[data-test-id="storyboard-show-more-options-button"], button, [role="button"]')
                .find(el => /(more options|opsi lainnya|opsi lanjutan)/i.test(label(el)));
            if (more) click(more);
            const radio = all(document, 'input[type="radio"], [role="radio"]').find(el => /(later|nanti|jadwal|schedule)/i.test(label(el) + ' ' + (el.id || '')));
            return radio ? click(radio) : false;
        }
        case 'pinScheduleSet': {
            const dateInput = all(document, '#pin-draft-schedule-date-field, input[id^="pin-draft-schedule-date"], input[data-test-id*="date"], input[name*="date" i]')[0];
            const timeInput = all(document, '#pin-draft-schedule-time-field, input[id^="pin-draft-schedule-time"], input[data-test-id*="time"], select[name*="time" i]')[0];
            if (!dateInput || !timeInput) return false;
            const d = new Date(data.scheduleAtMs);
            const pad = n => String(n).padStart(2, '0');
            const isEn = /^en/i.test(document.documentElement.lang || navigator.language || 'id');
            const dateText = data.dateText || (isEn
                ? `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`
                : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`);
            const h12 = d.getHours() % 12 || 12;
            const timeText = data.timeText || (isEn
                ? `${h12}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`
                : `${pad(d.getHours())}.${pad(d.getMinutes())}`);
            const dateOk = set(dateInput, dateText);
            dateInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
            dateInput.blur();
            let timeOk = false;
            if (timeInput.tagName === 'SELECT') {
                const opt = [...timeInput.options].find(o => (o.textContent || '').includes(timeText) || o.value.includes(timeText));
                if (opt) {
                    timeInput.value = opt.value;
                    timeInput.dispatchEvent(new Event('change', { bubbles: true }));
                    timeOk = true;
                }
            } else {
                timeOk = set(timeInput, timeText);
                timeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                timeInput.blur();
            }
            return dateOk && timeOk;
        }
        case 'pinPublishReady': {
            const nav = document.querySelector('[data-test-id="storyboard-creation-nav-done"], [data-test-id="board-dropdown-save-button"]');
            const navBtn = nav ? (nav.matches('button, [role="button"]') ? nav : nav.querySelector('button, [role="button"]')) : null;
            if (navBtn && !navBtn.disabled && navBtn.getAttribute('aria-disabled') !== 'true') return true;
            return all(document, 'button, [role="button"]').some(b => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && /^(publish|terbitkan|publikasikan|schedule|jadwalkan)$/i.test(label(b)));
        }
        case 'pinSubmit': {
            const boardControl = document.querySelector('[data-test-id="board-dropdown-select-button"]');
            if (!boardControl || !boardControl.textContent.trim().toLowerCase().includes(data.board.trim().toLowerCase())) return false;
            const nav = document.querySelector('[data-test-id="storyboard-creation-nav-done"], [data-test-id="board-dropdown-save-button"]');
            const navBtn = nav ? (nav.matches('button, [role="button"]') ? nav : nav.querySelector('button, [role="button"]')) : null;
            if (navBtn && click(navBtn)) return true;
            return click(find(document, 'button, [role="button"]', ['publish', 'terbitkan', 'publikasikan', 'schedule', 'jadwalkan']));
        }
        case 'threadOpen':
            return !!dialog || click(find(document, buttons, ['create', 'buat', 'new thread', 'thread baru', "what's new?", 'apa yang baru?']));
        case 'threadReady':
            return !!inputs.length;
        case 'threadTopicOpen':
            return !!dialog && click(find(dialog, buttons, ['add a topic', 'tambahkan topik']));
        case 'threadTopicFill':
            return !!dialog && set(dialog.querySelector('input[placeholder*="topic" i], input[placeholder*="topik" i]'), data.topic);
        case 'threadTopicSelect':
            return !!dialog && click(find(dialog, '[role="option"], button', [data.topic.toLowerCase()]));
        case 'threadText':
            return set(inputs[data.index], data.text);
        case 'threadAttach':
            return !!dialog && (dialog.querySelector('input[type="file"]') ||
                click(dialog.querySelector('svg[aria-label*="media" i], svg[aria-label*="attach" i], svg[aria-label*="lampir" i]')?.closest(buttons))) ? true : false;
        case 'threadPreview':
            return !!dialog && (!!dialog.querySelector('video') || all(dialog, 'img').some(img => img.complete && img.height > 120));
        case 'threadAdd':
            return !!dialog && click(find(dialog, buttons, ['add to thread', 'tambahkan ke utas', 'tambah ke utas']));
        case 'threadSubmit':
            return !!dialog && click(find(dialog, buttons, ['post', 'posting', 'kirim']));
        case 'links':
            return links();
        case 'receipt': {
            const status = all(document, '[role="status"], [role="alert"], [aria-live="polite"]');
            const fresh = [...new Set(status.flatMap(el => all(el, 'a[href]').map(a => new URL(a.href)))
                .filter(url => url.origin === location.origin && linkPattern.test(url.pathname))
                .map(url => url.origin + url.pathname).filter(url => !data.previous.includes(url)))];
            if (linkPattern.test(location.pathname)) {
                const direct = location.origin + location.pathname;
                if (!data.previous.includes(direct)) return direct;
            }
            return fresh.length === 1 ? fresh[0] : null;
        }
        default:
            throw Error('Unknown publishing action');
    }
}
