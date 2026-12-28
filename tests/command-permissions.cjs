const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const read = (path) => fs.readFileSync(path, 'utf8')
const manifest = new Set([...read('src-tauri/build.rs').matchAll(/"([a-z_]+)"/g)].map(match => match[1]))
const handler = read('src-tauri/src/lib.rs').replace(/#\[cfg[^\n]+\]\s*[^\n]+,/g, '').match(/generate_handler!\[([\s\S]*?)\]/)[1]
const registered = new Set(handler.split(',').map(name => name.trim().split('::').pop()).filter(Boolean))
const capability = JSON.parse(read('src-tauri/capabilities/default.json'))
const invoked = new Set([
  'src/App.tsx',
  'src/components/AccountsView.tsx',
  'src/hooks/useBookmarks.ts',
  'src/hooks/useProfileDragReorder.ts',
  'src/components/FlowShell.tsx',
  'src/components/FacebookPageView.tsx',
  'src/components/settings/DownloadSettings.tsx',
  'src/components/settings/GoogleReLoginSettings.tsx',
  'src/components/settings/NameGeneratorSettings.tsx',
  'src/components/settings/McpSettings.tsx',
  'src/services/account-store.ts',
  'src/components/PromptLibrary.tsx',
  'src/components/MotionControl.tsx',
  'src/components/BulkVideo.tsx',
  'src/components/ConsoleLog.tsx',
  'src/components/FFmpegStatus.tsx',
  'src/services/motion-job.ts',
  'src/services/bulk-job.ts',
  'src/affiliate/settings.ts',
  'src/affiliate/projects.ts',
  'src/affiliate/brain.ts',
  'src/affiliate/browser.ts',
  'src/affiliate/engine/video.ts',
  'src/affiliate/engine/run.ts',
  'src/affiliate/reader.ts',
  'src/components/affiliate/VideoProject.tsx',
  'src/components/affiliate/dialogs.tsx',
  'src/components/affiliate/ProjectList.tsx',
  'src/affiliate/store.ts',
  'src/components/ExcludeProfilesDialog.tsx',
  'src/components/affiliate/ImageProject.tsx',
  'src/affiliate/publish.ts',
  'src/affiliate/threadsClock.ts',
  'src/affiliate/engine/pipeline.ts',
  'src/components/affiliate/AffiliateSettings.tsx',
  'src/affiliate/engine/video.ts',
  'src/affiliate/engine/postaff.ts',
  'src/affiliate/render/merge.ts',
  'src/affiliate/tts.ts',
  'src/affiliate/posting.ts',
].flatMap(path =>
  [...read(path).matchAll(/(?:invoke|workspaceCommand)(?:<[^>]+>)?\(\s*"([a-z_]+)"/g)].map(match => match[1])))
test('registered application commands are declared in the build manifest', () => {
  assert.deepEqual([...registered].filter(name => !manifest.has(name)), [])
  for (const legacy of ['open_google_flow', 'close_google_flow', 'resize_google_flow', 'remove_google_flow_account', 'clear_google_flow_cache']) {
    assert.equal(registered.has(legacy), false, `legacy ambiguous command must stay removed: ${legacy}`)
    assert.equal(manifest.has(legacy), false, `legacy ambiguous command must stay removed from build.rs: ${legacy}`)
  }
})
test('local UI commands are registered and granted by the main capability', () => {
  assert.ok(invoked.has('prepare_workspace'))
  assert.ok(invoked.has('close_profiles'))
  assert.ok(invoked.has('close_workspaces'))
  assert.deepEqual([...invoked].filter(name => !registered.has(name)), [])
  assert.deepEqual([...invoked].filter(name => !capability.permissions.includes(`allow-${name.replaceAll('_', '-')}`)), [])
})
test('workspace management grants stay local', () => {
  assert.deepEqual(capability.windows, ['main'])
  assert.equal(capability.remote, undefined)
  for (const file of fs.readdirSync('src-tauri/capabilities').filter(name => name.endsWith('.json'))) {
    const entry = JSON.parse(read(`src-tauri/capabilities/${file}`))
    if (entry.remote) assert.ok(!entry.permissions.some(name => ['allow-prepare-workspace', 'allow-close-profiles', 'allow-close-workspaces', 'allow-name-generator-status', 'allow-name-generator-save-key', 'allow-name-generator-disable'].includes(name)))
  }
})
