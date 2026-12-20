import test from 'node:test';
import assert from 'node:assert/strict';
import { mountFigure, turnFigure, hearStream } from '../public/figure.js';

// Capture actual projected paths to check motion without a display or microphone.
function scene(t, reduced = false) {
  const callbacks = new Map();
  const listeners = new Map();
  const env = {
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
  };
  const preference = { ...env, matches: reduced };
  let serial = 0, resize, intersect, scale, tx, ty, strokes, samples, points, clipped;
  let rings = [];
  const context = {
    setTransform(s, _b, _c, _d, x, y) { scale = s; tx = x; ty = y; },
    createLinearGradient() { return { addColorStop() {} }; },
    clearRect() { rings = []; strokes = points = 0; samples = []; clipped = false; },
    beginPath() {}, closePath() {}, stroke() { strokes++; },
    arc(x, y, radius) {
      rings.push({ x: x*scale + tx, y: y*scale + ty, radius: radius*scale, opacity: this.globalAlpha });
    },
    lineTo(x, y) {
      const u = x * scale + tx;
      const v = y * scale + ty;
      if (!(u > 0 && u < canvas.width && v > 0 && v < canvas.height)) clipped = true;
      if (points++ % 73 === 0) samples.push(u, v);
    },
  };
  let captured;
  const button = Object.assign(new EventTarget(), {
    setAttribute() {}, removeAttribute() {},
    getBoundingClientRect: () => ({ left: 30, top: 50, width: canvas.clientWidth, height: canvas.clientHeight }),
    setPointerCapture(id) { captured = id; },
    hasPointerCapture(id) { return captured === id; },
    releasePointerCapture() { captured = null; },
  });
  const canvas = {
    parentElement: button,
    clientWidth: 520, clientHeight: 380, isConnected: true,
    getContext: () => context, closest: () => null,
  };
  Object.defineProperties(button, {
    clientWidth: { get: () => canvas.clientWidth },
    clientHeight: { get: () => canvas.clientHeight },
  });
  const globals = {
    window: new EventTarget(),
    document: { ...env, hidden: false }, devicePixelRatio: 1,
    matchMedia: () => preference,
    requestAnimationFrame(fn) { callbacks.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { callbacks.delete(id); },
    ResizeObserver: class { constructor(fn) { resize = fn; } observe() {} disconnect() {} },
    IntersectionObserver: class { constructor(fn) { intersect = fn; } observe() {} disconnect() {} },
  };
  t.after(() => mountFigure({ querySelector: () => null }));
  for (const [name, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, name, saved);
      else delete globalThis[name];
    });
  }
  return {
    pointer(type, x, y, pointerType = 'mouse', extra = {}) {
      const event = new Event('pointer' + type, { cancelable: true });
      button.dispatchEvent(Object.assign(event, {
        clientX: x + 30, clientY: y + 50, pointerId: 7, button: 0, pointerType, isPrimary: true, ...extra,
      }));
      return event;
    },
    button,
    rings: () => rings,
    mount: n => mountFigure({ querySelector: () => canvas }, n),
    draw(ms) {
      assert.equal(callbacks.size, 1);
      const [[id, next]] = callbacks;
      callbacks.delete(id);
      next(ms);
      assert.ok(points > 0);
      assert.equal(clipped, false);
      assert.ok(!canvas.hidden);
      return samples;
    },
    resize(w, h) { canvas.clientWidth = w; canvas.clientHeight = h; resize(); },
    visible: on => intersect([{ isIntersecting: on }]),
    hide(value) { document.hidden = value; listeners.get('visibilitychange')(); },
    motion(on) { preference.matches = !on; listeners.get('change')(); },
    strokes: () => strokes,
    pending: () => callbacks.size,
    dispose() { mountFigure({ querySelector: () => null }); },
  };
}

test('idle sculpture moves beyond the intro, resumes on visibility and stops after disposal', t => {
  const s = scene(t);
  s.mount(0);
  s.draw(0);
  const idle = s.draw(4000);
  assert.notDeepEqual(s.draw(5000), idle);
  const detach = hearStream({});
  detach();
  assert.notDeepEqual(s.draw(8000), idle);
  s.visible(false);
  assert.equal(s.pending(), 0);
  s.visible(true);
  s.draw(9000);
  s.hide(true);
  assert.equal(s.pending(), 0);
  s.hide(false);
  s.draw(10000);
  s.dispose();
  assert.equal(s.pending(), 0);
});

test('reduced motion renders one stable shape per meeting, including beyond three dates', t => {
  const s = scene(t, true);
  s.mount(1);
  const first = s.draw(0);
  assert.equal(s.pending(), 0);
  turnFigure(4);
  const fourth = s.draw(50);
  assert.notDeepEqual(fourth, first);
  assert.equal(s.pending(), 0);
  turnFigure(5);
  assert.notDeepEqual(s.draw(100), fourth);
  turnFigure(1);
  const back = s.draw(150);
  assert.ok(first.every((v, i) => Math.abs(v - back[i]) < 1e-9));
  s.motion(true);
  s.draw(200);
  assert.notDeepEqual(s.draw(250), back);
  s.motion(false);
  s.draw(300);
  assert.equal(s.pending(), 0);
});

test('meeting transitions stay bounded across history, narrow headers and wide displays', t => {
  const s = scene(t);
  s.mount(4);
  s.draw(0);
  const full = s.strokes();
  s.resize(350, 176);
  s.draw(50);
  const mobile = s.strokes();
  s.resize(90, 76);
  s.draw(100);
  assert.ok(full > mobile && mobile > s.strokes());
  for (let i = 1; i <= 40; i++) {
    turnFigure(i);
    s.draw(100 + i * 100);
  }
  s.resize(700, 220);
  s.draw(5000);
});

test('hover and drag are transient, do not emit clicks and settle on the selected meeting', t => {
  const s = scene(t);
  s.mount(4);
  const idle = [];
  for (let ms = 0; ms <= 1800; ms += 50) idle.push(s.draw(ms));
  s.mount(4);
  s.draw(0);
  s.pointer('move', 152, 146);
  const hovered = s.draw(50);
  assert.notDeepEqual(hovered, idle[1]);
  s.pointer('down', 152, 146);
  s.pointer('move', 390, 241);
  assert.ok(s.button.hasPointerCapture(7));
  const rotated = s.draw(100);
  assert.notDeepEqual(rotated, idle[2]);
  assert.ok(rotated.some((n, i) => Math.abs(n - idle[2][i]) > 24));
  s.pointer('up', 390, 241);
  assert.ok(!s.button.hasPointerCapture(7));
  s.button.dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
  let after;
  for (let ms = 150; ms <= 1800; ms += 50) {
    after = s.draw(ms);
    assert.equal(s.rings().length, 0);
  }
  assert.ok(after.every((n, i) => Math.abs(n - idle.at(-1)[i]) < .002));
});

test('mouse click and tap ripple from the contact point, fade and reset on a date change', t => {
  const s = scene(t);
  s.mount(2);
  s.draw(0);
  s.pointer('down', 90, 125);
  s.pointer('up', 92, 126);
  s.draw(48);
  const [wave] = s.rings();
  assert.ok(Math.abs(wave.x - 92) < .01 && Math.abs(wave.y - 126) < .01);
  s.draw(128);
  assert.ok(s.rings()[0].radius > wave.radius);
  assert.ok(s.rings()[0].opacity < wave.opacity);
  for (let ms = 228; ms <= 1328; ms += 100) s.draw(ms);
  assert.deepEqual(s.rings(), []);
  s.resize(124, 100);
  s.pointer('down', 60, 38, 'touch');
  s.pointer('up', 60, 38, 'touch');
  s.draw(1400);
  assert.equal(s.rings().length, 1);
  turnFigure(1);
  s.draw(1450);
  assert.equal(s.rings().length, 0);
});

test('vertical touch, interrupted drag and releasing outside never trigger a ripple', t => {
  const s = scene(t);
  s.mount(5);
  s.resize(170, 100);
  s.draw(0);
  s.pointer('down', 60, 35, 'touch');
  assert.equal(s.pointer('move', 63, 65, 'touch').defaultPrevented, false);
  assert.ok(!s.button.hasPointerCapture(7));
  s.pointer('up', 60, 35, 'touch');
  s.draw(50);
  assert.deepEqual(s.rings(), []);
  let ms = 50;
  for (const event of ['cancel', 'up', 'lostpointercapture', 'blur']) {
    s.pointer('down', 60, 35, 'touch');
    s.pointer('move', 100, 38, 'touch');
    assert.ok(s.button.hasPointerCapture(7));
    if (event === 'blur') window.dispatchEvent(new Event('blur'));
    else if (event === 'lostpointercapture') s.button.dispatchEvent(Object.assign(new Event(event), { pointerId: 7 }));
    else s.pointer(event, 60, 175, 'touch');
    assert.ok(!s.button.hasPointerCapture(7));
    s.pointer('up', 60, 35, 'touch');
    ms += 50;
    s.draw(ms);
    assert.deepEqual(s.rings(), []);
  }
});

test('horizontal touch rotates, suppresses tap even after returning and ignores a second finger', t => {
  const s = scene(t);
  const swipe = (dy, drag) => {
    s.mount(4);
    s.resize(350, 170);
    s.draw(0);
    if (drag) {
      s.pointer('down', 80, 85, 'touch');
      s.pointer('move', 210, 85+dy, 'touch');
      s.pointer('up', 80, 85, 'touch', { isPrimary: false, pointerId: 8 });
      assert.ok(s.button.hasPointerCapture(7));
    }
    const samples = s.draw(75);
    s.pointer('up', 80, 85, 'touch');
    s.draw(150);
    assert.equal(s.rings().length, 0);
    return samples;
  };
  assert.notDeepEqual(swipe(0, false), swipe(0, true));
  assert.deepEqual(swipe(0, true), swipe(15, true));
});

test('recording attenuates the ripple independently of Web Audio availability', t => {
  const s = scene(t);
  function wave(live) {
    s.mount(1);
    const stop = live && hearStream({});
    s.draw(0);
    s.pointer('down', 310, 190);
    s.pointer('up', 310, 190);
    s.draw(50);
    if (stop) stop();
    return s.rings()[0].opacity;
  }
  const normal = wave(false), recording = wave(true);
  assert.ok(recording > 0 && recording < normal);
  assert.equal(wave(false), normal);
});

test('keyboard activation, motion preference and unmount reset the interaction safely', t => {
  const s = scene(t);
  s.mount(2);
  s.draw(0);
  s.button.dispatchEvent(new Event('click'));
  s.draw(50);
  assert.equal(s.rings().length, 1);
  const key = Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowLeft' });
  s.button.dispatchEvent(key);
  assert.ok(key.defaultPrevented);
  s.pointer('down', 240, 80);
  s.motion(false);
  s.draw(100);
  assert.equal(s.button.disabled, true);
  assert.equal(s.button.hasPointerCapture(7), false);
  assert.equal(s.rings().length, 0);
  s.pointer('down', 240, 80);
  s.pointer('up', 240, 80);
  assert.equal(s.pending(), 0);
  s.motion(true);
  s.draw(200);
  assert.equal(s.rings().length, 0);
  s.dispose();
  s.pointer('down', 240, 80);
  assert.ok(!s.button.hasPointerCapture(7));
});

test('a short swipe completed between frames rotates without adding a ripple', t => {
  const s = scene(t);
  s.mount(4);
  s.draw(0);
  const idle = s.draw(50);
  s.mount(4);
  s.draw(0);
  s.pointer('down', 110, 114, 'touch');
  s.pointer('up', 265, 120, 'touch');
  const flick = s.draw(50);
  assert.ok(flick.some((v, i) => Math.abs(v - idle[i]) > 12));
  assert.deepEqual(s.rings(), []);
});
