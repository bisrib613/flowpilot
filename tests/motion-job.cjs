const {test}=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm'), ts=require('typescript')
test('navigation/remount keeps the running job and prevents a duplicate submission', async()=>{
  let finish; const calls=[], exports={}
  let progressHandler = null
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/services/motion-job.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{
    exports, require: name=>{
      if (name==='react') return {useSyncExternalStore:(_,get)=>get()}
      if (name==='@tauri-apps/api/event') return {listen: (channel, cb) => { progressHandler = cb; return Promise.resolve(()=>{}) }}
      return {invoke: async(command)=>{
        calls.push(command); return new Promise(resolve=>finish=resolve)
      }}
    }
  })
  const first=exports.generateMotion({})
  assert.equal(exports.useMotionJob().busy,true)
  assert.ok(exports.useMotionJob().logs.length >= 1)
  if (progressHandler) {
    progressHandler({ payload: 'Processing video reference... (45%)' })
    assert.equal(exports.useMotionJob().status, 'Processing video reference... (45%)')
    assert.ok(exports.useMotionJob().logs.includes('Processing video reference... (45%)'))
  }
  await exports.generateMotion({}); assert.equal(calls.length,1)
  finish('output.mp4'); await first
  assert.equal(exports.useMotionJob().busy,false); assert.match(exports.useMotionJob().status,/output.mp4/)
  assert.equal(exports.useMotionJob().outputPath, 'output.mp4')
})

test('cancelMotion sets cancelling guard so late progress events do not overwrite stopping message', async()=>{
  let finish; const exports={}
  let progressHandler = null
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/services/motion-job.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{
    exports, require: name=>{
      if (name==='react') return {useSyncExternalStore:(_,get)=>get()}
      if (name==='@tauri-apps/api/event') return {listen: (channel, cb) => { progressHandler = cb; return Promise.resolve(()=>{}) }}
      return {invoke: async(command)=>{
        if (command === 'cancel_motion') return
        return new Promise(resolve=>finish=resolve)
      }}
    }
  })
  const jobPromise = exports.generateMotion({})
  await exports.cancelMotion()
  assert.equal(exports.useMotionJob().cancelling, true)
  assert.match(exports.useMotionJob().status, /Stopping/)
  if (progressHandler) {
    progressHandler({ payload: 'Late progress update' })
    assert.match(exports.useMotionJob().status, /Stopping/)
  }
  finish('cancelled-output.mp4'); await jobPromise
  assert.equal(exports.useMotionJob().cancelling, false)
})
