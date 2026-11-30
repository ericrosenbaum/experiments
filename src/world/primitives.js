// The one description of what world code can use. The worker implements it
// (world.worker.js) and the prompt quotes it (server/prompt.js), so keep the
// two in step by editing here.

export const WORLD = { W: 1600, H: 900 };

// Where a new player stands, by seat number.
export const SEATS = [[530, 450], [1070, 450], [530, 220], [1070, 220], [530, 680], [1070, 680]];

export const HOOKS = [
  ['layer', 'number, default 0. Modules draw in ascending layer order: backgrounds negative, videos 0, overlays positive.'],
  ['needs', "array of camera features this module reads: any of 'hands', 'face', 'pose', 'cutout'. Each one costs CPU for everyone, so list only what you use."],
  ['control(ctx, me, dt)', 'runs every frame on each person\'s own computer for their own player only. The only place that may change me.x, me.y, me.scale, me.vars. Read me.hands / me.face / me.pose / me.speech here and publish what others need in me.vars.'],
  ['simulate(ctx, dt)', 'runs every frame on one computer only (the host). The only place that may change ctx.shared. Use it for things everyone must agree on: a ball, a score, a timer.'],
  ['draw(ctx, g)', 'runs every frame on every computer. g is a CanvasRenderingContext2D for the 1600x900 world, reset to defaults before each frame. Must not change players or ctx.shared.'],
];

export const CTX = [
  ['ctx.W, ctx.H', 'world size, always 1600 x 900. (0,0) is top left.'],
  ['ctx.t, ctx.dt', 'seconds since this computer joined, and seconds since the last frame.'],
  ['ctx.players', 'array of every player in the room, in join order.'],
  ['ctx.player(id)', 'one player by id, or null if they have left.'],
  ['ctx.me', 'the player on this computer.'],
  ['ctx.isHost', 'true on the one computer that runs simulate.'],
  ['ctx.shared', 'plain JSON object copied from the host to everyone about 30 times a second. Survives code changes. Create entries lazily in simulate: `const ball = ctx.shared.ball ??= {x: 800, y: 450, vx: 0, vy: 0}`. In draw, always guard: `const ball = ctx.shared.ball; if (!ball) return;`'],
  ['ctx.drawVideo(g, player, x, y, w, h?, opts?)', "draws the player's camera centred on (x, y), w wide. h defaults to the camera's own shape (pass null); if given, the picture is cropped to fill. opts.cutout: true draws only the person, with their room removed (needs 'cutout'); without it you get the whole rectangular picture. Shape it by clipping first: g.save(); g.beginPath(); g.arc(x, y, r, 0, 7); g.clip(); ctx.drawVideo(...); g.restore(). Honours the current transform, so g.rotate and g.scale work."],
  ['ctx.toWorld(player, point)', "turns a camera point (x, y from 0 to 1, as in player.hands / face / pose) into world coordinates, matching where that player's video was last drawn. Returns {x, y}."],
  ['ctx.videoRect(player)', 'the {x, y, w, h} box (top left corner and size) where that player\'s video was last drawn, or null.'],
  ['ctx.ai(prompt, opts?)', "asks a small, fast language model and returns a Promise of its reply: a short string, or null if it failed or was over the limit (it never rejects). prompt is up to 2000 characters; opts.system (up to 1000) sets its role. Replies are a sentence or two at most. Takes a second or two. Allowed in control, simulate and callbacks started there; it throws in draw and in module setup."],
  ['ctx.key(name), ctx.pressed(name)', "keyboard, only for when someone asks for keys by name. key is true while held, pressed only on the frame it went down. Names are KeyboardEvent.key values: 'ArrowLeft', 'a', ' ' (or 'space'), 'Enter'."],
  ['ctx.pointer', "{x, y, down} this computer's mouse in world coordinates, only for when someone asks for the mouse."],
];

export const PLAYER = [
  ['id, name', "id is stable, like 'p1'. name is what they typed."],
  ['x, y, scale', 'where and how big. Starts at a seat with scale 1. Only the owner changes them, in control.'],
  ['vars', 'plain JSON object the owner can write in control and everyone can read. Use it for anything about a player others must see: facing, jumping, a pressed key. Other players and the host read it; they cannot write it.'],
  ['hasVideo', 'false if their camera is off.'],
  ['hands', "needs 'hands'. Array of 0 to 2 hands, each {gesture, pinch, palm, points}. gesture is one of 'open' (flat palm), 'fist', 'point' (index finger up), 'peace', 'thumbsUp', 'thumbsDown', 'love' (thumb, index and pinky out) or 'none'. pinch is true while the thumb and index tips touch. palm is the {x, y} centre of the palm. points is 21 x {x, y}: 0 wrist, 4 thumb tip, 8 index tip, 12 middle tip, 16 ring tip, 20 pinky tip; 5, 9, 13, 17 are the knuckles."],
  ['face', "needs 'face'. null, or {leftEye, rightEye, nose, mouth, chin, forehead, left, right} (each {x, y}; left/right are the face edges as seen on screen), plus mouthOpen (0 closed to 1 wide), and roll (head tilt in radians)."],
  ['speech', "always present: {text, final, n, age}. text is what they are saying or last said ('' before they speak, at most 300 characters). final is false while the sentence is still coming and true once it is finished. n goes up by one with each new sentence, so compare it to notice a new one. age is seconds since text last changed, for fading things out."],
  ['pose', "needs 'pose'. null, or 33 body points {x, y, v} (v is visibility 0 to 1). 0 nose, 11/12 shoulders, 13/14 elbows, 15/16 wrists, 23/24 hips, 25/26 knees, 27/28 ankles."],
];

const lines = (rows) => rows.map(([sig, text]) => `- \`${sig}\`: ${text}`).join('\n');

export function reference() {
  return `### Module hooks\n${lines(HOOKS)}\n\n### ctx\n${lines(CTX)}\n\n### A player\n${lines(PLAYER)}`;
}

// Worked examples: the prompt quotes them and mock mode serves them, so the
// end-to-end test runs the same code Claude is shown.
export const EXAMPLES = {
  pinch: `// pinch: publishes where each of my hands is pinching, and rings every pinch
return {
  layer: 30,
  needs: ['hands'],
  control(ctx, me) {
    me.vars.pinches = me.hands.filter((h) => h.pinch).map((h) => {
      const tip = ctx.toWorld(me, h.points[8]);
      return { x: Math.round(tip.x), y: Math.round(tip.y) };
    });
  },
  draw(ctx, g) {
    g.strokeStyle = 'white';
    g.lineWidth = 4;
    for (const p of ctx.players) for (const c of p.vars.pinches ?? []) { g.beginPath(); g.arc(c.x, c.y, 18, 0, 7); g.stroke(); }
  },
};`,
  ball: `// ball: falls and bounces; pinch it to pick it up, let go to throw it
const R = 45;
return {
  layer: 5,
  simulate(ctx, dt) {
    const b = ctx.shared.ball ??= { x: 800, y: 300, vx: 0, vy: 0, by: null };
    let grip = null;
    for (const p of ctx.players) {
      if (b.by && b.by !== p.id) continue; // whoever holds it keeps it
      for (const c of p.vars.pinches ?? []) if (Math.hypot(c.x - b.x, c.y - b.y) < R + 70) grip = { id: p.id, c };
    }
    if (grip) {
      const nx = b.x + (grip.c.x - b.x) * 0.5, ny = b.y + (grip.c.y - b.y) * 0.5;
      const step = Math.max(dt, 0.001);
      b.vx = b.vx * 0.7 + ((nx - b.x) / step) * 0.3; // remembered, so letting go throws it
      b.vy = b.vy * 0.7 + ((ny - b.y) / step) * 0.3;
      b.x = nx; b.y = ny; b.by = grip.id;
      return;
    }
    b.by = null;
    b.vy += 1500 * dt;
    b.x += b.vx * dt; b.y += b.vy * dt;
    if (b.x < R) { b.x = R; b.vx = Math.abs(b.vx) * 0.8; }
    if (b.x > ctx.W - R) { b.x = ctx.W - R; b.vx = -Math.abs(b.vx) * 0.8; }
    if (b.y < R) { b.y = R; b.vy = Math.abs(b.vy) * 0.8; }
    if (b.y > ctx.H - R) { b.y = ctx.H - R; b.vy = -Math.abs(b.vy) * 0.75; b.vx *= 0.985; }
  },
  draw(ctx, g) {
    const b = ctx.shared.ball;
    if (!b) return;
    g.fillStyle = b.by ? 'rgb(255,120,255)' : 'rgb(255,0,255)';
    g.beginPath(); g.arc(b.x, b.y, R, 0, 7); g.fill();
  },
};`,
  bubble: `// bubble: what each person says appears by their mouth, turned into its opposite
let asked = 0;
return {
  layer: 20,
  needs: ['face'],
  control(ctx, me) {
    const s = me.speech;
    if (!s.final || !s.text || s.n === asked) return;
    const n = asked = s.n;
    ctx.ai('Rewrite this so it means the opposite. Reply with only the new sentence.\\n\\n' + s.text)
      .then((text) => { if (text) me.vars.bubble = { n, text }; });
  },
  draw(ctx, g) {
    g.font = '600 30px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const p of ctx.players) {
      const s = p.speech;
      if (!s.text || s.age > 6) continue;
      const flipped = p.vars.bubble?.n === s.n ? p.vars.bubble.text : null;
      const text = flipped ?? (s.final ? '...' : s.text); // live words, then dots while the model thinks
      const r = ctx.videoRect(p);
      const at = p.face ? ctx.toWorld(p, p.face.mouth) : { x: p.x, y: p.y };
      const w = Math.min(700, g.measureText(text).width + 44);
      const x = Math.max(w / 2 + 10, Math.min(ctx.W - w / 2 - 10, at.x + (r ? r.w * 0.3 : 150)));
      const y = Math.max(40, at.y - 70);
      g.globalAlpha = Math.min(1, 6 - s.age);
      g.fillStyle = 'white';
      g.beginPath(); g.roundRect(x - w / 2, y - 30, w, 60, 28); g.fill();
      g.fillStyle = 'black';
      g.fillText(text, x, y, w - 30);
    }
  },
};`,
};

// What a brand new room runs.
export const DEFAULT_MODULES = {
  tiles: `// Draws everyone as a cutout of their camera (their room removed) with their name under it.
return {
  layer: 0,
  needs: ['cutout'],
  draw(ctx, g) {
    for (const p of ctx.players) {
      const w = 460 * p.scale;
      ctx.drawVideo(g, p, p.x, p.y, w, null, { cutout: true });
      const r = ctx.videoRect(p);
      g.fillStyle = 'rgba(255,255,255,0.85)';
      g.font = '600 22px system-ui, sans-serif';
      g.textAlign = 'center';
      g.fillText(p.name, p.x, r.y + r.h + 30);
    }
  },
};`,
};
