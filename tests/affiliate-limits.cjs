// Message limit of the web brains: found on the page, the profile rests until the reset, the next one is used.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const ts = require("typescript")

const root = path.resolve(__dirname, "..")
function load(file, imports = {}) {
  const out = ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const mod = { exports: {} }
  new Function("module", "exports", "require", out)(mod, mod.exports, (n) => imports[n] || {})
  return mod.exports
}
const L = load("src/affiliate/limits.ts")

const text = (nodeValue) => ({ nodeType: 3, nodeValue })
const el = (tag, kids, skipped = false) => ({ nodeType: 1, tagName: tag.toUpperCase(), childNodes: kids.map((k) => (typeof k === "string" ? text(k) : k)), matches: () => skipped })
const read = (...kids) => new Function("document", `return ${L.PAGE_LIMIT}`)({ body: el("body", kids), querySelector: () => null })

test("Claude's banner is read across its link, and its dialog too", () => {
  const banner = el("div", [el("span", ["You are out of free ", el("a", ["messages", el("span", ["(opens in new tab)"])]), " until 6:10 PM"])])
  assert.equal(read(banner, el("button", ["Upgrade"])), "You are out of free messages until 6:10 PM")
  assert.match(read(el("h2", ["Upgrade to keep chatting"]), el("p", ["You hit your 5-hour message limit. It resets at 6:10 PM, or you can upgrade for higher limits."])), /^You hit your 5-hour/)
  assert.equal(read(el("div", ["You\u2019ve reached your weekly limit"])), "You've reached your weekly limit")
})

test("a prompt, a chat title or a warning is not a limit", () => {
  assert.equal(read(el("div", ["out of free messages until 6:10 PM"], true), el("p", ["Afternoon"])), "")
  assert.equal(read(el("p", ["Approaching your usage limit: 4 messages left"])), "")
  assert.match(L.PAGE_LIMIT, /contenteditable/)
})

test("without a known sentence, Claude's Upgrade link or dialog says it", () => {
  const page = (sentence) => new Function("document", `return ${L.PAGE_LIMIT}`)({
    body: el("body", [sentence]),
    querySelector: (q) => (/from=ratelimit/.test(q) && /message_limit_modal/.test(q) ? { textContent: "Upgrade", parentElement: { textContent: sentence, parentElement: null } } : null),
  })
  const said = page("Pesan gratis Anda habis sampai pukul 18.10")
  assert.equal(said, "message limit reached: Pesan gratis Anda habis sampai pukul 18.10")
  assert.equal(new Date(L.limitUntil(said)).getHours(), 18)
  assert.equal(page("3 free messages remaining until 6:10 PM"), "")
})

test("the limit said as a normal answer is not taken as the answer", () => {
  assert.equal(L.limitReply("\ue08f\nYou\u2019ve hit your limit for Claude messages. Resets at 6:10 PM."), "You've hit your limit for Claude messages. Resets at 6:10 PM.")
  assert.equal(L.limitReply('{"hook":"kamu sudah hit your limit"}'), "")
  assert.equal(L.limitReply("Kaos ini adem dipakai seharian."), "")
  const e = new L.LimitError("Claude web", "You've hit your limit for Claude messages. Resets at 6:10 PM.")
  assert.deepEqual([new Date(e.until).getHours(), new Date(e.until).getMinutes()], [18, 11])
})

test("the reset time is the next time the clock shows it", () => {
  const now = new Date(2026, 11, 28, 15, 0).getTime()
  const at = (t) => { const d = new Date(L.limitUntil(t, now)); return [d.getDate(), d.getHours(), d.getMinutes()] }
  assert.deepEqual(at("You are out of free messages until 6:10 PM"), [28, 18, 11])
  assert.deepEqual(at("It resets at 2 AM"), [29, 2, 1])
  assert.deepEqual(at("out of messages until 18.10"), [28, 18, 11])
  assert.deepEqual(at("usage limit reached"), [28, 16, 0])
})

test("a profile out of messages is skipped until its reset, others follow", async () => {
  const opened = []
  const B = load("src/affiliate/browser.ts", { "@tauri-apps/api/core": { invoke: async (_c, { tool, args }) => {
    if (tool === "service_list_profiles") return { profiles: [{ id: "a", name: "A" }, { id: "b", name: "B" }] }
    if (tool === "browser_open") { opened.push(args.profile_id); return { session_id: "s" + opened.length } }
    return {}
  } } })
  const pool = new B.SessionPool(() => ({ claude: "a" }))
  await pool.session("claude")
  assert.equal(await pool.rotate("claude", Date.now() + 200), true)
  await pool.session("claude")
  assert.equal(await pool.rotate("claude"), false)
  await assert.rejects(pool.session("claude"), /Every claude profile/)
  await new Promise((r) => setTimeout(r, 250))
  await pool.session("claude")
  assert.deepEqual(opened, ["a", "b", "a"])
})

test("Claude's prompt is inserted, never pasted", () => {
  const web = fs.readFileSync(path.join(root, "src/affiliate/webBrains.ts"), "utf8")
  assert.match(web, /label: "Claude web"[\s\S]{0,400}type: INSERT\.replace/)
  const chat = fs.readFileSync(path.join(root, "src-tauri/src/automation/scripts/claude.js"), "utf8")
  assert.doesNotMatch(chat, /new ClipboardEvent/)
})

test("a brain moves on from a profile another task holds; a posting account is never swapped", async () => {
  const opened = []
  const held = new Set(["a"])
  const B = load("src/affiliate/browser.ts", { "@tauri-apps/api/core": { invoke: async (_c, { tool, args }) => {
    if (tool === "service_list_profiles") return { profiles: [{ id: "a", name: "A" }, { id: "b", name: "B" }] }
    if (tool === "browser_open") {
      opened.push(args.profile_id)
      if (held.has(args.profile_id)) throw 'Failed("This browser profile already has an automation task")'
      return { session_id: "s" + opened.length }
    }
    return {}
  } } })
  const pool = new B.SessionPool(() => ({}))
  assert.equal((await pool.session("claude")).profileId, "b")
  assert.deepEqual(opened, ["a", "b"])
  await assert.rejects(pool.session("tiktok"), (e) => /already has an automation task/.test(String(e)))
  assert.equal(opened.length, 3)
  held.add("b")
  // the reason must not read as "used up", or the brain would try the same profiles again without end
  const busy = await new B.SessionPool(() => ({})).session("claude").catch((e) => e.message)
  const webBrains = fs.readFileSync(path.join(root, "src/affiliate/webBrains.ts"), "utf8")
  const brain = fs.readFileSync(path.join(root, "src/affiliate/brain.ts"), "utf8")
  const regex = (src, name) => new Function(`return ${new RegExp(`${name} = (/.*/i)`).exec(src)[1]}`)()
  assert.match(busy, /in use by other tasks/)
  assert.doesNotMatch(busy, regex(webBrains, "PROFILE_OUT"))
  assert.match(busy, regex(brain, "SWITCHABLE"))
})
