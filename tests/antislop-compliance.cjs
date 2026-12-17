const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const root = path.resolve(__dirname, "..")

function walk(dir, exts) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walk(full, exts))
    } else if (exts.includes(path.extname(entry.name))) {
      results.push(full)
    }
  }
  return results
}

function parseHex(hex) {
  const clean = hex.trim().replace(/^#/, "")
  const expanded = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean
  return [0, 2, 4].map((i) => parseInt(expanded.slice(i, i + 2), 16))
}

function luminance([r, g, b]) {
  const lin = (ch) => {
    const c = ch / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrastRatio(hexA, hexB) {
  const lumA = luminance(parseHex(hexA))
  const lumB = luminance(parseHex(hexB))
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  return (lighter + 0.05) / (darker + 0.05)
}

function extractCssTokens(css) {
  const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)
  assert.ok(rootBlock, "Expected :root block in workspace.css")
  const tokens = {}
  for (const match of rootBlock[1].matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,6})\s*;/g)) {
    tokens[match[1]] = match[2]
  }
  return tokens
}

test("R-02: frontend source files, design direction, and window titles contain no em dashes", () => {
  const files = [
    ...walk(path.join(root, "src"), [".ts", ".tsx", ".css"]),
    path.join(root, "DESIGN.md"),
    path.join(root, "docs", "shell-design-contract.md"),
  ]
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8")
    assert.equal(text.includes("\u2014"), false, `Unexpected em dash in ${path.relative(root, file)}`)
  }
  const webviewManagerFiles = walk(path.join(root, "src-tauri", "src", "webview_manager"), [".rs"])
  for (const file of webviewManagerFiles) {
    const content = fs.readFileSync(file, "utf8")
    for (const titleMatch of content.matchAll(/\.title\("([^"]*)"\)/g)) {
      assert.equal(titleMatch[1].includes("\u2014"), false, `Unexpected em dash in window title: ${titleMatch[1]}`)
    }
  }
})

test("R-25: workspace CSS color tokens satisfy WCAG 2.x AA text (4.5:1) and non-text (3.0:1) contrast", () => {
  const css = fs.readFileSync(path.join(root, "src", "styles", "workspace.css"), "utf8")
  const t = extractCssTokens(css)

  for (const bg of ["--canvas", "--surface", "--raised", "--selected", "--tab-idle"]) {
    assert.ok(
      contrastRatio(t["--text"], t[bg]) >= 4.5,
      `--text on ${bg} must be >= 4.5:1, got ${contrastRatio(t["--text"], t[bg]).toFixed(3)}`
    )
    assert.ok(
      contrastRatio(t["--accent"], t[bg]) >= 4.5,
      `--accent on ${bg} must be >= 4.5:1, got ${contrastRatio(t["--accent"], t[bg]).toFixed(3)}`
    )
    assert.ok(
      contrastRatio(t["--control"], t[bg]) >= 3.0,
      `--control border on ${bg} must be >= 3.0:1, got ${contrastRatio(t["--control"], t[bg]).toFixed(3)}`
    )
  }

  for (const bg of ["--canvas", "--surface", "--raised", "--selected", "--rule"]) {
    assert.ok(
      contrastRatio(t["--muted"], t[bg]) >= 4.5,
      `--muted on ${bg} must be >= 4.5:1, got ${contrastRatio(t["--muted"], t[bg]).toFixed(3)}`
    )
  }

  assert.ok(contrastRatio(t["--on-current"], t["--tab-current"]) >= 4.5)
  assert.ok(contrastRatio(t["--on-action"], t["--action"]) >= 4.5)
  assert.ok(contrastRatio("#ffffff", t["--danger"]) >= 4.5)
  assert.ok(contrastRatio(t["--danger"], t["--surface"]) >= 4.5)

  for (const tag of ["--tag-default", "--tag-blue", "--tag-purple", "--tag-green", "--tag-orange", "--tag-red"]) {
    assert.ok(
      contrastRatio(t[tag], t["--surface"]) >= 3.0,
      `${tag} on --surface must be >= 3.0:1, got ${contrastRatio(t[tag], t["--surface"]).toFixed(3)}`
    )
  }
})

test("R-03, R-32, R-39: base CSS enforces 44px tap targets, pointer/disabled cursors, summary focus, and reduced motion", () => {
  const css = fs.readFileSync(path.join(root, "src", "styles", "workspace.css"), "utf8")
  assert.match(css, /summary:focus-visible/)
  assert.match(css, /cursor:\s*pointer/)
  assert.match(css, /cursor:\s*not-allowed/)
  assert.equal(/\.shortcut-more:disabled\s*\{[^}]*cursor:\s*default/.test(css), false)
  assert.match(css, /\.primary,\s*\.secondary,\s*\.danger\s*\{[^}]*min-height:\s*44px/)
  assert.match(css, /prefers-reduced-motion:\s*reduce/)
})

test("R-23, R-37, R-40: DESIGN.md declares dials, Sidebar wires profile state, and every <img> has dimensions", () => {
  const design = fs.readFileSync(path.join(root, "DESIGN.md"), "utf8")
  assert.match(design, /Reading this as:/)
  assert.match(design, /Dial:\s*ENERGY\s+[123]\s*\/\s*RHYTHM\s+[123]\s*\/\s*MOTION\s+[123]/)

  const sidebar = fs.readFileSync(path.join(root, "src", "components", "Sidebar.tsx"), "utf8")
  assert.equal(sidebar.includes("kuntyy-profile.svg"), false)
  assert.equal(sidebar.includes("I'M Kuntyy"), false)
  assert.match(sidebar, /profile\.avatar/)

  for (const file of walk(path.join(root, "src"), [".tsx"])) {
    const src = fs.readFileSync(file, "utf8")
    for (const imgMatch of src.matchAll(/<img\b[\s\S]*?\/>/g)) {
      const tag = imgMatch[0]
      const hasDims = /\bwidth=/.test(tag) && /\bheight=/.test(tag)
      const hasAspectClass = /motion-preview/.test(tag)
      assert.ok(hasDims || hasAspectClass, `Unsized <img> in ${path.relative(root, file)}: ${tag}`)
    }
  }
})
