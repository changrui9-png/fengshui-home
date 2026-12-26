// RecorderManager is global and has no offStop API. Bind it only once,
// and never pass an old session's completion to a new page or attempt.
let manager
let current
const duration = 5000

// Ignore DC offsets and require two consecutive 32 ms frames above the
// noise gate. A single tap or a stale packet should not make the cat react.
function frameLevel(buffer, session) {
  const samples = new DataView(buffer)
  const n = Math.floor(buffer.byteLength / 2)
  let sum = 0, power = 0
  for (let i = 0; i < n; i++) {
    const value = samples.getInt16(i * 2, true) / 32768
    sum += value
    power += value * value
  }
  const rms = n ? Math.sqrt(Math.max(0, power / n - (sum / n) ** 2)) : 0
  const audible = rms > (session.voiced ? 0.009 : 0.015)
  const level = audible && session.voiced ? Math.min(1, Math.sqrt((rms - 0.009) * 8)) : 0
  session.voiced = audible
  return level
}

function finish(path, message) {
  const session = current
  current = null
  if (!session || session.cancelled) return
  if (message) return session.error(message)
  // Some clients emit all PCM chunks but no temporary path.
  if (!path && !session.bytes) return session.error('录音未完成，请再试一次')
  session.done(path)
}

function bind() {
  manager = wx.getRecorderManager()
  manager.onStart(() => {
    if (!current || current.cancelled) return manager.stop()
    current.started = true
    current.ready()
  })
  if (manager.onFrameRecorded) {
    manager.onFrameRecorded(({ frameBuffer }) => {
      if (!current || !current.rawPCM || !current.started || current.cancelled ||
          current.interrupted || !frameBuffer || !frameBuffer.byteLength) return
      if (current.bytes + frameBuffer.byteLength <= current.pcm.length) {
        current.pcm.set(new Uint8Array(frameBuffer), current.bytes)
        current.bytes += frameBuffer.byteLength
      }
      if (!current.stopping) current.level(frameLevel(frameBuffer, current))
    })
  }
  manager.onStop(res => finish(res.tempFilePath, current && current.interrupted))
  manager.onError(() => finish(null, '无法录音，请检查系统麦克风权限或稍后重试'))
  manager.onInterruptionBegin(() => {
    if (!current) return
    current.interrupted = '录音被打断了，请重新跟读'
    manager.stop()
  })
}

function start(session) {
  if (current) return session.error('上一次录音正在结束，请稍后再试')
  current = session
  try {
    if (!manager) bind()
    const platform = wx.getDeviceInfo && wx.getDeviceInfo().platform
    // Desktop clients can ignore sampleRate; keep the self-describing WAV there.
    session.rawPCM = !!manager.onFrameRecorded && !['windows', 'mac'].includes(platform)
    const options = { duration, sampleRate: 16000, numberOfChannels: 1 }
    if (session.rawPCM) {
      session.bytes = 0
      session.pcm = new Uint8Array(duration * 32 + 1024)
      manager.start({ ...options, format: 'PCM', frameSize: 1 })
    } else {
      manager.start({ ...options, format: 'wav' })
    }
  } catch (e) {
    finish(null, '无法启动麦克风，请更新微信后重试')
  }
}

function stop(session, cancel) {
  if (!current || current !== session) return
  if (cancel) current.cancelled = true
  if (current.started && !current.stopping) {
    current.stopping = true
    manager.stop()
  }
}

module.exports = { start, stop, duration }
