// Affiliate menu: settings and project models (src/affiliate/*.ts), checked without Tauri.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const ts = require("typescript")

const root = path.resolve(__dirname, "..")
function load(file) {
  const source = fs.readFileSync(path.join(root, file), "utf8")
  const out = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const mod = { exports: {} }
  const calls = []
  const fakeRequire = (name) => {
    if (name === "@tauri-apps/api/core") return { invoke: async (cmd, args) => { calls.push([cmd, args]); return null } }
    throw new Error("unexpected import " + name)
  }
  new Function("module", "exports", "require", out)(mod, mod.exports, fakeRequire)
  return { ...mod.exports, calls }
}

test("settings fall back to Affiauto's defaults and keep Claude web first", () => {
  const S = load("src/affiliate/settings.ts")
  assert.equal(S.TEXT_PROVIDERS[0][0], "claudeweb")
  assert.equal(S.DEFAULT_SETTINGS.textProvider, "claudeweb")
  assert.deepEqual(S.normalizeSettings(null), S.DEFAULT_SETTINGS)
  const s = S.normalizeSettings({
    textProvider: "nope", promptFormat: "text", budget: -5, wmOpacity: 400, flowMaxClip: "15",
    market: "US", subtitles: "yes", wmText: "@toko", profiles: { claude: "c1", shop: "shopee:s1", evil: "x", tiktok: 5 },
  })
  assert.equal(s.textProvider, "claudeweb")
  assert.equal(s.promptFormat, "text")
  assert.equal(s.budget, 1)
  assert.equal(s.wmOpacity, 100)
  assert.equal(s.flowMaxClip, 15)
  assert.equal(s.market, "US")
  assert.equal(s.subtitles, false)
  assert.equal(s.wmText, "@toko")
  assert.deepEqual(s.profiles, { claude: "c1", shop: "shopee:s1" })
  assert.ok(S.DISCLOSURE_MARKETS.has("US") && !S.DISCLOSURE_MARKETS.has("ID"))
})

test("every key the UI can save is one the Rust side accepts", () => {
  const S = load("src/affiliate/settings.ts")
  const rust = fs.readFileSync(path.join(root, "src-tauri/src/affiliate/keys.rs"), "utf8")
  const list = rust.match(/KEY_KINDS: \[&str; \d+\] = \[([^\]]+)\]/)[1].match(/"([a-z]+)"/g).map((x) => x.slice(1, -1))
  assert.deepEqual([...S.KEY_KINDS], list)
  for (const kind of Object.values(S.PROVIDER_KEY)) assert.ok(list.includes(kind))
})

test("projects get safe ids, copy inputs when duplicated and describe themselves", () => {
  const P = load("src/affiliate/projects.ts")
  const a = P.createProject("video", undefined, 1700000000000)
  assert.match(a.id, /^[A-Za-z0-9_-]{1,64}$/)
  assert.equal(a.step, "input")
  assert.equal(a.input.runMode, "review")
  const b = P.createProject("image", { name: "Batch A", input: { ...a.input, duration: 30 } })
  assert.equal(b.name, "Batch A (salinan)")
  assert.equal(b.input.duration, 30)
  assert.notEqual(a.id, b.id)
  assert.equal(P.describeProject({ kind: "video", summary: {} }), "Video · belum dimulai")
  assert.equal(P.describeProject({ kind: "image", summary: { products: 5, scheduled: 15 } }), "Gambar · 5 produk · 15 terjadwal")
})

test("brain order: chosen brain first, the others only when fallback is on", () => {
  const ts = require("typescript")
  const src = fs.readFileSync(path.join(root, "src/affiliate/brain.ts"), "utf8")
  const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const S = load("src/affiliate/settings.ts")
  const mod = { exports: {} }
  const req = (n) => {
    if (n === "./settings") return S
    if (n === "./webBrains") return { WEB_BRAINS: ["claudeweb", "chatgptweb", "geminiweb", "aistudio"], PROFILE_OUT: /limit/, askWeb() {}, webBrainLabel: (k) => k, webBrainService: (k) => k }
    if (n === "./json") return { extractJson: JSON.parse }
    if (n === "@tauri-apps/api/core") return { invoke: async () => "" }
    return {}
  }
  new Function("module", "exports", "require", out)(mod, mod.exports, req)
  const { providerOrder } = mod.exports
  assert.deepEqual(providerOrder({ textProvider: "claudeweb", brainFallback: false }, {}), ["claudeweb"])
  assert.deepEqual(providerOrder({ textProvider: "claudeweb", brainFallback: true }, { groq: true }), ["claudeweb", "aistudio", "geminiweb", "chatgptweb", "groq"])
  assert.deepEqual(providerOrder({ textProvider: "groq", brainFallback: true }, { groq: true, claude: true }).slice(0, 2), ["groq", "claudeweb"])
})

test("JSON answers are read like Affiauto did", () => {
  const J = load("src/affiliate/json.ts")
  assert.deepEqual(J.extractJson('Berikut:\n```json\n{"a": 1,}\n```'), { a: 1 })
  assert.deepEqual(J.extractJson('<think>x</think>{"t": "baris\nbaru"}'), { t: "baris\nbaru" })
  assert.throws(() => J.extractJson("tidak ada"))
})
