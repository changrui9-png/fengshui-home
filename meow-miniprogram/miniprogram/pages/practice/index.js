const scenes = require('../../lib/scenes')
const { analyze, compare } = require('../../lib/sound')
const recorder = require('../../lib/recorder')

Page({
  data: {
    scenes, selected: 0, cat: scenes[0], top: 28, navHeight: 32,
    bars: [], seconds: '', playing: false, progress: 0,
    phase: 'idle', elapsed: '0.0', limit: recorder.duration / 1000,
    result: null, error: '', settings: false
  },

  onLoad() {
    const menu = wx.getMenuButtonBoundingClientRect()
    if (menu && menu.height > 0) this.setData({ top: menu.top, navHeight: menu.height })
    this.fs = wx.getFileSystemManager()
    this.loadScene(0)
  },

  loadScene(selected) {
    if (this.data.phase !== 'idle') return
    this.stopPlayback()
    const cat = scenes[selected]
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
      player.onError(() => {
        if (this.player !== player) return
        end()
        this.setData({ error: '播放失败，请检查手机音频设置后重试' })
      })
      player.onTimeUpdate(() => {
        if (this.player === player && player.duration) {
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
    player.destroy()
    this.setData({ playing: false, progress: 0 })
  },

  record() {
    if (this.data.phase === 'recording') {
      clearInterval(this.clock)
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
      done: path => this.grade(session, path),
      error: (error, settings = false) => {
        if (session !== this.session) return
        clearInterval(this.clock)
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
    this.setData({ phase: 'scoring' })
    this.fs.readFile({
      filePath,
      success: res => {
        if (session !== this.session) return
        try {
          const result = compare(this.example, analyze(res.data))
          this.session = null
          this.setData({ phase: 'idle', result })
        } catch (e) {
          session.error(e.message)
        }
      },
      fail: () => session.error('没能读取录音，请重新跟读')
    })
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
      content: '点击跟读后才会申请麦克风。录音只在本机临时读取用于评分，不上传，不另存。微信隐私指引暂不可用。'
    })
    if (wx.openPrivacyContract) wx.openPrivacyContract({ fail })
    else fail()
  },

  help() {
    wx.showModal({
      title: '跟猫咪学发声', showCancel: false, confirmText: '知道啦',
      content: '选一只猫咪，听示范，再点「开始跟读」。模仿后点停止，最长录制 5 秒。按节奏、音调和音色与示范的相似度打分，满分 100。\n\n情绪是模仿情境，不代表真实猫意。图片由 AI 生成，猫声节选自 Freesound 的 CC0 实录，和图片中的品种无关。请勿惊扰猫咪。'
    })
  },

  onHide() {
    this.stopPlayback()
    clearInterval(this.clock)
    recorder.stop(this.session, true)
    this.session = null
    this.setData({ phase: 'idle' })
  },

  onUnload() {
    this.onHide()
  }
})
