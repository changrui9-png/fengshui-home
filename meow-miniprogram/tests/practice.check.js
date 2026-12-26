const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { analyze, compare } = require('../miniprogram/lib/sound')
const scenes = require('../miniprogram/lib/scenes')
const { rigs, Motion, pose } = require('../miniprogram/lib/motion')

const root = path.join(__dirname, '..', 'miniprogram')
function read(file) {
  const data = fs.readFileSync(path.join(root, file))
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
}

let page, logs, recording, player
const mic = {
  onStart(fn) { this.started = fn },
  onStop(fn) { this.stopped = fn },
  onError(fn) { this.failed = fn },
  onInterruptionBegin(fn) { this.interrupt = fn },
  onFrameRecorded(fn) { this.frame = fn },
  start(options) { logs.push(['start', options]); this.started() },
  stop() { logs.push('stop'); this.stopped({ tempFilePath: 'wxfile://tmp/voice.wav' }) }
}
const files = {
  readFileSync: read,
  writeFileSync(file, bytes) {
    assert.equal(file, `wxfile://usr/example-${page.data.cat.id}.wav`)
    assert.deepEqual(bytes, read(`assets/audio/${page.data.cat.id}.wav`))
    logs.push('example')
  },
  readFile({ filePath, success }) {
    assert.equal(filePath, 'wxfile://tmp/voice.wav')
    logs.push('read')
    success({ data: recording })
  }
}
let definition
global.Page = options => { definition = options }
require('../miniprogram/pages/practice/index')

beforeEach(() => {
  logs = []
  recording = read('assets/audio/greet.wav')
  global.wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getMenuButtonBoundingClientRect: () => ({ top: 48, height: 32 }),
    getFileSystemManager: () => files,
    getRecorderManager: () => mic,
    requirePrivacyAuthorize({ success }) { logs.push('privacy'); success() },
    authorize({ scope, success }) { logs.push(scope); success() },
    createInnerAudioContext() {
      player = {
        onEnded(fn) { this.end = fn }, onError(fn) { this.fail = fn },
        onPlay(fn) { this.begin = fn }, onWaiting(fn) { this.wait = fn },
        onPause(fn) { this.pause = fn }, onTimeUpdate(fn) { this.update = fn },
        play() { logs.push('play') }, destroy() { logs.push('destroy') }
      }
      return player
    }
  }
  page = {
    ...definition, data: { ...definition.data },
    setData(patch) { Object.assign(this.data, patch) }
  }
  page.onLoad()
})
afterEach(() => page.onUnload())

test('情境与不同的猫图、示范音频和动作一一对应，主包小于 2 MB', () => {
  assert.equal(new Set(scenes.map(s => s.breed)).size, scenes.length)
  assert.equal(new Set(scenes.map(s => Buffer.from(read(`assets/images/${s.id}.jpg`)).toString('base64'))).size, scenes.length)
  assert.deepEqual(Object.keys(rigs).sort(), scenes.map(s => s.id).sort())
  for (const { id } of scenes) {
    const mask = new DataView(read(`assets/masks/${id}.png`))
    assert.equal(mask.getUint32(0), 0x89504e47)
    assert.equal(mask.getUint32(16), mask.getUint32(20))
  }
  const sounds = scenes.map(({ id }) => analyze(read(`assets/audio/${id}.wav`)))
  for (const a of sounds) {
    for (const b of sounds) {
      const { score } = compare(a, b)
      if (a === b) assert.equal(score, 100)
      else assert.ok(score >= 0 && score < 80)
    }
  }
  const total = fs.readdirSync(root, { recursive: true })
    .map(name => fs.statSync(path.join(root, name)))
    .reduce((sum, stat) => sum + (stat.isFile() ? stat.size : 0), 0)
  assert.ok(total < 2000000)
})

test('试听不申请权限；切换情境或开始录音会停止播放', () => {
  assert.deepEqual(logs, [])
  for (const s of scenes) {
    page.play()
    assert.equal(page.data.cat.id, s.id)
    assert.equal(player.src, `wxfile://usr/example-${s.id}.wav`)
    player.duration = 2
    player.currentTime = 1
    player.update()
    assert.equal(page.data.progress, 18)
    page.next()
    assert.equal(page.data.playing, false)
  }
  assert.equal(page.data.selected, 0)
  assert.equal(logs.includes('privacy'), false)
  logs = []
  page.play()
  page.record()
  assert.deepEqual(logs, ['example', 'play', 'destroy', 'privacy', 'scope.record',
    ['start', { duration: 5000, sampleRate: 16000, numberOfChannels: 1, format: 'PCM', frameSize: 1 }]])
  page.next()
  assert.equal(page.data.selected, 0)
  page.record()
  assert.equal(page.data.result.score, 100)
  assert.equal(page.data.phase, 'idle')
})

test('拒绝隐私、拒绝麦克风、从设置重新授权均不会擅自开始录音', () => {
  wx.requirePrivacyAuthorize = op => op.fail()
  page.record()
  assert.match(page.data.error, /隐私/)
  wx.requirePrivacyAuthorize = op => op.success()
  wx.authorize = op => op.fail({ errno: 103 })
  page.record()
  assert.equal(page.data.settings, true)
  wx.openSetting = op => op.success({ authSetting: { 'scope.record': true } })
  page.openSettings()
  assert.equal(page.data.settings, false)
  assert.deepEqual(logs, [])
  page.play()
  assert.equal(page.data.playing, true)
})

test('自动停止按实录打分，重试用新音频，过轻时不给分', () => {
  page.record()
  mic.stopped({ tempFilePath: 'wxfile://tmp/voice.wav' })
  assert.equal(page.data.result.score, 100)
  recording = read('assets/audio/purr.wav')
  page.record()
  page.record()
  assert.ok(page.data.result.score < 50)
  new Uint8Array(recording, 44).fill(0)
  page.record()
  page.record()
  assert.equal(page.data.result, null)
  assert.match(page.data.error, /没听清/)
  assert.equal(logs.includes('example'), false)
})

test('退出页面后不接受迟到的授权和录音结果，系统打断可恢复', () => {
  let approve
  wx.authorize = op => { approve = op.success }
  page.record()
  page.onHide()
  approve()
  assert.deepEqual(logs, ['privacy'])
  page.record()
  approve()
  page.onHide()
  assert.equal(logs.at(-1), 'stop')
  assert.equal(logs.includes('read'), false)
  page.record()
  approve()
  mic.interrupt()
  assert.match(page.data.error, /打断/)
  assert.equal(page.data.result, null)
  page.record()
  approve()
  mic.failed()
  assert.equal(page.data.phase, 'idle')
  assert.match(page.data.error, /麦克风/)
})

test('待机不张嘴，示范由真实波形驱动，停播平滑回落，聆听只动头和耳朵', () => {
  const actions = new Set()
  for (const { id } of scenes) {
    const idle = pose(id, 0, 0, 0, 0)
    assert.notDeepEqual(idle, pose(id, 0.8, 0, 0, 0))
    const listening = pose(id, 0, 0, 0, 1)
    assert.equal(listening.flex[0], 0)
    assert.notEqual(listening.flex[2], idle.flex[2])
    const motion = new Motion()
    const { envelope } = analyze(read(`assets/audio/${id}.wav`))
    motion.sync(envelope, 0, 0)
    let loudest = 0
    for (let i = 0; i < envelope.levels.length; i++) {
      motion.step(i * envelope.stepMs)
      loudest = Math.max(loudest, motion.voice)
    }
    assert.ok(loudest > 0.5)
    actions.add(JSON.stringify(pose(id, 1, 1, 1, 0)))
  }
  assert.equal(actions.size, scenes.length)
  const motion = new Motion()
  motion.sync(analyze(read('assets/audio/distress.wav')).envelope, 0, 0)
  for (let t = 0; t <= 1800; t += 20) {
    motion.step(t)
    if (t === 300 || t === 1300) assert.ok(motion.voice > 0.25)
    if (t === 940) assert.ok(motion.voice < 0.05)
  }
  const last = motion.voice
  motion.sync(null, 0)
  motion.step(1830)
  assert.ok(motion.voice < last && motion.voice > 0)
  for (let t = 1850; t < 2500; t += 20) motion.step(t)
  assert.ok(motion.voice < 0.001)
})

test('快速重播、缓冲、换情境和隐藏后忽略旧播放器回调', () => {
  page.play()
  const old = player
  assert.equal(page.motion.envelope, null)
  old.begin()
  assert.equal(page.motion.envelope, page.example.envelope)
  old.wait()
  assert.equal(page.motion.envelope, null)
  page.play()
  page.play()
  player.begin()
  old.end()
  old.wait()
  assert.equal(page.data.playing, true)
  assert.equal(page.motion.envelope, page.example.envelope)
  page.next()
  player.begin()
  assert.equal(page.motion.envelope, null)
  page.play()
  player.begin()
  page.onHide()
  page.onShow()
  player.begin()
  assert.equal(page.motion.envelope, null)
  assert.equal(page.data.playing, false)
})

test('PCM 只在跟读时响应，静音、低噪、孤立脉冲及过期帧不触发，分片可独立评分', () => {
  const packet = amp => ({ frameBuffer: Int16Array.from({ length: 512 }, (_, i) => amp * Math.sin(i)).buffer })
  page.record()
  for (const amp of [0, 40, 40, 5000, 0, 0]) {
    mic.frame(packet(amp))
    assert.equal(page.motion.input, 0)
  }
  mic.frame(packet(1400))
  mic.frame(packet(1400))
  const soft = page.motion.input
  mic.frame(packet(6700))
  assert.ok(page.motion.input > soft && soft > 0)
  page.motion.step(Date.now())
  page.motion.step(Date.now() + 65)
  assert.ok(page.motion.listen > 0)
  for (let i = 1; i < 20; i++) page.motion.step(Date.now() + i * 100)
  assert.ok(page.motion.listen < 0.001)
  page.onHide()
  mic.frame(packet(6700))
  assert.equal(page.motion.input, 0)
  page.onShow()
  page.record()
  const raw = recording.slice(44)
  for (let i = 0; i < raw.byteLength; i += 1024) mic.frame({ frameBuffer: raw.slice(i, i + 1024) })
  mic.stopped({})
  assert.equal(page.data.result.score, 100)
  assert.equal(page.motion.input, 0)
  assert.equal(page.session, null)
})

test('桌面客户端保留 WAV 兼容路径，不模拟麦克风音量', () => {
  wx.getDeviceInfo = () => ({ platform: 'windows' })
  page.record()
  assert.equal(logs.at(-1)[1].format, 'wav')
  mic.frame({ frameBuffer: recording })
  assert.equal(page.motion.input, 0)
  page.record()
  assert.equal(page.data.result.score, 100)
})

test('老吴的长嗷、转音、收圆、收尾与警戒姿态独立于生气', () => {
  const index = scenes.findIndex(s => s.id === 'laowu')
  page.loadScene(index)
  assert.equal(page.data.cat.name, '紧张警告')
  const motion = new Motion()
  motion.sync(page.example.envelope, 0, 0)
  const frames = {}
  for (let ms = 0; ms <= 2840; ms += 20) {
    motion.step(ms)
    frames[ms] = pose('laowu', motion.position, motion.voice, motion.effort, 0, motion.position)
  }
  const first = frames[800], transition = frames[1520], second = frames[1840]
  assert.equal(frames[80].flex[0], 0)
  assert.ok(first.flex[0] > transition.flex[0])
  assert.ok(second.flex[0] > transition.flex[0])
  assert.ok(second.roundLip > first.roundLip)
  assert.ok(second.headMove[1] < first.headMove[1])
  assert.ok(first.flex[2] > 0 && first.tips[3] < 0)
  assert.ok(second.flex[0] > frames[2500].flex[0])
  assert.equal(frames[2720].flex[0], 0)
  assert.ok(frames[2840].roundLip < frames[2720].roundLip)
  assert.notDeepEqual(pose('laowu', 0, 0.75, 0.7, 0), pose('angry', 0, 0.75, 0.7, 0))
  recording = read('assets/audio/laowu.wav').slice(44)
  page.record()
  page.record()
  assert.equal(page.data.result.score, 100)
})

test('不支持 WebGL 时仍可切换、试听和评分', () => {
  wx.getWindowInfo = () => ({ pixelRatio: 3 })
  wx.createSelectorQuery = () => ({
    select() { return this }, fields() { return this },
    exec(cb) { cb([{ node: { getContext: () => null }, width: 400 }]) }
  })
  page.onReady()
  assert.equal(page.data.animated, false)
  page.next()
  page.play()
  assert.equal(page.data.playing, true)
  page.record()
  page.record()
  assert.ok(page.data.result)
})
