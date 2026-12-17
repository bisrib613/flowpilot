const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')

test('service webviews use pure native downloads without JS monkey-patching', () => {
  assert.equal(
    fs.existsSync(path.join(root, 'src-tauri', 'src', 'native_downloads.js')),
    false,
    'native_downloads.js must stay removed'
  )
  const webviewManagerDir = path.join(root, 'src-tauri', 'src', 'webview_manager')
  const webviewManager = fs
    .readdirSync(webviewManagerDir)
    .filter((name) => name.endsWith('.rs'))
    .map((name) => fs.readFileSync(path.join(webviewManagerDir, name), 'utf8'))
    .join('\n')
  const automationBrowser = fs.readFileSync(
    path.join(root, 'src-tauri', 'src', 'automation', 'browser.rs'),
    'utf8'
  )
  assert.equal(webviewManager.includes('native_downloads.js'), false)
  assert.equal(automationBrowser.includes('native_downloads.js'), false)
  assert.ok(webviewManager.includes('.on_download(crate::native_downloads::handle)'))
  assert.ok(automationBrowser.includes('crate::native_downloads::handle'))
})
