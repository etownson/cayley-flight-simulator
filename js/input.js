// Keyboard, mouse-look and gamepad. Keys are read by physical position
// (event.code), so the layout works the same on AZERTY and QWERTY.
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

// Thrustmaster T.Flight Hotas 4, as Chrome reports it. b67c is PC mode (green light).
// b67b is PS4 mode (red): throttle, twist and paddle never reach the browser, so leave them to the keys.
const hotas4 = (g) => { const m = /Vendor: 044f Product: (b67[bc])/i.exec(g.id); return m && m[1].toLowerCase(); };
// Its buttons in PC mode. A code is sent as that key being pressed; the rest are read where they are used.
export const HOTAS4_BUTTONS = {
  0: { what: 'Brakes' },
  1: { what: 'Camera view', code: 'KeyC' },
  3: { what: 'Parking brake', code: 'KeyB' },
  4: { what: 'Flaps down', code: 'KeyF' },
  5: { what: 'Flaps up', code: 'KeyV' },
  6: { what: 'Look straight ahead', code: 'LookAhead' },
  8: { what: 'Trim nose down (hold)' },
  9: { what: 'Trim nose up (hold)' },
  11: { what: 'Pause', code: 'KeyP' },
};

export class Input {
  constructor(el) {
    this.keys = new Set();
    this.pressed = [];          // one-shot key presses since the last frame
    this.look = { yaw: 0, pitch: 0 };
    this.zoom = 0;
    this.dragging = false;
    this.yoke = { pitch: 0, roll: 0, yaw: 0 };
    this.autoRudder = true;
    this.bias = 0;              // stick the pilot is holding because the trim has run out of travel
    this.enabled = false;
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;
      if (e.metaKey || e.ctrlKey) return;
      if (!e.repeat) this.pressed.push(e.code);
      this.keys.add(e.code);
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    el.addEventListener('pointerdown', (e) => { this.dragging = true; el.setPointerCapture(e.pointerId); });
    el.addEventListener('pointerup', () => { this.dragging = false; });
    el.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.look.yaw -= e.movementX * 0.0042;
      this.look.pitch = clamp(this.look.pitch - e.movementY * 0.0042, -1.35, 1.35);
    });
    el.addEventListener('dblclick', () => { this.look.yaw = 0; this.look.pitch = 0; this.zoom = 0; });
    el.addEventListener('wheel', (e) => { this.zoom = clamp(this.zoom + e.deltaY * 0.0012, -1, 1); e.preventDefault(); }, { passive: false });
  }
  // Once a frame, paused or not: hat switch and buttons.
  poll(dt) {
    const g = this.pad();
    if (!g || hotas4(g) !== 'b67c') { this.padDown = null; return; }
    const down = g.buttons.map((b) => b.pressed);
    // the press that first reveals the stick to the page is not a command
    if (this.padDown) {
      for (const [i, b] of Object.entries(HOTAS4_BUTTONS)) {
        if (!b.code || !down[i] || this.padDown[i]) continue;
        if (b.code === 'LookAhead') { this.look.yaw = 0; this.look.pitch = 0; } else this.pressed.push(b.code);
      }
    }
    this.padDown = down;
    // the hat is one axis: eight steps clockwise from up at -1 to up-left at 1, and beyond 1 when released
    const step = (g.axes[9] + 1) * 3.5, n = Math.round(step);
    if (n >= 0 && n <= 7 && Math.abs(step - n) < 0.2) {
      const a = n * Math.PI / 4, rate = 1.6 * dt;
      this.look.yaw -= Math.sin(a) * rate;
      this.look.pitch = clamp(this.look.pitch + Math.cos(a) * rate, -1.35, 1.35);
    }
  }
  take() { const p = this.pressed; this.pressed = []; return p; }

  // Fly the controls. Held keys move the yoke at a human rate and it springs
  // back; travel shrinks as dynamic pressure builds, the way stick force does.
  apply(dt, fm, apOn) {
    const k = this.keys, c = fm.ctl, o = fm.out;
    const pad = this.gamepad();
    const q = Math.max(0.2, Math.min(1, Math.pow(31 / Math.max(o.ias, 1), 1.6)));
    const move = (cur, target, up, down) => {
      const rate = (Math.abs(target) > Math.abs(cur) || target * cur < 0 ? up : down) * dt;
      return cur + clamp(target - cur, -rate, rate);
    };
    const pitchKey = (k.has('ArrowDown') ? 1 : 0) - (k.has('ArrowUp') ? 1 : 0);
    const rollKey = (k.has('ArrowRight') ? 1 : 0) - (k.has('ArrowLeft') ? 1 : 0);
    const yawKey = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    const y = this.yoke;
    y.pitch = move(y.pitch, pitchKey * q, 1.5, 3.0);
    y.roll = move(y.roll, rollKey * Math.max(q, 0.45), 2.6, 4.0);
    y.yaw = move(y.yaw, yawKey, 2.2, 3.5);
    this.manual = pitchKey !== 0 || rollKey !== 0 || Math.abs(pad.pitch) > 0.08 || Math.abs(pad.roll) > 0.08;
    if (!apOn) {
      c.pitch = clamp(y.pitch + pad.pitch + this.bias, -1, 1);
      // Keys cannot hold the small steady pressure a hand does. With the roll keys released,
      // lean on the yoke just enough to stop the aircraft rolling: it stays at the bank you left it.
      if (this.autoRudder && !o.onGround && rollKey === 0 && Math.abs(pad.roll) < 0.05) this.ailI = clamp((this.ailI || 0) - 0.5 * fm.w[0] * dt, -0.3, 0.3);
      else if (o.onGround) this.ailI = 0;
      c.roll = clamp(y.roll + pad.roll + (this.autoRudder && !o.onGround ? this.ailI || 0 : 0), -1, 1);
      let yaw = y.yaw + pad.yaw;
      // feet on the pedals for you in the air: keep the ball centred
      if (this.autoRudder && !o.onGround && yawKey === 0 && Math.abs(pad.yaw) < 0.05) {
        // like real feet: keep adding pedal until the ball is centred, whatever the power setting
        this.rudI = clamp((this.rudI || 0) + 1.6 * o.beta * dt, -0.6, 0.6);
        yaw += clamp(2.2 * o.beta - 0.25 * fm.w[2] + this.rudI, -0.8, 0.8);
      } else if (o.onGround) this.rudI = 0;
      c.yaw = clamp(yaw, -1, 1);
    } else if (o.onGround) {
      c.yaw = clamp(y.yaw + pad.yaw, -1, 1);
    }
    if (pad.throttle !== null) c.throttle = pad.throttle;
    if (k.has('KeyW')) c.throttle = clamp(c.throttle + 0.45 * dt, 0, 1);
    if (k.has('KeyS')) c.throttle = clamp(c.throttle - 0.45 * dt, 0, 1);
    if (k.has('KeyM')) c.mixture = clamp(c.mixture + 0.35 * dt, 0, 1);
    if (k.has('KeyN')) c.mixture = clamp(c.mixture - 0.35 * dt, 0, 1);
    if (pad.trim) c.trim = clamp(c.trim + pad.trim * 0.12 * dt, -1, 1);
    if (k.has('BracketRight') || k.has('KeyK')) c.trim = clamp(c.trim + 0.12 * dt, -1, 1);
    if (k.has('BracketLeft') || k.has('KeyI')) c.trim = clamp(c.trim - 0.12 * dt, -1, 1);
    const brake = k.has('Space') ? 1 : pad.brake;
    c.brakeL = brake; c.brakeR = brake;
  }
  pad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const g of pads) if (g && g.connected && g.axes.length >= 2) return g;
    return null;
  }
  gamepad() {
    const out = { pitch: 0, roll: 0, yaw: 0, throttle: null, brake: 0, trim: 0 };
    const g = this.pad();
    if (g) {
      const dz = (v) => (Math.abs(v) < 0.06 ? 0 : v);
      out.roll = dz(g.axes[0]); out.pitch = dz(g.axes[1]);
      const hotas = hotas4(g);
      if (hotas) {
        if (hotas === 'b67c') {
          // moving the stick twists it a little by accident: a wider dead zone, rescaled so it starts from zero
          const tw = g.axes[5], twist = Math.sign(tw) * Math.max(0, Math.abs(tw) - 0.15) / 0.85;
          out.yaw = clamp(twist + dz(g.axes[7]), -1, 1);
          out.throttle = clamp((1 - g.axes[2]) / 2, 0, 1);
          out.trim = (g.buttons[9].pressed ? 1 : 0) - (g.buttons[8].pressed ? 1 : 0);
        }
        if (g.buttons[0]) out.brake = g.buttons[0].value;
        return out;
      }
      if (g.axes.length > 2) out.yaw = dz(g.axes[2]);
      if (g.mapping !== 'standard' && g.axes.length > 3) out.throttle = clamp((1 - g.axes[3]) / 2, 0, 1);
      if (g.buttons[0]) out.brake = g.buttons[0].value;
    }
    return out;
  }
}
