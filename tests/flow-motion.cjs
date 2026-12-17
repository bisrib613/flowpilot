const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class MockEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
  }
}

function makeEl(tag, attrs = {}, text = '', children = []) {
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    attributes: { ...attrs },
    className: attrs.class || '',
    innerText: text,
    textContent: text,
    disabled: attrs.disabled === true || attrs.disabled === 'true' || 'disabled' in attrs,
    isConnected: true,
    value: attrs.value || '',
    children: [...children],
    parentElement: null,
    get childNodes() {
      if (this.children.length > 0) return this.children;
      return this.innerText ? [{ nodeType: 3, nodeValue: this.innerText }] : [];
    },
    getAttribute(k) { return this.attributes[k] ?? null; },
    setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'class') this.className = String(v); },
    hasAttribute(k) { return k in this.attributes; },
    removeAttribute(k) { delete this.attributes[k]; },
    getClientRects() { return [{}]; },
    getBoundingClientRect() { return { left: 10, top: 10, right: 100, bottom: 50, width: 90, height: 40 }; },
    scrollIntoView() {},
    focus() {
      if (el._env?.document) el._env.document.activeElement = el;
    },
    click() {
      if (el._env) el._env.events.push({ type: 'click', target: el });
    },
    dispatchEvent(event) {
      if (el._env) el._env.events.push({ type: event.type, target: el });
      const list = el._listeners?.[event.type] || [];
      for (const cb of list) cb(event);
    },
    addEventListener(type, cb) {
      if (!el._listeners) el._listeners = {};
      if (!el._listeners[type]) el._listeners[type] = [];
      el._listeners[type].push(cb);
    },
    matches(selector) {
      return matchesSimple(this, selector);
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.matches && cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    classList: {
      classes: new Set((attrs.class || '').split(/\s+/).filter(Boolean)),
      contains(c) { return this.classes.has(c); },
      add(c) { this.classes.add(c); },
      remove(c) { this.classes.delete(c); }
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      const result = [];
      function walk(node) {
        for (const child of node.children) {
          child.parentElement = node;
          if (matchesSimple(child, selector)) result.push(child);
          walk(child);
        }
      }
      walk(el);
      return result;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentElement;
      }
      return false;
    }
  };
  for (const child of children) {
    child.parentElement = el;
  }
  return el;
}

function splitTopLevelCommas(selector) {
  const parts = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(selector.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = selector.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function tokenizePart(part) {
  const items = [];
  let i = 0;
  while (i < part.length) {
    while (i < part.length && /\s/.test(part[i])) i++;
    if (i >= part.length) break;
    let combinator = ' ';
    if (part[i] === '>') {
      combinator = '>';
      i++;
      while (i < part.length && /\s/.test(part[i])) i++;
    }
    let start = i, depth = 0, quote = '';
    while (i < part.length) {
      const ch = part[i];
      if (quote) { if (ch === quote) quote = ''; i++; continue; }
      if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
      if (ch === '(' || ch === '[') { depth++; i++; continue; }
      if (ch === ')' || ch === ']') { depth = Math.max(0, depth - 1); i++; continue; }
      if (depth === 0 && (/\s/.test(ch) || ch === '>')) break;
      i++;
    }
    const compound = part.slice(start, i).trim();
    if (compound) items.push({ combinator: items.length === 0 ? null : combinator, compound });
  }
  return items;
}

function matchesCompound(node, compound) {
  if (!node || !node.tagName) return false;
  let rest = compound;
  const notMatches = [];
  const hasMatches = [];
  rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => { notMatches.push(inner.trim()); return ''; });
  rest = rest.replace(/:has\(([^)]+)\)/g, (_, inner) => { hasMatches.push(inner.trim()); return ''; });
  rest = rest.replace(/:nth-child\((\d+)\)/g, () => '');

  const attrMatches = [];
  rest = rest.replace(/\[([^\]=*~^$|]+)(?:(\*?=)(?:"([^"]*)"(\s+i)?|([^\]]+)))?\]/g, (_, name, op, qVal, flag, uVal) => {
    attrMatches.push({ name: name.trim(), op: op || null, val: qVal ?? uVal ?? null, ci: !!flag });
    return '';
  });

  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (node.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  for (const idMatch of rest.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (node.getAttribute('id') !== idMatch[1]) return false;
  }
  for (const clsMatch of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!node.classList?.contains(clsMatch[1])) return false;
  }
  for (const attr of attrMatches) {
    const actual = node.getAttribute(attr.name);
    if (!attr.op) {
      if (!node.hasAttribute(attr.name)) return false;
    } else {
      if (actual === null) return false;
      const a = attr.ci ? actual.toLowerCase() : actual;
      const b = attr.ci ? (attr.val || '').toLowerCase() : (attr.val || '');
      if (attr.op === '*=') { if (!a.includes(b)) return false; }
      else if (a !== b) return false;
    }
  }
  for (const n of notMatches) {
    if (matchesCompound(node, n)) return false;
  }
  for (const h of hasMatches) {
    if (!node.querySelector(h)) return false;
  }
  return true;
}

function matchesSimple(node, selector) {
  return splitTopLevelCommas(selector).some(part => {
    const chain = tokenizePart(part);
    if (chain.length === 0) return false;
    if (!matchesCompound(node, chain[chain.length - 1].compound)) return false;
    let cur = node;
    for (let idx = chain.length - 2; idx >= 0; idx--) {
      const { compound } = chain[idx];
      const comb = chain[idx + 1].combinator;
      if (comb === '>') {
        cur = cur.parentElement;
        if (!cur || !matchesCompound(cur, compound)) return false;
      } else {
        cur = cur.parentElement;
        while (cur && !matchesCompound(cur, compound)) {
          cur = cur.parentElement;
        }
        if (!cur) return false;
      }
    }
    return true;
  });
}

function createEnvironment(elements = []) {
  const root = makeEl('div', {}, '', elements);
  const events = [];
  const document = {
    activeElement: null,
    visibilityState: 'visible',
    hasFocus: () => true,
    querySelector(sel) {
      if (matchesSimple(root, sel)) return root;
      return root.querySelector(sel);
    },
    querySelectorAll(sel) {
      const list = root.querySelectorAll(sel);
      if (matchesSimple(root, sel)) list.unshift(root);
      return list;
    },
    elementFromPoint() { return null; }
  };
  const env = { events, document };

  function tagEnv(node) {
    node._env = env;
    for (const child of node.children) tagEnv(child);
  }
  tagEnv(root);

  const script = fs.readFileSync('src-tauri/src/automation/flow.js', 'utf8');
  const run = vm.runInNewContext('(' + script + ')', {
    document,
    location: { pathname: '/project/abc', href: 'https://flow.google.com/project/abc', origin: 'https://flow.google.com' },
    window: {},
    WeakSet,
    URL,
    Map,
    Set,
    Uint8Array,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    innerWidth: 1280,
    innerHeight: 800,
    HTMLInputElement: { prototype: { value: '' } },
    Event: MockEvent,
    MouseEvent: MockEvent
  });

  return { run, document, events };
}

test('flow.js: mode handles videocam, crop aspect ratios and safe chrome_extension no-op', () => {
  const videocamIcon = makeEl('mat-icon', {}, 'videocam');
  const videocamBtn = makeEl('button', { 'role': 'button', 'aria-pressed': 'false' }, '', [videocamIcon]);

  const cropIcon = makeEl('mat-icon', {}, 'crop_9_16');
  const cropBtn = makeEl('button', { 'role': 'button', 'aria-checked': 'true' }, '', [cropIcon]);

  const settings = makeEl('flow-prompt-box-settings', {}, '', [videocamBtn, cropBtn]);
  const env = createEnvironment([settings]);

  // videocam button is clicked
  assert.equal(env.run('mode', 'videocam'), true);
  assert.equal(env.events.length, 1);

  // crop_9_16 is already checked -> returns true without redundant click
  assert.equal(env.run('mode', 'crop_9_16'), true);
  assert.equal(env.events.length, 1);

  // chrome_extension returns true safely without throwing or timing out
  assert.equal(env.run('mode', 'chrome_extension'), true);
});

test('flow.js: modelMenu and model match Omni 1.2 Flash and versions flexibly', () => {
  const menuTrigger = makeEl('button', { class: 'mat-mdc-menu-trigger' }, 'Model');
  const settings = makeEl('flow-prompt-box-settings', {}, '', [menuTrigger]);

  const label12 = makeEl('div', { class: 'label' }, 'Omni 1.2 Flash (Recommended)');
  const itemBtn = makeEl('button', { 'mat-menu-item': '' }, '', [label12]);
  const menuItem = makeEl('flow-menu-item', {}, '', [itemBtn]);

  const env = createEnvironment([settings, menuItem]);

  // Menu item already exists and is visible -> returns true
  assert.equal(env.run('modelMenu', 'Omni 1.2 Flash'), true);

  // model action finds the matching button and clicks it
  assert.equal(env.run('model', 'Omni 1.2 Flash'), true);
  assert.equal(env.events.length, 1);
  assert.equal(env.events[0].target, itemBtn);
});

test('flow.js: duration sets slider range input with input/change events for Omni 1.2', () => {
  const slider = makeEl('input', { type: 'range', value: '5', 'aria-label': 'Duration' });
  const settings = makeEl('flow-prompt-box-settings', {}, '', [slider]);
  const env = createEnvironment([settings]);

  const result = env.run('duration', 10);
  assert.equal(result, true);
  assert.equal(slider.value, '10');
  const dispatched = env.events.map(e => e.type);
  assert.ok(dispatched.includes('input'));
  assert.ok(dispatched.includes('change'));
});

test('flow.js: duration correctly translates seconds into indexed MDC slider (0..7 -> 3s..10s)', () => {
  const mdcSlider = makeEl('input', { type: 'range', min: '0', max: '7', value: '1', 'aria-label': 'Length' });
  const settings = makeEl('flow-prompt-box-settings', {}, '', [mdcSlider]);
  const env = createEnvironment([settings]);

  // 10 seconds -> value 7 (10 - 3)
  const res10 = env.run('duration', 10);
  assert.equal(res10, true);
  assert.equal(mdcSlider.value, '7');

  // 5 seconds -> value 2 (5 - 3)
  const res5 = env.run('duration', 5);
  assert.equal(res5, true);
  assert.equal(mdcSlider.value, '2');
});

test('flow.js: duration falls back to toggle buttons when slider is not present', () => {
  const toggleText10 = makeEl('span', { class: 'toggle-text' }, '10s');
  const btn10 = makeEl('button', { role: 'radio', 'aria-checked': 'false' }, '', [toggleText10]);
  const toggle10 = makeEl('mat-button-toggle', {}, '', [btn10, toggleText10]);

  const settings = makeEl('flow-prompt-box-settings', {}, '', [
    makeEl('flow-toggles', {}, '', [toggle10])
  ]);
  const env = createEnvironment([settings]);

  const result = env.run('duration', 10);
  assert.equal(result, null); // clicked, awaiting checked state on next poll
  assert.equal(env.events.length, 1);
  assert.equal(env.events[0].target, btn10);

  // Once checked:
  btn10.setAttribute('aria-checked', 'true');
  assert.equal(env.run('duration', 10), true);
});

test('flow.js: duration finds discrete even toggle buttons (e.g. 6s) for Omni 1.1', () => {
  const toggleText6 = makeEl('span', { class: 'toggle-text' }, '6 detik');
  const btn6 = makeEl('button', { role: 'radio', 'aria-checked': 'false' }, '', [toggleText6]);
  const toggle6 = makeEl('mat-button-toggle', {}, '', [btn6, toggleText6]);

  const settings = makeEl('flow-prompt-box-settings', {}, '', [
    makeEl('flow-toggles', {}, '', [toggle6])
  ]);
  const env = createEnvironment([settings]);

  const result = env.run('duration', 6);
  assert.equal(result, null);
  assert.equal(env.events.length, 1);
  assert.equal(env.events[0].target, btn6);

  btn6.setAttribute('aria-checked', 'true');
  assert.equal(env.run('duration', 6), true);
});

test('flow.js: outputCount returns true when default is 1 or clicks toggle', () => {
  // Case 1: No toggle present -> target 1 defaults to true
  const settings1 = makeEl('flow-prompt-box-settings', {}, '', []);
  const env1 = createEnvironment([settings1]);
  assert.equal(env1.run('outputCount', 1), true);

  // Case 2: Toggles present -> clicks x1 button
  const textX1 = makeEl('span', { class: 'toggle-text' }, 'x1');
  const btnX1 = makeEl('button', { role: 'radio', 'aria-checked': 'false' }, '', [textX1]);
  const toggleX1 = makeEl('mat-button-toggle', {}, '', [btnX1, textX1]);
  const settings2 = makeEl('flow-prompt-box-settings', {}, '', [
    makeEl('flow-toggles', {}, '', [toggleX1])
  ]);
  const env2 = createEnvironment([settings2]);
  assert.equal(env2.run('outputCount', 1), null);
  assert.equal(env2.events.length, 1);
});

test('flow.js: generationCost parses credit cost from settings elements', () => {
  const costSpan = makeEl('span', {}, '30 credits');
  const settings = makeEl('flow-prompt-box-settings', {}, '', [costSpan]);
  const env = createEnvironment([settings]);
  assert.equal(env.run('generationCost', null), 30);
});

test('flow.js: uploadMenuReady recognizes menu panel, upload item, or consent dialog', () => {
  // Test 1: Upload consent dialog
  const consentDialog = makeEl('flow-upload-consent-dialog', {});
  const env1 = createEnvironment([consentDialog]);
  assert.equal(env1.run('uploadMenuReady', null), true);

  // Test 2: mat-mdc-menu-panel
  const panel = makeEl('div', { class: 'mat-mdc-menu-panel add-menu flow-menu-panel' });
  const env2 = createEnvironment([panel]);
  assert.equal(env2.run('uploadMenuReady', null), true);

  // Test 3: Upload button inside menu
  const uploadBtn = makeEl('button', { role: 'menuitem', 'aria-label': 'Upload' }, 'Upload');
  const env3 = createEnvironment([uploadBtn]);
  assert.equal(env3.run('uploadMenuReady', null), true);
});

test('flow.js: addTarget detects alreadyOpen and avoids re-clicking add button', () => {
  const headerBtn = makeEl('button', { 'aria-label': 'Add media menu', 'aria-expanded': 'true' });
  const panel = makeEl('div', { class: 'mat-mdc-menu-panel' });
  const env = createEnvironment([headerBtn, panel]);
  const result = env.run('addTarget', null);
  assert.equal(result?.alreadyOpen, true);
  assert.equal(result?.x, 0);
  assert.equal(result?.y, 0);
});

test('flow.js: addTarget returns button coordinates when menu is closed', () => {
  const headerBtn = makeEl('button', { 'aria-label': 'Add media menu', 'aria-expanded': 'false' });
  headerBtn.getBoundingClientRect = () => ({ left: 737, top: 18, width: 40, height: 40 });
  const env = createEnvironment([headerBtn]);
  const result = env.run('addTarget', null);
  assert.equal(result?.x, 757);
  assert.equal(result?.y, 38);
});

test('flow.js: focusUpload and uploadPointerFallback handle upload candidate', () => {
  const uploadText = makeEl('span', { class: 'label' }, 'Upload');
  const uploadBtn = makeEl('button', { role: 'menuitem', class: 'mat-mdc-menu-item' }, 'Upload', [uploadText]);
  uploadBtn.getBoundingClientRect = () => ({ left: 737, top: 58, width: 191, height: 48 });
  const panel = makeEl('div', { class: 'mat-mdc-menu-panel' }, '', [uploadBtn]);

  const env = createEnvironment([panel]);
  assert.equal(env.run('focusUpload', null), true);

  const fallback = env.run('uploadPointerFallback', null);
  assert.ok(fallback && fallback.x > 0 && fallback.y > 0);
});

test('flow.js: approveConsent automatically clicks "I agree, do not show again"', () => {
  const cancelBtn = makeEl('button', {}, 'Cancel');
  const agreeBtn = makeEl('button', {}, 'I agree');
  const doNotShowBtn = makeEl('button', {}, 'I agree, do not show again');
  doNotShowBtn.getBoundingClientRect = () => ({ left: 500, top: 400, width: 180, height: 40 });

  const dialog = makeEl('flow-upload-consent-dialog', {}, '', [cancelBtn, doNotShowBtn, agreeBtn]);
  const env = createEnvironment([dialog]);

  const result = env.run('approveConsent', null);
  assert.ok(result);
  // Verify click was dispatched on doNotShowBtn
  assert.equal(env.events.some(e => e.type === 'click' && e.target === doNotShowBtn), true);
});

test('flow.js: assetExists recognizes ready video tile by poster image and absence of spinner', () => {
  const img = makeEl('img', { src: 'blob:https://flow.google.com/123' });
  img.complete = true;
  img.naturalWidth = 1280;
  const tile = makeEl('flow-grid-tile-container', { title: 'motion-59f04309d27b4cb19069e68bca6a855b-00000.mp4' }, '', [img]);
  const env = createEnvironment([tile]);

  const res = env.run('assetExists', {
    names: ['motion-59f04309d27b4cb19069e68bca6a855b-00000.mp4', 'motion-59f04309d27b4cb19069e68bca6a855b-00000'],
    kind: 'video'
  });
  assert.equal(res, 'motion-59f04309d27b4cb19069e68bca6a855b-00000.mp4');
});

test('flow.js: assetExists returns processing when tile has active progress spinner', () => {
  const img = makeEl('img', { src: 'blob:https://flow.google.com/123' });
  img.complete = true;
  img.naturalWidth = 1280;
  const spinner = makeEl('mat-progress-spinner', {});
  const tile = makeEl('flow-grid-tile-container', { title: 'motion-59f04309d27b4cb19069e68bca6a855b-00000.mp4' }, '', [img, spinner]);
  const env = createEnvironment([tile]);

  const res = env.run('assetExists', {
    names: ['motion-59f04309d27b4cb19069e68bca6a855b-00000.mp4', 'motion-59f04309d27b4cb19069e68bca6a855b-00000'],
    kind: 'video'
  });
  assert.equal(res, 'processing');
});

test('flow.js: mentionSelect matches truncated labels with middle dot and clicks Add to prompt', () => {
  const searchInput = makeEl('input', { id: 'add-menu-input', 'aria-label': 'Search assets' });
  const optText = makeEl('span', {}, 'motion-59f04309d27b4cb19069e68… · Video');
  const option = makeEl('div', { role: 'option', 'aria-label': 'motion-59f04309d27b4cb19069e68… Video' }, '', [optText]);
  const addBtn = makeEl('button', { class: 'detail-add-to-prompt-btn', 'aria-label': 'Add to prompt' });

  const overlay = makeEl('div', { class: 'cdk-overlay-pane' }, '', [searchInput, option, addBtn]);
  const env = createEnvironment([overlay]);

  const res = env.run('mentionSelect', ['motion-59f04309d27b4cb19069e68bca6a855b-00000.mp4', 'motion-59f04309d27b4cb19069e68bca6a855b-00000']);
  assert.ok(res);
  // Verify both option and Add to prompt button were clicked
  assert.equal(env.events.some(e => e.type === 'click' && e.target === option), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === addBtn), true);
});

test('flow.js: mentionAttached recognizes mention chip matching truncated reference', () => {
  const chip = makeEl('span', { 'contenteditable': 'false' }, '@motion-59f04309d27b4cb19069e68…');
  const editor = makeEl('div', { class: 'ProseMirror', 'contenteditable': 'true' }, '', [chip]);
  const wrapper = makeEl('flow-rich-text-editor', {}, '', [editor]);
  const env = createEnvironment([wrapper]);

  const attached = env.run('mentionAttached', {
    names: ['motion-59f04309d27b4cb19069e68bca6a855b-00000.mp4', 'motion-59f04309d27b4cb19069e68bca6a855b-00000'],
    count: 1
  });
  assert.equal(attached, true);
});

test('flow.js: assetProgress reports ready when asset is fully loaded', () => {
  const img = makeEl('img', { src: 'blob:https://flow.google.com/123' });
  img.complete = true;
  img.naturalWidth = 1280;
  const tile = makeEl('flow-grid-tile-container', { title: 'motion-test.mp4' }, '', [img]);
  const env = createEnvironment([tile]);

  const prog = env.run('assetProgress', {
    names: ['motion-test.mp4', 'motion-test'],
    kind: 'video'
  });
  assert.equal(prog.status, 'ready');
  assert.equal(prog.percent, 100);
});

test('flow.js: assetProgress extracts percentage when tile contains percentage text', () => {
  const pctEl = makeEl('span', { class: 'loading-percentage' }, '47%');
  const spinner = makeEl('mat-progress-spinner', {});
  const tile = makeEl('flow-grid-tile-container', { title: 'motion-test.mp4' }, '', [pctEl, spinner]);
  const env = createEnvironment([tile]);

  const prog = env.run('assetProgress', {
    names: ['motion-test.mp4', 'motion-test'],
    kind: 'video'
  });
  assert.equal(prog.status, 'processing');
  assert.equal(prog.percent, 47);
});

test('flow.js: approveConsent clicks "I agree, do not show again" inside role=dialog with Rights to use this video', () => {
  const title = makeEl('h2', {}, 'Rights to use this video');
  const cancelBtn = makeEl('button', {}, 'Cancel');
  const doNotShowBtn = makeEl('button', {}, 'I agree, do not show again');
  doNotShowBtn.getBoundingClientRect = () => ({ left: 600, top: 450, width: 200, height: 40 });
  const agreeBtn = makeEl('button', {}, 'I agree');
  const dialog = makeEl('div', { role: 'dialog' }, '', [title, cancelBtn, doNotShowBtn, agreeBtn]);
  const env = createEnvironment([dialog]);

  const res = env.run('approveConsent', null);
  assert.ok(res);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === doNotShowBtn), true);
});

test('flow.js: assetReady ignores video scrubber progress-bar and recognizes ready flow-video-tile with img thumbnail and play icon', () => {
  const img = makeEl('img', { class: 'thumbnail', src: 'https://flow.google.com/asb/thumb123.jpg' });
  img.complete = true;
  img.naturalWidth = 1280;
  const playIcon = makeEl('mat-icon', { class: 'google-symbols' }, 'play_circle');
  const scrubber = makeEl('div', { class: 'progress-bar' });
  const videoTile = makeEl('flow-video-tile', {}, '', [img, playIcon, scrubber]);
  const tile = makeEl('flow-grid-tile-container', { 'aria-label': 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4' }, '', [videoTile]);
  const env = createEnvironment([tile]);

  const res = env.run('assetExists', {
    names: ['motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4', 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000'],
    kind: 'video'
  });
  assert.equal(res, 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4');

  const prog = env.run('assetProgress', {
    names: ['motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4', 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000'],
    kind: 'video'
  });
  assert.equal(prog.status, 'ready');
  assert.equal(prog.percent, 100);
});

test('flow.js: mentionAttached recognizes ingredient chip in flow-ingredient-bar for video and image references', () => {
  const videoIcon = makeEl('mat-icon', { class: 'type-badge google-symbols' }, 'videocam');
  const videoImg = makeEl('img', { alt: 'Video ingredient image', class: 'chip-image', src: 'https://flow.google.com/asb/thumb-video' });
  const videoBtn = makeEl('button', { class: 'chip-container', 'aria-label': 'Ingredient' }, '', [videoImg, videoIcon]);
  const videoChip = makeEl('flow-video-ingredient-chip', {}, '', [videoBtn]);
  const videoWrapper = makeEl('flow-ingredient-chip', { class: 'reference-ingredient-chip' }, '', [videoChip]);

  const editor = makeEl('div', { class: 'ProseMirror', 'contenteditable': 'true' });
  const editorWrapper = makeEl('flow-rich-text-editor', {}, '', [editor]);
  const bar = makeEl('flow-ingredient-bar', {}, '', [videoWrapper]);
  const promptBox = makeEl('flow-base-prompt-box', {}, '', [bar, editorWrapper]);
  const env = createEnvironment([promptBox]);

  // Video attached check should pass
  const videoAttached = env.run('mentionAttached', {
    names: ['motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4', 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000'],
    count: 1
  });
  assert.equal(videoAttached, true);

  // Image attached check should NOT pass yet (no image chip in bar)
  const imageAttachedBefore = env.run('mentionAttached', {
    names: ['character-a4cc4f1e19fb4f11ab4cc189dee88275.png', 'character-a4cc4f1e19fb4f11ab4cc189dee88275'],
    count: 1
  });
  assert.equal(imageAttachedBefore, false);

  // Now add image chip to bar
  const imageImg = makeEl('img', { alt: 'Image ingredient image', class: 'chip-image', src: 'https://flow.google.com/asb/thumb-img' });
  const imageBtn = makeEl('button', { class: 'chip-container', 'aria-label': 'Ingredient' }, '', [imageImg]);
  const imageChip = makeEl('flow-image-ingredient-chip', {}, '', [imageBtn]);
  const imageWrapper = makeEl('flow-ingredient-chip', { class: 'reference-ingredient-chip' }, '', [imageChip]);
  bar.children.push(imageWrapper);
  imageWrapper.parentElement = bar;

  // Now image attached check should pass
  const imageAttachedAfter = env.run('mentionAttached', {
    names: ['character-a4cc4f1e19fb4f11ab4cc189dee88275.png', 'character-a4cc4f1e19fb4f11ab4cc189dee88275'],
    count: 1
  });
  assert.equal(imageAttachedAfter, true);
});

test('flow.js: clearPrompt clears ingredient chips and resets editor', () => {
  const closeIcon = makeEl('mat-icon', {}, 'close');
  const removeBtn = makeEl('button', { class: 'chip-remove', 'aria-label': 'Remove ingredient' }, '', [closeIcon]);
  const chip = makeEl('flow-ingredient-chip', {}, '', [removeBtn]);
  const bar = makeEl('flow-ingredient-bar', {}, '', [chip]);
  const clearBtn = makeEl('button', { 'aria-label': 'Clear prompt' });
  const editor = makeEl('div', { class: 'ProseMirror', 'contenteditable': 'true' }, 'Some leftover text');
  const editorWrapper = makeEl('flow-rich-text-editor', {}, '', [editor]);
  const promptBox = makeEl('flow-base-prompt-box', {}, '', [bar, clearBtn, editorWrapper]);
  const env = createEnvironment([promptBox]);

  const cleared = env.run('clearPrompt', null);
  assert.equal(cleared, true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === removeBtn), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === clearBtn), true);
});

test('flow.js: submitReady succeeds when mentions and text are ready', () => {
  const videoIcon = makeEl('mat-icon', {}, 'videocam');
  const videoBtn = makeEl('button', { class: 'chip-container' }, '', [videoIcon]);
  const videoChip = makeEl('flow-ingredient-chip', { class: 'reference-ingredient-chip video-chip' }, '', [videoBtn]);

  const imageIcon = makeEl('mat-icon', {}, 'image');
  const imageBtn = makeEl('button', { class: 'chip-container' }, '', [imageIcon]);
  const imageChip = makeEl('flow-ingredient-chip', { class: 'reference-ingredient-chip image-chip' }, '', [imageBtn]);

  const editor = makeEl('div', { class: 'ProseMirror', 'contenteditable': 'true' }, 'Create a brand new video.');
  const editorWrapper = makeEl('flow-rich-text-editor', {}, '', [editor]);
  const bar = makeEl('flow-ingredient-bar', {}, '', [videoChip, imageChip]);
  const promptBox = makeEl('flow-base-prompt-box', {}, '', [bar, editorWrapper]);
  const env = createEnvironment([promptBox]);

  const ready = env.run('submitReady', {
    body: '   Create a brand new video.   ',
    mentions: [
      { names: ['motion-000.mp4', 'motion-000'], count: 1 },
      { names: ['character-000.png', 'character-000'], count: 1 }
    ]
  });
  assert.equal(ready, true);
});

test('flow.js: result detects completed Google Flow ASB video tile', () => {
  const video = makeEl('video', { src: 'https://flow.google.com/asb/ANqvLO123456=mm,22,15' });
  const playIcon = makeEl('mat-icon', {}, 'play_circle');
  const scrubber = makeEl('div', { class: 'progress-bar' });
  const videoTile = makeEl('flow-video-tile', {}, '', [video, playIcon, scrubber]);
  const tile = makeEl('flow-grid-tile-container', { 'aria-label': 'Person dancing' }, '', [videoTile]);
  const env = createEnvironment([tile]);

  const res = env.run('result', []);
  assert.ok(res);
  assert.equal(res.status, 'complete');
  assert.equal(res.url, 'https://flow.google.com/asb/ANqvLO123456=mm,22,15');
});

test('flow.js: result extracts video stream URL from ASB thumbnail fallback', () => {
  const img = makeEl('img', { class: 'thumbnail', src: 'https://flow.google.com/asb/ANqvLOthumbnail789=w512-h512-s-rw' });
  const playIcon = makeEl('mat-icon', {}, 'play_circle');
  const badge = makeEl('span', { class: 'resolution-badge' }, '720p');
  const videoTile = makeEl('flow-video-tile', {}, '', [img, playIcon, badge]);
  const tile = makeEl('flow-grid-tile-container', { 'aria-label': 'Woman modeling' }, '', [videoTile]);
  const env = createEnvironment([tile]);

  const res = env.run('result', []);
  assert.ok(res);
  assert.equal(res.status, 'complete');
  assert.equal(res.url, 'https://flow.google.com/asb/ANqvLOthumbnail789=mm,22,15');
});

test('flow.js: existingResult adopts completed video tile while ignoring reference assets', () => {
  // Reference video tile
  const refVideo = makeEl('video', { src: 'https://flow.google.com/asb/ANqvLORef=mm,22,15' });
  const refTile = makeEl('flow-grid-tile-container', {
    'aria-label': 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4'
  }, '', [refVideo]);

  // Reference character image tile
  const charImg = makeEl('img', { src: 'https://flow.google.com/asb/ANqvLOChar=s512-rw' });
  const charTile = makeEl('flow-grid-tile-container', { 'aria-label': 'character.png' }, '', [charImg]);
  charTile.setAttribute('data-flowpilot-reference', '');

  // Generated video tile
  const genVideo = makeEl('video', { src: 'https://flow.google.com/asb/ANqvLOGen=mm,22,15' });
  const genBadge = makeEl('span', { class: 'resolution-badge' }, '720p');
  const genVideoTile = makeEl('flow-video-tile', {}, '', [genVideo, genBadge]);
  const genTile = makeEl('flow-grid-tile-container', { 'aria-label': 'Person dancing' }, '', [genVideoTile]);

  const env = createEnvironment([refTile, charTile, genTile]);

  const existing = env.run('existingResult', {
    referenceNames: ['motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4', 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000']
  });
  assert.ok(existing);
  assert.equal(existing.status, 'complete');
  assert.equal(existing.url, 'https://flow.google.com/asb/ANqvLOGen=mm,22,15');
});

test('flow.js: mentionSelect switches tab and selects video asset by kind', () => {
  const videoTab = makeEl('button', { role: 'tab', 'aria-label': 'Videos' }, 'Videos');
  const imageTab = makeEl('button', { role: 'tab', 'aria-label': 'Images' }, 'Images');
  videoTab.click = () => {
    videoTab._env.events.push({ type: 'click', target: videoTab });
    videoTab.setAttribute('aria-selected', 'true');
  };

  const videoItem = makeEl('div', { role: 'option', 'aria-label': 'Person dancing' }, '', [
    makeEl('mat-icon', {}, 'videocam')
  ]);
  const addBtn = makeEl('button', { class: 'detail-add-to-prompt-btn', 'aria-label': 'Add to prompt' });

  const overlay = makeEl('div', { class: 'cdk-overlay-pane' }, '', [videoTab, imageTab, videoItem, addBtn]);
  const searchInput = makeEl('input', { id: 'add-menu-input' });
  overlay.children.unshift(searchInput);
  searchInput.parentElement = overlay;

  const env = createEnvironment([overlay]);

  // Poll 1: switching away from inactive tab defers fallback until next poll tick
  const firstPoll = env.run('mentionSelect', {
    names: ['motion-segment-000.mp4', 'motion-segment-000'],
    kind: 'video'
  });
  assert.equal(firstPoll, false);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === videoTab), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === videoItem), false);

  // Poll 2: active Videos tab selects the asset and clicks Add to prompt
  const res = env.run('mentionSelect', {
    names: ['motion-segment-000.mp4', 'motion-segment-000'],
    kind: 'video'
  });
  assert.ok(res);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === videoItem), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === addBtn), true);
});

test('flow.js: assetExists differentiates between different segment numbers with same prefix', () => {
  // Tile for segment 00000
  const thumb0 = makeEl('img', { class: 'thumbnail', src: 'https://flow.google.com/asb/thumb0=s512' });
  thumb0.complete = true;
  thumb0.naturalWidth = 1280;
  const tile0 = makeEl('flow-grid-tile-container', {
    'aria-label': 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4'
  }, '', [
    thumb0,
    makeEl('mat-icon', {}, 'play_circle')
  ]);
  const env = createEnvironment([tile0]);

  // Segment 00001 should NOT match tile0
  const exists1 = env.run('assetExists', {
    names: ['motion-a4cc4f1e19fb4f11ab4cc189dee88275-00001.mp4', 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00001'],
    kind: 'video'
  });
  assert.equal(exists1, false);

  // Segment 00000 should match tile0
  const exists0 = env.run('assetExists', {
    names: ['motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4', 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000'],
    kind: 'video'
  });
  assert.equal(exists0, 'motion-a4cc4f1e19fb4f11ab4cc189dee88275-00000.mp4');
});

test('flow.js: mentionAttached recognizes ingredient chips directly inside flow-base-prompt-box cards', () => {
  // Attached video card inside flow-base-prompt-box (as seen in Google Flow UI)
  const videoImg = makeEl('img', { class: 'preview-thumb', src: 'https://flow.google.com/asb/thumb-video' });
  const videoIcon = makeEl('mat-icon', { class: 'video-badge' }, 'videocam');
  const closeBtn = makeEl('button', { 'aria-label': 'Remove' }, '', [makeEl('mat-icon', {}, 'close')]);
  const videoCard = makeEl('div', { class: 'attachment-preview card' }, '', [videoImg, videoIcon, closeBtn]);

  const editor = makeEl('div', { class: 'ProseMirror', 'contenteditable': 'true' });
  const editorWrapper = makeEl('flow-rich-text-editor', {}, '', [editor]);
  const promptBox = makeEl('flow-base-prompt-box', {}, '', [videoCard, editorWrapper]);
  const env = createEnvironment([promptBox]);

  const videoAttached = env.run('mentionAttached', {
    names: ['motion-video-seg0.mp4', 'motion-video-seg0'],
    count: 1
  });
  assert.equal(videoAttached, true);

  // Character image is not attached yet
  const imageAttachedBefore = env.run('mentionAttached', {
    names: ['character-portrait.png', 'character-portrait'],
    count: 1
  });
  assert.equal(imageAttachedBefore, false);

  // Now attach character image card (has img thumbnail and remove button, but NO video icon)
  const imageImg = makeEl('img', { class: 'preview-thumb', src: 'https://flow.google.com/asb/thumb-img' });
  const imageCloseBtn = makeEl('button', { 'aria-label': 'Remove' }, '', [makeEl('mat-icon', {}, 'close')]);
  const imageCard = makeEl('div', { class: 'attachment-preview card' }, '', [imageImg, imageCloseBtn]);
  promptBox.children.unshift(imageCard);
  imageCard.parentElement = promptBox;

  const imageAttachedAfter = env.run('mentionAttached', {
    names: ['character-portrait.png', 'character-portrait'],
    count: 1
  });
  assert.equal(imageAttachedAfter, true);
});

test('flow.js: openCredits, credits, closeCredits and project match live Google Flow DOM', () => {
  const avatarBtn = makeEl('div', { class: 'header-user-button', role: 'button', 'aria-label': 'Account details', tabindex: '0' });
  const newProjectBtn = makeEl('button', { class: 'new-project-button' }, 'New project');
  const countSpan = makeEl('span', { class: 'credits-count' }, '50 Google Flow credits');
  const closeBtn = makeEl('button', { class: 'close-btn', 'aria-label': 'Close account panel' });
  const panel = makeEl('div', { class: 'panel', role: 'dialog', 'aria-label': 'Account settings' }, '', [countSpan, closeBtn]);
  const env = createEnvironment([avatarBtn, newProjectBtn, panel]);

  assert.equal(env.run('openCredits', null), true);
  assert.equal(env.run('credits', null), 50);
  assert.equal(env.run('closeCredits', null), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === closeBtn), true);
  assert.equal(env.run('project', null), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === newProjectBtn), true);
});

test('flow.js: normalMode closes flow-agent-panel via Close button (not Agent settings) and disables Flow Agent switch', () => {
  const historyBtn = makeEl('button', { 'aria-label': 'Open session history' });
  const settingsBtn = makeEl('button', { 'aria-label': 'Agent settings' });
  const closeBtn = makeEl('button', { 'aria-label': 'Close' }, '', [makeEl('mat-icon', {}, 'right_panel_close')]);
  const headerRight = makeEl('div', { class: 'header-right' }, '', [historyBtn, settingsBtn, closeBtn]);
  const header = makeEl('div', { class: 'agent-panel-header' }, '', [headerRight]);
  const agentPanel = makeEl('flow-agent-panel', {}, '', [header]);
  const agentSwitch = makeEl('button', { class: 'switch', 'aria-label': 'Flow Agent', 'aria-pressed': 'true' });

  agentPanel.getClientRects = () => (agentPanel._closed ? [] : [{}]);
  closeBtn.click = () => {
    agentPanel._env.events.push({ type: 'click', target: closeBtn });
    agentPanel._closed = true;
  };
  agentSwitch.click = () => {
    agentSwitch._env.events.push({ type: 'click', target: agentSwitch });
    agentSwitch.setAttribute('aria-pressed', 'false');
  };

  const env = createEnvironment([agentPanel, agentSwitch]);
  assert.equal(env.run('normalReady', null), false);
  assert.equal(env.run('normalMode', null), true);
  assert.equal(env.events.some(e => e.target === settingsBtn), false);
  assert.equal(env.events.some(e => e.target === closeBtn), true);
  assert.equal(env.events.some(e => e.target === agentSwitch), true);
  assert.equal(env.run('normalReady', null), true);
});

test('flow.js: mode selects Ingredients (chrome_extension) toggle when present', () => {
  const framesBtn = makeEl('button', { role: 'radio', 'aria-checked': 'true', 'aria-label': 'Frames' }, '', [makeEl('mat-icon', {}, 'crop_free')]);
  const ingIcon = makeEl('mat-icon', {}, 'chrome_extension');
  const ingBtn = makeEl('button', { role: 'radio', 'aria-checked': 'false', 'aria-label': 'Ingredients' }, '', [ingIcon]);
  ingBtn.click = () => {
    ingBtn._env.events.push({ type: 'click', target: ingBtn });
    ingBtn.setAttribute('aria-checked', 'true');
  };
  const toggles = makeEl('flow-toggles', { 'aria-label': 'Video type' }, '', [framesBtn, ingBtn]);
  const settings = makeEl('flow-prompt-box-settings', {}, '', [toggles]);
  const env = createEnvironment([settings]);

  assert.equal(env.run('mode', 'chrome_extension'), true);
  assert.equal(env.events.some(e => e.target === ingBtn), true);
  assert.equal(env.run('mode', 'chrome_extension'), true);
});

test('flow.js: duration rejects frozen slider updates and computes durationSliderPoint', () => {
  const sliderVal = makeEl('span', { class: 'duration-slider-value' }, '8 Sec');
  const slider = makeEl('input', { type: 'range', min: '0', max: '7', value: '5', 'aria-label': 'Length' });
  slider.getBoundingClientRect = () => ({ left: 100, top: 200, right: 240, bottom: 220, width: 140, height: 20 });
  const sliderHost = makeEl('mat-slider', { class: 'duration-slider' }, '', [slider]);
  sliderHost.getBoundingClientRect = () => ({ left: 100, top: 200, right: 240, bottom: 220, width: 140, height: 20 });
  const settings = makeEl('flow-prompt-box-settings', {}, '', [sliderVal, sliderHost]);
  const env = createEnvironment([settings]);

  // If Angular label fails to update (stays '8 Sec' when requesting 10s -> value 7), duration returns false (no '|| true' bug)
  assert.equal(env.run('duration', 10), false);

  const pt = env.run('durationSliderPoint', 10);
  assert.ok(pt && pt.x > 200 && pt.y === 210);

  // When label updates to '10 Sec', duration returns true
  sliderVal.innerText = '10 Sec';
  sliderVal.textContent = '10 Sec';
  assert.equal(env.run('duration', 10), true);
});

test('flow.js: mentionSearch filters search-input and mentionSelect rejects guessing across multiple video segments', () => {
  const searchInput = makeEl('input', { class: 'search-input', type: 'text', 'aria-label': 'Search assets', placeholder: 'Search assets' });
  const opt1 = makeEl('div', { role: 'option', class: 'asset-item', 'aria-label': 'seg01-a1b2c3d4.mp4' }, 'seg01-a1b2c3d4.mp4', [
    makeEl('span', { class: 'asset-title' }, 'seg01-a1b2c3d4.mp4'),
    makeEl('mat-icon', {}, 'videocam')
  ]);
  const opt2 = makeEl('div', { role: 'option', class: 'asset-item', 'aria-label': 'seg02-a1b2c3d4.mp4' }, 'seg02-a1b2c3d4.mp4', [
    makeEl('span', { class: 'asset-title' }, 'seg02-a1b2c3d4.mp4'),
    makeEl('mat-icon', {}, 'videocam')
  ]);
  const overlay = makeEl('div', { class: 'cdk-overlay-pane' }, '', [
    makeEl('flow-add-menu-popover-content', {}, '', [searchInput, opt1, opt2])
  ]);
  const env = createEnvironment([overlay]);

  assert.equal(env.run('mentionSearch', 'seg02-a1b2c3d4'), true);
  assert.equal(searchInput.value, 'seg02-a1b2c3d4');
  assert.equal(env.events.some(e => e.type === 'input' && e.target === searchInput), true);

  // Requesting seg03 when only seg01 and seg02 exist and allowTypeFallback is false must NOT guess seg01
  assert.equal(env.run('mentionSelect', { names: ['seg03-a1b2c3d4.mp4', 'seg03-a1b2c3d4'], kind: 'video', allowTypeFallback: false }), false);

  // Requesting seg02 clicks ONLY opt2 and returns { clicked: true }
  const res = env.run('mentionSelect', { names: ['seg02-a1b2c3d4.mp4', 'seg02-a1b2c3d4'], kind: 'video', allowTypeFallback: false });
  assert.equal(res.clicked, true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === opt2), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === opt1), false);
});

test('flow.js: mentionAttached ignores canvas cards outside prompt box and disabled error chips', () => {
  const outsideCard = makeEl('div', { class: 'card attachment-preview' }, '', [
    makeEl('mat-icon', {}, 'videocam'),
    makeEl('img', { src: 'https://flow.google.com/asb/x' })
  ]);
  const disabledChip = makeEl('flow-ingredient-chip', { class: 'reference-ingredient-chip' }, '', [
    makeEl('flow-video-ingredient-chip', {}, '', [
      makeEl('button', { class: 'chip-container chip-container-disabled' }, '', [
        makeEl('mat-icon', { class: 'type-badge' }, 'videocam')
      ])
    ])
  ]);
  const editor = makeEl('div', { class: 'ProseMirror', contenteditable: 'true' }, 'Create a brand new video.');
  const promptBox = makeEl('flow-base-prompt-box', {}, '', [
    makeEl('flow-ingredient-bar', {}, '', [disabledChip]),
    makeEl('flow-rich-text-editor', {}, '', [editor])
  ]);
  const env = createEnvironment([outsideCard, promptBox]);

  assert.equal(env.run('mentionAttached', { names: ['seg01-12345678.mp4', 'seg01-12345678'], kind: 'video', count: 1 }), false);
});

test('flow.js: submitReady requires non-empty editor text and enabled Start generation button', () => {
  const videoChip = makeEl('flow-ingredient-chip', { class: 'reference-ingredient-chip' }, '', [
    makeEl('flow-video-ingredient-chip', {}, '', [makeEl('button', { class: 'chip-container' })])
  ]);
  const imageChip = makeEl('flow-ingredient-chip', { class: 'reference-ingredient-chip' }, '', [
    makeEl('flow-image-ingredient-chip', {}, '', [makeEl('button', { class: 'chip-container' })])
  ]);
  const editor = makeEl('div', { class: 'ProseMirror', contenteditable: 'true' }, '');
  const submitBtn = makeEl('button', { class: 'generate-icon-button mat-mdc-button-disabled', 'aria-label': 'Start generation', disabled: 'true' });
  const promptBox = makeEl('flow-base-prompt-box', {}, '', [
    makeEl('flow-ingredient-bar', {}, '', [videoChip, imageChip]),
    makeEl('flow-rich-text-editor', {}, '', [editor]),
    submitBtn
  ]);
  const env = createEnvironment([promptBox]);

  // Empty editor must fail (previously passed due to expectedText.includes(''))
  assert.equal(env.run('submitReady', {
    body: 'Create a brand new video.',
    mentions: [{ names: ['seg01.mp4'], kind: 'video', count: 1 }, { names: ['char.png'], kind: 'image', count: 1 }]
  }), false);

  // Non-empty text but disabled submit button must still fail
  editor.innerText = 'Create a brand new video.';
  editor.textContent = 'Create a brand new video.';
  assert.equal(env.run('submitReady', {
    body: 'Create a brand new video.',
    mentions: [{ names: ['seg01.mp4'], kind: 'video', count: 1 }, { names: ['char.png'], kind: 'image', count: 1 }]
  }), false);

  // Enabled submit button passes
  submitBtn.disabled = false;
  submitBtn.removeAttribute('disabled');
  submitBtn.classList.remove('mat-mdc-button-disabled');
  assert.equal(env.run('submitReady', {
    body: 'Create a brand new video.',
    mentions: [{ names: ['seg01.mp4'], kind: 'video', count: 1 }, { names: ['char.png'], kind: 'image', count: 1 }]
  }), true);
});

test('flow.js: submission returns null when idle, error on snackbar, and pending on real activity', () => {
  const editor = makeEl('div', { class: 'ProseMirror', contenteditable: 'true' }, 'Create video');
  const promptBox = makeEl('flow-base-prompt-box', {}, '', [makeEl('flow-rich-text-editor', {}, '', [editor])]);
  const env = createEnvironment([promptBox]);

  // Idle prompt (click failed): must return null, NOT 'pending'
  assert.equal(env.run('submission', []), null);

  // Snackbar policy/quota error: returns error with reason
  const snack = makeEl('mat-snack-bar-container', {}, 'Unable to generate video: policy limit');
  env.document.querySelectorAll = (sel) => {
    const list = makeEl('div', {}, '', [promptBox, snack]).querySelectorAll(sel);
    return list;
  };
  const errRes = env.run('submission', []);
  assert.equal(errRes?.status, 'error');
  assert.match(errRes.reason, /policy limit/);

  // Pending spinner on canvas: returns pending
  const spinner = makeEl('flow-pending-tile', {}, '42%');
  env.document.querySelectorAll = (sel) => makeEl('div', {}, '', [promptBox, spinner]).querySelectorAll(sel);
  assert.equal(env.run('submission', [])?.status, 'pending');
});

test('flow.js: result detects unsuffixed /asb/ video tile and native 720p download menu actions', () => {
  const thumb = makeEl('img', { class: 'thumbnail', src: 'https://flow.google.com/asb/ANqvLiveTile123' });
  const moreBtn = makeEl('button', { 'aria-label': 'More options' }, '', [makeEl('mat-icon', {}, 'more_vert')]);
  const videoTile = makeEl('flow-video-tile', {}, '', [thumb, makeEl('mat-icon', {}, 'play_circle'), moreBtn]);
  const container = makeEl('flow-grid-tile-container', { 'aria-label': 'Dance video' }, '', [videoTile]);

  const dlMenuItem = makeEl('button', { role: 'menuitem', 'mat-menu-item': '' }, 'Download');
  const gifItem = makeEl('button', { role: 'menuitem' }, '270p Animated GIF');
  const upscaled1080 = makeEl('button', { role: 'menuitem', 'aria-disabled': 'true', class: 'mat-mdc-menu-item-disabled' }, '1080p Upscaled Upgrade');
  const mp4_720 = makeEl('button', { role: 'menuitem' }, '720p Original size');
  const menuPanel = makeEl('div', { class: 'mat-mdc-menu-panel flow-menu-panel' }, '', [dlMenuItem, gifItem, upscaled1080, mp4_720]);

  const env = createEnvironment([container, menuPanel]);
  env.document.elementFromPoint = () => thumb;

  const res = env.run('result', []);
  assert.equal(res?.status, 'complete');
  assert.equal(res?.mediaId, '/asb/ANqvLiveTile123');
  assert.equal(res?.url, 'https://flow.google.com/asb/ANqvLiveTile123=mm,22,15');

  assert.ok(env.run('tileHoverPoint', { mediaId: '/asb/ANqvLiveTile123' }));
  assert.ok(env.run('tileMoreButton', { mediaId: '/asb/ANqvLiveTile123' }));
  assert.ok(env.run('downloadMenuTarget', null));
  const dlClick = env.run('downloadOriginalOption', null);
  assert.equal(dlClick?.clicked, true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === mp4_720), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === gifItem), false);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === upscaled1080), false);
});

test('flow.js: approveConsent ignores buttons outside consent dialogs', () => {
  const randomAgreeBtn = makeEl('button', {}, 'I agree');
  const env = createEnvironment([randomAgreeBtn]);
  assert.equal(env.run('approveConsent', null), false);
  assert.equal(env.events.length, 0);
});

test('flow.js: uploaded .mp4 tile is recognized as ready reference and structurally excluded from results', () => {
  const thumb = makeEl('img', {
    class: 'thumbnail',
    alt: 'Generated video thumbnail',
    src: 'https://flow-content.google/image/fc668cad-fd75-4bd0-b3e0-e491cfbc85e2?Expires=1795138671&Signature=AAA'
  });
  thumb.complete = true;
  thumb.naturalWidth = 720;
  const video = makeEl('video', {
    'aria-label': 'Generated video',
    src: 'https://flow-content.google/video/fc668cad-fd75-4bd0-b3e0-e491cfbc85e2?Expires=1795138671&Signature=AAA'
  });
  const badges = makeEl('div', { class: 'top-left-badges' }, '');
  const playIcon = makeEl('mat-icon', {}, 'play_circle');
  const videoTile = makeEl('flow-video-tile', {}, '', [thumb, video, badges, playIcon]);
  const refTile = makeEl('flow-grid-tile-container', {
    'aria-label': 'motion-b8bce02ca21a4defb6288b45e0e8723e-00001'
  }, '', [videoTile]);

  const env = createEnvironment([refTile]);
  // Even before data-flowpilot-reference is tagged, uploaded video tiles on flow-content.google without .resolution-badge must not look like generated outputs
  assert.equal(env.run('existingResult', { referenceNames: [] }), null);
  assert.equal(env.run('result', { previous: [], referenceNames: [] }), null);

  assert.equal(
    env.run('assetExists', {
      names: ['motion-b8bce02ca21a4defb6288b45e0e8723e-00001.mp4', 'motion-b8bce02ca21a4defb6288b45e0e8723e-00001'],
      kind: 'video'
    }),
    'motion-b8bce02ca21a4defb6288b45e0e8723e-00001.mp4'
  );
  assert.equal(
    env.run('asset', {
      names: ['motion-b8bce02ca21a4defb6288b45e0e8723e-00001.mp4', 'motion-b8bce02ca21a4defb6288b45e0e8723e-00001'],
      kind: 'video'
    }),
    'motion-b8bce02ca21a4defb6288b45e0e8723e-00001.mp4'
  );
});

test('flow.js: flow-content.google signed query parameters normalize to stable mediaId across URL refreshes', () => {
  const video = makeEl('video', {
    src: 'https://flow-content.google/video/uuid-1?Expires=100&Signature=AAA'
  });
  const badge = makeEl('span', { class: 'resolution-badge' }, '720p');
  const prevTile = makeEl('flow-grid-tile-container', { 'aria-label': 'Generated clip 1' }, '', [
    makeEl('flow-video-tile', {}, '', [video, badge])
  ]);
  const env = createEnvironment([prevTile]);

  const snap = env.run('beforeSubmit', { referenceNames: [] });
  assert.equal(snap.previous.includes('/video/uuid-1'), true);

  // Simulate refreshed signed URL and an unrelated DOM re-render (attribute removed)
  prevTile.removeAttribute('data-flowpilot-previous');
  video.setAttribute('src', 'https://flow-content.google/video/uuid-1?Expires=999&Signature=BBB');
  assert.equal(env.run('result', { previous: snap.previous, referenceNames: [] }), null);
});

test('flow.js: background pre-uploaded segment spinner and tile are ignored during submission and result', () => {
  const seg2Spinner = makeEl('flow-pending-tile', {}, '65%');
  const seg2Tile = makeEl('flow-grid-tile-container', {
    'aria-label': 'motion-b8bce02ca21a4defb6288b45e0e8723e-00002'
  }, '', [seg2Spinner]);
  const editor = makeEl('div', { class: 'ProseMirror', contenteditable: 'true' }, 'Create a brand new video.');
  const promptBox = makeEl('flow-base-prompt-box', {}, '', [
    makeEl('flow-rich-text-editor', {}, '', [editor])
  ]);
  const env = createEnvironment([seg2Tile, promptBox]);

  const refNames = [
    'motion-b8bce02ca21a4defb6288b45e0e8723e-00000.mp4',
    'motion-b8bce02ca21a4defb6288b45e0e8723e-00000',
    'motion-b8bce02ca21a4defb6288b45e0e8723e-00002.mp4',
    'motion-b8bce02ca21a4defb6288b45e0e8723e-00002'
  ];
  const snap = env.run('beforeSubmit', { referenceNames: refNames });

  // Seg2's spinner alone must NOT make seg1's submission look active when prompt hasn't cleared
  assert.equal(env.run('submission', { previous: snap.previous, referenceNames: refNames }), null);

  // When seg2 finishes transcoding into an uploaded video tile (no .resolution-badge), seg1's result must still ignore it
  seg2Tile.children = [
    makeEl('flow-video-tile', {}, '', [
      makeEl('video', { src: 'https://flow-content.google/video/seg2-uuid?Expires=222' })
    ])
  ];
  seg2Tile.children[0].parentElement = seg2Tile;
  assert.equal(env.run('result', { previous: snap.previous, referenceNames: refNames }), null);
});

test('flow.js: live @ mention Videos tab options and dual chips with inline .mention-chip work end-to-end', () => {
  const videoTab = makeEl('mat-list-item', { role: 'tab', 'aria-selected': 'true', class: 'side-nav-list-item-active' }, 'Videos');
  const searchInput = makeEl('input', { class: 'search-input', 'aria-label': 'Search assets', value: '00001' });

  const makeAssetOpt = stem => makeEl('div', { role: 'option', class: 'asset-item' }, stem, [
    makeEl('img', { alt: '', src: 'https://flow-content.google/image/' + stem }),
    makeEl('span', { class: 'asset-title' }, stem)
  ]);
  const opt0 = makeAssetOpt('motion-b8bce02ca21a4defb6288b45e0e8723e-00000');
  const opt1 = makeAssetOpt('motion-b8bce02ca21a4defb6288b45e0e8723e-00001');
  const opt2 = makeAssetOpt('motion-b8bce02ca21a4defb6288b45e0e8723e-00002');
  const popover = makeEl('flow-add-menu-popover-content', {}, '', [videoTab, searchInput, opt0, opt1, opt2]);
  const overlay = makeEl('div', { class: 'cdk-overlay-pane' }, '', [popover]);

  const videoChip = makeEl('flow-ingredient-chip', { class: 'reference-ingredient-chip' }, '', [
    makeEl('flow-video-ingredient-chip', {}, '', [
      makeEl('button', { class: 'chip-container', 'aria-label': 'Ingredient', 'aria-busy': 'false' }, '', [
        makeEl('img', { alt: 'Video ingredient image', class: 'chip-image', src: 'https://flow-content.google/image/v1' }),
        makeEl('mat-icon', { class: 'type-badge google-symbols' }, 'videocam')
      ])
    ])
  ]);
  const imageChip = makeEl('flow-ingredient-chip', { class: 'reference-ingredient-chip' }, '', [
    makeEl('flow-image-ingredient-chip', {}, '', [
      makeEl('button', { class: 'chip-container', 'aria-label': 'Ingredient', 'aria-busy': 'false' }, '', [
        makeEl('img', { alt: 'Ingredient image', class: 'chip-image', src: 'https://flow.google.com/asb/char1=s512-rw' })
      ])
    ])
  ]);
  const mentionSpan = makeEl('span', {
    class: 'mention-chip',
    'data-mention-id': '645b5a6c-8b3d-4c6c-8b0f-fc98f214e76b',
    contenteditable: 'false'
  }, 'character-b8bce02ca21a4defb6288b45e0e8723e.png');
  const editor = makeEl('div', { class: 'ProseMirror', contenteditable: 'true' }, 'Test motion transfer prompt', [mentionSpan]);
  editor.childNodes[0].nodeType = 1; // already element; keep text + mentionSpan via mixed content simulation
  Object.defineProperty(editor, 'childNodes', {
    get: () => [mentionSpan, { nodeType: 3, nodeValue: ' Test motion transfer prompt' }]
  });
  const submitBtn = makeEl('button', { class: 'generate-icon-button', 'aria-label': 'Start generation' });
  const promptBox = makeEl('flow-base-prompt-box', {}, '', [
    makeEl('flow-ingredient-bar', {}, '', [videoChip, imageChip]),
    makeEl('flow-rich-text-editor', {}, '', [editor]),
    submitBtn
  ]);

  const env = createEnvironment([overlay, promptBox]);
  const sel = env.run('mentionSelect', {
    names: ['motion-b8bce02ca21a4defb6288b45e0e8723e-00001.mp4', 'motion-b8bce02ca21a4defb6288b45e0e8723e-00001'],
    kind: 'video',
    allowTypeFallback: false
  });
  assert.equal(sel?.clicked, true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === opt1), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === opt0), false);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === opt2), false);

  // Close overlay and test mentionAttached + submitReady
  overlay.getClientRects = () => [];
  popover.getClientRects = () => [];
  searchInput.getClientRects = () => [];
  assert.equal(env.run('mentionClosed', null), true);
  assert.equal(env.run('mentionAttached', { names: ['motion-b8bce02ca21a4defb6288b45e0e8723e-00001.mp4'], kind: 'video', count: 1 }), true);
  assert.equal(env.run('mentionAttached', { names: ['character-b8bce02ca21a4defb6288b45e0e8723e.png'], kind: 'image', count: 1 }), true);
  assert.equal(env.run('submitReady', {
    body: 'Test motion transfer prompt',
    mentions: [
      { names: ['motion-b8bce02ca21a4defb6288b45e0e8723e-00001.mp4'], kind: 'video', count: 1 },
      { names: ['character-b8bce02ca21a4defb6288b45e0e8723e.png'], kind: 'image', count: 1 }
    ]
  }), true);
});

test('flow.js: matches "Omni 1.1 Flash Leaving Dec 5" and discrete 4s/6s/8s/10s duration toggles', () => {
  const trigger = makeEl('button', { class: 'model-select-button', 'aria-label': 'Select model family' }, 'Omni 1.2 Flash');
  const label11 = makeEl('span', { class: 'label' }, 'Omni 1.1 Flash Leaving Dec 5');
  const btn11 = makeEl('button', { 'mat-menu-item': '', role: 'menuitem' }, '', [label11]);
  const menuItem11 = makeEl('flow-menu-item', { class: 'model-select-option' }, '', [btn11]);

  const t10 = makeEl('span', { class: 'toggle-text' }, '10s');
  const b10 = makeEl('button', { role: 'radio', 'aria-checked': 'false' }, '', [t10]);
  b10.click = () => {
    b10._env.events.push({ type: 'click', target: b10 });
    b10.setAttribute('aria-checked', 'true');
  };
  const toggleGroup = makeEl('flow-toggles', { 'aria-label': 'Video duration' }, '', [
    makeEl('mat-button-toggle', {}, '', [makeEl('button', { role: 'radio', 'aria-checked': 'true' }, '', [makeEl('span', { class: 'toggle-text' }, '4s')])]),
    makeEl('mat-button-toggle', {}, '', [b10, t10])
  ]);
  const creditLink = makeEl('a', { href: 'https://support.google.com/googleone?p=g1_ai_credit_menu' }, '15 credits');
  const settings = makeEl('flow-prompt-box-settings', {}, '', [trigger, toggleGroup, creditLink]);

  const env = createEnvironment([settings, menuItem11]);
  assert.equal(env.run('modelMenu', 'Omni 1.1 Flash'), true);
  assert.equal(env.run('model', 'Omni 1.1 Flash'), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === btn11), true);

  assert.equal(env.run('duration', 10), null);
  assert.equal(env.run('duration', 10), true);
  assert.equal(env.run('generationCost', null), 15);
});

test('flow.js: downloadMenuTarget waits for panel animation and detects submenu vs direct download', () => {
  const submenuIcon = makeEl('svg', { class: 'mat-mdc-menu-submenu-icon' });
  const dlSubBtn = makeEl('button', {
    role: 'menuitem',
    'mat-menu-item': '',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    class: 'mat-mdc-menu-item-submenu-trigger'
  }, 'Download', [makeEl('mat-icon', {}, 'download'), submenuIcon]);
  dlSubBtn.getBoundingClientRect = () => ({ left: 200, top: 300, right: 360, bottom: 340, width: 160, height: 40 });
  const panel0 = makeEl('div', { class: 'mat-mdc-menu-panel mat-menu-panel-animating' }, '', [dlSubBtn]);

  const env1 = createEnvironment([panel0]);
  // Must wait while Angular Material scale animation is in progress
  assert.equal(env1.run('downloadMenuTarget', null), null);

  // Settled panel returns settled coordinates and submenu metadata
  panel0.classList.remove('mat-menu-panel-animating');
  const pt = env1.run('downloadMenuTarget', null);
  assert.deepStrictEqual({ ...pt }, { x: 280, y: 320, hasSubmenu: true, expanded: false });

  // Direct Indonesian Download/Unduh button without submenu metadata
  const dlDirect = makeEl('button', { role: 'menuitem', 'mat-menu-item': '', 'aria-expanded': 'false' }, 'Unduh', [
    makeEl('mat-icon', {}, 'download')
  ]);
  dlDirect.getBoundingClientRect = () => ({ left: 100, top: 200, right: 240, bottom: 240, width: 140, height: 40 });
  const directPanel = makeEl('div', { class: 'mat-mdc-menu-panel' }, '', [dlDirect]);
  const env2 = createEnvironment([directPanel]);
  const ptDirect = env2.run('downloadMenuTarget', null);
  assert.deepStrictEqual({ ...ptDirect }, { x: 170, y: 220, hasSubmenu: false, expanded: false });
});

test('flow.js: downloadOriginalOption scopes to submenu panel and supports 360p, 4K and localized sizes', () => {
  const mainDownload = makeEl('button', { role: 'menuitem', 'mat-menu-item': '' }, 'Download');
  const mainPanel = makeEl('div', { class: 'mat-mdc-menu-panel' }, '', [mainDownload]);

  const gifOpt = makeEl('button', { role: 'menuitem' }, '270p Animated GIF');
  const opt360 = makeEl('button', { role: 'menuitem' }, '360p Original size');
  const opt720Disabled = makeEl('button', { role: 'menuitem', 'aria-disabled': 'true', class: 'mat-mdc-menu-item-disabled' }, '720p Upscaled');
  const submenuPanel = makeEl('div', { class: 'mat-mdc-menu-panel mat-menu-panel-animating' }, '', [gifOpt, opt360, opt720Disabled]);

  const env = createEnvironment([mainPanel, submenuPanel]);
  assert.equal(env.run('downloadSubmenuReady', null), false);
  // While submenu is animating, must return null rather than picking from Panel 0
  assert.equal(env.run('downloadOriginalOption', null), null);

  submenuPanel.classList.remove('mat-menu-panel-animating');
  assert.equal(env.run('downloadSubmenuReady', null), true);

  const picked360 = env.run('downloadOriginalOption', null);
  assert.equal(picked360?.clicked, true);
  assert.equal(picked360?.label, '360p Original size');
  assert.equal(env.events.some(e => e.type === 'click' && e.target === opt360), true);
  assert.equal(env.events.some(e => e.type === 'click' && e.target === gifOpt), false);

  // Also test 4K / fallback resolution label without 'Original size'
  opt360.innerText = '4K';
  opt360.textContent = '4K';
  const picked4k = env.run('downloadOriginalOption', null);
  assert.equal(picked4k?.clicked, true);
  assert.equal(picked4k?.label, '4K');

  // Submenu with custom non-GIF label still selects non-GIF item instead of returning null
  opt360.innerText = 'Standard MP4 Download';
  opt360.textContent = 'Standard MP4 Download';
  const pickedCustom = env.run('downloadOriginalOption', null);
  assert.equal(pickedCustom?.clicked, true);
});

test('flow.js: generationCost parses sentence and localized credit formats including 0 credits', () => {
  const link = makeEl('a', { href: 'https://support.google.com/googleone?p=g1_ai_credit_menu' }, 'Generating will use 10 credits');
  const settings = makeEl('flow-prompt-box-settings', {}, '', [link]);
  const env = createEnvironment([settings]);
  assert.equal(env.run('generationCost', null), 10);

  link.innerText = '0 credits';
  link.textContent = '0 credits';
  assert.equal(env.run('generationCost', null), 0);

  link.innerText = '10 Google Flow credits';
  link.textContent = '10 Google Flow credits';
  assert.equal(env.run('generationCost', null), 10);

  link.innerText = 'Akan menggunakan 12 kredit';
  link.textContent = 'Akan menggunakan 12 kredit';
  assert.equal(env.run('generationCost', null), 12);
});

test('flow.js: dismissBlockingModal detects Side-by-side Tools changelog without role=dialog and requests reload when Mulai is disabled', () => {
  const title = makeEl('h2', {}, 'Side-by-side Tools that automatically save your spot!');
  const arrowBtn = makeEl('button', {}, 'arrow_forward');
  const viewAll = makeEl('button', {}, 'Lihat semua log perubahan');
  const startBtn = makeEl('button', { disabled: 'true', 'aria-disabled': 'true' }, 'Mulai');
  startBtn.disabled = true;
  const card = makeEl('div', { class: 'whats-new-card' }, '', [title, arrowBtn, viewAll, startBtn]);
  const overlay = makeEl('div', { class: 'cdk-overlay-pane' }, '', [card]);
  const env = createEnvironment([overlay]);

  assert.equal(env.run('dismissBlockingModal', null), 'reload-needed');
});

test('flow.js: mode matches image/video and 9:16/16:9 toggles by text or portrait/landscape icons', () => {
  const imgBtn = makeEl('button', { role: 'radio', 'aria-checked': 'false' }, 'Gambar');
  const ratio916 = makeEl('button', { role: 'radio', 'aria-checked': 'false' }, '9:16');
  const ratio169 = makeEl('button', { role: 'radio', 'aria-checked': 'false', 'aria-label': 'Landscape (16:9)' }, '');
  const settings = makeEl('flow-prompt-box-settings', {}, '', [imgBtn, ratio916, ratio169]);
  const env = createEnvironment([settings]);

  assert.equal(env.run('mode', 'image'), true);
  assert.equal(env.run('mode', 'crop_9_16'), true);
  assert.equal(env.run('mode', 'crop_16_9'), true);
});

test('flow.js: mode selects aspect ratio from flow-aspect-ratio-menu dropdown panel', () => {
  const triggerLabel = makeEl('span', { class: 'aspect-ratio-menu-trigger-label' }, '3:4');
  const triggerBtn = makeEl(
    'button',
    { class: 'mat-mdc-menu-trigger aspect-ratio-menu-trigger', 'aria-label': 'Aspect ratio: 3:4', 'aria-haspopup': 'menu' },
    '3:4',
    [triggerLabel]
  );
  const arMenuHost = makeEl('flow-aspect-ratio-menu', {}, '', [triggerBtn]);
  const settings = makeEl('flow-prompt-box-settings', {}, '', [arMenuHost]);

  const item34 = makeEl('button', { role: 'menuitemradio', 'aria-checked': 'true', 'mat-menu-item': '' }, '3:4\nPortrait');
  const item916 = makeEl('button', { role: 'menuitemradio', 'aria-checked': 'false', 'mat-menu-item': '' }, '9:16\nStories');
  const item169 = makeEl('button', { role: 'menuitemradio', 'aria-checked': 'false', 'mat-menu-item': '' }, '16:9\nWidescreen');
  const panel = makeEl('div', { class: 'mat-mdc-menu-panel aspect-ratio-menu-panel', role: 'menu' }, '', [item34, item916, item169]);

  // Step 1: trigger is 3:4 and menu panel is not mounted -> clicks trigger and returns false to poll again
  const envClosed = createEnvironment([settings]);
  assert.equal(envClosed.run('mode', 'crop_9_16'), false);
  assert.equal(envClosed.events.some(e => e.type === 'click' && e.target === triggerBtn), true);

  // Step 2: menu panel mounts -> clicks 9:16 option and returns false until trigger updates
  const envOpen = createEnvironment([settings, panel]);
  assert.equal(envOpen.run('mode', 'crop_9_16'), false);
  assert.equal(envOpen.events.some(e => e.type === 'click' && e.target === item916), true);

  // Step 3: menu closes and trigger label updates to 9:16 -> returns true
  triggerLabel.textContent = '9:16';
  triggerBtn.setAttribute('aria-label', 'Aspect ratio: 9:16');
  const envUpdated = createEnvironment([settings]);
  assert.equal(envUpdated.run('mode', 'crop_9_16'), true);
});

test('flow.js: modelMenu and model select Nano Banana 3 with emoji prefix without clicking aspect ratio trigger', () => {
  const arTrigger = makeEl(
    'button',
    { class: 'mat-mdc-menu-trigger aspect-ratio-menu-trigger', 'aria-label': 'Aspect ratio: 9:16', 'aria-haspopup': 'menu' },
    '9:16'
  );
  const modelTrigger = makeEl(
    'button',
    { class: 'mat-mdc-menu-trigger', 'aria-label': 'Select model family', 'aria-haspopup': 'menu' },
    '🍌 Nano Banana 2.1'
  );
  const settings = makeEl('flow-prompt-box-settings', {}, '', [arTrigger, modelTrigger]);

  const envClosed = createEnvironment([settings]);
  assert.equal(envClosed.run('modelMenu', 'Nano Banana 3'), true);
  assert.equal(envClosed.events.some(e => e.type === 'click' && e.target === modelTrigger), true);
  assert.equal(envClosed.events.some(e => e.type === 'click' && e.target === arTrigger), false);

  const optLite = makeEl('button', { role: 'menuitem', 'mat-menu-item': '' }, '🍌 Nano Banana 2 Lite');
  const opt21 = makeEl('button', { role: 'menuitem', 'mat-menu-item': '' }, '🍌 Nano Banana 2.1');
  const opt3 = makeEl('button', { role: 'menuitem', 'mat-menu-item': '' }, '🍌 Nano Banana 3');
  const panel = makeEl('div', { class: 'mat-mdc-menu-panel flow-model-picker-panel', role: 'menu' }, '', [optLite, opt21, opt3]);

  const envOpen = createEnvironment([settings, panel]);
  assert.equal(envOpen.run('modelMenu', 'Nano Banana 3'), true);
  assert.equal(envOpen.run('model', 'Nano Banana 3'), true);
  assert.equal(envOpen.events.some(e => e.type === 'click' && e.target === opt3), true);
});

test('flow.js: readDurationState and focusDurationSlider report live seconds and credit cost', () => {
  const slider = makeEl('input', { type: 'range', min: '0', max: '7', value: '3', 'aria-valuetext': '6s' });
  const label = makeEl('span', { class: 'duration-slider-value' }, '6s');
  const cost = makeEl('a', { href: 'https://support.google.com/googleone?p=g1_ai_credit_menu' }, 'Generating will use 18 credits');
  const settings = makeEl('flow-prompt-box-settings', {}, '', [slider, label, cost]);
  const env = createEnvironment([settings]);

  const state = env.run('readDurationState', null);
  assert.equal(state.kind, 'slider');
  assert.equal(state.seconds, 6);
  assert.equal(state.cost, 18);
  assert.equal(env.run('focusDurationSlider', null), true);
});

test('flow.js: dismissBlockingModal completes 2-step first-time onboarding without clicking Logout', () => {
  // Step 1: Berikutnya
  const logoutBtn = makeEl('button', {}, 'Logout');
  const nextBtn = makeEl('button', {}, 'Berikutnya');
  const step1Dlg = makeEl('app-onboarding-dialog', {}, 'Gunakan dan kembangkan alat AI untuk kreativitas', [logoutBtn, nextBtn]);
  const env1 = createEnvironment([step1Dlg]);
  assert.equal(env1.run('dismissBlockingModal', null), 'dismissed');
  assert.equal(env1.events.some(e => e.type === 'click' && e.target === nextBtn), true);
  assert.equal(env1.events.some(e => e.type === 'click' && e.target === logoutBtn), false);

  // Step 2a: Lanjutkan disabled -> clicks scroll-cue-button and returns onboarding-scroll
  const cueBtn = makeEl('button', { class: 'scroll-cue-button' }, 'Scroll to bottom');
  const backBtn = makeEl('button', {}, 'Sebelumnya');
  const contBtn = makeEl('button', { disabled: 'true', 'aria-disabled': 'true' }, 'Lanjutkan');
  contBtn.disabled = true;
  const content = makeEl('mat-dialog-content', {}, 'Tinjau kebijakan privasi kami');
  content.scrollHeight = 1200;
  content.scrollTop = 0;
  const step2Dlg = makeEl('app-onboarding-dialog', {}, 'Tinjau kebijakan privasi kami', [content, cueBtn, backBtn, contBtn]);
  const env2 = createEnvironment([step2Dlg]);
  assert.equal(env2.run('dismissBlockingModal', null), 'onboarding-scroll');
  assert.equal(env2.events.some(e => e.type === 'click' && e.target === cueBtn), true);
  assert.equal(content.scrollTop, 1200);

  // Step 2b: Lanjutkan now enabled -> clicks Lanjutkan and returns dismissed
  contBtn.disabled = false;
  contBtn.removeAttribute('disabled');
  contBtn.removeAttribute('aria-disabled');
  assert.equal(env2.run('dismissBlockingModal', null), 'dismissed');
  assert.equal(env2.events.some(e => e.type === 'click' && e.target === contBtn), true);
});
