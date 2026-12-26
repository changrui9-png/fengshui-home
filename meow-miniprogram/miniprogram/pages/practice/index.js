const scenes = require('../../lib/scenes')
const { analyze, compare } = require('../../lib/sound')
const recorder = require('../../lib/recorder')
const { Motion } = require('../../lib/motion')
const { createPortrait } = require('../../lib/portrait')

Page({
  data: {
    scenes, selected: 0, cat: scenes[0], top: 28, navHeight: 32,
    bars: [], seconds: '', playing: false, progress: 0,
    phase: 'idle', elapsed: '0.0', limit: recorder.duration / 1000,
    result: null, error: '', settings: false, animated: false
  },

  onLoad() {
    const menu = wx.getMenuButtonBoundingClientRect()
    if (menu && menu.height > 0) this.setData({ top: menu.top, navHeight: menu.height })
    this.fs = wx.getFileSystemManager()
    this.motion = new Motion()
    this.loadScene(0)
  },

  onReady() {
    wx.createSelectorQuery().select('#catCanvas').fields({ node: true, size: true }).exec(res => {
      if (this.unloaded || !res[0] || !res[0].node) return
      try {
        const { node, width } = res[0]
        const dpr = wx.getWindowInfo().pixelRatio || 2
        this.portrait = createPortrait(node, width * Math.min(dpr, 2), this.motion,
          () => this.setData({ animated: true }), () => this.disableMotion())
        this.portrait.select(this.data.cat.id)
        if (!this.hidden) this.portrait.resume()
      } catch (e) {
        this.disableMotion()
      }
    })
  },

  disableMotion() {
    if (this.portrait) this.portrait.destroy()
    this.portrait = null
    if (!this.unloaded) this.setData({ animated: false })
  },

  loadScene(selected) {
    if (this.data.phase !== 'idle') return
    this.stopPlayback()
    const cat = scenes[selected]
    if (selected !== this.data.selected) this.motion.reset()
    if (this.portrait) this.portrait.select(cat.id)
    this.setData({ selected, cat, result: null, error: '', settings: false, bars: [], seconds: '' })
    this.example = null
    try {
      const path = `/assets/audio/${cat.id}.wav`
      this.audioBytes = this.fs.readFileSync(path)
      this.example = analyze(this.audioBytes)
      const bars = this.example.bars.map((height, id) => ({ height, id }))
      this.setData({ bars, seconds: this.example.seconds })
    } catch (e) {
      this.setData({ error: '示范加载失败，请重新选择情境' })
    }
  },

  select(e) {
    this.loadScene(Number(e.currentTarget.dataset.index))
  },

  next() {
    this.loadScene((this.data.selected + 1) % scenes.length)
  },

  play() {
    if (this.data.phase !== 'idle' || !this.example) return
    if (this.player) return this.stopPlayback()
    try {
      // Some clients cannot play package paths directly. Only the example
      // is copied to a writable local path, never the user's recording.
      const src = `${wx.env.USER_DATA_PATH}/example-${this.data.cat.id}.wav`
      this.fs.writeFileSync(src, this.audioBytes)
      const player = wx.createInnerAudioContext()
      this.player = player
      const end = () => {
        if (this.player === player) this.stopPlayback()
      }
      player.onEnded(end)
      player.onPause(end)
      player.onPlay(() => {
        if (this.player === player) this.motion.sync(this.example.envelope, player.currentTime || 0)
      })
      player.onWaiting(() => {
        if (this.player === player) this.motion.sync(null, 0)
      })
      player.onError(() => {
        if (this.player !== player) return
        end()
        this.setData({ error: '播放失败，请检查手机音频设置后重试' })
      })
      player.onTimeUpdate(() => {
        if (this.player === player && player.duration) {
          this.motion.sync(this.example.envelope, player.currentTime)
          this.setData({ progress: Math.ceil(this.data.bars.length * player.currentTime / player.duration) })
        }
      })
      this.setData({ playing: true, error: '' })
      player.src = src
      player.play()
    } catch (e) {
      this.stopPlayback()
      this.setData({ error: '无法播放示范，请检查微信存储空间' })
    }
  },

  stopPlayback() {
    if (!this.player) return
    const player = this.player
    this.player = null
    this.motion.sync(null, 0)
    player.destroy()
    this.setData({ playing: false, progress: 0 })
  },

  record() {
    if (this.data.phase === 'recording') {
      clearInterval(this.clock)
      this.motion.hear(0)
      this.setData({ phase: 'scoring' })
      recorder.stop(this.session)
      return
    }
    if (this.data.phase !== 'idle' || !this.example) return
    this.stopPlayback()
    this.setData({ phase: 'preparing', error: '', settings: false })
    const session = {
      ready: () => {
        const start = Date.now()
        this.setData({ phase: 'recording', result: null, elapsed: '0.0' })
        this.clock = setInterval(() => {
          const ms = Math.min(recorder.duration, Date.now() - start)
          this.setData({ elapsed: (ms / 1000).toFixed(1) })
        }, 100)
      },
      level: value => {
        if (session === this.session && this.data.phase === 'recording') this.motion.hear(value)
      },
      done: path => this.grade(session, path),
      error: (error, settings = false) => {
        if (session !== this.session) return
        clearInterval(this.clock)
        this.motion.hear(0)
        this.session = null
        this.setData({ phase: 'idle', error, settings })
      }
    }
    this.session = session
    if (!wx.requirePrivacyAuthorize) return session.error('请更新微信后再使用跟读功能')
    wx.requirePrivacyAuthorize({
      success: () => {
        if (session !== this.session) return
        wx.authorize({
          scope: 'scope.record',
          success: () => {
            if (session === this.session) recorder.start(session)
          },
          fail: res => {
            if (res.errno === 112) session.error('尚未配置录音隐私声明，请联系开发者')
            else session.error('跟读需要麦克风权限，你仍可试听示范', true)
          }
        })
      },
      fail: () => session.error('跟读前请先同意隐私指引，稍后可重试')
    })
  },

  grade(session, filePath) {
    clearInterval(this.clock)
    this.motion.hear(0)
    this.setData({ phase: 'scoring' })
    const score = data => {
      if (session !== this.session) return
      try {
        const result = compare(this.example, analyze(data, session.rawPCM))
        this.session = null
        this.setData({ phase: 'idle', result })
      } catch (e) {
        session.error(e.message)
      }
    }
    const useFrames = () => {
      if (session.bytes) score(session.pcm.buffer.slice(0, session.bytes))
      else session.error('没能读取录音，请重新跟读')
    }
    if (!filePath) return useFrames()
    this.fs.readFile({ filePath, success: res => res.data.byteLength ? score(res.data) : useFrames(), fail: useFrames })
  },

  openSettings() {
    wx.openSetting({
      success: res => {
        if (res.authSetting['scope.record']) this.setData({ settings: false, error: '' })
      }
    })
  },

  privacy() {
    const fail = () => wx.showModal({
      title: '录音说明', showCancel: false,
      content: '点击跟读后才会申请麦克风。录音只在本机临时用于猫咪动作反馈和评分，不上传，不另存。微信隐私指引暂不可用。'
    })
    if (wx.openPrivacyContract) wx.openPrivacyContract({ fail })
    else fail()
  },

  help() {
    wx.showModal({
      title: '跟猫咪学发声', showCancel: false, confirmText: '知道啦',
      content: '选一只猫咪，听示范，再点「开始跟读」。猫咪会侧耳听你发声。最长录制 5 秒，按节奏、音调、音色评分，满分 100。\n\n情绪仅为模仿情境。「老吴」是「嗷——呜」的谐音，示范由真实猫声改编，并非网络视频原声。图片由 AI 生成，声音来自 Freesound 的 CC0 实录。请勿惊扰猫咪。'
    })
  },

  onShow() {
    this.hidden = false
    if (this.portrait) this.portrait.resume()
  },

  onHide() {
    this.hidden = true
    if (this.portrait) this.portrait.pause()
    this.stopPlayback()
    this.motion.reset()
    clearInterval(this.clock)
    recorder.stop(this.session, true)
    this.session = null
    this.setData({ phase: 'idle' })
  },

  onUnload() {
    this.onHide()
    this.unloaded = true
    this.disableMotion()
  }
})
