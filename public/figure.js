import { bindFigureInput } from './figure-input.js';

// The sculpture follows confirmed meetings only. Neither its shape nor its
// movement represents the mentee's answers, mood or performance.
export const figure = '<button type="button" class="figure" disabled'
  + ' aria-label="青い立体を操作。ドラッグや矢印キーで回転、クリックやタップで波紋">'
  + '<canvas aria-hidden="true"></canvas></button>';

let active;
export function mountFigure(root, count = 0) {
  active?.dispose();
  active = null;
  const canvas = root.querySelector('.figure canvas');
  if (!canvas) return;
  try {
    active = createFigure(canvas, count);
  } catch {
    canvas.hidden = true;
  }
}
export function turnFigure(count) {
  active?.turn(count);
}
export function hearStream(stream) {
  try { return active?.listen(stream); } catch { return undefined; }
}

const { sin, cos, PI } = Math;

// Overlapping waves change at different rates. Moving through the history
// changes the fold, thickness and tilt without cycling every three dates.
function shape(count) {
  const phase = .47 * count + .22 * sin(.71 * count);
  const depth = 40 + 5 * sin(.57 * count);
  return {
    x: depth * cos(phase), y: depth * sin(phase),
    thickness: 46 + 7 * sin(.81 * count),
    lift: 22 * cos(.36 * count),
    tilt: -.035 + .17 * sin(.49 * count),
    twist: 29 + 9 * sin(.32 * count),
  };
}

function circle(n) {
  return Array.from({ length: n }, (_, i) => {
    const t = 2 * PI * i / n;
    return { x: cos(t), y: sin(t), cx: cos(2*t), cy: sin(2*t),
      kx: cos(3*t + .6), ky: sin(3*t + .6) };
  });
}
const base = circle(144);
const wide = circle(104);
const small = circle(64);
const miniature = circle(38);

function createFigure(canvas, count) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const room = canvas.closest('.studio');
  const interaction = bindFigureInput(canvas.parentElement, reduced);
  const points = base.map(() => ({}));
  const pose = shape(count);
  let target = pose, time = 0, frame, last, energy = 0;
  let level, input, analyser, audio, stream;
  let visible = true;
  let contours = wide;

  function paint(dt) {
    const w = canvas.width, h = canvas.height;
    if (!w || !h) return;
    const still = reduced.matches;
    if (analyser && !still) {
      analyser.getByteTimeDomainData(level);
      let sum = 0;
      for (const v of level) sum += (v - 128) ** 2;
      const value = Math.min(1, Math.sqrt(sum / level.length) / 13);
      energy += (value - energy) * (value > energy ? .5 : .16);
    }
    const voice = still ? 0 : energy;
    const gesture = interaction.update(dt);
    // Attenuate only the pointer contribution. Audio can be unavailable even
    // when MediaRecorder is active, so use the stream, not the analyser.
    const strength = stream ? .62 : 1;
    const yaw = gesture.yaw * strength, pitch = gesture.pitch * strength;
    const pull = gesture.pull * strength, wavefront = gesture.ripple;
    const ease = still ? 1 : 1 - Math.exp(-dt * 3.9);
    for (const key in pose) pose[key] += (target[key] - pose[key]) * ease;

    const t = still ? 0 : time;
    const wave = .27 * sin(.57*t) + .125 * sin(.93*t) + .28 * voice;
    const ca = cos(wave), sa = sin(wave);
    const a = pose.x * ca - pose.y * sa, b = pose.x * sa + pose.y * ca;
    const roll = pose.tilt + .084 * sin(.48*t) + .04 * sin(.97*t);
    const cr = cos(roll), sr = sin(roll);
    const ch = cos(yaw), sh = sin(yaw), cv = cos(pitch), sv = sin(pitch);
    // Rotate the three-dimensional contour before projecting it. At rest
    // this reduces to the original two-dimensional roll.
    const xx = ch*cr, xy = -ch*sr, xz = sh;
    const yx = cv*sr + sv*sh*cr, yy = cv*cr - sv*sh*sr, yz = -sv*ch;
    const thickness = pose.thickness + 4 * sin(.85*t) + 5 * voice;
    const lift = pose.lift + 6 * sin(.41*t);
    const twist = pose.twist + 4 * sin(.67*t);
    const width = 1.21 + .045 * sin(.74*t);
    const depth = 43 + 6 * voice + 3 * sin(.52*t);

    // Each point sweeps an ellipse across the stack of contours. Its two
    // projected radii bound the full silhouette, even at extreme folds.
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let i = 0; i < base.length; i++) {
      const { x, y, cx, cy, kx, ky } = base[i];
      const radius = 105 + kx*a - ky*b;
      const mx = width*x, my = .74*y;
      const x0 = mx*radius, y0 = my*radius + lift*cx;
      const z0 = 36*cy + 24*y;
      const xr = mx*thickness*cx + twist*y, xq = -mx*thickness*cy + twist*x;
      const yr = my*thickness*cx - depth*cy, yq = -my*thickness*cy - depth*cx;
      const zr = .62*thickness*y*cx + .82*depth*cy;
      const zq = -.62*thickness*y*cy + .82*depth*cx;
      const p = points[i];
      p.x = xx*x0 + xy*y0 + xz*z0;
      p.y = yx*x0 + yy*y0 + yz*z0;
      p.xr = xx*xr + xy*yr + xz*zr;
      p.xq = xx*xq + xy*yq + xz*zq;
      p.yr = yx*xr + yy*yr + yz*zr;
      p.yq = yx*xq + yy*yq + yz*zq;
      const rx = Math.hypot(p.xr, p.xq), ry = Math.hypot(p.yr, p.yq);
      left = Math.min(left, p.x - rx);
      right = Math.max(right, p.x + rx);
      top = Math.min(top, p.y - ry);
      bottom = Math.max(bottom, p.y + ry);
    }
    const s = Math.min(w / (right-left), h / (bottom-top)) * (.9 + .022*sin(t) + .036*voice);
    ctx.setTransform(1,0,0,1,0,0);
    ctx.clearRect(0,0,w,h);
    const tx = (w - (right+left)*s)/2, ty = (h - (bottom+top)*s)/2;
    ctx.setTransform(s,0,0,s,tx,ty);
    // Convert from canvas fractions into the same coordinates as the lines.
    const px = (gesture.x*w - tx)/s, py = (gesture.y*h - ty)/s;
    const ox = wavefront ? (wavefront.x*w - tx)/s : 0;
    const oy = wavefront ? (wavefront.y*h - ty)/s : 0;
    const radius = wavefront ? wavefront.age * 310 : 0;
    const amplitude = wavefront ? 18 * strength * (1 - wavefront.age/1.15) : 0;
    const tint = ctx.createLinearGradient(-134,-120,160,130);
    tint.addColorStop(0,'#7751ed');
    tint.addColorStop(.47,'#4144f1');
    tint.addColorStop(1,'#1b39dc');
    ctx.strokeStyle = tint;
    ctx.lineWidth = .76 + .36 / s;
    for (const { x: r, y: q } of contours) {
      ctx.globalAlpha = .63 + .17*q;
      ctx.beginPath();
      for (const p of points) {
        let x = p.x + p.xr*r + p.xq*q;
        let y = p.y + p.yr*r + p.yq*q;
        if (pull) {
          const dx = px - x, dy = py - y;
          const weight = pull * Math.exp(-(dx*dx + dy*dy)/3200);
          x += dx * weight;
          y += dy * weight;
        }
        if (wavefront) {
          const dx = x - ox, dy = y - oy;
          const distance = Math.sqrt(dx*dx + dy*dy);
          const offset = distance - radius;
          if (Math.abs(offset) < 95) {
            const shift = amplitude * Math.exp(-offset*offset/1380) * cos(offset/14) / (distance + 2);
            x += dx * shift;
            y += dy * shift;
          }
        }
        if (wavefront || pull) {
          // Ease displacement at the canvas edges rather than clipping a fold.
          const edge = Math.min(x + tx/s, (w-tx)/s - x, y + ty/s, (h-ty)/s - y);
          if (edge < 12) {
            const weight = Math.max(0, edge/12);
            x = x*weight + (p.x + p.xr*r + p.xq*q)*(1-weight);
            y = y*weight + (p.y + p.yr*r + p.yq*q)*(1-weight);
          }
        }
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }
    if (wavefront && wavefront.age < .85) {
      ctx.globalAlpha = .64 * strength * (1 - wavefront.age/.85);
      ctx.lineWidth = 1.35 + .45/s;
      ctx.beginPath();
      ctx.arc(ox, oy, 5 + radius * .45, 0, 2*PI);
      ctx.stroke();
    }
  }

  function draw(now) {
    frame = 0;
    if (document.hidden || !visible || !canvas.isConnected) return;
    try {
      const elapsed = last == null ? 0 : now - last;
      if (last == null || reduced.matches || elapsed >= 32) {
        last = now;
        const dt = Math.min(.1, elapsed / 1000);
        time += dt;
        paint(dt);
      }
      if (!reduced.matches) schedule();
    } catch {
      canvas.hidden = true;
      interaction.dispose();
      disconnect();
    }
  }
  function schedule() {
    if (!frame && !document.hidden && visible && !canvas.hidden) frame = requestAnimationFrame(draw);
  }
  function visibilityChanged() {
    last = null;
    if (document.hidden || !visible) {
      interaction.reset();
      cancelAnimationFrame(frame);
      frame = 0;
    } else schedule();
  }
  function resize() {
    interaction.reset();
    const ratio = Math.min(2, devicePixelRatio || 1);
    const span = Math.min(canvas.clientWidth, canvas.clientHeight * 1.4);
    contours = span < 190 ? miniature : span < 360 ? small : wide;
    canvas.width = Math.round(canvas.clientWidth * ratio);
    canvas.height = Math.round(canvas.clientHeight * ratio);
    last = null;
    schedule();
  }
  function disconnect() {
    energy = 0;
    input?.disconnect();
    analyser?.disconnect();
    audio?.close().catch(() => {});
    input = analyser = audio = level = null;
  }
  function attach() {
    disconnect();
    if (!room || reduced.matches || !stream || !window.AudioContext) return;
    try {
      audio = new AudioContext();
      input = audio.createMediaStreamSource(stream);
      analyser = audio.createAnalyser();
      analyser.fftSize = 512;
      level = new Uint8Array(analyser.fftSize);
      input.connect(analyser); // No output to speakers or second microphone request.
      audio.resume().catch(() => {});
    } catch { disconnect(); }
  }
  function onMotion() {
    interaction.reset();
    attach();
    last = null;
    schedule();
  }
  const sizes = new ResizeObserver(resize);
  const position = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    visibilityChanged();
  });
  sizes.observe(canvas);
  position.observe(canvas);
  reduced.addEventListener('change', onMotion);
  document.addEventListener('visibilitychange', visibilityChanged);
  resize();
  return {
    turn(value) {
      interaction.reset();
      target = shape(value);
      schedule();
    },
    listen(source) {
      stream = source;
      attach();
      return () => { stream = null; disconnect(); };
    },
    dispose() {
      interaction.dispose();
      cancelAnimationFrame(frame);
      sizes.disconnect();
      position.disconnect();
      document.removeEventListener('visibilitychange', visibilityChanged);
      reduced.removeEventListener('change', onMotion);
      disconnect();
    },
  };
}
