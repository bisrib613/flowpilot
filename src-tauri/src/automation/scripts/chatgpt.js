(action, data) => {
    const visible = el => {
        if (!el || !el.getClientRects || !el.getClientRects().length) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none' && !el.closest('[aria-hidden="true"], [inert]');
    };

    const findInput = () => {
        const candidates = [
            ...document.querySelectorAll('div.ProseMirror[contenteditable="true"][data-composer-markdown]'),
            ...document.querySelectorAll('div.ProseMirror[aria-label="Ask ChatGPT"]')
        ];
        for (const el of candidates) {
            if (!el || !visible(el)) continue;
            if (el.matches('.cm-content, .cm-content[role="textbox"]') || el.closest('.cm-content')) continue;
            if (el.getAttribute('contenteditable') === 'false') continue;
            return el;
        }
        return null;
    };

    const elementCenter = el => {
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        const r = el.getBoundingClientRect();
        if (!r || r.width <= 0 || r.height <= 0) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };

    const responseBodies = () => [...document.querySelectorAll('[data-response-body]')];

    const latestResponseBody = () => {
        const bodies = responseBodies();
        if (bodies.length) return bodies[bodies.length - 1];
        const msgs = [...document.querySelectorAll('[data-markdown-text-style="assistant-message"]')];
        return msgs.length ? msgs[msgs.length - 1] : null;
    };

    const assistantMessageNode = bodyEl => {
        if (!bodyEl) return null;
        if (bodyEl.matches?.('[data-markdown-text-style="assistant-message"]')) return bodyEl;
        return bodyEl.querySelector?.('[data-markdown-text-style="assistant-message"]') || bodyEl;
    };

    const stopButtonVisible = () =>
        [...document.querySelectorAll('button[aria-label*="Stop"], button[data-testid="stop-button"]')].some(visible);

    const hasCaptchaChallenge = () => {
        const captchaFrame = [...document.querySelectorAll(
            'iframe[src*="challenges.cloudflare.com"], iframe[title*="challenge" i], iframe[title*="hcaptcha" i], iframe[title*="recaptcha" i], [data-testid="turnstile-widget"], #challenge-running, #challenge-stage'
        )].some(visible);
        if (captchaFrame) return true;
        if (!findInput()) {
            const title = (document.title || '').toLowerCase();
            const bodyTxt = (document.body?.innerText || '').toLowerCase();
            if (title.includes('just a moment') || bodyTxt.includes('verify you are human')) {
                return true;
            }
        }
        return false;
    };

    const isLoginRequired = () => {
        if (location.hostname !== 'chatgpt.com' && location.hostname !== 'chat.openai.com') {
            return true;
        }
        if (/^\/(?:auth|login|logout)(?:\/|$)/.test(location.pathname)) {
            return true;
        }
        const buttons = [...document.querySelectorAll('button, a, [role="button"]')].filter(visible);
        const btnLabel = node => (node.getAttribute('aria-label') || node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
        const hasLoginBtn = buttons.some(node => {
            const label = btnLabel(node);
            return (/^(?:log in|sign in|continue with google)$/i.test(label) && !!node.closest('header, [role="banner"], [role="dialog"], main form'));
        });
        const hasProfileSignal = !![
            'button[aria-label="User menu"]',
            'button[aria-label="Open profile menu"]',
            'button[data-testid="profile-button"]',
            '[data-testid="accounts-profile-button"]',
            'a[href^="/c/"]'
        ].find(sel => [...document.querySelectorAll(sel)].some(visible));
        if (hasLoginBtn && !hasProfileSignal) {
            return true;
        }
        return false;
    };

    const detectAlertError = () => {
        const selectors = [
            '[role="alert"]',
            '.text-token-text-error',
            '[data-testid*="rate-limit"]',
            '[data-testid*="limit-banner"]',
            '[data-testid*="error"]'
        ];
        const nodes = [...document.querySelectorAll(selectors.join(','))].filter(visible);
        for (const node of nodes) {
            if (node.closest('[data-response-body] [data-markdown-text-style="assistant-message"]')) continue;
            const txt = (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
            if (txt) return txt;
        }
        return null;
    };

    const isRateLimitText = txt => {
        if (!txt) return false;
        const low = txt.toLowerCase();
        if (low.includes('approaching') && !low.includes('reached') && !low.includes('exceeded')) return false;
        return [
            "you've reached our limit",
            'you have reached our limit',
            "you've reached the current usage cap",
            'reached the current usage cap',
            'usage cap for',
            "you've reached your",
            'you have reached your',
            "you've hit the",
            "you've hit your",
            'too many requests',
            'rate limit',
            'rate_limit_error',
            '429 too many requests',
            'at capacity right now',
            'overloaded_error'
        ].some(n => low.includes(n));
    };

    const findSubmitButton = () => {
        const input = findInput();
        const scope = input?.closest('form') || document;
        const candidates = [
            ...scope.querySelectorAll('button[data-testid="send-button"]'),
            ...scope.querySelectorAll('button[aria-label="Send prompt"]'),
            ...scope.querySelectorAll('button[aria-label*="Send" i]'),
            ...scope.querySelectorAll('button[type="submit"]')
        ];
        for (const btn of candidates) {
            if (!visible(btn)) continue;
            if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
            if (/stop/i.test(btn.getAttribute('aria-label') || '') || btn.getAttribute('data-testid') === 'stop-button') continue;
            return btn;
        }
        return null;
    };

    const extractCodeBlocks = bodyEl => {
        if (!bodyEl) return [];
        const cmNodes = [...bodyEl.querySelectorAll('.cm-content[data-language]')];
        return cmNodes.map(el => ({
            language: (el.getAttribute('data-language') || '').trim(),
            code: (el.innerText ?? el.textContent ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
        }));
    };

    const findResponseCopyButton = bodyEl => {
        if (!bodyEl) return null;
        const isFooterCopyBtn = (btn, allowInsideBody) => {
            if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
            const aria = (btn.getAttribute('aria-label') || '').trim();
            if (aria !== 'Copy') return false;
            if (btn.closest('pre, .cm-editor, [data-language]')) return false;
            if (!allowInsideBody && bodyEl.contains(btn)) return false;
            if (allowInsideBody && btn.closest('[data-markdown-text-style="assistant-message"]')) return false;
            return true;
        };
        const turn = bodyEl.closest('article, [data-testid^="conversation-turn-"]');
        if (turn) {
            const outside = [...turn.querySelectorAll('button[aria-label="Copy"]')].filter(b => isFooterCopyBtn(b, false));
            if (outside.length) return outside[outside.length - 1];
        }
        let cur = bodyEl.parentElement;
        for (let depth = 0; depth < 6 && cur && cur !== document.body && cur.tagName !== 'MAIN'; depth++, cur = cur.parentElement) {
            if (cur.querySelectorAll('[data-response-body]').length > 1) break;
            const outside = [...cur.querySelectorAll('button[aria-label="Copy"]')].filter(b => isFooterCopyBtn(b, false));
            if (outside.length) return outside[outside.length - 1];
        }
        const insideFallback = [...bodyEl.querySelectorAll('button[aria-label="Copy"]')].filter(b => isFooterCopyBtn(b, true));
        return insideFallback.length ? insideFallback[insideFallback.length - 1] : null;
    };

    const captureCopyButtonMarkdown = async btn => {
        if (!btn || !navigator.clipboard) return null;
        const clip = navigator.clipboard;
        const hadOwnWriteText = Object.prototype.hasOwnProperty.call(clip, 'writeText');
        const origWriteTextDesc = hadOwnWriteText ? Object.getOwnPropertyDescriptor(clip, 'writeText') : null;
        const hadOwnWrite = Object.prototype.hasOwnProperty.call(clip, 'write');
        const origWriteDesc = hadOwnWrite ? Object.getOwnPropertyDescriptor(clip, 'write') : null;
        let captured = null;
        try {
            Object.defineProperty(clip, 'writeText', {
                configurable: true,
                writable: true,
                value: async text => {
                    if (typeof text === 'string' && text.length > 0) captured = text;
                    return undefined;
                }
            });
            if (typeof clip.write === 'function') {
                Object.defineProperty(clip, 'write', {
                    configurable: true,
                    writable: true,
                    value: async items => {
                        try {
                            if (Array.isArray(items)) {
                                for (const item of items) {
                                    if (item && typeof item.getType === 'function' && item.types?.includes('text/plain')) {
                                        const blob = await item.getType('text/plain');
                                        const txt = await blob.text();
                                        if (typeof txt === 'string' && txt.length > 0) {
                                            captured = txt;
                                            break;
                                        }
                                    }
                                }
                            }
                        } catch (_) {}
                        return undefined;
                    }
                });
            }
            btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            btn.click();
            const deadline = Date.now() + 900;
            while (captured === null && Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 25));
            }
            return captured;
        } catch (_) {
            return captured;
        } finally {
            try {
                if (hadOwnWriteText && origWriteTextDesc) {
                    Object.defineProperty(clip, 'writeText', origWriteTextDesc);
                } else {
                    delete clip.writeText;
                }
            } catch (_) {}
            try {
                if (hadOwnWrite && origWriteDesc) {
                    Object.defineProperty(clip, 'write', origWriteDesc);
                } else {
                    delete clip.write;
                }
            } catch (_) {}
        }
    };

    const serializeNodeToMarkdown = root => {
        if (!root) return '';
        const fenced = (lang, code) => {
            const normalized = (code || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
            const ticks = normalized.includes('```') ? '````' : '```';
            return `\n\n${ticks}${lang || ''}\n${normalized}\n${ticks}\n\n`;
        };
        const inlineText = el => [...(el?.childNodes || [])].map(c => walk(c)).join('').replace(/\s+/g, ' ').trim();
        const walkList = (listEl, ordered, depth) => {
            const items = [...listEl.children].filter(c => c.tagName === 'LI');
            const indent = '  '.repeat(depth);
            const lines = [];
            items.forEach((li, idx) => {
                const prefix = ordered ? `${idx + 1}. ` : '- ';
                let itemParts = [];
                let nested = [];
                for (const child of li.childNodes) {
                    if (child.nodeType === Node.ELEMENT_NODE && (child.tagName === 'UL' || child.tagName === 'OL')) {
                        nested.push(walkList(child, child.tagName === 'OL', depth + 1));
                    } else {
                        itemParts.push(walk(child, depth));
                    }
                }
                const lineText = itemParts.join('').replace(/\n+/g, ' ').trim();
                lines.push(`${indent}${prefix}${lineText}`);
                for (const n of nested) {
                    if (n) lines.push(n);
                }
            });
            return `\n${lines.join('\n')}\n\n`;
        };
        const walkTable = table => {
            const rows = [...table.querySelectorAll('tr')];
            if (!rows.length) return '';
            const matrix = rows.map(r => [...r.children].map(cell => inlineText(cell).replace(/\|/g, '\\|')));
            const colCount = Math.max(...matrix.map(r => r.length));
            if (!colCount) return '';
            const padRow = r => `| ${Array.from({ length: colCount }, (_, i) => r[i] || '').join(' | ')} |`;
            const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
            const out = [padRow(matrix[0]), sep, ...matrix.slice(1).map(padRow)];
            return `\n\n${out.join('\n')}\n\n`;
        };
        const walk = (node, depth = 0) => {
            if (!node) return '';
            if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || '';
            if (node.nodeType !== Node.ELEMENT_NODE) return '';
            const tag = node.tagName;
            if (tag === 'BUTTON' || tag === 'SVG' || tag === 'SCRIPT' || tag === 'STYLE') return '';
            if (node.getAttribute('aria-hidden') === 'true') return '';

            const cm = node.matches?.('.cm-content[data-language]') ? node : node.querySelector?.('.cm-content[data-language]');
            if (cm && (tag === 'PRE' || node.matches?.('.cm-editor, .contain-inline-size, [class*="code"]') || node.matches?.('.cm-content[data-language]'))) {
                return fenced((cm.getAttribute('data-language') || '').trim(), cm.innerText ?? cm.textContent ?? '');
            }
            if (tag === 'DIV' && !node.matches?.('[data-response-body], [data-markdown-text-style="assistant-message"]')) {
                const cms = node.querySelectorAll?.('.cm-content[data-language]') || [];
                if (cms.length === 1 && !node.querySelector('p, h1, h2, h3, h4, h5, h6, ul, ol, blockquote, table')) {
                    const codeText = cms[0].innerText ?? cms[0].textContent ?? '';
                    const totalLen = (node.innerText ?? node.textContent ?? '').length;
                    if (totalLen - codeText.length <= 48) {
                        return fenced((cms[0].getAttribute('data-language') || '').trim(), codeText);
                    }
                }
            }
            if (tag === 'PRE') {
                const codeEl = node.querySelector('code');
                const cls = codeEl?.className || '';
                const langMatch = typeof cls === 'string' ? cls.match(/(?:^|\s)language-([^\s]+)/) : null;
                return fenced(langMatch ? langMatch[1] : '', (codeEl || node).innerText ?? (codeEl || node).textContent ?? '');
            }
            if (tag === 'CODE') {
                const txt = node.textContent || '';
                const ticks = txt.includes('`') ? '``' : '`';
                return `${ticks}${txt}${ticks}`;
            }
            if (tag === 'BR') return '\n';
            if (tag === 'HR') return '\n\n---\n\n';
            if (/^H[1-6]$/.test(tag)) {
                const level = Number(tag[1]);
                return `\n\n${'#'.repeat(level)} ${inlineText(node)}\n\n`;
            }
            if (tag === 'P') {
                const inner = [...node.childNodes].map(c => walk(c, depth)).join('').trim();
                return inner ? `${inner}\n\n` : '';
            }
            if (tag === 'STRONG' || tag === 'B') return `**${[...node.childNodes].map(c => walk(c, depth)).join('')}**`;
            if (tag === 'EM' || tag === 'I') return `*${[...node.childNodes].map(c => walk(c, depth)).join('')}*`;
            if (tag === 'DEL' || tag === 'S') return `~~${[...node.childNodes].map(c => walk(c, depth)).join('')}~~`;
            if (tag === 'A') {
                const href = node.getAttribute('href') || '';
                const label = [...node.childNodes].map(c => walk(c, depth)).join('').trim();
                return href ? `[${label || href}](${href})` : label;
            }
            if (tag === 'BLOCKQUOTE') {
                const inner = [...node.childNodes].map(c => walk(c, depth)).join('').trim();
                if (!inner) return '';
                return `\n\n${inner.split('\n').map(l => `> ${l}`).join('\n')}\n\n`;
            }
            if (tag === 'UL') return walkList(node, false, depth);
            if (tag === 'OL') return walkList(node, true, depth);
            if (tag === 'TABLE') return walkTable(node);
            return [...node.childNodes].map(c => walk(c, depth)).join('');
        };
        return walk(root).replace(/\n{3,}/g, '\n\n').trim();
    };

    switch (action) {
        case 'session': {
            if (hasCaptchaChallenge()) {
                return { status: 'captcha-blocked', error: 'ChatGPT verification challenge (CAPTCHA / Cloudflare) detected; complete it manually in the profile window.' };
            }
            if (isLoginRequired()) {
                return { status: 'login-required' };
            }
            const bodyTxt = (document.body?.innerText || '').toLowerCase();
            if ((bodyTxt.includes('unable to load conversation') || bodyTxt.includes('conversation not found')) && !findInput()) {
                return { status: 'conversation-not-found' };
            }
            const alertErr = detectAlertError();
            if (alertErr && isRateLimitText(alertErr) && !findInput()) {
                return { status: 'rate-limited', error: alertErr };
            }
            if (findInput()) {
                return { status: 'ready' };
            }
            return null;
        }
        case 'inputPoint': {
            return elementCenter(findInput());
        }
        case 'focusInput': {
            const input = findInput();
            if (!input) return false;
            input.focus();
            try {
                const sel = window.getSelection();
                if (sel) {
                    const range = document.createRange();
                    range.selectNodeContents(input);
                    range.collapse(false);
                    sel.removeAllRanges();
                    sel.addRange(range);
                }
            } catch (_) {}
            return document.activeElement === input || input.contains(document.activeElement);
        }
        case 'clearInput': {
            const input = findInput();
            if (!input) return false;
            if ((input.innerText || input.textContent || '').trim().length === 0) return true;
            input.focus();
            try {
                document.execCommand?.('selectAll', false);
                document.execCommand?.('delete', false);
            } catch (_) {}
            return true;
        }
        case 'pasteText': {
            const input = findInput();
            if (!input || typeof data !== 'string' || !data) return false;
            const before = (input.innerText || input.textContent || '').trim();
            try {
                if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
                    input.focus();
                    const dt = new DataTransfer();
                    dt.setData('text/plain', data);
                    input.dispatchEvent(new ClipboardEvent('paste', {
                        bubbles: true,
                        cancelable: true,
                        clipboardData: dt
                    }));
                    const after = (input.innerText || input.textContent || '').trim();
                    return after.length > before.length;
                }
            } catch (_) {}
            return false;
        }
        case 'insertLineBreak': {
            const input = findInput();
            if (!input) return false;
            input.focus();
            const beforeHtml = input.innerHTML;
            try {
                document.execCommand?.('insertLineBreak', false);
                if (input.innerHTML !== beforeHtml) return true;
                document.execCommand?.('insertParagraph', false);
                if (input.innerHTML !== beforeHtml) return true;
            } catch (_) {}
            return false;
        }
        case 'hasInput': {
            const input = findInput();
            return !!(input && (input.innerText || input.textContent || '').trim().length > 0);
        }
        case 'snapshot': {
            const bodies = responseBodies();
            const last = bodies.length ? bodies[bodies.length - 1] : latestResponseBody();
            const msgNode = assistantMessageNode(last);
            const txt = (msgNode?.innerText || last?.innerText || '').trim();
            return {
                count: bodies.length,
                signature: last ? `${bodies.length}:${txt.length}:${txt}` : ''
            };
        }
        case 'submitButtonPoint': {
            return elementCenter(findSubmitButton());
        }
        case 'submitClick': {
            const btn = findSubmitButton();
            if (!btn) return false;
            btn.click();
            return true;
        }
        case 'needsEnterFallback': {
            if (stopButtonVisible()) return false;
            const input = findInput();
            return !!(input && (input.innerText || input.textContent || '').trim().length > 0);
        }
        case 'pollCompletion': {
            if (hasCaptchaChallenge()) {
                return { status: 'captcha-blocked', error: 'ChatGPT verification challenge detected' };
            }
            if (isLoginRequired()) {
                return { status: 'login-required' };
            }
            const alertErr = detectAlertError();
            if (alertErr && isRateLimitText(alertErr)) {
                return { status: 'rate-limited', error: alertErr };
            }

            const bodies = responseBodies();
            const last = latestResponseBody();
            const msgNode = assistantMessageNode(last);
            const txt = (msgNode?.innerText || last?.innerText || '').trim();
            const sig = last ? `${bodies.length}:${txt.length}:${txt}` : '';
            const baselineCount = typeof data?.count === 'number' ? data.count : 0;
            const baselineSig = typeof data?.signature === 'string' ? data.signature : '';
            const changed = bodies.length > baselineCount || (!!last && sig !== baselineSig);

            if (!changed) {
                if (alertErr) return { status: 'error', error: alertErr };
                return { status: 'waiting' };
            }
            if (stopButtonVisible()) {
                return { status: 'streaming' };
            }
            if (!txt) {
                if (alertErr) return { status: 'error', error: alertErr };
                return { status: 'waiting' };
            }
            if ((alertErr || last?.querySelector?.('.text-token-text-error, [data-testid*="error"]')) && isRateLimitText(txt)) {
                return { status: 'rate-limited', error: txt };
            }
            return {
                status: 'complete',
                signature: sig
            };
        }
        case 'extract': {
            return (async () => {
                const bodyEl = latestResponseBody();
                const msgNode = assistantMessageNode(bodyEl);
                const codeBlocks = extractCodeBlocks(bodyEl);
                const text = (msgNode?.innerText ?? bodyEl?.innerText ?? '').trim();
                let copyBtn = findResponseCopyButton(bodyEl);
                if (!copyBtn) {
                    await new Promise(r => setTimeout(r, 150));
                    copyBtn = findResponseCopyButton(bodyEl);
                }
                const copiedMarkdown = copyBtn ? await captureCopyButtonMarkdown(copyBtn) : null;
                const domMarkdown = serializeNodeToMarkdown(msgNode || bodyEl);
                const alertErr = detectAlertError();
                return {
                    conversationUrl: location.href,
                    copiedMarkdown,
                    domMarkdown,
                    text,
                    codeBlocks,
                    errorMessage: alertErr
                };
            })();
        }
        default:
            return null;
    }
}
