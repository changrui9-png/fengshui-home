const test = require('node:test')
const assert = require('node:assert/strict')
const { analyze, compare } = require('../miniprogram/lib/sound')

function wav({ rate = 16000, channels = 1, amplitude = 0.4, hz = 400, slope = 180,
  duration = 1, padding = 0, noise = false } = {}) {
  const length = Math.floor((duration + 2 * padding) * rate)
  const data = Buffer.alloc(56 + length * channels * 2)
  data.write('RIFF')
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(channels, 22)
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * channels * 2, 28)
  data.writeUInt16LE(channels * 2, 32)
  data.writeUInt16LE(16, 34)
  data.write('JUNK', 36)
  data.writeUInt32LE(3, 40)
  data.write('data', 48)
  data.writeUInt32LE(data.length - 56, 52)
  let seed = 123
  for (let i = 0; i < length; i++) {
    const t = i / rate - padding
    if (t < 0 || t > duration) continue
    seed = seed * 16807 % 2147483647
    const signal = noise ? seed / 1073741824 - 1 : Math.sin(2 * Math.PI * t * (hz + slope * t / 2))
    const value = 32767 * amplitude * signal * Math.sin(Math.PI * t / duration)
    for (let c = 0; c < channels; c++) data.writeInt16LE(value, 56 + (i * channels + c) * 2)
  }
  return data.buffer
}

const example = analyze(wav())
const score = opts => compare(example, analyze(wav(opts)))

test('相同音频得满分，音量、前后静音、双声道和采样率变化影响很小', () => {
  assert.equal(score({}).score, 100)
  assert.ok(score({ rate: 44100, channels: 2, amplitude: 0.12, padding: 0.57 }).score > 94)
  assert.equal(example.bars.length, 36)
  assert.ok(Math.abs(2 ** example.median - 490) < 10)
})

test('音高、走向、时长和噪声改变会降低对应分数', () => {
  assert.ok(score({ hz: 180 }).pitch < 60)
  assert.ok(score({ hz: 580, slope: -180 }).pitch < 70)
  assert.ok(score({ duration: 2 }).rhythm < 50)
  assert.ok(score({ noise: true }).tone < 30)
  assert.ok(score({ noise: true }).score < 50)
})

test('拒绝过短、静音、损坏及非 PCM 输入', () => {
  assert.throws(() => score({ duration: 0.08 }), /太短/)
  assert.throws(() => score({ amplitude: 0 }), /没听清/)
  assert.throws(() => analyze(wav().slice(0, -1)), /解析/)
  const invalid = wav()
  new DataView(invalid).setUint16(20, 3, true)
  assert.throws(() => analyze(invalid), /解析/)
})
