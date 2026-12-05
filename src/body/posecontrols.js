// Turns a webcam body pose into ski controls. Pure maths, no DOM, so it can
// be tested without a camera (tests/posecontrols.test.mjs).
//
// Input is one frame of MediaPipe Pose landmarks: 33 points, x and y
// normalised to the camera image (x to the right of the *unmirrored* image,
// y down), each with a visibility 0..1. Because the image isn't mirrored, a
// step to your own left moves you to the right of the picture.
//
// Everything is measured in "torsos": the distance from the middle of your
// shoulders to the middle of your hips at calibration. That makes the same
// lean mean the same thing whether you stand one metre from the camera or
// four, and whatever the camera's resolution.
//
// What your body does → what the skier does:
//   lean / shift your hips left or right                  → steer
//   crouch low                                             → tuck
//   spring up quickly                                      → jump
//   feet wide (snowplough), or both arms out wide          → brake
//   push both hands down and back fast (a pole push)       → skate
//   one hand up above your head, held briefly              → ride / leave the lift
//   both hands up above your head for two seconds          → recalibrate
//   turn your head                                         → look around
//   tip your head up or down                               → look up / down

export const LM = {
  nose: 0, leftEar: 7, rightEar: 8,
  leftShoulder: 11, rightShoulder: 12,
  leftWrist: 15, rightWrist: 16,
  leftHip: 23, rightHip: 24,
  leftAnkle: 27, rightAnkle: 28,
};

export const TUNE = {
  steerDead: 0.035,     // torsos of lean ignored as noise
  steerFull: 0.3,       // torsos of lean that count as full steering
  tuckAt: 0.3,          // hips this many torsos below standing = tuck
  tuckRelease: 0.22,    // ...and back above this to stand up again
  jumpSpeed: 1.5,       // torsos per second upward to count as a jump
  jumpAbove: 0.06,      // and the hips must be at least this far above standing
  jumpCooldown: 0.7,
  plowRatio: 1.45,      // ankles this many times wider than standing = brake
  armsWide: 2.4,        // wrists this many shoulder-widths apart = brake
  poleSpeed: 2.2,       // torsos per second, both wrists down at once
  poleHold: 0.45,       // seconds a pole push keeps you skating
  liftHold: 0.45,       // seconds one hand stays up to press "lift"
  recalHold: 2.0,       // seconds both hands stay up to recalibrate
  headYawGain: 2.6,     // a small head turn looks a long way, so you can still see the screen
  headPitchGain: 2.2,
  lostAfter: 0.5,       // seconds without a confident pose before controls let go
};

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const seen = (p, min = 0.5) => p && (p.visibility ?? 1) >= min;
const smooth = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

export class PoseControls {
  constructor() {
    this.cal = null;
    this.reset();
  }

  reset() {
    this.state = {
      tracking: false, steer: 0, tuck: false, brake: false,
      jumpPressed: false, skate: false, boardPressed: false, recalibrate: false,
      lookYaw: 0, lookPitch: 0, crouch: 0, lean: 0,
    };
    this.lastSeen = -Infinity;
    this.prev = null;
    this.jumpCool = 0;
    this.skateTimer = 0;
    this.liftTimer = 0;
    this.liftLatched = false;
    this.recalTimer = 0;
    this.tucked = false;
  }

  /** True if the core of the body (shoulders and hips) is in the picture. */
  static usable(lm) {
    if (!lm || lm.length < 29) return false;
    return [LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip].every((i) => seen(lm[i]));
  }

  /** Raw measurements for one frame, in image units. */
  measure(lm) {
    const sh = mid(lm[LM.leftShoulder], lm[LM.rightShoulder]);
    const hip = mid(lm[LM.leftHip], lm[LM.rightHip]);
    const m = {
      sh, hip,
      torso: dist(sh, hip),
      shoulderW: dist(lm[LM.leftShoulder], lm[LM.rightShoulder]),
      ankleW: seen(lm[LM.leftAnkle]) && seen(lm[LM.rightAnkle]) ? Math.abs(lm[LM.leftAnkle].x - lm[LM.rightAnkle].x) : null,
      lw: seen(lm[LM.leftWrist], 0.4) ? lm[LM.leftWrist] : null,
      rw: seen(lm[LM.rightWrist], 0.4) ? lm[LM.rightWrist] : null,
      head: null,
    };
    const le = lm[LM.leftEar], re = lm[LM.rightEar], n = lm[LM.nose];
    if (seen(n) && seen(le, 0.3) && seen(re, 0.3)) {
      const ears = mid(le, re);
      const w = Math.max(1e-4, dist(le, re));
      // Turning your head swings the nose off the line between your ears;
      // nodding moves it above or below them.
      m.head = { yaw: (n.x - ears.x) / w, pitch: (n.y - ears.y) / w };
    }
    return m;
  }

  /** Remember this frame as you standing in your neutral ski stance. */
  calibrate(lm) {
    if (!PoseControls.usable(lm)) return false;
    const m = this.measure(lm);
    if (m.torso < 1e-3) return false;
    this.cal = {
      hipX: m.hip.x, hipY: m.hip.y,
      tilt: (m.sh.x - m.hip.x) / m.torso,
      U: m.torso,
      shoulderW: m.shoulderW,
      ankleW: m.ankleW,
      head: m.head ? { ...m.head } : { yaw: 0, pitch: 0 },
    };
    this.reset();
    return true;
  }

  /**
   * Feed one frame. `lm` may be null when nobody is in view. `t` is seconds.
   * Returns the control state; one-shot flags (jumpPressed, boardPressed,
   * recalibrate) are true for exactly one call.
   */
  update(lm, t) {
    const s = this.state;
    s.jumpPressed = false;
    s.boardPressed = false;
    s.recalibrate = false;

    const dt = this.prev ? clamp(t - this.prev.t, 1 / 240, 0.25) : 1 / 30;

    if (!this.cal || !PoseControls.usable(lm)) {
      // Brief dropouts are normal (a hand crossing your face); hold the last
      // controls for a moment, then let go so you don't ski off steering hard.
      if (t - this.lastSeen > TUNE.lostAfter) {
        s.tracking = false;
        s.steer = smooth(s.steer, 0, 4, dt);
        s.tuck = false; s.brake = false; s.skate = false;
        s.lookYaw = smooth(s.lookYaw, 0, 4, dt);
        s.lookPitch = smooth(s.lookPitch, 0, 4, dt);
        this.prev = null;
      }
      return s;
    }

    const c = this.cal;
    const U = c.U;
    const m = this.measure(lm);
    s.tracking = true;
    this.lastSeen = t;

    // ── steering: hips shifting and the upper body tipping ─────────
    // (Knees are left out on purpose: tipping your knees into a turn moves
    // them one way relative to the hips, inclining your whole body moves them
    // the other, so they can't vote without contradicting the hips.)
    // Positive is a lean to *your* left, which in the unmirrored image is to
    // the right; the game's steer is positive to the left as well.
    const shift = (m.hip.x - c.hipX) / U;
    const tilt = (m.sh.x - m.hip.x) / m.torso - c.tilt;
    const lean = shift * 0.7 + tilt * 1.0;
    s.lean = lean;
    const mag = Math.max(0, Math.abs(lean) - TUNE.steerDead) / (TUNE.steerFull - TUNE.steerDead);
    const target = Math.sign(lean) * clamp(mag, 0, 1);
    s.steer = smooth(s.steer, target, 14, dt);

    // ── crouch, tuck and jump ──────────────────────────────────────
    s.crouch = (m.hip.y - c.hipY) / U;           // positive = lower
    if (!this.tucked && s.crouch > TUNE.tuckAt) this.tucked = true;
    else if (this.tucked && s.crouch < TUNE.tuckRelease) this.tucked = false;

    this.jumpCool = Math.max(0, this.jumpCool - dt);
    if (this.prev) {
      const vy = (m.hip.y - this.prev.hipY) / U / dt;     // negative = rising
      if (vy < -TUNE.jumpSpeed && s.crouch < -TUNE.jumpAbove && this.jumpCool <= 0) {
        s.jumpPressed = true;
        this.jumpCool = TUNE.jumpCooldown;
      }
    }

    // ── brake: snowplough, or arms out wide when your feet are out of shot
    const plow = m.ankleW !== null && c.ankleW ? m.ankleW / Math.max(c.ankleW, U * 0.15) > TUNE.plowRatio : false;
    const arms = m.lw && m.rw ? Math.abs(m.lw.x - m.rw.x) / c.shoulderW > TUNE.armsWide : false;
    s.brake = plow || arms;

    // ── hands: pole push, lift, recalibrate ────────────────────────
    const above = (w) => w && w.y < m.sh.y - U * 0.55;   // well over your head
    const upL = above(m.lw), upR = above(m.rw);

    this.skateTimer = Math.max(0, this.skateTimer - dt);
    if (this.prev && m.lw && m.rw && this.prev.lwY !== null && this.prev.rwY !== null) {
      const vl = (m.lw.y - this.prev.lwY) / U / dt;
      const vr = (m.rw.y - this.prev.rwY) / U / dt;
      // Both hands driving down together, finishing below the chest.
      if (vl > TUNE.poleSpeed && vr > TUNE.poleSpeed && m.lw.y > m.sh.y && m.rw.y > m.sh.y) {
        this.skateTimer = TUNE.poleHold;
      }
    }
    s.skate = this.skateTimer > 0;

    if (upL && upR) {
      this.recalTimer += dt;
      this.liftTimer = 0;
      if (this.recalTimer >= TUNE.recalHold) {
        s.recalibrate = true;
        this.recalTimer = -Infinity;     // once per raise
      }
    } else {
      this.recalTimer = 0;
      if (upL !== upR) {
        this.liftTimer += dt;
        if (this.liftTimer >= TUNE.liftHold && !this.liftLatched) {
          s.boardPressed = true;
          this.liftLatched = true;
        }
      } else {
        this.liftTimer = 0;
        this.liftLatched = false;
      }
    }

    // ── head ───────────────────────────────────────────────────────
    if (m.head) {
      const yaw = clamp((m.head.yaw - c.head.yaw) * TUNE.headYawGain, -1.3, 1.3);
      const pitch = clamp(-(m.head.pitch - c.head.pitch) * TUNE.headPitchGain, -0.9, 0.6);
      s.lookYaw = smooth(s.lookYaw, yaw, 10, dt);
      s.lookPitch = smooth(s.lookPitch, pitch, 10, dt);
    }

    // While tucked the skier ducks, so tuck wins over a pole push.
    s.tuck = this.tucked;

    this.prev = {
      t, hipY: m.hip.y,
      lwY: m.lw ? m.lw.y : null, rwY: m.rw ? m.rw.y : null,
    };
    return s;
  }
}
