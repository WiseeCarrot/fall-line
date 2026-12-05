// Body mode: ski with your actual body, using only a webcam.
//
// MediaPipe's pose landmarker (Google, runs entirely in the browser; nothing
// leaves the machine) finds 33 points on you every camera frame, and
// PoseControls turns those into steering, tuck, jump and so on.
//
// The library and its model are fetched from a CDN the first time body mode
// is switched on, rather than vendored like three.js: together they're ~15 MB
// and most people will never turn this on. That's the one part of the game
// that needs a network connection.

import { PoseControls, LM } from './posecontrols.js';

const VISION_VERSION = '1.3.0';
const VISION_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VERSION}`;
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

const CALIBRATE_SECONDS = 3;

// Bones to draw in the preview.
const BONES = [
  [LM.leftShoulder, LM.rightShoulder], [LM.leftHip, LM.rightHip],
  [LM.leftShoulder, LM.leftHip], [LM.rightShoulder, LM.rightHip],
  [LM.leftShoulder, 13], [13, LM.leftWrist], [LM.rightShoulder, 14], [14, LM.rightWrist],
  [LM.leftHip, 25], [25, LM.leftAnkle], [LM.rightHip, 26], [26, LM.rightAnkle],
];

export class BodyTracker {
  constructor() {
    this.controls = new PoseControls();
    this.active = false;
    this.status = 'off';       // off | loading | calibrating | live | error
    this.message = '';
    this.pending = { jump: false, board: false };
    this.landmarker = null;
    this.stream = null;
    this.lastLandmarks = null;
    this.calibrateAt = 0;
    this.onStatus = () => {};
    this.buildPreview();
  }

  get state() { return this.controls.state; }

  /** Live, calibrated and currently seeing you. */
  get driving() {
    return this.active && this.status === 'live' && this.controls.state.tracking;
  }

  /** One-shot actions since the last call. The game samples faster than the camera. */
  consume() {
    const p = this.pending;
    this.pending = { jump: false, board: false };
    return p;
  }

  // ── preview window ───────────────────────────────────────────────
  buildPreview() {
    const wrap = document.createElement('div');
    wrap.className = 'body-cam';
    wrap.hidden = true;
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 256;
    this.canvas.height = 192;
    this.ctx = this.canvas.getContext('2d');
    this.label = document.createElement('div');
    this.label.className = 'body-cam-label';
    this.big = document.createElement('div');
    this.big.className = 'body-cam-big';
    this.big.hidden = true;
    wrap.append(this.canvas, this.label);
    document.body.append(wrap, this.big);
    this.wrap = wrap;
  }

  setStatus(status, message) {
    this.status = status;
    this.message = message;
    this.label.textContent = message;
    this.onStatus(status, message);
  }

  // ── lifecycle ────────────────────────────────────────────────────
  async start() {
    if (this.active) return;
    this.active = true;
    this.wrap.hidden = false;
    this.setStatus('loading', 'Starting the camera…');

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('This browser can\'t use a camera here (it needs https or localhost).');
      }
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false,
      });
      if (!this.active) return this.stop();
      this.video.srcObject = this.stream;
      await this.video.play();

      if (!this.landmarker) {
        this.setStatus('loading', 'Loading body tracking…');
        const vision = await import(/* @vite-ignore */ `${VISION_URL}/vision_bundle.mjs`);
        const files = await vision.FilesetResolver.forVisionTasks(`${VISION_URL}/wasm`);
        const make = (delegate) => vision.PoseLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate },
          runningMode: 'VIDEO',
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        try {
          this.landmarker = await make('GPU');
        } catch {
          this.landmarker = await make('CPU');
        }
      }
      if (!this.active) return this.stop();

      this.recalibrate();
      this.loop();
    } catch (err) {
      this.fail(err);
    }
  }

  fail(err) {
    const name = err?.name || '';
    const msg =
      name === 'NotAllowedError' ? 'Camera blocked. Allow it in the address bar, then press B again.' :
      name === 'NotFoundError' ? 'No webcam found.' :
      name === 'NotReadableError' ? 'The webcam is busy in another app.' :
      /fetch|import|network|Failed to/i.test(String(err?.message)) ? 'Couldn\'t download body tracking (needs internet the first time).' :
      (err?.message || 'Body mode failed to start.');
    this.setStatus('error', msg);
    this.releaseCamera();
    this.active = false;
    this.big.hidden = true;
  }

  stop() {
    this.active = false;
    this.releaseCamera();
    this.wrap.hidden = true;
    this.big.hidden = true;
    this.controls.reset();
    this.setStatus('off', '');
  }

  releaseCamera() {
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    this.stream = null;
    this.video.srcObject = null;
  }

  recalibrate() {
    this.calibrateAt = performance.now() + CALIBRATE_SECONDS * 1000;
    this.setStatus('calibrating', 'Get ready…');
  }

  // ── per camera frame ─────────────────────────────────────────────
  loop() {
    if (!this.active) return;
    const next = () => {
      if (!this.active) return;
      if (this.video.requestVideoFrameCallback) this.video.requestVideoFrameCallback(() => this.frame(next));
      else requestAnimationFrame(() => this.frame(next));
    };
    next();
  }

  frame(next) {
    if (!this.active || !this.landmarker) return;
    const now = performance.now();
    let lm = null;
    if (this.video.readyState >= 2) {
      try {
        const res = this.landmarker.detectForVideo(this.video, now);
        lm = res.landmarks?.[0] ?? null;
      } catch (err) {
        this.fail(err);
        return;
      }
    }
    this.lastLandmarks = lm;

    if (this.status === 'calibrating') {
      const left = (this.calibrateAt - now) / 1000;
      const usable = PoseControls.usable(lm);
      if (left > 0) {
        this.showBig(usable ? Math.ceil(left) : '',
          usable
            ? 'Stand in your ski stance: feet hip-width, knees bent, hands in front.'
            : 'Step back until the camera sees you from head to knees (feet too if you can).');
        if (!usable) this.calibrateAt = now + CALIBRATE_SECONDS * 1000;
      } else if (this.controls.calibrate(lm)) {
        this.big.hidden = true;
        this.setStatus('live', 'Body mode');
      }
    } else if (this.status === 'live') {
      const s = this.controls.update(lm, now / 1000);
      if (s.jumpPressed) this.pending.jump = true;
      if (s.boardPressed) this.pending.board = true;
      if (s.recalibrate) this.recalibrate();
      this.label.textContent = s.tracking ? 'Body mode' : 'Can\'t see you';
    }

    this.draw(lm);
    next();
  }

  showBig(count, text) {
    this.big.hidden = false;
    this.big.innerHTML = '';
    const n = document.createElement('div');
    n.className = 'body-cam-count';
    n.textContent = count;
    const t = document.createElement('div');
    t.className = 'body-cam-text';
    t.textContent = text;
    this.big.append(n, t);
  }

  // ── preview drawing ──────────────────────────────────────────────
  draw(lm) {
    const g = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    // Mirrored, so it behaves like a mirror: lean left, the figure leans left.
    g.save();
    g.translate(W, 0);
    g.scale(-1, 1);
    g.globalAlpha = 0.55;
    if (this.video.readyState >= 2) g.drawImage(this.video, 0, 0, W, H);
    else { g.fillStyle = '#0d1118'; g.fillRect(0, 0, W, H); }
    g.globalAlpha = 1;

    if (lm) {
      const ok = this.status !== 'live' || this.controls.state.tracking;
      g.strokeStyle = ok ? 'rgba(120, 220, 255, 0.95)' : 'rgba(255, 140, 120, 0.9)';
      g.lineWidth = 3;
      g.lineCap = 'round';
      for (const [a, b] of BONES) {
        const p = lm[a], q = lm[b];
        if ((p.visibility ?? 1) < 0.4 || (q.visibility ?? 1) < 0.4) continue;
        g.beginPath();
        g.moveTo(p.x * W, p.y * H);
        g.lineTo(q.x * W, q.y * H);
        g.stroke();
      }
      const n = lm[LM.nose];
      if ((n.visibility ?? 1) > 0.4) {
        g.fillStyle = g.strokeStyle;
        g.beginPath();
        g.arc(n.x * W, n.y * H, 5, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.restore();

    // Readouts, drawn unmirrored. Steer is positive to the left.
    if (this.status === 'live') {
      const s = this.controls.state;
      const cx = W / 2, y = H - 12;
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.fillRect(cx - 60, y - 3, 120, 6);
      g.fillStyle = '#78dcff';
      const w = -s.steer * 60;
      g.fillRect(Math.min(cx, cx + w), y - 3, Math.abs(w), 6);
      const tags = [];
      if (s.tuck) tags.push('TUCK');
      if (s.brake) tags.push('BRAKE');
      if (s.skate) tags.push('PUSH');
      if (tags.length) {
        g.font = '600 11px system-ui, sans-serif';
        g.fillStyle = '#fff';
        g.textAlign = 'center';
        g.fillText(tags.join(' · '), cx, y - 9);
      }
    }
  }
}
