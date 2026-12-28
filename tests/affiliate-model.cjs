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
    textProvider: "nope", promptFormat: "text", budget: -5, wmOpacity: 400,
    market: "US", subtitles: "yes", wmText: "@toko", profiles: { claude: "c1", shop: "shopee:s1", evil: "x", tiktok: 5 },
  })
  assert.equal(s.textProvider, "claudeweb")
  assert.equal(s.promptFormat, "text")
  assert.equal(s.budget, 1)
  assert.equal(s.wmOpacity, 100)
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
  assert.equal(b.name, "Batch A (copy)")
  assert.equal(b.input.duration, 30)
  assert.notEqual(a.id, b.id)
  assert.equal(P.describeProject({ kind: "video", summary: {} }), "Video, not started")
  assert.equal(P.describeProject({ kind: "image", summary: { products: 5, scheduled: 15 } }), "Image, 5 products, 15 scheduled")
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

test("Shopee links: short ones are recognised, product addresses are cleaned", async () => {
  const S = await import(require("node:url").pathToFileURL(path.join(root, "src/affiliate/knowledge/shopeeaff.js")).href)
  const clean = "https://shopee.co.id/product/12/345"
  for (const u of ["https://shopee.co.id/Jaket-i.12.345?sp=1", "https://shopee.co.id/product/12/345", "https://shopee.co.id/toko.a/12/345?x=1"]) assert.equal(S.productOf(u), clean)
  assert.equal(S.productOf("https://shopee.co.id/buyer/login?next=https://shopee.co.id/a-i.1.2"), "")
  assert.ok(S.isAffShort("https://s.shopee.co.id/abc") && !S.isAffShort("https://shopee.co.id/a-i.1.2"))
  assert.ok(S.isShort("https://id.shp.ee/abc") && !S.isAffShort("https://id.shp.ee/abc"))
})

const knowledge = (name) => import(require("node:url").pathToFileURL(path.join(root, "src/affiliate/knowledge", name)).href)

test("post times stay inside the hours, evenly or by a gap, and go on the next day", () => {
  const S = load("src/affiliate/schedule.ts")
  const day = { from: "14:00", until: "20:00" }
  const text = (rule) => S.clockSlots(rule).map(S.clockText).join(" ")
  assert.equal(text({ ...day, gap: null, perDay: 6 }), "14:00 15:12 16:24 17:36 18:48 20:00")
  assert.equal(text({ ...day, gap: 120, perDay: null }), "14:00 16:00 18:00 20:00")
  assert.equal(text({ ...day, gap: 60, perDay: 3 }), "14:00 15:00 16:00")
  assert.equal(text({ ...day, gap: null, perDay: 1 }), "14:00")
  assert.equal(text({ ...day, gap: null, perDay: 6, step: 30 }), "14:00 15:00 16:30 17:30 19:00 20:00")
  assert.match(S.ruleProblem({ ...day, gap: null, perDay: null }), /Gap or Max per day/)
  assert.match(S.ruleProblem({ from: "20:00", until: "02:00", gap: 60, perDay: null }), /midnight/)
  assert.match(S.ruleProblem({ from: "", until: "20:00", gap: 60, perDay: null }), /From and Until/)

  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime()
  const rule = { ...day, gap: null, perDay: 6 }
  const far = at(31, 23)
  const run = (count, now, taken = []) => { const all = taken.slice(), out = []; for (let i = 0; i < count; i++) { const t = S.nextSlot(rule, all, now, far); all.push(t); out.push(new Date(t)) } return out.map((t) => `${t.getDate()} ${t.getHours()}:${t.getMinutes()}`) }
  // started at 17:00: the rest of today, then the next day from the first hour
  assert.deepEqual(run(5, at(26, 17)), ["26 17:36", "26 18:48", "26 20:0", "27 14:0", "27 15:12"])
  // posts already there keep their places and count for the day
  assert.deepEqual(run(2, at(26, 8), [at(26, 14), at(26, 15, 12)]), ["26 16:24", "26 17:36"])
  assert.deepEqual(run(1, at(26, 13), [6, 7, 8, 9, 10, 11].map((h) => at(26, h))), ["27 14:0"])
  assert.equal(S.nextSlot({ ...day, gap: 60, perDay: null }, [at(26, 14, 30)], at(26, 13), far), at(26, 16))
  assert.equal(S.nextSlot(rule, [], at(26, 21), at(27, 10)), null)
  // the same post on record here and at Facebook counts once
  assert.equal(S.mergeTimes([at(26, 14)], [at(26, 14, 1), at(26, 16)]).length, 2)

  // Bagi rata: 11 videos over 6 Pages, each video once, no Page twice at one time
  const pages = Array.from({ length: 6 }, (_, i) => ({ page: i, taken: [] }))
  for (let i = 0; i < 11; i++) { const p = S.pickPage(pages.map((x) => ({ ...x, at: S.nextSlot(rule, x.taken, at(26, 8), far) }))); pages[p.page].taken.push(p.at) }
  assert.deepEqual(pages.map((p) => p.taken.length), [2, 2, 2, 2, 2, 1])
  assert.ok(pages.every((p) => new Set(p.taken).size === p.taken.length))
})

test("the project log names files instead of repeating them, and reads back the same", () => {
  const P = load("src/affiliate/projects.ts")
  const facts = { name: "Rak", facts: [] }
  const result = (folder, hook) => ({ understood: true, folder, context: { c: 1 }, photos: [{ i: 1 }], facts, script: { hook }, captions: { tiktok: "x" }, video: "D:\\v.mp4", media: { "video:100": "D:\\v.mp4" } })
  const products = [
    { key: "a", status: "read", facts, reading: { name: "Rak", pageUrl: "u", description: "panjang" }, result: result("01-rak", "h1") },
    { key: "a#v2", root: "a", status: "read", facts, result: result("01-rak-v2", "h2") },
    { key: "b", status: "new" },
  ]
  const packed = P.packProducts(products)
  assert.deepEqual(packed.files.map((f) => f.relative), ["01-rak/recipe/fakta.json", "01-rak/recipe/naskah.json", "01-rak-v2/recipe/naskah.json"])
  assert.ok(!JSON.stringify(packed.products).includes("h1") && !JSON.stringify(packed.products).includes("panjang"))
  const content = Object.fromEntries(packed.files.map((f) => [f.relative, f.value]))
  const fill = (v) => (v && v.$file ? content[v.$file] || null : Array.isArray(v) ? v.map(fill) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v)
  const back = P.unpackProducts(fill(JSON.parse(JSON.stringify(packed.products))))
  assert.deepEqual(back.map((p) => p.result), products.map((p) => p.result))
  assert.deepEqual(back[1].facts, facts)
  // the facts file was deleted: an unfinished product is read again
  delete content["01-rak/recipe/fakta.json"]
  const lost = fill(JSON.parse(JSON.stringify(packed.products)))
  delete lost[0].result.video
  assert.equal(P.unpackProducts(lost)[0].status, "new")
})

test("set hours: exactly those times, a number a day still counts", () => {
  const S = load("src/affiliate/schedule.ts")
  assert.deepEqual(S.parseTimes("19.30, 8:00 12:00 12:00 25:00"), ["08:00", "12:00", "19:30"])
  const rule = { from: "", until: "", gap: null, perDay: null, times: ["08:00", "12:00", "19:30"] }
  assert.equal(S.ruleProblem(rule), "")
  assert.match(S.ruleProblem({ ...rule, times: [] }), /at least one hour/)
  assert.deepEqual(S.clockSlots(rule).map(S.clockText), ["08:00", "12:00", "19:30"])
  assert.deepEqual(S.clockSlots({ ...rule, perDay: 2 }).map(S.clockText), ["08:00", "12:00"])
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime()
  const next = S.nextSlot(rule, [at(26, 12)], at(26, 9), at(31, 0))
  assert.equal(next, at(26, 19, 30))
  assert.equal(S.nextSlot(rule, [at(26, 12), at(26, 19, 30)], at(26, 9), at(31, 0)), at(27, 8))
})

test("the user's own product: its facts and photos are there from the start, and it stays in the list", () => {
  const P = load("src/affiliate/projects.ts")
  const own = P.ownProduct({ name: "Rak", desc: "Besi kuat", affiliate: "" }, ["a.jpg", "b.jpg"], { name: "Rak", facts: [] })
  assert.equal(own.status, "read")
  assert.deepEqual(own.result.photos.map((p) => p.clean), [true, true])
  assert.equal(P.linesOf([own]), "")
  assert.deepEqual(P.mergeProducts([own], []).map((p) => p.key), [own.key])
  assert.equal(P.splitVideos([{ ...own, result: { ...own.result, understood: true } }], own.key, 2)[1].result.photoFiles.length, 2)
})

test("prompts are Affiauto's: clips by the script, no made-up people, a hijab means no hair", async () => {
  const [P, W, K, ST, F] = await Promise.all(["flowprompts.js", "script.js", "checks.js", "stage.js", "facts.js"].map(knowledge))
  assert.deepEqual([10, 15, 20, 30].map((d) => W.sceneCount(d)), [3, 5, 6, 7])
  const scenes = Array.from({ length: 5 }, (_, i) => ({ n: i + 1, vo: "satu dua tiga empat lima enam tujuh" }))
  const one = P.planParts(scenes, { max: 15, duration: 15, single: true, speak: true })
  assert.equal(one.length, 1)
  assert.equal(one[0].clip, 15)
  const parts = P.planParts(scenes, { max: 6 })
  assert.ok(parts.length > 1 && parts.every((x) => x.clip <= 6))
  assert.deepEqual(parts.flatMap((x) => x.scenes), [1, 2, 3, 4, 5])
  assert.ok(P.planParts(scenes, { max: 10, count: 3 }).length === 3)
  const facts = F.buildFacts({ url: "", name: "Rak Sepatu", description: "Besi", specs: [["Bahan", "Besi"]], variants: [], images: [], features: [] })
  const script = W.normaliseScript({ scenes: ["hook", "poin", "cta"].map((fn) => ({ fn, action: "a hand moves it", vo: "Kakakku nanya ini beli di mana", screen: "Rak" })), caption: {}, hooks: [] }, facts, { duration: 10 })
  assert.ok(K.checkScript(script, facts, null, null).byScene[0].findings.some((f) => /dikarang/.test(f.rule)))
  assert.ok(ST.hijabOn({ talent: "dna", charLook: "hijab" }) && !ST.hijabOn({ talent: "hands", charLook: "hijab" }))
  const moves = ST.mirrorPlan(null, "gamis", { seed: "a", n: 7, face: true, hijab: true }).beats
  assert.equal(new Set(moves.map((b) => b.move)).size, 7)
  assert.ok(!/\bhair\b/.test(JSON.stringify(moves)))
})

test("Shopee product offers: a card gives price, commission and what one sale pays", async () => {
  const O = await knowledge("offers.js")
  const x = O.itemOfCard({ id: 7, name: "Rak Sepatu Besi", text: "Rak Sepatu Besi\nRp89.000\nKomisi 10%\n1,2RB terjual" })
  assert.deepEqual([x.com, x.rpCom, x.priceText, x.soldText, x.needLink], [10, 8900, "Rp89.000", "1,2rb", true])
  assert.equal(O.itemOfCard({ id: 7, name: "A", text: "A" }).com, null)
  // page functions run inside the page: they may not use anything from this module
  for (const fn of [O.readOfferCards, O.typeSearch, O.searchShown, O.clickNextPage, O.readOfferDetail]) assert.ok(!/normQ|parseCardText|rupiah|OFFER_URL/.test(fn.toString()), fn.name)
})

test("a product goes with all its videos, one video goes alone", () => {
  const P = load("src/affiliate/projects.ts")
  const list = [{ key: "k", variant: 1 }, { key: "k#v2", root: "k", variant: 2 }, { key: "z", variant: 1 }]
  assert.deepEqual(P.removeFamily(list, "k").map((p) => p.key), ["z"])
  assert.deepEqual(P.removeProduct(list, "k#v2").map((p) => p.key), ["k", "z"])
})
