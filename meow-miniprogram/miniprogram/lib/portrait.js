const { rigs, pose } = require('./motion')

// A single textured quad. Warp only the neighbourhoods of the landmarks,
// leaving the image perimeter fixed. No pixel transfers during animation.
const vertex = `
attribute vec2 position;
varying vec2 point;
void main() {
  point = (position * vec2(1., -1.) + 1.) * 360.;
  gl_Position = vec4(position, 0., 1.);
}`

const fragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 point;
uniform sampler2D photo, matte;
uniform vec4 head, eyes, ears, mouth, body, tail, paw;
uniform vec4 headMove, flex, tips;
uniform float opacity, roundLip;

float falloff(vec2 v) {
  return 1. - smoothstep(.09, 1., dot(v, v));
}
float weight(vec2 p, vec4 anchor) {
  return falloff((p - anchor.xy) / anchor.zw);
}
vec2 turn(vec2 v) {
  return vec2(-v.y, v.x);
}
float eyelid(vec2 diff, vec2 down) {
  float y = dot(diff, down);
  vec2 eye = vec2(dot(diff, turn(down)), y);
  return 14. * (2. * smoothstep(-2., 2., y) - 1.) * falloff(eye / vec2(25., 33.));
}
void main() {
  vec2 edge = min(point, 720. - point);
  float inside = smoothstep(0., 52., min(edge.x, edge.y));
  // Only cat pixels move. Background walls and floor stay put.
  float cat = texture2D(matte, point / 720.).r;
  float move = inside * smoothstep(.38, .78, cat);
  vec2 p = point - move * (tips.xy * weight(point, tail) + tips.zw * weight(point, paw));
  p -= (p - body.xy) * flex.w * weight(p, body) * move;
  vec2 local = p - head.xy;
  vec2 shifted = local - headMove.xy * move;
  float angle = headMove.z * move;
  vec2 rotated = (cos(angle) * shifted - sin(angle) * turn(shifted)) / (1. + headMove.w * move);
  float mask = 1. - smoothstep(.48, 1.05, length(local / head.zw));
  p = head.xy + mix(local, rotated, mask * move);

  vec2 left = p - ears.xy, right = p - ears.zw;
  vec2 pivot = vec2(0., 64.);
  p += move * flex.z * (turn(left - pivot) * falloff(left / 58.) - turn(right - pivot) * falloff(right / 58.));
  vec2 across = normalize(eyes.zw - eyes.xy), down = turn(across);
  if (flex.y > 0.) {
    p += down * flex.y * (eyelid(p - eyes.xy, down) + eyelid(p - eyes.zw, down));
  }

  vec2 lip = vec2(dot(p - mouth.xy, across), dot(p - mouth.xy, down));
  float depth = abs(mouth.w);
  float jaw = flex.x;
  float maskX = 1. - smoothstep(.72, 1.65, abs(lip.x) / mouth.z);
  float maskY = 1. - smoothstep(depth, lip.y < 0. ? depth + 20. : depth * 3. + 25., abs(lip.y));
  float opening = 0.;
  float tongue = 0.;
  if (mouth.w > 0.) {
    // Use the photographed teeth, tongue and fur; close the jaw between calls.
    float closeBy = depth * (.82 - .88 * jaw);
    float seam = lip.y + .63 * closeBy;
    float slope = mix(2., depth, jaw);
    float fold = 2. * smoothstep(-slope, slope, seam) - 1.;
    p += down * closeBy * (fold + .63) * maskX * maskY;
    p += across * lip.x * roundLip * .5 * maskX * maskY;
  } else {
    // For closed-mouth portraits, lower the chin around a soft tapered opening.
    float drop = depth * jaw;
    p -= down * drop * 1.12 * maskX * maskY * smoothstep(-4., 8., lip.y);
    vec2 uv = vec2(lip.x / mouth.z, (lip.y - drop * .63) / max(.5, drop));
    uv.x *= 1. + .28 * uv.y;
    opening = smoothstep(.05, .31, jaw) * (1. - smoothstep(.79, 1.1, length(uv)));
    tongue = smoothstep(.04, .48, uv.y - uv.x * uv.x * .47);
  }
  // Warp only pixels that belong to the cat before or after the move.
  // A low matte threshold used to drag window frames and leave pale tails.
  float coverage = min(cat, texture2D(matte, p / 720.).r);
  vec3 color = mix(texture2D(photo, point / 720.).rgb, texture2D(photo, p / 720.).rgb, smoothstep(.32, .72, coverage));
  vec3 inner = mix(vec3(.14, .06, .07), vec3(.71, .34, .37), tongue);
  gl_FragColor = vec4(mix(color, inner, opening), opacity);
}`

function createProgram(gl) {
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader))
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
  return program
}

function renderer(canvas, size) {
  canvas.width = canvas.height = Math.min(720, Math.ceil(size))
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false })
  if (!gl) throw Error('WebGL unavailable')
  const program = createProgram(gl)
  gl.useProgram(program)
  gl.viewport(0, 0, canvas.width, canvas.height)
  const quad = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, quad)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const position = gl.getAttribLocation(program, 'position')
  gl.enableVertexAttribArray(position)
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
  gl.uniform1i(gl.getUniformLocation(program, 'matte'), 1)
  const locations = {}
  const channels = ['headMove', 'flex', 'tips']
  for (const name of [...Object.keys(rigs.greet), ...channels, 'opacity', 'roundLip']) {
    locations[name] = gl.getUniformLocation(program, name)
  }
  return {
    upload(image) {
      const texture = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
      if (gl.getError() !== gl.NO_ERROR) throw Error('Photo texture unavailable')
      return texture
    },
    draw(layer, opacity) {
      if (gl.isContextLost && gl.isContextLost()) throw Error('Canvas context lost')
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, layer.matte)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, layer.texture)
      for (const key in rigs[layer.id]) gl.uniform4fv(locations[key], rigs[layer.id][key])
      for (const key of channels) gl.uniform4fv(locations[key], layer.pose[key])
      gl.uniform1f(locations.roundLip, layer.pose.roundLip)
      gl.uniform1f(locations.opacity, opacity)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    },
    clear() {
      gl.clearColor(1, 1, 1, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
    },
    release(layer) {
      if (layer) {
        gl.deleteTexture(layer.texture)
        gl.deleteTexture(layer.matte)
      }
    },
    dispose() {
      gl.deleteBuffer(quad)
      gl.deleteProgram(program)
    }
  }
}

// Swap cats in one frame. Crossfading two full-body photos reads as a
// double exposure because the animals never occupy the same silhouette.
function createPortrait(canvas, size, motion, onReady, onError) {
  const gpu = renderer(canvas, size)
  let frame, current, pending, selected
  let disposed = false, visible = false, last = 0, elapsed = 0
  function draw() {
    if (disposed || !visible) return
    const now = Date.now()
    const interval = motion.envelope || motion.input || pending ? 32 : 49
    if (last && now - last < interval) return schedule()
    elapsed += last ? Math.min(100, now - last) / 1000 : 0
    last = now
    try {
      motion.step(now)
      if (pending) {
        gpu.release(current)
        current = { id: selected, texture: gpu.upload(pending.image), matte: gpu.upload(pending.matte) }
        pending = null
      }
      gpu.clear()
      if (current) {
        const first = !current.pose
        if (current.id === selected) {
          current.pose = pose(current.id, elapsed, motion.voice, motion.effort, motion.listen, motion.position)
        }
        gpu.draw(current, 1)
        if (first) onReady()
      }
    } catch (error) {
      onError(error)
      return
    }
    schedule()
  }
  function schedule() {
    if (visible && !disposed) frame = canvas.requestAnimationFrame(draw)
  }
  function pause() {
    visible = false
    if (frame != null) canvas.cancelAnimationFrame(frame)
    frame = null
    last = 0
  }
  return {
    select(id) {
      if (disposed || id === selected) return
      selected = id
      pending = null
      if (current && current.id === id) return
      const image = canvas.createImage(), matte = canvas.createImage()
      let loaded = 0
      for (const source of [image, matte]) {
        source.onload = () => {
          if (!disposed && id === selected && ++loaded === 2) pending = { image, matte }
        }
        source.onerror = () => {
          if (!disposed && id === selected) onError()
        }
      }
      image.src = `/assets/images/${id}.jpg`
      matte.src = `/assets/masks/${id}.png`
    },
    resume() {
      if (visible || disposed) return
      visible = true
      schedule()
    },
    pause,
    destroy() {
      if (disposed) return
      pause()
      disposed = true
      gpu.release(current)
      gpu.dispose()
      pending = null
    }
  }
}

module.exports = { createPortrait }
