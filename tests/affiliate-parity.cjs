// The Affiliate knowledge modules (src/affiliate/knowledge, adopted from Affiauto v10) must keep giving the same
// prompts, checks, captions and plans. tests/fixtures/affiliate/parity.json holds the outputs on record for the
// cases in tests/affiliate-parity-cases.mjs; this test runs the same cases on Flowpilot's modules.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { spawnSync } = require("node:child_process")

const root = path.resolve(__dirname, "..")

test("knowledge modules give the prompts, checks and plans on record, case by case", () => {
  const run = spawnSync(process.execPath, ["--no-warnings", path.join(__dirname, "affiliate-parity-cases.mjs"), path.join(root, "src", "affiliate", "knowledge")], { encoding: "utf8", timeout: 120000, maxBuffer: 64 * 1024 * 1024 })
  assert.equal(run.status, 0, run.stderr)
  const got = JSON.parse(run.stdout)
  const want = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "affiliate", "parity.json"), "utf8"))
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort())
  const different = Object.keys(want).filter((k) => JSON.stringify(got[k]) !== JSON.stringify(want[k]))
  assert.deepEqual(different, [], "cases that differ from the record: " + different.join(", "))
  assert.ok(Object.keys(want).length > 250)
})

test("knowledge modules never reach Chrome or the extension's brain", () => {
  const dir = path.join(root, "src", "affiliate", "knowledge")
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".js"))) {
    const src = fs.readFileSync(path.join(dir, file), "utf8")
    assert.ok(!/\bchrome\./.test(src), file + " uses chrome.*")
    assert.ok(!/from '\.\/(llm|bridge|clock|license)\.js'/.test(src), file + " imports an extension module")
  }
})
