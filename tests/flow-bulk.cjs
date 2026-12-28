const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

class MockEvent {
  constructor(type, init = {}) {
    this.type = type
    this.bubbles = !!init.bubbles
  }
}

function el(tag, attrs = {}, text = '', children = [], extra = {}) {
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    attributes: { ...attrs },
    className: attrs.class || '',
    innerText: text,
    textContent: text,
    disabled: attrs.disabled === true || attrs.disabled === 'true' || 'disabled' in attrs,
    readOnly: !!attrs.readOnly,
    isConnected: true,
    value: attrs.value || '',
    src: attrs.src || '',
    currentSrc: attrs.src || '',
    children: [...children],
    parentElement: null,
    ...extra,
    get childNodes() {
      if (this.children.length > 0) return this.children
      return this.innerText ? [{ nodeType: 3, nodeValue: this.innerText }] : []
    },
    getAttribute(k) {
      if (k === 'src' && this.src) return this.src
      return this.attributes[k] ?? null
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v)
      if (k === 'class') this.className = String(v)
    },
    hasAttribute(k) {
      return k in this.attributes
    },
    removeAttribute(k) {
      delete this.attributes[k]
    },
    getClientRects() {
      return [{}]
    },
    getBoundingClientRect() {
      return { left: 10, top: 10, right: 110, bottom: 50, width: 100, height: 40 }
    },
    scrollIntoView() {},
    focus() {
      if (node._env?.document) node._env.document.activeElement = node
    },
    select() {},
    click() {
      if (node._env) node._env.clicks.push(node)
    },
    dispatchEvent(event) {
      const listeners = node._listeners?.[event.type] || []
      for (const fn of listeners) fn(event)
    },
    matches(sel) {
      return sel.split(',').some((s) => matchCompound(node, s.trim()))
    },
    closest(sel) {
      let cur = node
      while (cur) {
        if (cur.matches && cur.matches(sel)) return cur
        cur = cur.parentElement
      }
      return null
    },
    classList: {
      classes: new Set((attrs.class || '').split(/\s+/).filter(Boolean)),
      contains(c) {
        return this.classes.has(c)
      },
      add(c) {
        this.classes.add(c)
      },
      remove(c) {
        this.classes.delete(c)
      },
    },
    querySelector(sel) {
      return node.querySelectorAll(sel)[0] || null
    },
    querySelectorAll(sel) {
      const out = []
      const walk = (root) => {
        for (const child of root.children) {
          child.parentElement = root
          if (child.matches(sel)) out.push(child)
          walk(child)
        }
      }
      walk(node)
      return out
    },
    contains(other) {
      let cur = other
      while (cur) {
        if (cur === node) return true
        cur = cur.parentElement
      }
      return false
    },
  }
  for (const child of children) child.parentElement = node
  return node
}

function matchCompound(node, selector) {
  if (!node || !node.tagName || !selector) return false
  const parts = selector.trim().split(/\s+/)
  const last = parts[parts.length - 1]
  if (!matchSingle(node, last)) return false
  let cur = node
  for (let i = parts.length - 2; i >= 0; i--) {
    cur = cur.parentElement
    while (cur && !matchSingle(cur, parts[i])) cur = cur.parentElement
    if (!cur) return false
  }
  return true
}

function matchSingle(node, raw) {
  if (!raw || !node || !node.tagName) return false
  let rest = raw.replace(/:not\([^)]+\)/g, '')
  const attrs = []
  rest = rest.replace(/\[([^\]=*]+)(?:(\*?=)"([^"]*)"(\s+i)?)?\]/g, (_, k, op, v, ci) => {
    attrs.push({ k, op, v, ci: !!ci })
    return ''
  })
  const tag = rest.match(/^[a-zA-Z0-9_-]+/)?.[0]
  if (tag && node.tagName.toLowerCase() !== tag.toLowerCase()) return false
  for (const m of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!node.classList.contains(m[1])) return false
  }
  for (const a of attrs) {
    const val = node.getAttribute(a.k)
    if (!a.op) {
      if (!node.hasAttribute(a.k)) return false
    } else {
      if (val === null) return false
      const lhs = a.ci ? val.toLowerCase() : val
      const rhs = a.ci ? a.v.toLowerCase() : a.v
      if (a.op === '*=' ? !lhs.includes(rhs) : lhs !== rhs) return false
    }
  }
  return true
}

function createEnv(elements = [], contextExtra = {}) {
  const root = el('div', {}, '', elements)
  const clicks = []
  const env = { clicks, document: null }
  const wire = (n) => {
    n._env = env
    n.children.forEach(wire)
  }
  wire(root)

  const document = {
    activeElement: null,
    visibilityState: 'visible',
    hasFocus: () => true,
    rangeCalls: [],
    createRange: () => {
      const r = {
        selected: null,
        collapsed: null,
        selectNodeContents(node) {
          this.selected = node
          document.rangeCalls.push(node)
        },
        collapse(toStart) {
          this.collapsed = toStart
        },
      }
      return r
    },
    elementFromPoint: () => elements[0] || root,
    querySelector: (sel) => (root.matches(sel) ? root : root.querySelector(sel)),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
  }
  env.document = document

  const selection = {
    ranges: [],
    removeAllRanges() {
      this.ranges = []
    },
    addRange(r) {
      this.ranges.push(r)
    },
  }

  const fn = vm.runInNewContext(fs.readFileSync('src-tauri/src/automation/flow.js', 'utf8'), {
    document,
    location: { pathname: '/project/test-proj', href: 'https://flow.google.com/project/test-proj' },
    innerWidth: 1280,
    innerHeight: 800,
    Event: MockEvent,
    URL,
    HTMLInputElement: undefined,
    window: { URL, getSelection: () => selection },
    ...contextExtra,
  })
  return { run: (action, data) => fn(action, data), clicks, document, selection }
}

test('flow.js: beforeImageSubmit, imageSubmission, and imageResult track newly generated character image', () => {
  const oldImg = el('img', {
    class: 'image',
    'data-media-id': 'img-old',
    src: 'https://flow.google.com/asb/old-asset',
  }, '', [], { complete: true, naturalWidth: 1024 })
  const oldTile = el('flow-grid-tile-container', {}, '', [el('flow-image-tile', {}, '', [oldImg])])

  const pendingSpinner = el('mat-progress-spinner', { 'aria-busy': 'true' })
  const newTile = el('flow-grid-tile-container', {}, '', [el('flow-image-tile', {}, '', [pendingSpinner])])

  const env = createEnv([oldTile])
  const snap = env.run('beforeImageSubmit', null)
  assert.deepEqual([...snap.previous], ['img-old'])
  assert.equal(oldTile.hasAttribute('data-flowpilot-img-previous'), true)

  // Add pending new tile
  oldTile.parentElement.children.push(newTile)
  newTile.parentElement = oldTile.parentElement
  assert.deepEqual(
    { ...env.run('imageSubmission', { previous: snap.previous, referenceNames: [] }) },
    { status: 'pending' }
  )
  // Regression (job 606e83d5): while the tile still renders, imageResult must report
  // pending without a mediaId so the Rust poller keeps waiting instead of failing.
  const rendering = env.run('imageResult', { previous: snap.previous, referenceNames: [] })
  assert.deepEqual({ ...rendering }, { status: 'pending' })
  assert.equal(rendering.mediaId, undefined)

  // Finish loading new image
  const newImg = el('img', {
    class: 'image',
    'data-media-id': 'img-grog',
    src: 'https://flow.google.com/asb/grog-asset',
  }, '', [], { complete: true, naturalWidth: 1024 })
  newTile.children[0].children = [newImg]
  newImg.parentElement = newTile.children[0]

  const res = env.run('imageResult', { previous: snap.previous, referenceNames: [] })
  assert.deepEqual(
    { ...res },
    { status: 'complete', mediaId: 'img-grog', url: 'https://flow.google.com/asb/grog-asset' }
  )
})

test('flow.js: live Google Flow Rename overlay (.rename-tile-overlay + Editable text + Done button) works end-to-end', () => {
  const img = el('img', {
    class: 'image',
    'data-media-id': 'img-grog',
    src: 'https://flow.google.com/asb/grog',
  }, '', [], { complete: true, naturalWidth: 512 })
  const moreBtn = el('button', { 'aria-label': 'More options' }, '', [el('mat-icon', {}, 'more_vert')])
  const tile = el('flow-grid-tile-container', {}, '', [el('flow-image-tile', {}, '', [img, moreBtn])])
  const renameMenuItem = el('button', { role: 'menuitem' }, 'Rename')
  const menuPanel = el('div', { class: 'mat-mdc-menu-panel', role: 'menu' }, '', [renameMenuItem])
  const searchInput = el('input', { class: 'search-input', 'aria-label': 'Search', placeholder: 'Search assets' })
  const editableInput = el('input', {
    type: 'text',
    'aria-label': 'Editable text',
    class: 'editable-text-input editing',
    value: 'generated-title',
  })
  const doneBtn = el('button', { 'aria-label': 'Done' }, '', [el('mat-icon', {}, 'done')])
  const cancelBtn = el('button', { 'aria-label': 'Cancel' }, '', [el('mat-icon', {}, 'close')])
  const renameOverlayPane = el('div', { class: 'cdk-overlay-pane' }, '', [
    el('div', { class: 'rename-tile-overlay' }, '', [
      el('flow-editable-text', { 'aria-label': 'Rename tile' }, '', [
        el('div', { class: 'editable-text-container editing' }, '', [
          el('div', { class: 'editable-text-field' }, '', [editableInput]),
          el('div', { class: 'edit-mode-buttons-group' }, '', [doneBtn, cancelBtn]),
        ]),
      ]),
    ]),
  ])

  const env = createEnv([searchInput, tile, menuPanel, renameOverlayPane])
  assert.ok(env.run('imageTileHoverPoint', { mediaId: 'img-grog' }).x > 0)
  assert.ok(env.run('imageTileMoreButton', { mediaId: 'img-grog' }).x > 0)
  assert.ok(env.run('renameMenuTarget', null).x > 0)

  const applied = env.run('renameApply', 'grog')
  assert.deepEqual({ ...applied }, { applied: true, method: 'button' })
  assert.equal(editableInput.value, 'grog')
  assert.equal(searchInput.value, '')
  assert.ok(env.clicks.includes(doneBtn))
  assert.equal(env.clicks.includes(cancelBtn), false)

  // While .rename-tile-overlay still visible -> renameDone returns false
  assert.equal(env.run('renameDone', { mediaId: 'img-grog', expectedName: 'grog' }), false)

  // Remove overlay and add updated footer title on tile
  renameOverlayPane.children = []
  tile.children[0].children.push(el('span', { class: 'footer-title' }, 'grog'))
  const done = env.run('renameDone', { mediaId: 'img-grog', expectedName: 'grog' })
  assert.deepEqual({ ...done }, { closed: true, nameMatched: true })
})

test('flow.js: dismissBlockingModal, unusual activity toast detection, and ProseMirror last-paragraph focus', () => {
  const modalDisabledBtn = el('button', { disabled: 'true', class: 'mat-mdc-button-disabled' }, 'Get started')
  const modal = el('flow-change-log-modal', {}, '', [modalDisabledBtn])
  const toast = el('mat-snack-bar-container', {}, 'We noticed some unusual activity on your account.')
  const p1 = el('p', {}, 'Scene 1.')
  const p2 = el('p', {}, 'Cast on screen: - ')
  const editor = el('div', { class: 'ProseMirror', contenteditable: 'true' }, '', [p1, p2], {
    lastElementChild: p2,
  })
  const promptBox = el('flow-rich-text-editor', {}, '', [editor])

  const env = createEnv([modal, toast, promptBox])
  assert.equal(env.run('dismissBlockingModal', null), 'reload-needed')

  modalDisabledBtn.disabled = false
  modalDisabledBtn.removeAttribute('disabled')
  modalDisabledBtn.classList.remove('mat-mdc-button-disabled')
  assert.equal(env.run('dismissBlockingModal', null), 'dismissed')
  assert.ok(env.clicks.includes(modalDisabledBtn))

  modal.getClientRects = () => []
  assert.equal(env.run('dismissBlockingModal', null), 'clear')

  const imgErr = env.run('imageResult', { previous: [], referenceNames: [] })
  assert.equal(imgErr.status, 'error')
  assert.match(imgErr.reason, /unusual activity/i)

  assert.equal(env.run('focus', null), true)
  assert.equal(env.document.rangeCalls[env.document.rangeCalls.length - 1], p2)
})

test('flow.js: hasDurationControl, videoResolution, downloadOriginalOption (1080p vs fallback), and countAttachedMentions', () => {
  const sliderInput = el('input', { type: 'range', 'aria-label': 'Length', min: '0', max: '7', value: '0' })
  const toggle360 = el('mat-button-toggle', {}, '', [el('button', { role: 'radio', 'aria-checked': 'true' }, '', [el('span', { class: 'toggle-text' }, '360p')])])
  const toggle720 = el('mat-button-toggle', {}, '', [el('button', { role: 'radio', 'aria-checked': 'false' }, '', [el('span', { class: 'toggle-text' }, '720p')])])
  const resGroup = el('flow-toggles', { 'aria-label': 'Video resolution' }, '', [toggle360, toggle720])
  const settings = el('flow-prompt-box-settings', {}, '', [sliderInput, resGroup])

  const submenu = el('div', { class: 'mat-mdc-menu-panel', role: 'menu' }, '', [
    el('button', { role: 'menuitem' }, '270p Animated GIF'),
    el('button', { role: 'menuitem' }, '720p Original size'),
    el('button', { role: 'menuitem', class: 'mat-mdc-menu-item-disabled', 'aria-disabled': 'true' }, '1080p Upscaled'),
  ])
  const mainMenu = el('div', { class: 'mat-mdc-menu-panel', role: 'menu' }, '', [
    el('button', { role: 'menuitem' }, 'Download'),
  ])

  const chip1 = el('span', { class: 'mention-chip', contenteditable: 'false' }, 'grog')
  const editor = el('div', { class: 'ProseMirror', contenteditable: 'true' }, '', [chip1])
  const barChipInner = el('flow-image-ingredient-chip', {}, '')
  const barChipOuter = el('flow-ingredient-chip', { class: 'reference-ingredient-chip' }, '', [barChipInner])
  const promptBox = el('flow-base-prompt-box', {}, '', [
    el('flow-rich-text-editor', {}, '', [editor]),
    barChipOuter,
  ])

  const env = createEnv([settings, mainMenu, submenu, promptBox])
  assert.equal(env.run('hasDurationControl', null), true)

  // Selecting 1080p clicks 720p toggle when only 360p/720p toggles exist in settings
  assert.equal(env.run('videoResolution', '1080p'), null)
  assert.ok(env.clicks.includes(toggle720.children[0]))
  toggle720.children[0].setAttribute('aria-checked', 'true')
  assert.equal(env.run('videoResolution', '1080p'), true)

  // Disabled 1080p Upscaled falls back cleanly to 720p Original size
  const dlPick = env.run('downloadOriginalOption', { quality: '1080p' })
  assert.deepEqual({ ...dlPick }, { clicked: true, label: '720p Original size' })

  // Distinct mention count ignores nested flow-image-ingredient-chip inside flow-ingredient-chip
  const counts = env.run('countAttachedMentions', null)
  assert.deepEqual({ ...counts }, { editorChips: 1, barChips: 1, total: 2 })

  // Veo model without duration slider reports hasDurationControl = false & videoResolution = true
  settings.children = []
  assert.equal(env.run('hasDurationControl', null), false)
  assert.equal(env.run('videoResolution', '720p'), true)
})

test('flow.js: dismissBlockingModal detects Flow Agent update dialog with disabled Mulai and ignores changelog link', () => {
  const changelogLink = el('button', {}, 'Lihat semua log perubahan')
  const nextArrow = el('button', {}, '→')
  const mulaiDisabled = el('button', { disabled: 'true', class: 'mat-mdc-button-disabled' }, 'Mulai')
  const updateDialog = el(
    'mat-dialog-container',
    { role: 'dialog' },
    'A faster, easier-to-reach Flow Agent Over the past week we rolled out a set of updates',
    [changelogLink, nextArrow, mulaiDisabled]
  )
  const env = createEnv([updateDialog])

  assert.equal(env.run('dismissBlockingModal', null), 'reload-needed')
  assert.equal(env.clicks.length, 0)

  // Once Mulai is enabled, clicks Mulai (not Lihat semua log perubahan)
  mulaiDisabled.disabled = false
  mulaiDisabled.removeAttribute('disabled')
  mulaiDisabled.classList.remove('mat-mdc-button-disabled')
  assert.equal(env.run('dismissBlockingModal', null), 'dismissed')
  assert.deepEqual(env.clicks, [mulaiDisabled])
})

test('flow.js: beforeBatchImageSubmit, tagNewImageTile, and batchImagePoll track out-of-order completion cleanly', () => {
  const pending1 = el('flow-grid-tile-container', {}, '', [el('mat-progress-spinner', { 'aria-busy': 'true' })])
  const pending2 = el('flow-grid-tile-container', {}, '', [el('mat-progress-spinner', { 'aria-busy': 'true' })])

  const env = createEnv([])
  const root = env.document.querySelector('div')

  // Queue asset 1 (@grog)
  const snap1 = env.run('beforeBatchImageSubmit', null)
  root.children.push(pending1)
  pending1.parentElement = root
  const tag1 = env.run('tagNewImageTile', { stem: 'grog', previous: snap1.previous })
  assert.equal(tag1.tagged, true)
  assert.equal(pending1.getAttribute('data-flowpilot-asset-stem'), 'grog')

  // Queue asset 2 (@egg_bird)
  const snap2 = env.run('beforeBatchImageSubmit', null)
  root.children.push(pending2)
  pending2.parentElement = root
  const tag2 = env.run('tagNewImageTile', { stem: 'egg_bird', previous: snap2.previous })
  assert.equal(tag2.tagged, true)
  assert.equal(pending2.getAttribute('data-flowpilot-asset-stem'), 'egg_bird')

  // Asset 2 (@egg_bird) finishes FIRST while @grog is still rendering
  const img2 = el(
    'img',
    { class: 'image', 'data-media-id': 'mid-egg', src: 'https://flow.google.com/asb/egg' },
    '',
    [],
    { complete: true, naturalWidth: 1024 }
  )
  pending2.children = [el('flow-image-tile', {}, '', [img2])]
  pending2.children[0].parentElement = pending2

  const poll1 = env.run('batchImagePoll', {
    stems: [
      { stem: 'grog', tokens: ['grog', 'spear'] },
      { stem: 'egg_bird', tokens: ['egg', 'chick'] },
    ],
    completedMediaIds: [],
    previous: [],
  })
  assert.equal(poll1.pendingCount, 1)
  assert.equal(poll1.ready.length, 1)
  assert.equal(poll1.ready[0].stem, 'egg_bird')
  assert.equal(poll1.ready[0].mediaId, 'mid-egg')

  // Now @grog finishes after @egg_bird is already recorded in completedMediaIds
  const img1 = el(
    'img',
    { class: 'image', 'data-media-id': 'mid-grog', src: 'https://flow.google.com/asb/grog' },
    '',
    [],
    { complete: true, naturalWidth: 1024 }
  )
  pending1.children = [el('flow-image-tile', {}, '', [img1])]
  pending1.children[0].parentElement = pending1

  const poll2 = env.run('batchImagePoll', {
    stems: [{ stem: 'grog', tokens: ['grog', 'spear'] }],
    completedMediaIds: ['mid-egg'],
    previous: [],
  })
  assert.equal(poll2.pendingCount, 0)
  assert.equal(poll2.ready.length, 1)
  assert.equal(poll2.ready[0].stem, 'grog')
  assert.equal(poll2.ready[0].mediaId, 'mid-grog')
})

test('flow.js: focus collapses to start on empty <p><br></p> and to end on text paragraph', () => {
  const br = el('br', { class: 'ProseMirror-trailingBreak' })
  const emptyP = el('p', {}, '', [br], { firstChild: br })
  const editor = el('div', { class: 'ProseMirror', contenteditable: 'true' }, '', [emptyP], {
    lastElementChild: emptyP,
  })
  const promptBox = el('flow-rich-text-editor', {}, '', [editor])

  const env = createEnv([promptBox])
  assert.equal(env.run('focus', null), true)
  assert.equal(env.selection.ranges[0].collapsed, true)

  const textP = el('p', {}, '- ')
  editor.children = [emptyP, textP]
  editor.lastElementChild = textP
  assert.equal(env.run('focus', null), true)
  assert.equal(env.selection.ranges[0].collapsed, false)
})

test('flow.js: pasteText and insertLineBreak handle multi-line editor updates and fallbacks cleanly', () => {
  class MockDataTransfer {
    constructor() { this.data = {} }
    setData(k, v) { this.data[k] = v }
    getData(k) { return this.data[k] || '' }
  }
  class MockClipboardEvent extends MockEvent {
    constructor(type, init = {}) {
      super(type, init)
      this.clipboardData = init.clipboardData
    }
  }

  const p1 = el('p', {}, 'Intro.')
  const editor = el('div', { class: 'ProseMirror', contenteditable: 'true' }, '', [p1], {
    innerHTML: '<p>Intro.</p>',
    _listeners: {},
  })
  editor._listeners.paste = [
    (e) => {
      const txt = e.clipboardData.getData('text/plain')
      if (txt.includes('\n')) {
        editor.innerHTML += '<p>Line 2</p>'
        editor.children.push(el('p', {}, 'Line 2'))
      }
    },
  ]
  const promptBox = el('flow-rich-text-editor', {}, '', [editor])

  // Without ClipboardEvent support -> pasteText returns false, insertLineBreak falls back to 'space'
  const fallbackEnv = createEnv([promptBox])
  assert.equal(fallbackEnv.run('pasteText', 'a\nb'), false)
  assert.equal(fallbackEnv.run('insertLineBreak', null), 'space')

  // With ClipboardEvent & execCommand('insertParagraph') -> both report success
  const activeEnv = createEnv([promptBox], {
    DataTransfer: MockDataTransfer,
    ClipboardEvent: MockClipboardEvent,
  })
  assert.equal(activeEnv.run('pasteText', 'Hello\nLine 2'), true)
  activeEnv.document.execCommand = (cmd) => {
    if (cmd === 'insertParagraph') {
      const pNew = el('p', {}, '')
      pNew.parentElement = editor
      editor.children.push(pNew)
      editor.innerHTML += '<p><br></p>'
      return true
    }
    return false
  }
  assert.equal(activeEnv.run('insertLineBreak', null), 'paragraph')
})

test('flow.js: uploadPointerFallback waits for mat-menu-panel-animating before returning click coordinates', () => {
  const uploadBtn = el('button', { role: 'menuitem', class: 'mat-mdc-menu-item' }, 'Upload')
  const panel = el('div', { class: 'mat-mdc-menu-panel mat-menu-panel-animating', role: 'menu' }, '', [uploadBtn])
  const env = createEnv([panel])

  assert.equal(env.run('uploadPointerFallback', null), null)
  panel.classList.remove('mat-menu-panel-animating')
  const pt = env.run('uploadPointerFallback', null)
  assert.ok(pt && pt.x > 0 && pt.y > 0)
})

test('flow.js: mode switches Image aspect ratio from 9:16 to 16:9 (crop_16_9)', () => {
  const imgBtn = el('button', { role: 'radio', 'aria-checked': 'true', 'aria-label': 'Image' }, '', [
    el('mat-icon', {}, 'image'),
  ])
  const btn916 = el('button', { role: 'radio', 'aria-checked': 'true', 'aria-label': '9:16' }, '', [
    el('mat-icon', {}, 'crop_9_16'),
  ])
  const btn169 = el('button', { role: 'radio', 'aria-checked': 'false', 'aria-label': '16:9' }, '', [
    el('mat-icon', {}, 'crop_16_9'),
  ])
  const settings = el('flow-prompt-box-settings', {}, '', [imgBtn, btn916, btn169])
  const env = createEnv([settings])

  assert.equal(env.run('mode', 'image'), true)
  assert.equal(env.clicks.length, 0)
  assert.equal(env.run('mode', 'crop_16_9'), true)
  assert.deepEqual(env.clicks, [btn169])
})

test('flow.js: project step ignores the home-page hero prompt and uses Projects tab -> New project', () => {
  const heroEditor = el('div', { class: 'ProseMirror', contenteditable: 'true' })
  const home = el('flow-home-page', {}, '', [
    el('flow-agent-banner', {}, '', [
      el('flow-base-prompt-box', {}, '', [el('flow-rich-text-editor', {}, '', [heroEditor])]),
    ]),
    el('button', { class: 'home-tab-pill' }, 'spark Alur cepat'),
    el('button', { class: 'home-tab-pill' }, 'grid_view\nProject'),
  ])
  const env = createEnv([home], {
    location: { pathname: '/', href: 'https://flow.google.com/' },
  })

  // First poll: hero editor must not count as a project editor; it switches to the Projects tab.
  assert.equal(env.run('project'), false)
  assert.ok(env.clicks.some((n) => /Project$/.test(n.innerText)), 'Projects tab should be clicked')

  // Next poll: the grid with "New project" is rendered, so it is clicked.
  const newBtn = el('button', { class: 'projects-grid-new-project-button' }, 'add Project baru')
  const grid = el('flow-projects-grid', {}, '', [newBtn])
  home.children.push(grid)
  grid.parentElement = home
  const wire = (n) => { n._env = newBtn._env || home._env; n.children.forEach(wire) }
  wire(grid)
  assert.ok(env.run('project'))
  assert.ok(env.clicks.includes(newBtn), 'New project button should be clicked')
})

test('flow.js: settings step clicks the project prompt box trigger, not the agent panel one', () => {
  const panelTrigger = el('button', { class: 'settings-trigger-button' }, 'panel')
  const projectTrigger = el('button', { class: 'settings-trigger-button' }, 'Video · 720p')
  const env = createEnv([
    el('flow-agent-panel', {}, '', [el('flow-base-prompt-box', {}, '', [panelTrigger])]),
    el('flow-prompt-box', {}, '', [el('flow-base-prompt-box', {}, '', [projectTrigger])]),
  ])
  env.run('settings')
  assert.ok(env.clicks.includes(projectTrigger), 'project settings trigger should be clicked')
  assert.ok(!env.clicks.includes(panelTrigger), 'agent panel trigger must not be clicked')
})

test('flow.js: the length slider counts from 3 s, up to 10 s or, on Pro accounts, 15 s', () => {
  for (const [max, ask, value, seconds] of [['7', 8, 5, 8], ['12', 8, 5, 8], ['12', 15, 12, 15], ['7', 15, 7, 10]]) {
    const slider = el('input', { type: 'range', 'aria-label': 'Length', min: '0', max, value: '0' })
    const env = createEnv([el('flow-prompt-box-settings', {}, '', [slider])])
    env.run('duration', ask)
    assert.equal(Number(slider.value), value, `max ${max}, ${ask} s`)
    // an account that ends at 10 s says so: the caller learns the limit before anything is generated
    assert.equal(env.run('readDurationState', null).seconds, seconds)
  }
})
