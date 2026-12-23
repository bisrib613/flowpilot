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

test("a product is split into its videos, keeps deletions and starts fresh when added again", () => {
  const P = load("src/affiliate/projects.ts")
  const row = { url: "https://shopee.co.id/a-i.1.2", key: "k", affiliate: "", angle: "", duration: 0, language: "", format: "", videos: 0 }
  const first = P.mergeProducts([], [row])
  const read = first.map((p) => ({ ...p, status: "read", result: { understood: true, script: { hook: "x" }, photoFiles: ["f"] } }))
  let list = P.splitVideos(read, "k", 5)
  assert.deepEqual(list.map((p) => p.variant), [1, 2, 3, 4, 5])
  assert.deepEqual(list[4].result, { understood: true, photoFiles: ["f"] })
  assert.deepEqual(P.numbered(list).map((x) => x.label).slice(0, 2), ["01 · video 1", "01 · video 2"])
  // one deleted by the user is not made again; the first one hands its link line to the next
  list = P.removeProduct(list, "k#v3")
  assert.equal(P.splitVideos(list, "k", 5).length, 4)
  list = P.removeProduct(list, "k")
  assert.deepEqual(list.map((p) => [p.key, p.root, p.variant]), [["k", undefined, 2], ["k#v4", "k", 4], ["k#v5", "k", 5]])
  assert.equal(P.linesOf(list), row.url)
  assert.equal(P.splitVideos(list, "k", 5).length, 3)
  // fewer videos: a finished one stays
  const made = list.map((p) => (p.key === "k#v5" ? { ...p, result: { video: "v.mp4" } } : p))
  assert.deepEqual(P.splitVideos(made, "k", 1).map((p) => p.key), ["k", "k#v5"])
  assert.equal(P.mergeProducts(list, [row]).length, 3)
  assert.equal(P.mergeProducts(list, []).length, 0)
  assert.notEqual(P.mergeProducts([], [row])[0].seed, first[0].seed)
})

test("several videos come from one request, the poses are the brain's own", async () => {
  const lib = (name) => import(require("node:url").pathToFileURL(path.join(root, "src/affiliate/knowledge", name)).href)
  const W = await lib("script.js")
  const F = await lib("facts.js")
  const facts = F.buildFacts({ url: "https://shopee.co.id/a-i.1.2", name: "Jaket Varsity Pria", description: "Bahan fleece", specs: [["Bahan", "Fleece"]], variants: [], images: [], features: [] })
  const types = ["masalah", "hasil di layar", "ajak lihat"]
  const answer = (k) => ({ sudut: "S" + k, hookType: types[k], scenes: ["hook", "reveal", "cta"].map((fn, i) => ({ fn, action: i === 1 ? "" : `pose ${k}-${i}`, vo: "", screen: `teks ${k} ${"abc"[i]}` })), caption: {}, hooks: [] })
  const opts = { angle: "mirror", silent: true, duration: 10, language: "Indonesia", ctaStyle: "link", moves: ["pulls the collar up"], sudut: [["a", "A", "about a"]] }
  const asked = []
  const got = []
  await W.writeScripts(async (_system, user, _images, count) => { asked.push([user, count]); return user.videos ? { videos: [answer(0), answer(1)] } : user.scenes ? {} : answer(2) }, facts, [opts, opts, opts], (i, r) => { got[i] = r })
  assert.equal(asked[0][1], 3)
  assert.equal(asked[0][0].videos.each.length, 3)
  assert.ok(asked[0][0].poses && !asked[0][0].sudut)
  // the third was missing from the answer: only that one is asked alone
  assert.equal(asked.filter(([u]) => !u.videos && !u.scenes).length, 1)
  // an answer cut off halfway: every video is written alone; a stop goes through
  let alone = 0
  const cut = []
  await W.writeScripts(async (_s, user) => { if (user.videos) throw new Error("Claude: jawaban bukan JSON yang valid"); return user.scenes ? {} : answer(alone++) }, facts, [opts, opts], (i, r) => { cut[i] = r })
  assert.ok(alone === 2 && cut.every((r) => r.script))
  await assert.rejects(W.writeScripts(async () => { throw new Error("Dihentikan") }, facts, [opts, opts], () => {}), /Dihentikan/)
  assert.deepEqual(got.map((r) => r.script.scenes.map((s) => s.action)), [0, 1, 2].map((k) => [`pose ${k}-0`, "pulls the collar up", `pose ${k}-2`]))
})

test("Shopee links: short ones are recognised, product addresses are cleaned", async () => {
  const S = await import(require("node:url").pathToFileURL(path.join(root, "src/affiliate/knowledge/shopeeaff.js")).href)
  const clean = "https://shopee.co.id/product/12/345"
  for (const u of ["https://shopee.co.id/Jaket-i.12.345?sp=1", "https://shopee.co.id/product/12/345", "https://shopee.co.id/toko.a/12/345?x=1"]) assert.equal(S.productOf(u), clean)
  assert.equal(S.productOf("https://shopee.co.id/buyer/login?next=https://shopee.co.id/a-i.1.2"), "")
  assert.ok(S.isAffShort("https://s.shopee.co.id/abc") && !S.isAffShort("https://shopee.co.id/a-i.1.2"))
  assert.ok(S.isShort("https://id.shp.ee/abc") && !S.isAffShort("https://id.shp.ee/abc"))
})
