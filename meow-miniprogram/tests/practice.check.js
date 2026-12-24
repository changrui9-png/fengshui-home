const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { analyze, compare } = require('../miniprogram/lib/sound')
const scenes = require('../miniprogram/lib/scenes')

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

test('六张不同的猫图与六段实录齐全，主包源文件总量小于 2 MB', () => {
  assert.equal(new Set(scenes.map(s => s.breed)).size, 6)
  assert.equal(new Set(scenes.map(s => Buffer.from(read(`assets/images/${s.id}.jpg`)).toString('base64'))).size, 6)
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
    ['start', { duration: 5000, sampleRate: 16000, numberOfChannels: 1, format: 'wav' }]])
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
