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

test("several videos come from one request, each with its own drawn moves", async () => {
  const lib = (name) => import(require("node:url").pathToFileURL(path.join(root, "src/affiliate/knowledge", name)).href)
  const W = await lib("script.js")
  const F = await lib("facts.js")
  const facts = F.buildFacts({ url: "https://shopee.co.id/a-i.1.2", name: "Jaket Varsity Pria", description: "Bahan fleece", specs: [["Bahan", "Fleece"]], variants: [], images: [], features: [] })
  const beats = ["turns a quarter", "pulls the collar up", "leans one shoulder"].map((move, i) => ({ move, expression: "a smile", grip: i === 1 }))
  const types = ["masalah", "hasil di layar", "ajak lihat"]
  const answer = (k) => ({ sudut: "S" + k, hookType: types[k], scenes: ["hook", "reveal", "cta"].map((fn, i) => ({ fn, action: i === 1 ? "" : `pose ${k}-${i}`, vo: "", screen: `teks ${k} ${"abc"[i]}` })), caption: {}, hooks: [] })
  const opts = { angle: "mirror", silent: true, duration: 10, language: "Indonesia", ctaStyle: "link", choreo: { garment: true, gripMax: 1, beats, spare: "one easy step" }, sudut: [["a", "A", "about a"]] }
  const asked = []
  const got = []
  await W.writeScripts(async (_system, user, _images, count) => { asked.push([user, count]); return user.videos ? { videos: [answer(0), answer(1)] } : user.scenes ? {} : answer(2) }, facts, [opts, opts, opts], (i, r) => { got[i] = r })
  assert.equal(asked[0][1], 3)
  assert.equal(asked[0][0].videos.each.length, 3)
  assert.ok(asked[0][0].choreo.rule && !asked[0][0].choreo.beats && !asked[0][0].sudut)
  assert.deepEqual(asked[0][0].videos.each[1].choreo.beats.map((b) => b.move), beats.map((b) => b.move))
  // the third was missing from the answer: only that one is asked alone
  assert.equal(asked.filter(([u]) => !u.videos && !u.scenes).length, 1)
  // an answer cut off halfway: every video is written alone; a stop goes through
  let alone = 0
  const cut = []
  await W.writeScripts(async (_s, user) => { if (user.videos) throw new Error("Claude: jawaban bukan JSON yang valid"); return user.scenes ? {} : answer(alone++) }, facts, [opts, opts], (i, r) => { cut[i] = r })
  assert.ok(alone === 2 && cut.every((r) => r.script))
  await assert.rejects(W.writeScripts(async () => { throw new Error("Dihentikan") }, facts, [opts, opts], () => {}), /Dihentikan/)
  assert.deepEqual(got.map((r) => r.script.scenes.map((s) => s.action)), [0, 1, 2].map((k) => [`pose ${k}-0`, "pulls the collar up, a smile", `pose ${k}-2`]))
})

test("Mirror Selfie moves: a body move always, one free hand, a wrong hand goes back to the brain", async () => {
  const [ST, C, W, F] = await Promise.all(["stage.js", "checks.js", "script.js", "facts.js"].map(knowledge))
  for (const name of ["gamis", "celana kulot", "jaket", "atasan crop", "piyama", "sepatu", "tas", "topi", "kalung", "pashmina", "baju"]) for (let seed = 0; seed < 60; seed++) for (const n of [3, 5, 7]) {
    const p = ST.mirrorPlan(null, name, { seed, n, face: seed % 2 === 0 })
    assert.equal(new Set(p.beats.map((b) => b.move)).size, n)
    assert.ok(p.beats.filter((b) => b.gesture).length <= 1 && p.beats.filter((b) => b.grip).length <= p.gripMax)
    assert.ok(!/hair|out of the frame/.test(JSON.stringify(p)))
    if (p.garment) for (const b of p.beats) assert.ok(b.grip || !C.gripsGarment(ST.mirrorAction(b)), b.move)
  }
  assert.ok(C.gripsGarment("her free hand glides slowly along the hem") && C.gripsGarment("pinches the blouse hem at one side"))
  assert.ok(!C.gripsGarment("she leans her shoulder toward the mirror, the free hand on the waist, the neckline in view"))
  const facts = F.buildFacts({ url: "https://shopee.co.id/a-i.1.2", name: "Atasan Crop", description: "Bahan knit", specs: [["Bahan", "Knit"]], variants: [], images: [], features: [] })
  const choreo = { garment: true, gripMax: 1, spare: "", beats: ["turns a quarter", "leans one shoulder", "takes one step"].map((move) => ({ move, expression: "a smile", grip: false })) }
  let asked = 0
  const wrong = async () => { asked++; return { scenes: ["hook", "poin", "cta"].map((fn, i) => ({ scene: i + 1, fn, action: "her hand smooths the hem", screen: "teks " + "abc"[i] })) } }
  const r = await W.writeScript(wrong, facts, { angle: "mirror", silent: true, duration: 10, language: "Indonesia", choreo })
  assert.equal(asked, 3)
  assert.deepEqual([r.state, ...r.script.scenes.map((s) => s.action)], ["ok", "turns a quarter, a smile", "leans one shoulder, a smile", "takes one step, a smile"])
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

test("a video is exactly as long as chosen: clips, scenes and storyboard panels", async () => {
  const P = await knowledge("flowprompts.js")
  const W = await knowledge("script.js")
  const cases = { 10: ["10", 3], 12: ["9+3", 4], 15: ["10+5", 5], 16: ["10+6", 5], 20: ["10+10", 6], 25: ["10+10+5", 6], 30: ["10+10+10", 7] }
  for (const [d, [clips, scenes]] of Object.entries(cases)) {
    assert.equal(P.splitSeconds(Number(d), 10).join("+"), clips)
    assert.equal(W.sceneCount(Number(d), { clipMax: 10 }), scenes)
  }
  assert.equal(P.splitSeconds(15, 6).join("+"), "6+6+3")
  for (const max of [6, 8, 10, 15]) for (let d = 3; d <= 60; d++) {
    const clips = P.splitSeconds(d, max)
    assert.equal(clips.reduce((a, x) => a + x, 0), d)
    assert.ok(clips.every((x) => x >= 3 && x <= max), `${d}/${max}: ${clips}`)
    const n = W.sceneCount(d, { clipMax: max })
    assert.equal(W.beatsFor(d, "ugc", 1, null, { clipMax: max }).length, n)
    // a silent video, and one whose talk is uneven
    for (const vo of [() => "", (i) => "kata ".repeat(2 + ((i * 7) % 9))]) {
      const scenes = Array.from({ length: n }, (_, i) => ({ n: i + 1, vo: vo(i) }))
      const parts = P.planParts(scenes, { max, duration: d })
      assert.equal(parts.reduce((a, x) => a + x.clip, 0), d)
      assert.deepEqual(parts.flatMap((x) => x.scenes), scenes.map((x) => x.n))
      for (const p of parts) assert.ok(Math.abs(p.shots[p.shots.length - 1].b - p.clip) < 1e-6)
      if (d >= 6) {
        const per = Array.from({ length: W.sceneCount(d, { perScene: true }) }, (_, i) => ({ n: i + 1, vo: vo(i) }))
        assert.equal(P.sceneClips(per, d, 10).reduce((a, x) => a + x, 0), d)
      }
    }
  }
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => P.sheetLayout(n).aspect), ["9:16", "1:1", "16:9", "9:16", "4:5"])
})

test("the place comes from the brain, a shop model never into the video", async () => {
  const [P, W, F, X, ST, G] = await Promise.all(["flowprompts.js", "script.js", "facts.js", "context.js", "stage.js", "sets.js"].map(knowledge))
  const facts = F.buildFacts({ url: "https://shopee.co.id/a-i.1.2", name: "Kemeja Wanita Polos", description: "Bahan katun", specs: [["Bahan", "Katun"]], variants: [], images: [], features: [] })
  const setting = "a plain wooden door at the end of a narrow tiled hallway, a bare white wall beside it"
  const raw = { setting, scenes: ["hook", "poin", "cta"].map((fn, i) => ({ fn, action: "pulls part " + i, vo: "", screen: "teks " + "abc"[i] })), caption: {}, hooks: [] }
  const script = W.normaliseScript(raw, facts, { angle: "mirror", silent: true, duration: 10 })
  assert.equal(script.setting, setting)
  const base = X.fallbackContext(facts, {})
  for (const angle of ["mirror", "tryon", "ugc", "showcase"]) {
    const context = { ...base, setting: script.setting, _fromScript: true }
    const o = { talent: "dna", context, format: "json", angle, stage: ST.stageFor(angle, context, { talent: "dna", seed: "x" }) }
    const sheet = P.sheetPrompt(facts, script.scenes, { all: script.scenes, times: { 1: { a: 0, b: 3 }, 2: { a: 3, b: 7 }, 3: { a: 7, b: 10 }, total: 10 }, ...o })
    const video = P.partVideoPrompt(facts, script.scenes, { max: 10, clip: 10, ...o }).prompt
    assert.ok(sheet.includes("narrow tiled hallway") && sheet.includes("10 DETIK") && sheet.includes("landscape 16:9"), angle)
    assert.ok(/shop model/.test(sheet) && /shop model/.test(video))
    for (const text of [sheet, video]) assert.ok(/grout lines/.test(text) && /reflection always matches/.test(text) === (angle === "mirror"), angle)
    for (const text of [sheet, video]) assert.ok(!/hijab/i.test(text) && !/daylight|(from|beside|by) a window(?! behind a closed curtain)|window light/i.test(text), angle)
  }
  // without a place from the brain: a real room, no light source in it
  for (const kind of Object.keys(G.ROOMS)) for (let n = 0; n < 6; n++) assert.ok(!/window|lamp|daylight|sunny/i.test(G.dressSet(kind === "living" ? "sofa" : kind, "k", n)), kind)
  for (const silent of [true, false]) assert.ok(W.systemPrompt("Indonesia", silent).includes(G.PLACE_RULE))
  const ask = W.userPrompt(facts, { angle: "mirror", silent: true, duration: 10, character: true, images: ["a", "b"] })
  assert.ok(ask.CHARACTER && !("look" in ask))
  // the place is the brain's: no palette, no fixed bedroom for what is worn, a kitchen product keeps its place, the light survives a ";"
  assert.ok(!/cream|beige|taupe|uncluttered|simple background/i.test(G.PLACE_RULE + G.MIRROR_PLACE + G.ROOM_LOOK + G.MIRROR_LOOK))
  assert.ok(!/Where:|bedroom/i.test(X.contextText(base)))
  const pan = F.buildFacts({ url: "https://shopee.co.id/b-i.1.3", name: "Wajan Anti Lengket 24 cm", description: "", specs: [], variants: [], images: [], features: [] })
  assert.match(X.contextText(X.fallbackContext(pan, {})), /Where: .*kitchen/)
  const lit = W.normaliseScript({ ...raw, setting: "the mirror by the front door; a tiled wall; white ceiling light at night" }, facts, { angle: "mirror", silent: true, duration: 10 }).setting
  const night = { ...base, setting: lit, _fromScript: true }
  assert.ok(G.isRoom(night) && ST.stageFor("mirror", night, { talent: "dna" }).setting.includes("white ceiling light at night"))
})

test("post times stay inside the hours, evenly or by a gap, and go on the next day", () => {
  const S = load("src/affiliate/schedule.ts")
  const day = { from: "14:00", until: "20:00" }
  const text = (rule) => S.clockSlots(rule).map(S.clockText).join(" ")
  assert.equal(text({ ...day, gap: null, perDay: 6 }), "14:00 15:12 16:24 17:36 18:48 20:00")
  assert.equal(text({ ...day, gap: 120, perDay: null }), "14:00 16:00 18:00 20:00")
  assert.equal(text({ ...day, gap: 60, perDay: 3 }), "14:00 15:00 16:00")
  assert.equal(text({ ...day, gap: null, perDay: 1 }), "14:00")
  assert.equal(text({ ...day, gap: null, perDay: 6, step: 30 }), "14:00 15:00 16:30 17:30 19:00 20:00")
  assert.match(S.ruleProblem({ ...day, gap: null, perDay: null }), /Jarak atau Maks per hari/)
  assert.match(S.ruleProblem({ from: "20:00", until: "02:00", gap: 60, perDay: null }), /tengah malam/)
  assert.match(S.ruleProblem({ from: "", until: "20:00", gap: 60, perDay: null }), /jam/)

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
