// Landmarks in the original 720 px square. Mouth: centre, half width and
// signed half height (positive for photos where the jaw is already open).
const rigs = {
  greet: {
    head: [266, 265, 178, 183], eyes: [231, 266, 304, 265],
    mouth: [267, 336, 23, 16], ears: [181, 169, 351, 168],
    body: [305, 403, 216, 158], tail: [538, 107, 108, 138], paw: [211, 582, 84, 117]
  },
  plead: {
    head: [295, 196, 199, 180], eyes: [273, 181, 332, 207],
    mouth: [285, 242, 17, -11], ears: [267, 84, 402, 147],
    body: [265, 379, 185, 186], tail: [552, 576, 162, 118], paw: [211, 378, 105, 113]
  },
  curious: {
    head: [473, 220, 181, 190], eyes: [435, 216, 503, 237],
    mouth: [453, 284, 16, -10], ears: [428, 107, 572, 151],
    body: [357, 370, 212, 158], tail: [146, 107, 92, 124], paw: [469, 587, 75, 110]
  },
  angry: {
    head: [198, 252, 175, 181], eyes: [166, 257, 228, 257],
    mouth: [196, 323, 23, 15], ears: [119, 165, 273, 166],
    body: [335, 329, 200, 209], tail: [523, 199, 138, 136], paw: [344, 245, 133, 122]
  },
  distress: {
    head: [400, 178, 202, 185], eyes: [373, 180, 447, 167],
    mouth: [422, 252, 34, 30], ears: [287, 106, 466, 79],
    body: [371, 373, 179, 190], tail: [117, 569, 82, 92], paw: [396, 360, 121, 128]
  },
  purr: {
    head: [229, 231, 198, 174], eyes: [199, 221, 268, 233],
    mouth: [228, 277, 17, -4], ears: [166, 139, 339, 162],
    body: [416, 312, 238, 212], tail: [458, 523, 178, 118], paw: [194, 528, 105, 95]
  },
  laowu: {
    head: [192, 234, 191, 162], eyes: [152, 234, 227, 232],
    mouth: [192, 306, 22, 14], ears: [101, 167, 281, 162],
    body: [350, 317, 172, 204], tail: [588, 479, 92, 98], paw: [154, 530, 74, 122]
  }
}

const clamp = x => Math.min(1, Math.max(0, x))
const pulse = (t, centre, width) => {
  const v = clamp(1 - Math.abs(t - centre) / width)
  return v * v * (3 - 2 * v)
}

function sample(envelope, ms) {
  if (!envelope) return 0
  const { levels, offsetMs, stepMs } = envelope
  const t = (ms - offsetMs) / stepMs
  const i = Math.floor(t)
  return (levels[i] || 0) * (1 - (t - i)) + (levels[i + 1] || 0) * (t - i)
}

// Pure pose calculation, shared by the idle, playback and listening states.
// Listening moves ears and tilts the head, never mimics the speaker's mouth.
function pose(id, time, voice, effort, listen, position = 0) {
  const { sin, cos } = Math
  const relaxed = id === 'purr'
  const breath = sin(time * (relaxed ? 2.3 : 2.05))
  const twitch = pulse(time % 3.75, 0.76, 0.19) - 0.36 * pulse(time % 3.75, 0.99, 0.17)
  const blink = relaxed ? 0 : pulse(time % 4.6, 1.5, 0.175) * (1 - 0.85 * effort)
  const sway = sin(time * 1.68) + 0.24 * sin(time * 3.2)
  let x = 1.8 * sway, y = -2.2 * breath - 10 * listen
  let tilt = 0.02 * sin(time * 1.35) + 0.12 * listen
  let ear = 0.17 * twitch - 0.14 * listen
  let stretch = 0.026 * breath + 0.02 * listen
  let tx = 8 * sway, ty = 3 * cos(time * 1.9)
  let px = 0, py = 0
  let roundLip = 0
  switch (id) {
    case 'greet': // A forward step and quick tail salute.
      y -= 14 * effort
      tilt -= 0.065 * effort
      px = -8 * effort
      py = -18 * effort
      tx += 18 * effort
      ty -= 8 * effort
      break
    case 'plead':
      tilt += 0.14 * effort
      x += 9 * effort
      y -= 7 * effort
      px = 12 * effort
      py = -28 * effort
      tx += 16 * effort
      break
    case 'curious':
      tilt -= 0.22 * effort
      x += 13 * effort
      ear += 0.15 * effort
      px = 12 * effort
      py = -16 * effort
      tx -= 9 * effort
      break
    case 'angry': // The extra anchor here is the arch of the back.
      y += 10 * effort
      ear += 0.24 * effort
      py = -17 * effort
      tx += 18 * effort * sin(9 * time)
      stretch += 0.057 * effort
      break
    case 'distress': // Each call lifts the chin separately.
      y -= 21 * effort
      tilt -= 0.095 * effort
      ear -= 0.12 * effort
      py = -11 * effort
      ty -= 8 * effort
      break
    case 'purr': // Closed eyes; the jaw and throat hum, rather than shouting.
      y -= 6 * effort + 1.1 * voice * sin(37 * time)
      tilt += 0.07 * effort
      stretch += effort * (0.036 + 0.012 * sin(30 * time))
      px = -16 * effort
      py = 11 * effort
      tx -= 12 * effort
      break
    case 'laowu': {
      // Follow the two syllables of this particular recording, not a loop.
      const turn = clamp((position - 1.46) / 0.22)
      const slide = clamp((position - 2.3) / 0.41)
      roundLip = turn * effort
      voice *= (1.08 - 0.43 * pulse(position, 1.52, 0.42)) * (1 - slide)
      y += effort * (7 - 14 * turn + 11 * slide)
      tilt -= 0.04 * effort
      ear += 0.11 * effort
      stretch += 0.055 * effort
      py = -8 * effort
      px = -2 * effort
      ty -= 4 * effort
      break
    }
  }
  return {
    headMove: [x, y, tilt, 0.018 * effort + 0.025 * listen],
    flex: [voice, blink, ear, stretch],
    tips: [tx, ty, px, py],
    roundLip
  }
}

class Motion {
  constructor() {
    this.reset()
  }

  reset() {
    this.voice = this.effort = this.listen = this.input = 0
    this.last = null
    this.position = 0
    this.envelope = null
  }

  sync(envelope, seconds, now = Date.now()) {
    this.envelope = envelope
    this.start = now - 1000 * seconds
  }

  hear(level, now = Date.now()) {
    this.input = level
    this.expires = now + 140
  }

  step(now) {
    const dt = this.last === null ? 0 : Math.min(100, Math.max(0, now - this.last))
    this.last = now
    const ease = (value, target, attack, release) =>
      target + (value - target) * Math.exp(-dt / (value < target ? attack : release))
    // Compensate for a frame of smoothing, keeping quiet gaps intact.
    const target = sample(this.envelope, now - this.start + 25)
    if (this.envelope) this.position = (now - this.start) / 1000
    this.voice = ease(this.voice, target, 33, 59)
    this.effort = ease(this.effort, this.voice, 85, 110)
    this.listen = ease(this.listen, now < this.expires ? this.input : 0, 95, 195)
  }
}

module.exports = { rigs, pose, Motion }
