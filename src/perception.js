// Camera understanding with MediaPipe. Hands, face and pose run on this
// person's own camera and travel to the others as numbers. Background removal
// ('cutout') runs here for every video we display, since WebRTC video carries
// no transparency.
//
// Every model is fetched, built and run once before the call starts (see
// preload), so the first use of a feature does not stall the page. After that
// a model only runs while some module needs it.
//
// All coordinates are 0..1 across the picture and flipped left-to-right, to
// match the mirrored way the world draws every camera.
import { FilesetResolver, GestureRecognizer, FaceLandmarker, PoseLandmarker, ImageSegmenter } from '@mediapipe/tasks-vision';

const BASE = 'https://storage.googleapis.com/mediapipe-models';
const MODELS = {
  cutout: `${BASE}/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite`,
  hands: `${BASE}/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task`,
  face: `${BASE}/face_landmarker/face_landmarker/float16/1/face_landmarker.task`,
  pose: `${BASE}/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task`,
};
export const KINDS = Object.keys(MODELS);
export const LABELS = { cutout: 'background removal', hands: 'hand tracking', face: 'face tracking', pose: 'body tracking' };
const INTERVAL_MS = 50;
const CUTOUT_WIDTH = 480;

let fileset = null;
const files = () => (fileset ??= FilesetResolver.forVisionTasks('/mp-wasm'));
// The model files download side by side; one failed download is tried once more.
const fetched = {};
const bytes = (kind) => (fetched[kind] ??= (async () => {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(MODELS[kind]);
      if (!res.ok) throw new Error(`${res.status} fetching the ${LABELS[kind]} model`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) { if (attempt) throw err; }
  }
})());
const base = async (kind) => ({ modelAssetBuffer: await bytes(kind), delegate: 'GPU' });

const makers = {
  // The gesture recognizer is the hand tracker plus a name for each hand's shape.
  hands: async () => GestureRecognizer.createFromOptions(await files(), { baseOptions: await base('hands'), runningMode: 'VIDEO', numHands: 2 }),
  face: async () => FaceLandmarker.createFromOptions(await files(), { baseOptions: await base('face'), runningMode: 'VIDEO', numFaces: 1 }),
  pose: async () => PoseLandmarker.createFromOptions(await files(), { baseOptions: await base('pose'), runningMode: 'VIDEO', numPoses: 1 }),
  cutout: async () => ImageSegmenter.createFromOptions(await files(), { baseOptions: await base('cutout'), runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false }),
};

// Timestamps handed to a model must only ever go up, including the warm-up run.
let lastTs = 0;
const stamp = () => (lastTs = Math.max(lastTs + 1, performance.now()));

// The first run of a model compiles its GPU programs, which can take a second.
// Do that now, on a blank picture, instead of in the middle of the call.
function warm(kind, task) {
  const blank = new OffscreenCanvas(256, 192);
  blank.getContext('2d').fillRect(0, 0, 256, 192);
  if (kind === 'cutout') task.segment(blank, () => {});
  else if (kind === 'hands') task.recognizeForVideo(blank, stamp());
  else task.detectForVideo(blank, stamp());
}

const loading = {}; // kind -> Promise<task>
const loaded = {}; // kind -> task | 'failed'
// Models are built one after another: building several at once makes each
// fetch and compile the same large WebAssembly file, which stalls the page and
// sometimes fails outright.
let line = Promise.resolve();
function load(kind) {
  bytes(kind).catch(() => {});
  const build = () => makers[kind]();
  return (loading[kind] ??= (line = line.then(build, build)).then((task) => {
    try { warm(kind, task); } catch (err) { console.warn('perception warm-up', kind, err); }
    loaded[kind] = task;
    return task;
  }, (err) => {
    loaded[kind] = 'failed';
    console.error('perception', kind, err);
    throw err;
  }));
}

// Loads everything. onProgress(done, total, label of one still loading) as each finishes.
// Resolves to the kinds that failed; never rejects.
export async function preload(onProgress = () => {}) {
  for (const kind of KINDS) bytes(kind).catch(() => {});
  const pending = new Set(KINDS);
  const failed = [];
  onProgress(0, KINDS.length, LABELS[KINDS[0]]);
  await Promise.all(KINDS.map((kind) => load(kind).catch(() => { failed.push(kind); }).then(() => {
    pending.delete(kind);
    onProgress(KINDS.length - pending.size, KINDS.length, LABELS[[...pending][0]] ?? '');
  })));
  return failed;
}

const r4 = (n) => Math.round(n * 10000) / 10000;
const ready = (v) => v && v.readyState >= 2 && v.videoWidth > 0;

export class Perception {
  // own: () => this person's <video>; videos: () => Map(id -> <video>) of everyone shown
  // onPercept({hands, face, pose}); onCutout(id, ImageBitmap); onProblem(kind, text)
  constructor({ own, videos, onPercept, onCutout, onProblem }) {
    Object.assign(this, { own, videos, onPercept, onCutout, onProblem });
    this.needs = new Set();
    this.told = new Set(); // failures already reported
    this.pinched = {}; // which hand ('Left' / 'Right') is mid-pinch
    this.running = false;
    this.mask = null;
    this.out = null;
  }

  setNeeds(list) {
    this.needs = new Set(list.filter((n) => n in makers));
    for (const kind of this.needs) this._ensure(kind);
    if (this.needs.size && !this.running) { this.running = true; this._loop(); }
  }

  _ensure(kind) {
    load(kind).catch((err) => {
      if (this.told.has(kind)) return;
      this.told.add(kind);
      this.onProblem(kind, `Could not load ${LABELS[kind]}: ${err?.message ?? err}`);
    });
  }

  _task(kind) {
    const t = this.needs.has(kind) ? loaded[kind] : null;
    return t && typeof t === 'object' ? t : null;
  }

  async _loop() {
    while (this.needs.size) {
      const started = performance.now();
      try { this._step(); } catch (err) { console.warn('perception step', err); }
      await new Promise((r) => setTimeout(r, Math.max(0, INTERVAL_MS - (performance.now() - started))));
    }
    this.running = false;
    this.onPercept({ hands: [], face: null, pose: null });
  }

  _step() {
    const video = this.own();
    const out = { hands: [], face: null, pose: null };
    if (ready(video)) {
      const aspect = video.videoWidth / video.videoHeight;
      const hands = this._task('hands');
      if (hands) {
        const res = hands.recognizeForVideo(video, stamp());
        const seen = {};
        out.hands = res.landmarks.map((pts, i) => {
          const side = res.handedness?.[i]?.[0]?.categoryName ?? String(i);
          const hand = summariseHand(pts, aspect, res.gestures?.[i]?.[0]?.categoryName, this.pinched[side]);
          seen[side] = hand.pinch;
          return hand;
        });
        this.pinched = seen;
      }
      const face = this._task('face');
      if (face) { const l = face.detectForVideo(video, stamp()).faceLandmarks[0]; if (l) out.face = summariseFace(l, aspect); }
      const pose = this._task('pose');
      if (pose) { const l = pose.detectForVideo(video, stamp()).landmarks[0]; if (l) out.pose = l.map((p) => ({ x: r4(1 - p.x), y: r4(p.y), v: Math.round((p.visibility ?? 0) * 100) / 100 })); }
    }
    this.onPercept(out);

    const seg = this._task('cutout');
    if (seg) for (const [id, v] of this.videos()) if (ready(v)) this._cutout(seg, id, v);
  }

  _cutout(seg, id, video) {
    seg.segment(video, (result) => {
      const masks = result.confidenceMasks;
      const m = masks?.[masks.length - 1]; // the person, whether the model reports one channel or two
      if (!m) return;
      const { width: mw, height: mh } = m;
      const conf = m.getAsFloat32Array();
      if (!this.mask || this.mask.width !== mw || this.mask.height !== mh) {
        this.mask = new OffscreenCanvas(mw, mh);
        this.maskCtx = this.mask.getContext('2d');
        this.maskData = this.maskCtx.createImageData(mw, mh);
      }
      const px = this.maskData.data;
      for (let i = 0; i < conf.length; i++) {
        // soft edge between 0.35 and 0.65 confidence
        const a = (conf[i] - 0.35) / 0.3;
        px[i * 4 + 3] = a <= 0 ? 0 : a >= 1 ? 255 : a * 255;
      }
      this.maskCtx.putImageData(this.maskData, 0, 0);
      const w = Math.min(CUTOUT_WIDTH, video.videoWidth);
      const h = Math.round(w * video.videoHeight / video.videoWidth);
      if (!this.out || this.out.width !== w || this.out.height !== h) { this.out = new OffscreenCanvas(w, h); this.outCtx = this.out.getContext('2d'); }
      const c = this.outCtx;
      c.globalCompositeOperation = 'copy';
      c.drawImage(this.mask, 0, 0, w, h);
      c.globalCompositeOperation = 'source-in';
      c.drawImage(video, 0, 0, w, h);
      this.onCutout(id, this.out.transferToImageBitmap());
    });
  }
}

const GESTURES = { Open_Palm: 'open', Closed_Fist: 'fist', Pointing_Up: 'point', Victory: 'peace', Thumb_Up: 'thumbsUp', Thumb_Down: 'thumbsDown', ILoveYou: 'love' };

// A hand as world code sees it: the 21 points, the named shape, whether thumb
// and index are pinched together, and the middle of the palm.
export function summariseHand(pts, aspect, gestureName, wasPinched) {
  const dist = (a, b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
  const size = dist(pts[0], pts[9]) || 1e-6; // wrist to middle knuckle
  const gap = dist(pts[4], pts[8]) / size;
  // Easier to keep a pinch than to start one, so a held thing is not dropped by a flicker.
  const pinch = gap < (wasPinched ? 0.5 : 0.3);
  const palm = [0, 5, 9, 13, 17].reduce((a, i) => ({ x: a.x + pts[i].x / 5, y: a.y + pts[i].y / 5 }), { x: 0, y: 0 });
  return {
    gesture: GESTURES[gestureName] ?? 'none',
    pinch,
    palm: { x: r4(1 - palm.x), y: r4(palm.y) },
    points: pts.map((p) => ({ x: r4(1 - p.x), y: r4(p.y) })),
  };
}

// 478 face points are too many to send 20 times a second; keep the handful
// that glasses, hats, moustaches and mouth-triggered effects need.
function summariseFace(l, aspect) {
  const pt = (i) => ({ x: 1 - l[i].x, y: l[i].y });
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const dist = (a, b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
  const round = (p) => ({ x: r4(p.x), y: r4(p.y) });
  const eyes = [mid(pt(33), pt(133)), mid(pt(263), pt(362))].sort((a, b) => a.x - b.x);
  const edges = [pt(234), pt(454)].sort((a, b) => a.x - b.x);
  const forehead = pt(10);
  const chin = pt(152);
  const upper = pt(13);
  const lower = pt(14);
  return {
    leftEye: round(eyes[0]), rightEye: round(eyes[1]), nose: round(pt(1)), mouth: round(mid(upper, lower)),
    chin: round(chin), forehead: round(forehead), left: round(edges[0]), right: round(edges[1]),
    mouthOpen: Math.round(Math.min(1, (dist(upper, lower) / (dist(forehead, chin) || 1)) * 5) * 100) / 100,
    roll: r4(Math.atan2(eyes[1].y - eyes[0].y, (eyes[1].x - eyes[0].x) * aspect)),
  };
}
