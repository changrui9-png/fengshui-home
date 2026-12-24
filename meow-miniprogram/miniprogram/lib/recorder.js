// RecorderManager is global and has no offStop API. Bind it only once,
// and never pass an old session's completion to a new page or attempt.
let manager
let current
const duration = 5000

function finish(path, message) {
  const session = current
  current = null
  if (!session || session.cancelled) return
  if (message || !path) session.error(message || '录音未完成，请再试一次')
  else session.done(path)
}

function bind() {
  manager = wx.getRecorderManager()
  manager.onStart(() => {
    if (!current || current.cancelled) return manager.stop()
    current.started = true
    current.ready()
  })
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
    manager.start({ duration, sampleRate: 16000, numberOfChannels: 1, format: 'wav' })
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
