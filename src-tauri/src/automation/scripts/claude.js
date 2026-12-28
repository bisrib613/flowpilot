(action, data) => {
    const visible = el => {
        if (!el || !el.getClientRects || !el.getClientRects().length) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none' && !el.closest('[aria-hidden="true"], [inert]');
    };

    const findInput = () => {
        const candidates = [
            ...document.querySelectorAll('[data-testid="chat-input"]'),
            ...document.querySelectorAll('div.ProseMirror[aria-label="Write your prompt to Claude"]')
        ];
        for (const el of candidates) {
            if (!el || !visible(el)) continue;
            if (el.getAttribute('contenteditable') === 'false' || el.disabled) continue;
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

    const assistantMessages = () => [...document.querySelectorAll('[data-testid="assistant-message"]')];

    const latestAssistantMessage = () => {
        const msgs = assistantMessages();
        return msgs.length ? msgs[msgs.length - 1] : null;
    };

    const streamingState = msgEl => {
        if (!msgEl) return null;
        return msgEl.getAttribute('data-is-streaming')
            ?? msgEl.closest('[data-is-streaming]')?.getAttribute('data-is-streaming')
            ?? msgEl.querySelector('[data-is-streaming]')?.getAttribute('data-is-streaming');
    };

    const stopButtonVisible = () =>
        [...document.querySelectorAll('button[aria-label*="Stop" i], button[data-testid="stop-button"]')].some(visible);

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
        if (location.hostname !== 'claude.ai' && location.hostname !== 'www.claude.ai') {
            return true;
        }
        if (/^\/(?:login|logout|auth)(?:\/|$)/.test(location.pathname)) {
            return true;
        }
        if (!findInput()) {
            const googleBtn = document.querySelector('[data-testid="login-with-google"]');
            if (googleBtn && visible(googleBtn)) return true;
            const buttons = [...document.querySelectorAll('button, a, [role="button"]')].filter(visible);
            const hasAuthBtn = buttons.some(node => {
                const label = (node.getAttribute('aria-label') || node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
                return /^(?:continue with google|sign in|log in)$/i.test(label);
            });
            if (hasAuthBtn) return true;
        }
        return false;
    };

    const detectAlertError = () => {
        const selectors = [
            '[role="alert"]',
            '[data-testid*="rate-limit"]',
            '[data-testid*="limit-banner"]',
            '[data-testid*="error"]',
            '.text-danger-100',
            '.text-danger-000'
        ];
        const nodes = [...document.querySelectorAll(selectors.join(','))].filter(visible);
        for (const node of nodes) {
            if (node.closest('[data-testid="assistant-message"]')) continue;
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
            'exceeded your message limit',
            'you have exceeded your',
            "you've reached your",
            'you have reached your',
            'message limit reached',
            'session limit reached',
            'usage limit reached',
            'weekly limit reached',
            '5-hour limit reached',
            'out of free messages',
            'out of messages',
            'limit will reset',
            'limit resets',
            'too many requests',
            'rate limit',
            'rate_limit_error',
            '429 too many requests',
            'unexpected capacity constraints',
            'overloaded_error'
        ].some(n => low.includes(n)) || /(?:hit|reached|exceeded) your [^.]{0,40}limit\b/.test(low);
    };

    // Claude's limit is found by its sentence, outside the composer, the messages and the chat list, or by the limit
    // dialog and the banner's Upgrade link, which are the same in every language. The composer stays usable, so its presence says nothing.
    const limitNotice = () => {
        const skip = '[contenteditable="true"], textarea, script, style, nav, aside, [hidden], [data-testid="user-message"], [data-testid="assistant-message"]';
        let out = '';
        const walk = el => {
            for (const n of el.childNodes) {
                if (n.nodeType === Node.TEXT_NODE) { out += n.nodeValue; continue; }
                if (n.nodeType !== Node.ELEMENT_NODE || n.matches(skip)) continue;
                const block = !/^(?:A|B|I|EM|STRONG|SPAN|U|TIME)$/.test(n.tagName);
                if (block) out += '\n';
                walk(n);
                if (block) out += '\n';
            }
        };
        if (document.body) walk(document.body);
        const line = out.replace(/\(opens in [^)]*\)/gi, '').replace(/\u2019/g, "'").split('\n')
            .map(s => s.replace(/\s+/g, ' ').trim())
            .find(s => /out of (?:free )?messages|(?:hit|reached|exceeded) your [^.]{0,40}limit\b|(?:usage|message|session|weekly|5-hour) limit reached/i.test(s) && isRateLimitText(s));
        if (line) return line.slice(0, 200);
        const mark = document.querySelector('[data-perf-overlay="message_limit_modal"], a[href*="/upgrade"][href*="from=ratelimit"]');
        if (!mark) return null;
        let near = mark;
        for (let i = 0; i < 8 && near.parentElement && near.textContent.trim().length < 30; i++) near = near.parentElement;
        const said = near.textContent.replace(/\s+/g, ' ').trim();
        return /approaching|remaining|\bleft\b/i.test(said) ? null : `Message limit reached: ${said}`.slice(0, 200);
    };

    const findSubmitButton = () => {
        const input = findInput();
        const scope = input?.closest('form, fieldset') || document;
        const candidates = [
            ...scope.querySelectorAll('button[aria-label="Send message" i]'),
            ...scope.querySelectorAll('button[aria-label="Send Message" i]'),
            ...scope.querySelectorAll('button[data-testid="send-button"]'),
            ...scope.querySelectorAll('button[type="submit"]')
        ];
        for (const btn of candidates) {
            if (!visible(btn)) continue;
            if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
            if (/stop/i.test(btn.getAttribute('aria-label') || '')) continue;
            return btn;
        }
        return null;
    };

    const extractLanguage = codeEl => {
        const sources = [codeEl.className || '', codeEl.closest('pre')?.className || ''];
        for (const cls of sources) {
            if (typeof cls !== 'string') continue;
            const m = cls.match(/(?:^|\s)language-([^\s]+)/);
            if (m && m[1]) return m[1].trim();
        }
        const dataLang = codeEl.getAttribute('data-language') || codeEl.closest('[data-language]')?.getAttribute('data-language');
        return (dataLang || '').trim();
    };

    const extractCodeBlocks = msgEl => {
        if (!msgEl) return [];
        const nodes = [...msgEl.querySelectorAll('pre.code-block__code code')];
        return nodes.map(el => ({
            language: extractLanguage(el),
            code: (el.innerText ?? el.textContent ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
        }));
    };

    const findMessageCopyButton = msgEl => {
        if (!msgEl) return null;
        const isActionCopyBtn = btn => {
            if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
            if (btn.closest('pre, .code-block__code')) return false;
            const testId = btn.getAttribute('data-testid') || '';
            if (testId === 'action-bar-copy') return true;
            const aria = (btn.getAttribute('aria-label') || '').trim();
            return /^(?:Copy|Copy response|Copy message)$/i.test(aria);
        };
        let cur = msgEl;
        for (let depth = 0; depth < 7 && cur && cur !== document.body && cur.tagName !== 'MAIN'; depth++, cur = cur.parentElement) {
            if (cur.querySelectorAll('[data-testid="assistant-message"]').length > 1) break;
            const byTestId = [...cur.querySelectorAll('button[data-testid="action-bar-copy"]')].filter(isActionCopyBtn);
            if (byTestId.length) return byTestId[byTestId.length - 1];
            const byAria = [...cur.querySelectorAll('button[aria-label]')].filter(isActionCopyBtn);
            if (byAria.length) return byAria[byAria.length - 1];
        }
        return null;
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

    const serializeClaudeToMarkdown = msgEl => {
        if (!msgEl) return '';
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

            const codeBlock = node.matches?.('pre.code-block__code code')
                ? node
                : node.querySelector?.('pre.code-block__code code');
            if (codeBlock && (tag === 'PRE' || node.classList?.contains?.('code-block') || node.matches?.('[class*="code-block"]'))) {
                return fenced(extractLanguage(codeBlock), codeBlock.innerText ?? codeBlock.textContent ?? '');
            }
            if (tag === 'DIV' && !node.matches?.('[data-testid="assistant-message"], [data-cds="Prose"]')) {
                const blocks = node.querySelectorAll?.('pre.code-block__code code') || [];
                if (blocks.length === 1 && !node.querySelector('p, h1, h2, h3, h4, h5, h6, ul, ol, blockquote, table')) {
                    const codeText = blocks[0].innerText ?? blocks[0].textContent ?? '';
                    const totalLen = (node.innerText ?? node.textContent ?? '').length;
                    if (totalLen - codeText.length <= 48) {
                        return fenced(extractLanguage(blocks[0]), codeText);
                    }
                }
            }
            if (tag === 'PRE') {
                const codeEl = node.querySelector('code');
                return fenced(codeEl ? extractLanguage(codeEl) : '', (codeEl || node).innerText ?? (codeEl || node).textContent ?? '');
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

        const proseRoots = [...msgEl.querySelectorAll('[data-cds="Prose"]')].filter(visible);
        if (proseRoots.length === 1 && !msgEl.querySelector('pre.code-block__code')) {
            return walk(proseRoots[0]).replace(/\n{3,}/g, '\n\n').trim();
        }
        return walk(proseRoots.length === 1 && proseRoots[0].contains(msgEl.querySelector('pre.code-block__code')) ? proseRoots[0] : msgEl)
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    };

    const messageText = msgEl => {
        if (!msgEl) return '';
        const proseRoots = [...msgEl.querySelectorAll('[data-cds="Prose"]')].filter(visible);
        if (proseRoots.length) {
            const joined = proseRoots.map(p => (p.innerText || '').trim()).filter(Boolean).join('\n\n');
            if (joined) return joined;
        }
        return (msgEl.innerText || '').trim();
    };

    switch (action) {
        case 'session': {
            if (hasCaptchaChallenge()) {
                return { status: 'captcha-blocked', error: 'Claude verification challenge (CAPTCHA / Cloudflare) detected; complete it manually in the profile window.' };
            }
            if (isLoginRequired()) {
                return { status: 'login-required' };
            }
            const bodyTxt = (document.body?.innerText || '').toLowerCase();
            if ((bodyTxt.includes('conversation not found') || bodyTxt.includes('chat not found')) && !findInput()) {
                return { status: 'conversation-not-found' };
            }
            const alertErr = detectAlertError();
            if (alertErr && isRateLimitText(alertErr) && !findInput()) {
                return { status: 'rate-limited', error: alertErr };
            }
            const notice = limitNotice();
            if (notice) return { status: 'rate-limited', error: notice };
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
        case 'clearInput': return (async () => {
            const input = findInput();
            if (!input) return false;
            // Claude restores an unsent draft: its text and its attachments
            const text = () => (input.innerText || input.textContent || '').trim();
            const pasted = () => [...document.querySelectorAll('button[aria-label]')].filter(b => /^remove (?:pasted text\b|.*\.(?:jpe?g|png|webp|gif|pdf|txt)\b)/i.test(b.getAttribute('aria-label') || ''));
            // a long draft goes in steps: only the part on screen is in the page
            for (let i = 0; i < 60 && (text() || pasted().length); i++) {
                if (text()) {
                    input.focus();
                    getSelection().selectAllChildren(input);
                    await new Promise(r => setTimeout(r, 60));
                    document.execCommand('delete');
                }
                pasted()[0]?.click();
                await new Promise(r => setTimeout(r, 100));
            }
            return !text() && !pasted().length;
        })();
        // Inserted, not pasted: Claude turns a long paste into an attachment and leaves the composer empty.
        case 'pasteText': return (async () => {
            const input = findInput();
            if (!input || typeof data !== 'string' || !data) return false;
            const text = () => (input.innerText || input.textContent || '').trim().length;
            const before = text();
            input.focus();
            document.execCommand('insertText', false, data);
            for (let i = 0; i < 30; i++) {
                if (text() > before) return true;
                await new Promise(r => setTimeout(r, 100));
            }
            return false;
        })();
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
            const msgs = assistantMessages();
            const last = msgs.length ? msgs[msgs.length - 1] : null;
            const txt = messageText(last);
            return {
                count: msgs.length,
                signature: last ? `${msgs.length}:${txt.length}:${txt}` : ''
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
            // with the upgrade dialog open, Enter would press one of its buttons
            if (stopButtonVisible() || limitNotice()) return false;
            const input = findInput();
            return !!(input && (input.innerText || input.textContent || '').trim().length > 0);
        }
        case 'pollCompletion': {
            if (hasCaptchaChallenge()) {
                return { status: 'captcha-blocked', error: 'Claude verification challenge detected' };
            }
            if (isLoginRequired()) {
                return { status: 'login-required' };
            }
            const alertErr = detectAlertError();
            if (alertErr && isRateLimitText(alertErr)) {
                return { status: 'rate-limited', error: alertErr };
            }

            const msgs = assistantMessages();
            const last = latestAssistantMessage();
            const txt = messageText(last);
            const sig = last ? `${msgs.length}:${txt.length}:${txt}` : '';
            const baselineCount = typeof data?.count === 'number' ? data.count : 0;
            const baselineSig = typeof data?.signature === 'string' ? data.signature : '';
            const changed = msgs.length > baselineCount || (!!last && sig !== baselineSig);

            if (!changed) {
                const notice = stopButtonVisible() ? null : limitNotice();
                if (notice) return { status: 'rate-limited', error: notice };
                if (alertErr) return { status: 'error', error: alertErr };
                return { status: 'waiting' };
            }

            const streaming = streamingState(last);
            if (streaming !== 'false' || stopButtonVisible()) {
                return { status: 'streaming' };
            }
            if (!txt) {
                if (alertErr) return { status: 'error', error: alertErr };
                return { status: 'waiting' };
            }
            if ((alertErr || last?.querySelector?.('[data-testid*="error"], .text-danger-100, .text-danger-000')) && isRateLimitText(txt)) {
                return { status: 'rate-limited', error: txt };
            }
            // out of messages also comes as a short normal answer, with the banner or the dialog next to it
            const said = txt.length < 300 && isRateLimitText(txt.replace(/\u2019/g, "'")) ? limitNotice() : null;
            if (said) return { status: 'rate-limited', error: said };
            return {
                status: 'complete',
                signature: sig
            };
        }
        case 'extract': {
            return (async () => {
                const msgEl = latestAssistantMessage();
                const codeBlocks = extractCodeBlocks(msgEl);
                const text = messageText(msgEl);
                let copyBtn = findMessageCopyButton(msgEl);
                if (!copyBtn) {
                    await new Promise(r => setTimeout(r, 150));
                    copyBtn = findMessageCopyButton(msgEl);
                }
                const copiedMarkdown = copyBtn ? await captureCopyButtonMarkdown(copyBtn) : null;
                const domMarkdown = serializeClaudeToMarkdown(msgEl);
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
