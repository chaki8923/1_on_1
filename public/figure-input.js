// Temporary interaction only. Coordinates are fractions of the figure's own
// bounds so a tap stays in the same place on high-DPI screens.
export function bindFigureInput(button, reduced) {
  const events = new AbortController();
  const options = { signal: events.signal };
  let held = null;
  let yaw = 0, pitch = 0, attraction = 0;
  let vx = 0, vy = 0, spring = 0;
  const state = { x: .5, y: .5, yaw: 0, pitch: 0, pull: 0, ripple: null };

  function locate(event) {
    const rect = button.getBoundingClientRect();
    state.x = (event.clientX - rect.left) / rect.width;
    state.y = (event.clientY - rect.top) / rect.height;
    return state.x >= 0 && state.x <= 1 && state.y >= 0 && state.y <= 1;
  }

  function release() {
    const id = held?.id;
    held = null;
    yaw = pitch = attraction = 0;
    button.removeAttribute('data-grabbing');
    if (id != null && button.hasPointerCapture(id)) button.releasePointerCapture(id);
  }

  function reset() {
    release();
    vx = vy = spring = 0;
    state.yaw = state.pitch = state.pull = 0;
    state.ripple = null;
    button.disabled = reduced.matches;
  }

  function press(event) {
    if (reduced.matches || held || !event.isPrimary || event.button !== 0 || !locate(event)) return;
    button.setPointerCapture(event.pointerId);
    held = {
      id: event.pointerId, touch: event.pointerType === 'touch',
      x: event.clientX, y: event.clientY, dragging: false,
    };
    attraction = .6;
  }

  function move(event) {
    if (reduced.matches || !event.isPrimary) return;
    if (!held) {
      if (event.pointerType !== 'touch' && !event.buttons) attraction = locate(event) ? .64 : 0;
      return;
    }
    if (held.id !== event.pointerId) return;
    const dx = event.clientX - held.x, dy = event.clientY - held.y;
    if (!held.dragging) {
      if (Math.hypot(dx, dy) < (held.touch ? 9 : 5)) return;
      // Native pan-y owns vertical motion. Once given to scrolling, this
      // gesture cannot become a tap, even if the finger returns to the start.
      if (held.touch && Math.abs(dy) >= Math.abs(dx)) {
        release();
        return;
      }
      held.dragging = true;
      button.setAttribute('data-grabbing', '');
      attraction = 0;
    }
    yaw = 1.65 * Math.tanh(dx / Math.max(48, button.clientWidth * .32));
    pitch = held.touch ? 0 : -.86 * Math.tanh(dy / Math.max(48, button.clientHeight * .44));
  }

  function end(event) {
    if (held?.id !== event.pointerId) return;
    // A quick flick may deliver its last displacement only at pointerup.
    move(event);
    if (held?.dragging) {
      // Even a flick completed between two frames should turn the figure.
      vx += (yaw - state.yaw) * 9;
      vy += (pitch - state.pitch) * 9;
    } else if (held && locate(event)) {
      state.ripple = { x: state.x, y: state.y, age: 0 };
    }
    release();
  }

  function cancel(event) {
    if (event.pointerId === held?.id) release();
  }

  reset();
  button.addEventListener('pointerdown', press, options);
  button.addEventListener('pointermove', move, options);
  button.addEventListener('pointerup', end, options);
  button.addEventListener('pointercancel', cancel, options);
  button.addEventListener('lostpointercapture', cancel, options);
  button.addEventListener('pointerleave', () => { if (!held) attraction = 0; }, options);
  window.addEventListener('blur', reset, options);

  // Pointer activations are handled above. Only keyboard/assistive activations
  // need a click handler, so a synthetic click after dragging can't add a wave.
  button.addEventListener('click', event => {
    if (!reduced.matches && !held && !event.detail && !event.pointerType) {
      state.ripple = { x: .5, y: .5, age: 0 };
    }
  }, options);
  button.addEventListener('keydown', event => {
    if (reduced.matches || held || event.metaKey || event.ctrlKey || event.altKey) return;
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
    if (!Object.hasOwn(arrows, event.key)) return;
    event.preventDefault();
    const [x, y] = arrows[event.key];
    vx = x * 18;
    vy = y * 12;
  }, options);

  return {
    reset,
    update(dt) {
      // Integrate a damped spring in short steps, including on slow frames.
      // Follow a held pointer closely; allow a small overshoot on release.
      const damping = held?.dragging ? 33 : 18;
      for (let left = dt; left > 0; left -= 1/120) {
        const step = Math.min(left, 1/120);
        vx += ((yaw - state.yaw) * 310 - vx * damping) * step;
        vy += ((pitch - state.pitch) * 310 - vy * damping) * step;
        spring += ((attraction - state.pull) * 360 - spring * 22) * step;
        state.yaw += vx * step;
        state.pitch += vy * step;
        state.pull += spring * step;
      }
      if (Math.abs(state.pull) < .001 && !attraction) state.pull = 0;
      if (state.ripple) {
        state.ripple.age += dt;
        if (state.ripple.age >= 1.15) state.ripple = null;
      }
      return state;
    },
    dispose() {
      events.abort();
      reset();
      button.disabled = true;
    },
  };
}
