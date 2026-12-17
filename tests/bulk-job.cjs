const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

function loadBulkJobModule(invokeImpl) {
  const exports = {}
  let progressHandler = null
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync('src/services/bulk-job.ts', 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText,
    {
      exports,
      require: (name) => {
        if (name === 'react') return { useSyncExternalStore: (_, get) => get() }
        if (name === '@tauri-apps/api/event') {
          return {
            listen: (_channel, cb) => {
              progressHandler = cb
              return Promise.resolve(() => {})
            },
          }
        }
        return { invoke: invokeImpl }
      },
    }
  )
  return { exports, emit: (payload) => progressHandler && progressHandler({ payload }) }
}

test('bulk-job: exposes live outputFolder while busy, tracks progress, deduplicates logs, and guards duplicate starts', async () => {
  let resolveRun
  const calls = []
  const { exports, emit } = loadBulkJobModule(async (command, args) => {
    calls.push({ command, args })
    return new Promise((resolve) => {
      resolveRun = resolve
    })
  })

  const first = exports.startBulkVideo(
    {
      jsonPath: 'C:\\the_wrong_number.json',
      outputDir: 'D:\\Garapan\\drama',
      profileId: 'p1',
      profileOrder: ['p1', 'p2'],
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      quality: '720p',
      outputMode: 'merge',
      startEpisode: null,
      endEpisode: null,
      selectedClips: ['3:2'],
      forceRegenerate: true,
      excludedProfileIds: ['p3'],
    },
    'THE WRONG NUMBER'
  )

  assert.equal(exports.useBulkJob().busy, true)
  assert.equal(exports.useBulkJob().phase, 'setup')
  assert.equal(exports.useBulkJob().outputFolder, 'D:\\Garapan\\drama\\THE WRONG NUMBER')
  assert.deepEqual(calls[0].args.input.selectedClips, ['3:2'])
  assert.equal(calls[0].args.input.forceRegenerate, true)
  assert.deepEqual(calls[0].args.input.excludedProfileIds, ['p3'])

  emit({
    level: 'ok',
    message: '[Asset 1/11] @elena generated, renamed, saved elena.png.',
    phase: 'assets',
    assetsDone: 1,
    assetsTotal: 11,
    videosDone: 0,
    videosTotal: 1,
    activeProfile: 'p1',
  })
  emit({
    level: 'ok',
    message: '[Asset 1/11] @elena generated, renamed, saved elena.png.',
    phase: 'assets',
    assetsDone: 1,
    assetsTotal: 11,
  })

  assert.equal(exports.useBulkJob().phase, 'assets')
  assert.equal(exports.useBulkJob().assetsDone, 1)
  assert.equal(exports.useBulkJob().assetsTotal, 11)
  assert.equal(exports.useBulkJob().videosTotal, 1)
  assert.equal(exports.useBulkJob().logs.length, 2)
  assert.equal(exports.useBulkJob().logs[1].level, 'ok')

  await exports.startBulkVideo({
    jsonPath: 'C:\\v2.json',
    outputDir: 'D:\\Garapan\\stickman',
    profileId: 'p1',
    profileOrder: ['p1'],
    model: 'Veo 3.1 - Lite',
    aspectRatio: '16:9',
    quality: '720p',
    outputMode: 'merge',
  })
  assert.equal(calls.length, 1)

  resolveRun('D:\\Garapan\\drama\\THE WRONG NUMBER\\Episode 03 - The Call.mp4')
  await first

  const doneState = exports.useBulkJob()
  assert.equal(doneState.busy, false)
  assert.equal(doneState.phase, 'done')
  assert.equal(doneState.outputFolder, 'D:\\Garapan\\drama\\THE WRONG NUMBER')
})

test('bulk-job: extracts resume UUID on error, keeps outputFolder, and sets live outputFolder on resume', async () => {
  const jobUuid = '123e4567-e89b-12d3-a456-426614174000'
  let rejectRun
  let resolveResume
  const calls = []
  const { exports, emit } = loadBulkJobModule(async (command, args) => {
    calls.push({ command, args: args ? JSON.parse(JSON.stringify(args)) : undefined })
    if (command === 'cancel_bulk_video') return
    if (command === 'resume_bulk_video') {
      return new Promise((resolve) => {
        resolveResume = resolve
      })
    }
    return new Promise((_, reject) => {
      rejectRun = reject
    })
  })

  exports.appendBulkLog('info', 'Loaded "v2" (4 assets, 6 videos)')
  assert.equal(exports.useBulkJob().logs.length, 1)

  const runPromise = exports.startBulkVideo(
    {
      jsonPath: 'C:\\v2.json',
      outputDir: 'D:\\Garapan\\stickman',
      profileId: 'p1',
      profileOrder: ['p1'],
      model: 'Veo 3.1 - Lite',
      aspectRatio: '16:9',
      quality: '720p',
      outputMode: 'separate',
    },
    'The Great Egg Heist'
  )

  assert.equal(exports.useBulkJob().outputFolder, 'D:\\Garapan\\stickman\\The Great Egg Heist')

  await exports.cancelBulkVideo()
  assert.equal(exports.useBulkJob().cancelling, true)
  const countBeforeClear = exports.useBulkJob().logs.length
  exports.clearBulkLogs()
  assert.equal(exports.useBulkJob().logs.length, countBeforeClear)

  emit({ level: 'error', message: `All profiles exhausted. Resume job: ${jobUuid}`, phase: 'error' })
  rejectRun(new Error(`All profiles exhausted. Resume job: ${jobUuid}`))
  await runPromise

  const errState = exports.useBulkJob()
  assert.equal(errState.busy, false)
  assert.equal(errState.cancelling, false)
  assert.equal(errState.phase, 'error')
  assert.equal(errState.resumeJob, jobUuid)
  assert.equal(errState.outputFolder, 'D:\\Garapan\\stickman\\The Great Egg Heist')
  assert.equal(errState.logs[errState.logs.length - 1].level, 'error')

  exports.clearBulkLogs()
  assert.equal(exports.useBulkJob().logs.length, 0)
  assert.equal(exports.useBulkJob().phase, 'idle')

  const resumePromise = exports.resumeBulkVideo(jobUuid, 'D:\\Garapan\\drama\\THE WRONG NUMBER')
  assert.equal(exports.useBulkJob().busy, true)
  assert.equal(exports.useBulkJob().outputFolder, 'D:\\Garapan\\drama\\THE WRONG NUMBER')
  resolveResume('D:\\Garapan\\drama\\THE WRONG NUMBER')
  await resumePromise
  assert.equal(exports.useBulkJob().busy, false)
  assert.equal(exports.useBulkJob().phase, 'done')
  assert.deepEqual(calls[calls.length - 1], {
    command: 'resume_bulk_video',
    args: { jobId: jobUuid },
  })
})

test('bulk-job: IPC wrappers invoke exact Rust command names and argument keys', async () => {
  const calls = []
  const sampleUnfinished = [
    {
      jobId: '864b753b-ed16-4727-9720-00ae6b66d6ca',
      projectName: 'THE WRONG NUMBER',
      projectDir: 'D:\\Out\\THE WRONG NUMBER',
      jsonPath: 'C:\\the_wrong_number.json',
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      quality: '720p',
      assetsDone: 11,
      assetsTotal: 11,
      videosDone: 12,
      videosTotal: 30,
      currentEpisode: 3,
      statusNote: 'Stopped after Episode 2',
      updatedAtMs: 1730000000000,
    },
  ]

  const { exports } = loadBulkJobModule(async (command, args) => {
    calls.push({ command, args: args ? JSON.parse(JSON.stringify(args)) : undefined })
    if (command === 'get_bulk_excluded_profiles') return ['prof-2']
    if (command === 'save_bulk_excluded_profiles') return args.profileIds
    if (command === 'set_bulk_stop_after_episode') return args.episode
    if (command === 'list_unfinished_bulk_jobs') return sampleUnfinished
    if (command === 'delete_unfinished_bulk_job') return true
    throw new Error(`Unexpected command: ${command}`)
  })

  assert.deepEqual(await exports.loadExcludedBulkProfiles(), ['prof-2'])
  assert.deepEqual(await exports.saveExcludedBulkProfiles(['prof-2', 'prof-4']), ['prof-2', 'prof-4'])
  assert.equal(await exports.setBulkStopAfterEpisode(3), 3)
  assert.equal(await exports.setBulkStopAfterEpisode(null), null)
  assert.deepEqual(await exports.listUnfinishedBulkJobs(), sampleUnfinished)
  assert.equal(await exports.deleteUnfinishedBulkJob('864b753b-ed16-4727-9720-00ae6b66d6ca'), true)

  assert.deepEqual(calls, [
    { command: 'get_bulk_excluded_profiles', args: undefined },
    { command: 'save_bulk_excluded_profiles', args: { profileIds: ['prof-2', 'prof-4'] } },
    { command: 'set_bulk_stop_after_episode', args: { episode: 3 } },
    { command: 'set_bulk_stop_after_episode', args: { episode: null } },
    { command: 'list_unfinished_bulk_jobs', args: undefined },
    {
      command: 'delete_unfinished_bulk_job',
      args: { jobId: '864b753b-ed16-4727-9720-00ae6b66d6ca' },
    },
  ])
})

test('bulk-job: summarizeTargetSelection and resolveBulkProjectFolder format episodic and single-video targets cleanly', () => {
  const { exports } = loadBulkJobModule(async () => null)

  assert.equal(
    exports.resolveBulkProjectFolder('D:\\Garapan\\drama\\', 'THE WRONG NUMBER: Final?'),
    'D:\\Garapan\\drama\\THE WRONG NUMBER Final'
  )
  assert.equal(exports.resolveBulkProjectFolder('D:\\', 'CON'), 'D:\\CON_project')

  const dramaPreview = {
    jsonPath: 'C:\\drama.json',
    fileName: 'drama.json',
    projectName: 'THE WRONG NUMBER',
    assetCount: 11,
    videoCount: 30,
    assetNames: ['elena'],
    episodeCount: 5,
    hasCustomDuration: true,
    episodes: Array.from({ length: 5 }, (_, epIdx) => ({
      episode: epIdx + 1,
      title: `Part ${epIdx + 1}`,
      videoCount: 6,
      clips: Array.from({ length: 6 }, (__, clipIdx) => ({
        sceneNumber: clipIdx + 1,
        duration: 10,
        promptPreview: `Scene ${clipIdx + 1}`,
      })),
    })),
  }

  assert.equal(
    exports.summarizeTargetSelection(dramaPreview, [], false),
    'All (5 episodes, 30 clips)'
  )
  assert.equal(
    exports.summarizeTargetSelection(dramaPreview, ['3:2'], true),
    'Ep 3 (Clip 2) - Overwrite'
  )
  assert.equal(
    exports.summarizeTargetSelection(
      dramaPreview,
      [
        ...dramaPreview.episodes[1].clips.map((c) => `2:${c.sceneNumber}`),
        ...dramaPreview.episodes[2].clips.map((c) => `3:${c.sceneNumber}`),
      ],
      false
    ),
    '2 episodes (12 clips)'
  )
  assert.equal(
    exports.summarizeTargetSelection(
      dramaPreview,
      dramaPreview.episodes[0].clips.map((c) => `1:${c.sceneNumber}`),
      false
    ),
    'Ep 1 (6 clips)'
  )

  const singlePreview = {
    jsonPath: 'C:\\single.json',
    fileName: 'single.json',
    projectName: 'Stickman Run',
    assetCount: 2,
    videoCount: 4,
    assetNames: ['hero', 'villain'],
    episodeCount: 0,
  }
  assert.equal(exports.summarizeTargetSelection(singlePreview, [], false), 'All (4 clips)')
  assert.equal(
    exports.summarizeTargetSelection(singlePreview, ['1:2'], true),
    'Clip 2 - Overwrite'
  )
})

test('bulk-job & motion-job: setup drafts persist across view switches and reload preferences from localStorage', () => {
  const storage = new Map()
  const mockLocalStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  }

  function loadWithStorage(filePath) {
    const exports = {}
    vm.runInNewContext(
      ts.transpileModule(fs.readFileSync(filePath, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
      }).outputText,
      {
        exports,
        localStorage: mockLocalStorage,
        require: (name) => {
          if (name === 'react') return { useSyncExternalStore: (_, get) => get() }
          if (name === '@tauri-apps/api/event') return { listen: () => Promise.resolve(() => {}) }
          return { invoke: async () => null }
        },
      }
    )
    return exports
  }

  const bulk = loadWithStorage('src/services/bulk-job.ts')
  bulk.updateBulkDraft({
    preview: {
      jsonPath: 'C:\\v2.json',
      fileName: 'v2.json',
      projectName: 'The Great Egg Heist',
      assetCount: 4,
      videoCount: 6,
      assetNames: ['grog', 'bram', 'tiko', 'egg_bird'],
      episodeCount: 2,
      hasCustomDuration: true,
    },
    outputDir: 'D:\\Garapan\\stickman',
    profileId: 'prof-2',
    model: 'Omni 1.2 Flash',
    aspectRatio: '9:16',
    quality: '1080p',
    outputMode: 'separate',
    savedJobId: '864b753b-ed16-4727-9720-00ae6b66d6ca',
    selectedClips: ['2:1'],
    forceRegenerate: true,
  })
  assert.equal(bulk.useBulkDraft().preview.projectName, 'The Great Egg Heist')
  assert.equal(bulk.useBulkDraft().preview.episodeCount, 2)
  assert.equal(bulk.useBulkDraft().model, 'Omni 1.2 Flash')
  assert.equal(bulk.useBulkDraft().aspectRatio, '9:16')
  assert.deepEqual(bulk.useBulkDraft().selectedClips, ['2:1'])
  assert.equal(bulk.useBulkDraft().forceRegenerate, true)

  const bulkReloaded = loadWithStorage('src/services/bulk-job.ts')
  assert.equal(bulkReloaded.useBulkDraft().outputDir, 'D:\\Garapan\\stickman')
  assert.equal(bulkReloaded.useBulkDraft().profileId, 'prof-2')
  assert.equal(bulkReloaded.useBulkDraft().model, 'Omni 1.2 Flash')
  assert.equal(bulkReloaded.useBulkDraft().aspectRatio, '9:16')
  assert.equal(bulkReloaded.useBulkDraft().quality, '1080p')
  assert.equal(bulkReloaded.useBulkDraft().outputMode, 'separate')

  const motion = loadWithStorage('src/services/motion-job.ts')
  motion.updateMotionDraft({
    characterImage: 'D:\\char.png',
    motionVideo: 'D:\\dance.mp4',
    prompt: 'Keep lighting warm',
    profileId: 'prof-3',
    aspectRatio: '16:9',
    model: 'Omni 1.2 Flash',
    preserveAudio: false,
    savedJobId: '123e4567-e89b-12d3-a456-426614174000',
  })
  assert.equal(motion.useMotionDraft().characterImage, 'D:\\char.png')
  assert.equal(motion.useMotionDraft().motionVideo, 'D:\\dance.mp4')
  assert.equal(motion.useMotionDraft().prompt, 'Keep lighting warm')
  assert.equal(motion.useMotionDraft().preserveAudio, false)

  const motionReloaded = loadWithStorage('src/services/motion-job.ts')
  assert.equal(motionReloaded.useMotionDraft().profileId, 'prof-3')
  assert.equal(motionReloaded.useMotionDraft().aspectRatio, '16:9')
  assert.equal(motionReloaded.useMotionDraft().model, 'Omni 1.2 Flash')
  assert.equal(motionReloaded.useMotionDraft().preserveAudio, false)
})

test('BulkVideo.tsx: templates use null duration, unfinished jobs render compact table, and dialogs declare aria-modal', () => {
  const src = fs.readFileSync('src/components/BulkVideo.tsx', 'utf8')
  assert.equal(src.includes('duration: 6'), false)
  assert.match(src, /duration:\s*null/)
  assert.match(src, /Short Drama \(Episodes\)/)
  assert.equal(src.includes('bulk-resume-details'), false)
  assert.equal(src.includes('bulk-unfinished-list'), false)
  assert.match(src, /<table className="bulk-unfinished-table" aria-label="Unfinished Bulk Video jobs">/)
  assert.match(src, /<th scope="col">Project<\/th>/)
  assert.match(src, /<th scope="col">Progress<\/th>/)
  assert.match(src, /<th scope="col">Status<\/th>/)
  assert.match(src, /<th scope="col">Actions<\/th>/)
  assert.match(src, /Unfinished jobs/)
  assert.match(src, /aria-label="Stop after episode"/)
  assert.match(src, /Uncheck at least one excluded profile/)
})
