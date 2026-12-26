// All processing is local. Examples are WAV; live audio is signed 16-bit mono PCM.
const RATE = 8000
const FRAME = 320 // 40 ms, so even a low voice has several periods
const STEP = 120
const clamp = x => Math.min(1, Math.max(0, x))

function decode(buffer, rawPCM) {
  const view = new DataView(buffer)
  const tag = i => String.fromCharCode(...new Uint8Array(buffer, i, 4))
  if (rawPCM && (buffer.byteLength < 4 || tag(0) !== 'RIFF')) {
    const samples = new Float32Array(Math.floor(buffer.byteLength / 4))
    for (let i = 0; i < samples.length; i++) {
      samples[i] = (view.getInt16(i * 4, true) + view.getInt16(i * 4 + 2, true)) / 65536
    }
    return samples
  }
  const u16 = i => view.getUint16(i, true)
  const u32 = i => view.getUint32(i, true)
  const invalid = new Error('无法解析录音，请在手机微信中重试')
  if (view.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw invalid
  let channels, rate, start, bytes
  // Encoders can insert LIST, JUNK and other padded chunks before the samples.
  for (let i = 12; i + 8 <= view.byteLength;) {
    const key = tag(i)
    const size = u32(i + 4)
    i += 8
    if (i + size > view.byteLength) throw invalid
    if (key === 'fmt ') {
      if (size < 16 || u16(i) !== 1 || u16(i + 14) !== 16) throw invalid
      channels = u16(i + 2)
      rate = u32(i + 4)
    }
    if (key === 'data') {
      start = i
      bytes = size
      break
    }
    i += size + size % 2
  }
  if (!start || !rate || rate < RATE || rate > 96000 || ![1, 2].includes(channels)) throw invalid
  const frames = Math.floor(bytes / (channels * 2))
  const samples = new Float32Array(Math.floor(frames * RATE / rate))
  let pos = start
  for (let i = 0; i < samples.length; i++) {
    const end = start + Math.floor((i + 1) * rate / RATE) * channels * 2
    const count = (end - pos) / 2
    let sum = 0
    while (pos < end) {
      sum += view.getInt16(pos, true)
      pos += 2
    }
    samples[i] = sum / (32768 * count)
  }
  return samples
}

// Normalized autocorrelation: keep the first strong local peak to avoid
// choosing a multiple of the fundamental. Aperiodic sounds have no pitch.
function features(frame) {
  const corr = []
  let max = 0
  for (let lag = 1; lag <= 115; lag++) {
    let dot = 0, power = 0
    for (let i = lag; i < FRAME; i++) {
      const a = frame[i], b = frame[i - lag]
      dot += a * b
      power += a * a + b * b
    }
    corr[lag] = 2 * dot / (power || 1)
    if (lag > 5 && corr[lag - 1] >= corr[lag - 2] && corr[lag - 1] > corr[lag]) {
      max = Math.max(max, corr[lag - 1])
    }
  }
  let pitch = 0
  for (let lag = 5; lag < 115; lag++) {
    const peak = corr[lag], left = corr[lag - 1], right = corr[lag + 1]
    if (peak >= Math.max(0.45, max * 0.88) && peak >= left && peak > right) {
      const offset = (right - left) / (2 * (2 * peak - left - right))
      pitch = Math.log2(RATE / (lag + offset))
      break
    }
  }
  return { pitch, periodicity: max, color: corr.slice(1, 7) }
}

function analyze(buffer, rawPCM = false) {
  const samples = decode(buffer, rawPCM)
  const frame = new Float32Array(FRAME)
  const energy = []
  let peak = 0
  for (let i = 0; i + FRAME <= samples.length; i += STEP) {
    let sum = 0, squares = 0
    for (let j = i; j < i + FRAME; j++) {
      sum += samples[j]
      squares += samples[j] ** 2
    }
    const rms = Math.sqrt(Math.max(0, squares / FRAME - (sum / FRAME) ** 2))
    peak = Math.max(peak, rms)
    energy.push(rms)
  }
  if (peak < 0.007) throw new Error('没听清，靠近麦克风再喵一次吧')
  const gate = Math.max(0.004, peak * 0.09)
  const active = energy.map(value => value >= gate)
  const first = active.indexOf(true)
  const last = active.lastIndexOf(true)
  if (active.filter(Boolean).length < 9) throw new Error('声音太短啦，试着把尾音拖长些')

  const frames = []
  for (let i = first; i <= last; i++) {
    const start = i * STEP
    const slice = samples.subarray(start, start + FRAME)
    const mean = slice.reduce((a, b) => a + b, 0) / FRAME
    for (let j = 0; j < FRAME; j++) frame[j] = slice[j] - mean
    frames.push({ level: active[i] ? Math.sqrt(energy[i] / peak) : 0, ...features(frame) })
  }
  const tones = frames.filter(f => f.level && f.pitch).map(f => f.pitch).sort((a, b) => a - b)
  const bars = Array.from({ length: 36 }, (_, i) => {
    const from = Math.floor(i * energy.length / 36)
    const to = Math.ceil((i + 1) * energy.length / 36)
    return 6 + Math.round(46 * Math.sqrt(Math.max(...energy.slice(from, to)) / peak))
  })
  return {
    frames, bars, median: tones[Math.floor(tones.length / 2)] || 0,
    // Keep the untrimmed timing, including quiet lead-in and between calls.
    envelope: {
      levels: energy.map(rms => Math.pow(clamp((rms - gate) / (peak - gate)), 0.65)),
      offsetMs: FRAME * 500 / RATE, stepMs: STEP * 1000 / RATE
    },
    length: ((last - first) * STEP + FRAME) / RATE,
    seconds: (samples.length / RATE).toFixed(1)
  }
}

function compare(example, imitation) {
  // Align on relative time after trimming, but penalize changes in duration.
  const count = Math.max(example.frames.length, imitation.frames.length)
  const ratio = imitation.length / example.length
  const pick = (sound, i) => sound.frames[Math.floor(i * sound.frames.length / count)]
  let envelope = 0, tune = 0, color = 0, weight = 0
  for (let i = 0; i < count; i++) {
    const a = pick(example, i), b = pick(imitation, i)
    const w = Math.max(a.level, b.level)
    if (!w) continue
    weight += w
    envelope += Math.abs(a.level - b.level)
    if (!a.level || !b.level) {
      color += w
      tune += w
      continue
    }
    // Pitch contour matters more than matching a cat's exact vocal range.
    if (a.pitch && b.pitch) {
      const delta = a.pitch - b.pitch
      const contour = delta - (example.median - imitation.median)
      tune += w * (0.6 * clamp(Math.abs(contour) * 2.5) + 0.4 * clamp(Math.abs(delta)))
    } else {
      tune += w * (a.pitch || b.pitch ? 1 : Math.abs(a.periodicity - b.periodicity))
    }
    const distance = a.color.reduce((s, v, k) => s + Math.abs(v - b.color[k]), 0)
    color += w * clamp(distance / 4 + 0.65 * Math.abs(a.periodicity - b.periodicity))
  }
  const points = error => Math.round(100 * (1 - clamp(error)))
  const rhythm = points(0.55 * clamp(Math.abs(Math.log2(ratio))) + 0.9 * envelope / weight)
  const pitch = points(tune / weight)
  const tone = points(color / weight)
  const score = Math.round(0.4 * rhythm + 0.35 * pitch + 0.25 * tone)
  let tip = '节奏和音色都很接近，换个情境试试吧'
  if (score < 90) {
    if (rhythm <= Math.min(pitch, tone)) {
      tip = ratio < 0.83 ? '再拖长一点，别急着收尾' : ratio > 1.2 ? '叫得有点长，早点收尾试试' : '留意示范里的轻重变化和停顿'
    } else if (pitch <= tone) {
      tip = example.median && imitation.median && Math.abs(example.median - imitation.median) > 0.35
        ? (example.median > imitation.median ? '试着把声音轻轻提高一点' : '稍微压低声音，放松喉咙')
        : '再听一遍，跟着示范的音调起伏'
    } else {
      tip = '试着调整口型，模仿声音的明亮或沙哑感'
    }
  }
  return { score, rhythm, pitch, tone, tip }
}

module.exports = { analyze, compare }
