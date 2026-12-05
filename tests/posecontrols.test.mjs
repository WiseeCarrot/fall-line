// Body-mode controls, tested with synthetic poses: a stick figure built from
// a few numbers, in the same coordinates MediaPipe returns (unmirrored image,
// x right, y down, 0..1). Run with `npm test`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PoseControls, LM, TUNE } from '../src/body/posecontrols.js';

const T = 0.25; // torso length in image units

/**
 * A person facing the camera. `lean` shifts the hips toward the person's own
 * left (image right) in torsos; `tilt` tips the shoulders the same way;
 * `drop` lowers the hips (crouch); `feet` is ankle spread in torsos.
 */
function pose({
  lean = 0, tilt = 0, drop = 0, feet = 0.5,
  lw = null, rw = null, headYaw = 0, headPitch = 0, hidden = false,
} = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: hidden ? 0.1 : 0.95 }));
  const hipX = 0.5 + lean * T;
  const hipY = 0.6 + drop * T;
  const shX = hipX + tilt * T;
  const shY = hipY - T;
  const set = (i, x, y) => { lm[i] = { x, y, visibility: hidden ? 0.1 : 0.95 }; };
  // Person's left is image right.
  set(LM.leftShoulder, shX + 0.08, shY);
  set(LM.rightShoulder, shX - 0.08, shY);
  set(LM.leftHip, hipX + 0.05, hipY);
  set(LM.rightHip, hipX - 0.05, hipY);
  set(LM.leftAnkle, 0.5 + feet * T / 2, 0.95);
  set(LM.rightAnkle, 0.5 - feet * T / 2, 0.95);
  // Wrists default to hands in front at waist height.
  set(LM.leftWrist, ...(lw ?? [shX + 0.07, hipY - 0.1]));
  set(LM.rightWrist, ...(rw ?? [shX - 0.07, hipY - 0.1]));
  // Head: ears 0.06 apart, nose offset by yaw/pitch in ear-widths.
  const hx = shX, hy = shY - 0.12;
  set(LM.leftEar, hx + 0.03, hy);
  set(LM.rightEar, hx - 0.03, hy);
  set(LM.nose, hx + headYaw * 0.06, hy + 0.02 + headPitch * 0.06);
  return lm;
}

function setup() {
  const pc = new PoseControls();
  assert.ok(pc.calibrate(pose()));
  return pc;
}

/** Hold a pose for `secs` at 30 fps; returns the last state. */
function hold(pc, lm, secs, clock) {
  let s;
  const frames = Math.max(1, Math.round(secs * 30));
  for (let i = 0; i < frames; i++) {
    clock.t += 1 / 30;
    s = pc.update(typeof lm === 'function' ? lm(i / frames) : lm, clock.t);
  }
  return s;
}

test('standing still in the calibration stance does nothing', () => {
  const pc = setup();
  const s = hold(pc, pose(), 1, { t: 0 });
  assert.equal(s.tracking, true);
  assert.ok(Math.abs(s.steer) < 0.01);
  assert.equal(s.tuck, false);
  assert.equal(s.brake, false);
  assert.equal(s.skate, false);
});

test('leaning to your left steers left (positive), right steers right', () => {
  const pc = setup();
  const c = { t: 0 };
  const left = hold(pc, pose({ lean: 0.15, tilt: 0.1 }), 0.6, c);
  assert.ok(left.steer > 0.6, `left steer ${left.steer}`);
  const right = hold(pc, pose({ lean: -0.15, tilt: -0.1 }), 0.6, c);
  assert.ok(right.steer < -0.6, `right steer ${right.steer}`);
});

test('a small wobble inside the dead zone does not steer', () => {
  const pc = setup();
  const s = hold(pc, pose({ lean: 0.03 }), 0.6, { t: 0 });
  assert.ok(Math.abs(s.steer) < 0.01, `steer ${s.steer}`);
});

test('steering is proportional and capped at full lock', () => {
  const pc = setup();
  const c = { t: 0 };
  const half = hold(pc, pose({ tilt: 0.17 }), 0.8, c).steer;
  const full = hold(pc, pose({ tilt: 0.8 }), 0.8, c).steer;
  assert.ok(half > 0.3 && half < 0.7, `half ${half}`);
  assert.ok(full > 0.98 && full <= 1, `full ${full}`);
});

test('crouching low tucks, with hysteresis on the way up', () => {
  const pc = setup();
  const c = { t: 0 };
  assert.equal(hold(pc, pose({ drop: 0.15 }), 0.3, c).tuck, false);
  assert.equal(hold(pc, pose({ drop: 0.4 }), 0.3, c).tuck, true);
  assert.equal(hold(pc, pose({ drop: 0.26 }), 0.3, c).tuck, true, 'still tucked between thresholds');
  assert.equal(hold(pc, pose({ drop: 0.1 }), 0.3, c).tuck, false);
});

test('springing up fires one jump; slowly standing up does not', () => {
  const pc = setup();
  const c = { t: 0 };
  hold(pc, pose({ drop: 0.3 }), 0.5, c);
  // Rise slowly from a crouch to standing: no jump.
  let jumps = 0;
  for (let i = 0; i <= 30; i++) {
    c.t += 1 / 30;
    if (pc.update(pose({ drop: 0.3 - 0.3 * (i / 30) }), c.t).jumpPressed) jumps++;
  }
  assert.equal(jumps, 0, 'slow rise');
  // Pop: hips go up 0.35 torsos in 0.15 s, above standing height.
  for (let i = 0; i <= 5; i++) {
    c.t += 1 / 30;
    if (pc.update(pose({ drop: -0.07 * i }), c.t).jumpPressed) jumps++;
  }
  hold(pc, pose({ drop: -0.35 }), 0.3, c);
  assert.equal(jumps, 1);
});

test('snowplough (feet wide) brakes, and so do arms out wide', () => {
  const pc = setup();
  const c = { t: 0 };
  assert.equal(hold(pc, pose({ feet: 0.9 }), 0.2, c).brake, true);
  assert.equal(hold(pc, pose(), 0.2, c).brake, false);
  assert.equal(hold(pc, pose({ lw: [0.85, 0.4], rw: [0.15, 0.4] }), 0.2, c).brake, true);
});

test('a fast double pole push makes you skate briefly', () => {
  const pc = setup();
  const c = { t: 0 };
  hold(pc, pose({ lw: [0.6, 0.3], rw: [0.4, 0.3] }), 0.3, c);
  // Hands drive down from chest height to the hips in 0.1 s.
  let s;
  for (let i = 1; i <= 3; i++) {
    c.t += 1 / 30;
    s = pc.update(pose({ lw: [0.6, 0.3 + 0.1 * i], rw: [0.4, 0.3 + 0.1 * i] }), c.t);
  }
  assert.equal(s.skate, true);
  s = hold(pc, pose({ lw: [0.6, 0.6], rw: [0.4, 0.6] }), TUNE.poleHold + 0.1, c);
  assert.equal(s.skate, false, 'stops after the push');
});

test('one hand above your head presses the lift once', () => {
  const pc = setup();
  const c = { t: 0 };
  let presses = 0;
  for (let i = 0; i < 45; i++) {
    c.t += 1 / 30;
    if (pc.update(pose({ lw: [0.6, 0.1] }), c.t).boardPressed) presses++;
  }
  assert.equal(presses, 1);
  hold(pc, pose(), 0.2, c);
  for (let i = 0; i < 30; i++) {
    c.t += 1 / 30;
    if (pc.update(pose({ rw: [0.4, 0.1] }), c.t).boardPressed) presses++;
  }
  assert.equal(presses, 2, 'lowering and raising again presses again');
});

test('both hands up for two seconds asks to recalibrate, and does not press the lift', () => {
  const pc = setup();
  const c = { t: 0 };
  let recal = 0, lift = 0;
  for (let i = 0; i < 75; i++) {
    c.t += 1 / 30;
    const s = pc.update(pose({ lw: [0.6, 0.1], rw: [0.4, 0.1] }), c.t);
    if (s.recalibrate) recal++;
    if (s.boardPressed) lift++;
  }
  assert.equal(recal, 1);
  assert.equal(lift, 0);
});

test('turning your head to your left looks left; nodding down looks down', () => {
  const pc = setup();
  const c = { t: 0 };
  const left = hold(pc, pose({ headYaw: 0.25 }), 0.5, c);
  assert.ok(left.lookYaw > 0.5, `yaw ${left.lookYaw}`);
  assert.ok(Math.abs(left.steer) < 0.01, 'looking around does not steer');
  const down = hold(pc, pose({ headPitch: 0.25 }), 0.5, c);
  assert.ok(down.lookPitch < -0.4, `pitch ${down.lookPitch}`);
});

test('steering means the same thing near or far from the camera', () => {
  // Same lean, figure half the size: same steer.
  const near = setup();
  const sNear = hold(near, pose({ tilt: 0.15 }), 0.8, { t: 0 }).steer;
  const shrink = (lm) => lm.map((p) => ({ ...p, x: 0.5 + (p.x - 0.5) * 0.5, y: 0.5 + (p.y - 0.5) * 0.5 }));
  const far = new PoseControls();
  far.calibrate(shrink(pose()));
  const sFar = hold(far, shrink(pose({ tilt: 0.15 })), 0.8, { t: 0 }).steer;
  assert.ok(Math.abs(sNear - sFar) < 0.02, `${sNear} vs ${sFar}`);
});

test('walking out of shot lets go of the controls after a moment', () => {
  const pc = setup();
  const c = { t: 0 };
  hold(pc, pose({ tilt: 0.4, drop: 0.4 }), 0.5, c);
  const blip = hold(pc, null, 0.2, c);
  assert.equal(blip.tracking, true, 'a short dropout holds');
  assert.equal(blip.tuck, true);
  const gone = hold(pc, pose({ hidden: true }), 1.5, c);
  assert.equal(gone.tracking, false);
  assert.equal(gone.tuck, false);
  assert.ok(Math.abs(gone.steer) < 0.05, `steer ${gone.steer}`);
});

test('calibration refuses a frame where you are not in view', () => {
  const pc = new PoseControls();
  assert.equal(pc.calibrate(pose({ hidden: true })), false);
  assert.equal(pc.calibrate(null), false);
});
