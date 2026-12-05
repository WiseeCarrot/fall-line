// Your own body, for real mode: skis, boots, poles and gloves placed in the
// world where they physically are, rather than pinned to the screen.
//
// The screen-space view model in camera.js cheats: it draws the skis closer
// and higher than they are so they're always in frame. That's what makes it
// read as a game. Here nothing is moved for the camera's benefit. Look ahead
// down the hill and you see the hill; look down and your ski tips are there,
// tipping on edge, with the snow going past under them. Pole plants swing the
// basket into view at the start of a turn, the way they do in a helmet cam.

import * as THREE from 'three';
import { clamp, damp } from '../core/math.js';

const SKI_LENGTH = 1.72;
const BOOT_FROM_TAIL = 0.78;      // binding mount point, measured from the tail
const STANCE = 0.135;             // half the distance between the skis
const BOOT_BEHIND_EYE = 0.1;      // head sits over the balls of the feet
const DOWN = new THREE.Vector3(0, -1, 0);

/**
 * One ski as a closed tube of rectangular sections. Width follows a real
 * sidecut (wide shovel, narrow waist, wide tail), the shovel curls up, the
 * tail kicks a little. Top sheet colour is painted per vertex.
 */
function skiGeometry() {
  const N = 48;
  const pos = [];
  const col = [];
  const idx = [];
  const top = new THREE.Color(0x2a2e35);
  const graphic = new THREE.Color(0xb8452c);
  const cap = new THREE.Color(0xc9ced4);
  const base = new THREE.Color(0x0c0d0f);

  for (let i = 0; i <= N; i++) {
    const s = i / N;                         // 0 = tail, 1 = tip
    const z = s * SKI_LENGTH - BOOT_FROM_TAIL;

    // Sidecut, in metres of half-width.
    let w;
    if (s < 0.06) w = 0.052 * Math.sqrt(Math.max(0.02, s / 0.06));
    else if (s < 0.45) w = 0.052 - (s - 0.06) / 0.39 * 0.0145;
    else if (s < 0.86) w = 0.0375 + (s - 0.45) / 0.41 * 0.0185;
    else w = 0.056 * Math.sqrt(Math.max(0, 1 - ((s - 0.86) / 0.14) ** 2) * 0.85 + 0.15 * (1 - (s - 0.86) / 0.14));
    if (s >= 1) w = 0.012;

    // Rocker at the shovel, a small kick at the tail.
    let lift = 0;
    if (s > 0.84) lift = ((s - 0.84) / 0.16) ** 2 * 0.075;
    if (s < 0.05) lift = ((0.05 - s) / 0.05) ** 2 * 0.03;

    // Thickest under the boot, thin at the ends.
    const t = 0.006 + 0.014 * Math.sin(Math.PI * clamp(s, 0.02, 0.98));

    const y0 = lift;
    const y1 = lift + t;
    pos.push(-w, y0, z, w, y0, z, w, y1, z, -w, y1, z);

    const g = s > 0.5 && s < 0.68 ? graphic : s > 0.9 ? cap : top;
    // Base on the bottom two verts, top sheet on the top two; the sides blend
    // between them, which reads as a sidewall at this size.
    col.push(...base.toArray(), ...base.toArray(), ...g.toArray(), ...g.toArray());
  }

  for (let i = 0; i < N; i++) {
    const a = i * 4;
    const b = a + 4;
    // bottom, right, top, left
    const quads = [[0, 1], [1, 2], [2, 3], [3, 0]];
    for (const [p, q] of quads) {
      idx.push(a + p, b + q, b + p, a + p, a + q, b + q);
    }
  }
  // End caps.
  idx.push(0, 2, 1, 0, 3, 2);
  const e = N * 4;
  idx.push(e, e + 1, e + 2, e, e + 2, e + 3);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

export class Body {
  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'player-body';
    this.visible = true;

    const skiMat = new THREE.MeshPhongMaterial({ vertexColors: true, shininess: 60, specular: 0x404850 });
    const shellMat = new THREE.MeshPhongMaterial({ color: 0x2a2d33, shininess: 55, specular: 0x30343a });
    const linerMat = new THREE.MeshLambertMaterial({ color: 0x15161a });
    const metalMat = new THREE.MeshPhongMaterial({ color: 0x9aa1a8, shininess: 90, specular: 0xb0b8c0 });
    const bindMat = new THREE.MeshPhongMaterial({ color: 0x3b3f46, shininess: 40 });
    const poleMat = new THREE.MeshPhongMaterial({ color: 0x6d737b, shininess: 80, specular: 0x8890a0 });
    const gloveMat = new THREE.MeshLambertMaterial({ color: 0x1c1e22 });
    const basketMat = new THREE.MeshLambertMaterial({ color: 0x101114 });
    const jacketMat = new THREE.MeshLambertMaterial({ color: 0x24485a });
    this.mats = [skiMat, shellMat, linerMat, metalMat, bindMat, poleMat, gloveMat, basketMat, jacketMat];

    const skiGeo = skiGeometry();
    this.geos = [skiGeo];
    const g = (geo) => { this.geos.push(geo); return geo; };

    // ── skis + boots ─────────────────────────────────────────────
    this.feet = new THREE.Group();
    this.group.add(this.feet);
    this.skis = [];
    for (const side of [-1, 1]) {
      const ski = new THREE.Group();
      const body = new THREE.Mesh(skiGeo, skiMat);
      body.castShadow = true;
      ski.add(body);

      const toe = new THREE.Mesh(g(new THREE.BoxGeometry(0.075, 0.045, 0.1)), bindMat);
      toe.position.set(0, 0.04, 0.17);
      ski.add(toe);
      const heel = new THREE.Mesh(g(new THREE.BoxGeometry(0.075, 0.05, 0.11)), bindMat);
      heel.position.set(0, 0.042, -0.2);
      ski.add(heel);
      const brake = new THREE.Mesh(g(new THREE.BoxGeometry(0.1, 0.008, 0.05)), metalMat);
      brake.position.set(0, 0.025, -0.08);
      ski.add(brake);

      // Boot: a sole, a lower shell, and a cuff leaning forward.
      const boot = new THREE.Group();
      boot.position.set(0, 0.04, 0);
      const sole = new THREE.Mesh(g(new THREE.BoxGeometry(0.1, 0.03, 0.31)), linerMat);
      sole.position.y = 0.015;
      boot.add(sole);
      const lower = new THREE.Mesh(g(new THREE.CapsuleGeometry(0.052, 0.17, 4, 10)), shellMat);
      lower.rotation.x = Math.PI / 2;
      lower.position.set(0, 0.075, 0.02);
      lower.scale.set(1, 1, 0.95);
      boot.add(lower);
      const cuff = new THREE.Mesh(g(new THREE.CylinderGeometry(0.058, 0.062, 0.2, 12)), shellMat);
      cuff.position.set(0, 0.2, -0.045);
      cuff.rotation.x = 0.26;
      boot.add(cuff);
      for (let b = 0; b < 3; b++) {
        const buckle = new THREE.Mesh(g(new THREE.BoxGeometry(0.03, 0.012, 0.035)), metalMat);
        buckle.position.set(side * 0.055, 0.1 + b * 0.065, 0.03 - b * 0.03);
        boot.add(buckle);
      }
      boot.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      ski.add(boot);

      this.feet.add(ski);
      this.skis.push({ group: ski, side });
    }

    // ── poles + hands ────────────────────────────────────────────
    // Each pole is built pointing down its own -Y from the grip, so aiming it
    // is a single lookAt from the hand to where the tip should be.
    this.poles = [];
    for (const side of [-1, 1]) {
      const hand = new THREE.Group();
      // A fist round the grip: about as tall as it is wide, knuckles forward.
      const glove = new THREE.Mesh(g(new THREE.CapsuleGeometry(0.046, 0.025, 4, 10)), gloveMat);
      glove.scale.set(1.05, 1, 1.15);
      glove.position.set(0, -0.01, 0.012);
      hand.add(glove);

      const pole = new THREE.Group();
      const shaft = new THREE.Mesh(g(new THREE.CylinderGeometry(0.009, 0.006, 1.18, 8)), poleMat);
      shaft.position.y = -0.59;
      pole.add(shaft);
      const grip = new THREE.Mesh(g(new THREE.CylinderGeometry(0.017, 0.015, 0.14, 8)), linerMat);
      grip.position.y = -0.01;
      pole.add(grip);
      const basket = new THREE.Mesh(g(new THREE.CylinderGeometry(0.045, 0.045, 0.01, 12)), basketMat);
      basket.position.y = -1.1;
      pole.add(basket);
      const tip = new THREE.Mesh(g(new THREE.ConeGeometry(0.006, 0.05, 6)), metalMat);
      tip.position.y = -1.2;
      tip.rotation.x = Math.PI;
      pole.add(tip);

      // Forearm: a jacket sleeve from the wrist back to the elbow. Built along
      // +Y from 0 to 1 so it can be stretched between two points.
      const sleeveGeo = g(new THREE.CylinderGeometry(0.052, 0.062, 1, 12, 1, false));
      sleeveGeo.translate(0, 0.5, 0);
      const sleeve = new THREE.Mesh(sleeveGeo, jacketMat);
      const wristband = new THREE.Mesh(g(new THREE.CylinderGeometry(0.047, 0.05, 0.05, 12)), gloveMat);
      wristband.position.y = 0.02;
      sleeve.add(wristband);

      hand.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      pole.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      sleeve.castShadow = true;
      this.group.add(hand, pole, sleeve);
      this.poles.push({
        hand, pole, sleeve, side, plant: 0,
        handPos: new THREE.Vector3(), tipPos: new THREE.Vector3(), elbow: new THREE.Vector3(),
      });
    }

    // ── state ────────────────────────────────────────────────────
    this.up = new THREE.Vector3(0, 1, 0);
    this.fwd = new THREE.Vector3();
    this.right = new THREE.Vector3();
    this.basis = new THREE.Matrix4();
    this.roll = 0;
    this.lastEdgeSign = 0;
    this.leadSide = 0;
    this.lead = 0;
    this.tmp = new THREE.Vector3();
    this.tmp2 = new THREE.Vector3();
    this.q = new THREE.Quaternion();
    this.qRoll = new THREE.Quaternion();
    this.zAxis = new THREE.Vector3(0, 0, 1);
    this.yAxis = new THREE.Vector3(0, 1, 0);
  }

  /** The "show skis and poles" preference. Real mode decides the rest. */
  setVisible(v) {
    this.visible = v;
  }

  /** Point (in the skier's local frame: x right, y up, z forward) to world. */
  local(out, x, y, z, origin) {
    return out.copy(origin)
      .addScaledVector(this.right, x)
      .addScaledVector(this.up, y)
      .addScaledVector(this.fwd, z);
  }

  update(dt, skier, input, terrain, time) {
    const show = this.visible && !skier.crashed;
    this.group.visible = show;
    if (!show) return;

    const riding = !!skier.riding;
    const airborne = !skier.grounded && !skier.onRail && !riding;

    // ── frame ────────────────────────────────────────────────────
    // On snow the skis lie on the slope. In the air they keep roughly the
    // attitude they left with and drift back toward level; on a chair they
    // hang level.
    const targetUp = riding || airborne ? this.yAxis : skier.groundNormal;
    this.up.lerp(targetUp, 1 - Math.exp(-(airborne ? 3 : 18) * dt)).normalize();

    this.fwd.set(Math.sin(skier.heading), 0, Math.cos(skier.heading));
    this.fwd.addScaledVector(this.up, -this.fwd.dot(this.up)).normalize();
    this.right.crossVectors(this.up, this.fwd).normalize();

    // ── edge angle ───────────────────────────────────────────────
    // Real carving edge angles run well past 45°; at a cruise they're 15-30.
    const edgeTarget = riding ? 0 : clamp(skier.lean, -1, 1) * (0.35 + skier.edgeLoad * 0.45);
    this.roll = damp(this.roll, edgeTarget, 12, dt);

    // Inside ski leads a little through a turn; it swaps at the transition.
    const edgeSign = Math.sign(Math.round(skier.edge * 4) / 4);
    if (edgeSign !== 0 && edgeSign !== this.lastEdgeSign && skier.speed > 4 && skier.grounded) {
      this.plant(edgeSign);
    }
    if (edgeSign !== 0) this.lastEdgeSign = edgeSign;
    this.lead = damp(this.lead, Math.abs(this.roll) * 0.14, 6, dt);
    this.leadSide = Math.sign(this.roll);

    // ── feet ─────────────────────────────────────────────────────
    const feetOrigin = this.tmp.copy(skier.pos);
    if (riding) {
      // Dangling off a chair: feet out in front of the seat, a bit apart.
      feetOrigin.addScaledVector(this.fwd, 0.42).addScaledVector(this.yAxis, 0.08);
    } else {
      feetOrigin.addScaledVector(this.up, -0.075).addScaledVector(this.fwd, -BOOT_BEHIND_EYE);
    }
    this.feet.position.copy(feetOrigin);

    this.basis.makeBasis(this.right, this.up, this.fwd);
    this.q.setFromRotationMatrix(this.basis);
    this.feet.quaternion.copy(this.q);

    // Skidding opens the stance; carving narrows it.
    const stance = STANCE + skier.slip * 0.03 + (riding ? 0.04 : 0);
    const chatter = skier.grounded ? skier.rough * clamp(skier.speed / 20, 0, 1) : 0;
    for (const { group, side } of this.skis) {
      const inside = side === this.leadSide ? 1 : 0;
      group.position.set(
        side * stance,
        // Tipping both skis around their own centre would lift the downhill
        // one off the snow; drop the outside one so both edges stay in.
        Math.abs(Math.sin(this.roll)) * STANCE * (inside ? 0.0 : -0.6) + Math.sin(time * 41 + side) * 0.004 * chatter,
        inside * this.lead + (riding ? Math.sin(time * 0.8 + side * 1.3) * 0.04 : 0),
      );
      this.qRoll.setFromAxisAngle(this.zAxis, -this.roll);
      group.quaternion.copy(this.qRoll);
      if (riding) {
        // Tips droop under the weight of the skis.
        group.rotateX(0.32 + Math.sin(time * 0.8 + side) * 0.04);
        group.rotateY(side * 0.06);
      } else if (airborne) {
        group.rotateX(clamp(skier.vel.y * -0.012, -0.12, 0.2));
      }
    }

    // ── hands and poles ──────────────────────────────────────────
    // Hands live relative to the head, the tips relative to the ground.
    const eye = 1.62 - skier.crouch * 0.42;
    const head = this.tmp2.copy(skier.pos).addScaledVector(this.yAxis, eye);
    const tuck = input.tuck && skier.speed > 6 ? 1 : 0;
    this.tuckAmt = damp(this.tuckAmt ?? 0, tuck, 5, dt);
    const tk = this.tuckAmt;
    const skate = skier.skating > 0.15 && skier.grounded;

    for (const p of this.poles) {
      const { side } = p;
      p.plant = Math.max(0, p.plant - dt * 2.6);
      // A plant is a quick reach forward and down, then the pole drags back.
      const reach = Math.sin(Math.min(1, 1 - p.plant) * Math.PI) * (p.plant > 0 ? 1 : 0);
      const push = skate ? Math.max(0, Math.sin(time * (3 + skier.speed * 0.4) + (side > 0 ? 0 : Math.PI))) : 0;

      const hx = side * (0.34 - tk * 0.16 - reach * 0.04);
      // On a chair your hands rest in your lap, poles across your knees.
      const hy = riding ? -0.78 : -0.66 + tk * 0.26 - reach * 0.08;
      const hz = riding ? 0.3 : 0.36 + tk * 0.08 + reach * 0.16 + push * 0.12;
      this.local(p.handPos, hx, hy, hz, head);
      p.hand.position.copy(p.handPos);

      // Where the tip wants to be: trailing behind the boots at speed,
      // stabbed into the snow ahead during a plant, tucked up in a tuck.
      const trail = clamp(skier.speed / 14, 0, 1);
      let tx = side * (0.42 - tk * 0.2);
      let ty = -eye + 0.06 + tk * 0.5;
      let tz = -0.35 - trail * 0.4 - tk * 0.5;
      if (reach > 0) {
        tz = tz * (1 - reach) + 0.6 * reach;
        ty = -eye - 0.02;
        tx = side * 0.38;
      }
      if (riding) { tx = side * 0.4; ty = -eye - 0.2; tz = 0.3; }
      this.local(p.tipPos, tx, ty, tz, head);

      // Keep the shaft its real length: aim from the hand toward the target.
      p.pole.position.copy(p.handPos);
      const dir = this.tmp.copy(p.tipPos).sub(p.handPos).normalize();
      p.pole.quaternion.setFromUnitVectors(DOWN, dir);

      // Glove wraps the grip.
      p.hand.quaternion.copy(p.pole.quaternion);

      // Sleeve from just behind the wrist back to the elbow, which hangs at
      // the side of the body below and behind the hand.
      this.local(p.elbow, side * (0.3 - tk * 0.08), -0.92 + tk * 0.3, 0.02 + tk * 0.1, head);
      const wrist = this.tmp.copy(p.elbow).sub(p.handPos);
      const len = wrist.length();
      wrist.normalize();
      p.sleeve.position.copy(p.handPos).addScaledVector(wrist, 0.05);
      p.sleeve.quaternion.setFromUnitVectors(this.yAxis, wrist);
      p.sleeve.scale.set(1, Math.max(0.05, len - 0.05), 1);
    }
  }

  /** Swing the pole on the side the new turn goes toward. */
  plant(turnSign) {
    // edge > 0 is a lean to the right, so a right turn plants the right pole.
    const p = this.poles.find((q) => q.side === turnSign);
    if (p && p.plant <= 0.1) p.plant = 1;
  }

  dispose() {
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
  }
}
