const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const ts = require("typescript")

const root = path.resolve(__dirname, "..")

function loadTsModule(relPath) {
  const source = fs.readFileSync(path.join(root, relPath), "utf8")
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText
  const mod = { exports: {} }
  const customRequire = (spec) => {
    if (spec === "@tauri-apps/api/core") return { invoke: async () => null }
    return require(spec)
  }
  new Function("module", "exports", "require", transpiled)(mod, mod.exports, customRequire)
  return mod.exports
}

test("parseFlowImportText parses TXT, headered CSV, headerless CSV, Workspace emails, and duplicates", () => {
  const { parseFlowImportText } = loadTsModule("src/services/flow-import.ts")
  const existing = new Set(["already@gmail.com"])
  const raw = [
    "email,password,name",
    "user1@gmail.com,pass123",
    "admin@workspace.co.id;pw;Workspace Team",
    "txt_only@gmail.com",
    "already@gmail.com,ignored",
    "user1@gmail.com,dup",
    "not-valid,pw",
  ].join("\n")

  const rows = parseFlowImportText(raw, existing)
  assert.equal(rows.length, 6)

  assert.equal(rows[0].email, "user1@gmail.com")
  assert.equal(rows[0].profileName, "user1@gmail.com")
  assert.equal(rows[0].password, "pass123")
  assert.equal(rows[0].status, "ready")

  assert.equal(rows[1].email, "admin@workspace.co.id")
  assert.equal(rows[1].profileName, "Workspace Team")
  assert.equal(rows[1].password, "pw")
  assert.equal(rows[1].status, "ready")

  assert.equal(rows[2].email, "txt_only@gmail.com")
  assert.equal(rows[2].profileName, "txt_only@gmail.com")
  assert.equal(rows[2].password, "")
  assert.equal(rows[2].status, "ready")

  assert.equal(rows[3].status, "duplicate")
  assert.equal(rows[4].status, "duplicate")
  assert.equal(rows[5].status, "invalid")
})

test("parseFlowImportText handles headerless CSV and quoted commas", () => {
  const { parseFlowImportText } = loadTsModule("src/services/flow-import.ts")
  const rows = parseFlowImportText('a@gmail.com,"p,w"\nb@corp.io\n', new Set())
  assert.equal(rows.length, 2)
  assert.equal(rows[0].email, "a@gmail.com")
  assert.equal(rows[0].password, "p,w")
  assert.equal(rows[0].profileName, "a@gmail.com")
  assert.equal(rows[1].email, "b@corp.io")
  assert.equal(rows[1].profileName, "b@corp.io")
  assert.equal(rows[1].password, "")
})

test("FlowImportLoginDialog uses Bulk Add Account title, compact scrollable paste, and aria-modal", () => {
  const src = fs.readFileSync(
    path.join(root, "src/components/modals/FlowImportLoginDialog.tsx"),
    "utf8"
  )
  assert.ok(src.includes("Bulk Add Account"))
  assert.ok(src.includes('aria-modal="true"'))
  assert.ok(src.includes("flow-import-textarea"))
  assert.ok(!src.includes("\u2014"), "must not contain em dash")
})
