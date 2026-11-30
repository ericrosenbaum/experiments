// The Claude calls: triage (is this utterance a request?), codegen (edit the
// world's modules, streamed so each finished module can go live at once) and
// ask (the small model that world code reaches through ctx.ai).
// MOCK_CLAUDE=1 swaps them for canned answers so the end-to-end test needs no
// key and is deterministic. USE_CLAUDE_CODE=1 sends them through the local
// `claude` CLI instead of the API, so prototyping runs on your Claude Code
// login with no key.
import { spawn } from 'node:child_process';
import os from 'node:os';
import Anthropic from '@anthropic-ai/sdk';
import { EXAMPLES } from '../src/world/primitives.js';
import { SYSTEM_PROMPT, TRIAGE_PROMPT, TRIAGE_SCHEMA, AI_HELPER_PROMPT, buildUserMessage } from './prompt.js';

const MOCK = process.env.MOCK_CLAUDE === '1';
const CODE_MODEL = process.env.CODE_MODEL ?? 'claude-opus-5-5';
// What the room's model menu offers. CODE_MODEL picks the one a room starts on.
export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus: most capable' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet: faster' },
  { id: 'claude-haiku-5-5', label: 'Haiku: fastest' },
];
if (!MODELS.some((m) => m.id === CODE_MODEL)) MODELS.unshift({ id: CODE_MODEL, label: CODE_MODEL });
export const DEFAULT_MODEL = CODE_MODEL;
const TRIAGE_MODEL = process.env.TRIAGE_MODEL ?? 'claude-haiku-5-5';
const ASK_MODEL = process.env.ASK_MODEL ?? 'claude-haiku-5-5';
const CLI = process.env.USE_CLAUDE_CODE === '1';
const CLI_TIMEOUT_MS = 180_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let client = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) return null;
  client ??= new Anthropic();
  return client;
}

export const available = () => MOCK || CLI || !!getClient();
export const mode = () => (MOCK ? 'mock' : CLI ? 'claude-code' : getClient() ? 'claude' : 'none');

const textOf = (response) => response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
function checked(response) {
  if (response.stop_reason === 'refusal') throw new Error('Claude declined this request.');
  return response;
}
// Opus and Sonnet can hand a declined request to another model; Haiku has no such fallback.
const fallback = (model) => (model.includes('haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });

// One headless Claude Code run: no tools, no settings, hooks, MCP servers or
// saved session, so it behaves like a plain API call. With onText the answer
// is streamed; the promise resolves to Claude Code's final result record.
function claudeCode({ model, system, user, schema, onText, signal, timeout = CLI_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.CLAUDE_BIN ?? 'claude', [
      '-p', '--model', model, '--effort', 'low', '--tools', '', '--strict-mcp-config', '--setting-sources', '',
      '--disable-slash-commands', '--no-session-persistence', '--system-prompt', system,
      ...(onText ? ['--output-format', 'stream-json', '--verbose', '--include-partial-messages'] : ['--output-format', 'json']),
      ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
    ], { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', result = null, settled = false;
    const finish = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', stop); fn(v); };
    const stop = () => { child.kill(); finish(reject, new Error('stopped')); };
    const timer = setTimeout(() => { child.kill(); finish(reject, new Error('Claude Code took too long.')); }, timeout);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop);
    const line = (text) => {
      let m;
      try { m = JSON.parse(text); } catch { return; }
      if (m.type === 'result') result = m;
      else if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta') onText(m.event.delta.text);
    };
    child.stdout.on('data', (d) => {
      out += d;
      if (!onText) return;
      let i;
      while ((i = out.indexOf('\n')) >= 0) { line(out.slice(0, i)); out = out.slice(i + 1); }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish(reject, new Error(e.code === 'ENOENT' ? 'The `claude` command was not found on the server.' : e.message)));
    child.on('close', (code) => {
      if (onText) { if (out.trim()) line(out); } else { try { result = JSON.parse(out); } catch { /* reported below */ } }
      if (!result) return finish(reject, new Error(err.trim().slice(0, 300) || `claude exited with code ${code}`));
      if (result.is_error) return finish(reject, new Error(String(result.result ?? result.subtype).slice(0, 300)));
      finish(resolve, result);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(user);
  });
}

// -> {kind: 'change' | 'undo' | 'none', request}
export async function triage({ transcript, utterance }) {
  if (MOCK) return mockTriage(utterance.text);
  const earlier = transcript.length ? transcript.map((u) => `${u.name}: ${u.text}`).join('\n') : '(nothing yet)';
  const user = `Earlier lines:\n${earlier}\n\nNewest line:\n${utterance.name}: ${utterance.text}`;
  if (CLI) {
    const result = await claudeCode({ model: TRIAGE_MODEL, system: TRIAGE_PROMPT, schema: TRIAGE_SCHEMA, user });
    return result.structured_output ?? JSON.parse(result.result);
  }
  const c = getClient();
  if (!c) return { kind: 'none', request: '' };
  const response = checked(await c.messages.create({
    model: TRIAGE_MODEL,
    max_tokens: 2000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: TRIAGE_SCHEMA } },
    system: TRIAGE_PROMPT,
    messages: [{ role: 'user', content: user }],
  }));
  if (response.stop_reason === 'max_tokens') throw new Error('The answer was cut off before it finished.');
  return JSON.parse(textOf(response));
}

// Reads Claude's answer as it arrives (see "How to answer" in prompt.js) and
// reports each piece the moment it is complete:
//   {type: 'plan', text} {type: 'begin', name} {type: 'writing', name, chars}
//   {type: 'module', name, code} {type: 'delete', name}
export function answerParser(onEvent) {
  let buf = '';
  let cur = null; // the module being written: {name, lines, chars}
  let say = '';
  let finished = false;
  const ops = [];
  const clean = (name) => name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
  const close = () => {
    if (!cur) return;
    const lines = cur.lines;
    // Tolerate a stray code fence around the source.
    while (lines.length && (!lines[0].trim() || /^```/.test(lines[0].trim()))) lines.shift();
    while (lines.length && (!lines.at(-1).trim() || /^```/.test(lines.at(-1).trim()))) lines.pop();
    const op = { op: 'upsert', name: cur.name, code: lines.join('\n') };
    cur = null;
    ops.push(op);
    onEvent({ type: 'module', name: op.name, code: op.code });
  };
  const line = (text) => {
    const m = text.match(/^@@@\s*([a-z]+)\b[ \t:]*(.*)$/i);
    if (!m) {
      if (!cur) return;
      cur.lines.push(text);
      cur.chars += text.length + 1;
      onEvent({ type: 'writing', name: cur.name, chars: cur.chars });
      return;
    }
    close();
    const kind = m[1].toLowerCase();
    const rest = m[2].trim();
    if (kind === 'plan') onEvent({ type: 'plan', text: rest.slice(0, 200) });
    else if (kind === 'module' && clean(rest)) { cur = { name: clean(rest), lines: [], chars: 0 }; onEvent({ type: 'begin', name: cur.name }); }
    else if (kind === 'delete' && clean(rest)) { ops.push({ op: 'delete', name: clean(rest), code: '' }); onEvent({ type: 'delete', name: clean(rest) }); }
    else if (kind === 'say') { say = rest.slice(0, 300); finished = true; }
  };
  return {
    push(text) {
      buf += text;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
    },
    // A module with no marker after it was cut off mid-way, so it is dropped.
    end() {
      if (buf) line(buf);
      buf = '';
      const cut = !!cur;
      cur = null;
      return { say, ops, complete: finished && !cut };
    },
  };
}

// Streams the edit for one request. onEvent hears each piece (see answerParser);
// resolves to {say, ops, complete} once Claude stops. Abort `signal` to stop early.
export async function generate(input, { model = CODE_MODEL, onEvent = () => {}, signal } = {}) {
  if (MOCK) return mockGenerate(input, onEvent, signal);
  const parser = answerParser(onEvent);
  const user = buildUserMessage(input);
  if (CLI) {
    await claudeCode({ model, system: SYSTEM_PROMPT, user, onText: (t) => parser.push(t), signal });
    return parser.end();
  }
  const c = getClient();
  if (!c) throw new Error('No ANTHROPIC_API_KEY on the server.');
  const stream = c.beta.messages.stream({
    model,
    max_tokens: 32000,
    ...fallback(model),
    output_config: { effort: 'low' },
    system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: user }],
  }, { signal });
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') parser.push(event.delta.text);
  }
  checked(await stream.finalMessage());
  return parser.end();
}

// The small model behind ctx.ai. -> a short string
export async function ask({ system, prompt }) {
  if (MOCK) { await sleep(120); return `MOCK ${prompt.split('\n').at(-1).toUpperCase()}`; }
  const sys = system ? `${AI_HELPER_PROMPT}\n\nThe world's code adds:\n${system}` : AI_HELPER_PROMPT;
  if (CLI) return String((await claudeCode({ model: ASK_MODEL, system: sys, user: prompt, timeout: 30_000 })).result ?? '').trim();
  const c = getClient();
  if (!c) throw new Error('No ANTHROPIC_API_KEY on the server.');
  const response = checked(await c.messages.create({
    model: ASK_MODEL,
    max_tokens: 1000, // room for a little thinking; replies are a sentence or two
    output_config: { effort: 'low' },
    system: sys,
    messages: [{ role: 'user', content: prompt }],
  }, { timeout: 30_000, maxRetries: 0 }));
  return textOf(response).trim();
}

// ---------------------------------------------------------------- mock ----

function mockTriage(text) {
  if (/\bundo\b/i.test(text)) return { kind: 'undo', request: '' };
  if (/^(make|add|put|give|let)\b/i.test(text.trim())) return { kind: 'change', request: text };
  return { kind: 'none', request: '' };
}

const up = (name, code) => ({ op: 'upsert', name, code });
const MOCKS = [
  // The whole camera picture, as worlds looked before cutouts were the default.
  [/whole camera|plain/i, () => ({
    say: 'Whole camera pictures now.',
    ops: [up('tiles', `return {
  draw(ctx, g) {
    for (const p of ctx.players) ctx.drawVideo(g, p, p.x, p.y, 420 * p.scale);
  },
};`)],
  })],
  // Three modules that arrive one after another.
  [/park/i, () => ({
    say: 'Park is in: sky, grass and a sun.',
    ops: [
      up('sky', `return { layer: -10, draw(ctx, g) { g.fillStyle = 'rgb(0,200,255)'; g.fillRect(0, 0, ctx.W, ctx.H); } };`),
      up('grass', `return { layer: -9, draw(ctx, g) { g.fillStyle = 'rgb(0,90,0)'; g.fillRect(0, 780, ctx.W, 120); } };`),
      up('sun', `return { layer: -8, draw(ctx, g) { g.fillStyle = 'rgb(255,230,0)'; g.fillRect(1400, 40, 120, 120); } };`),
    ],
  })],
  [/grab|pinch/i, () => ({ say: 'Pinch the ball to pick it up, let go to throw.', ops: [up('pinch', EXAMPLES.pinch), up('ball', EXAMPLES.ball)] })],
  [/bubble/i, () => ({ say: 'Speech bubbles are on, and they say the opposite.', ops: [up('bubble', EXAMPLES.bubble)] })],
  [/circle/i, () => ({
    say: 'Videos are circles now.',
    ops: [{ op: 'upsert', name: 'tiles', code: `return {
  draw(ctx, g) {
    for (const p of ctx.players) {
      const r = 180 * p.scale;
      g.save(); g.beginPath(); g.arc(p.x, p.y, r, 0, 7); g.clip();
      ctx.drawVideo(g, p, p.x, p.y, r * 2, r * 2);
      g.restore();
    }
  },
};` }],
  })],
  [/field/i, () => ({
    say: 'Field is in.',
    ops: [{ op: 'upsert', name: 'field', code: `return { layer: -10, draw(ctx, g) { g.fillStyle = 'rgb(40,40,200)'; g.fillRect(0, 0, ctx.W, ctx.H); } };` }],
  })],
  [/walk|arrow/i, () => ({
    say: 'Arrow keys to walk.',
    ops: [{ op: 'upsert', name: 'walk', code: `return {
  control(ctx, me, dt) {
    const v = 600 * dt;
    if (ctx.key('ArrowLeft')) me.x -= v;
    if (ctx.key('ArrowRight')) me.x += v;
    if (ctx.key('ArrowUp')) me.y -= v;
    if (ctx.key('ArrowDown')) me.y += v;
  },
};` }],
  })],
  [/ball/i, () => ({
    say: 'A ball is bouncing.',
    ops: [{ op: 'upsert', name: 'ball', code: `return {
  layer: 5,
  simulate(ctx, dt) {
    const b = ctx.shared.ball ??= { x: 800, y: 450, vx: 300, vy: 220 };
    b.x += b.vx * dt; b.y += b.vy * dt;
    if (b.x < 30 || b.x > ctx.W - 30) b.vx *= -1;
    if (b.y < 30 || b.y > ctx.H - 30) b.vy *= -1;
  },
  draw(ctx, g) {
    const b = ctx.shared.ball; if (!b) return;
    g.fillStyle = 'rgb(255,0,255)'; g.beginPath(); g.arc(b.x, b.y, 30, 0, 7); g.fill();
  },
};` }],
  })],
  // The first attempt throws; the retry (which carries `failure`) works.
  [/broken/i, (input) => (input.failure
    ? { say: 'Fixed: blue bar.', ops: [{ op: 'upsert', name: 'bar', code: `return { layer: 9, draw(ctx, g) { g.fillStyle = 'rgb(255,128,0)'; g.fillRect(0, 0, ctx.W, 60); } };` }] }
    : { say: 'Bar added.', ops: [{ op: 'upsert', name: 'bar', code: `return { layer: 9, draw(ctx, g) { nothingHere.boom(); } };` }] })],
  [/freeze/i, (input) => (input.failure
    ? { say: 'That one would have frozen the world, so I left it out.', ops: [] }
    : { say: 'Spinning.', ops: [{ op: 'upsert', name: 'spin', code: `return { draw(ctx, g) { while (true) {} } };` }] })],
  [/typo/i, (input) => (input.failure
    ? { say: 'Fixed the typo.', ops: [{ op: 'upsert', name: 'typo', code: `return {};` }] }
    : { say: 'Typo.', ops: [{ op: 'upsert', name: 'typo', code: `return { draw(ctx, g) { ` }] })],
];

// Plays a canned answer back through the same events a real one produces.
async function mockGenerate(input, onEvent, signal) {
  await sleep(150);
  const make = MOCKS.find(([re]) => re.test(input.request))?.[1];
  if (!make) return { say: `(mock) I have no canned answer for "${input.request}".`, ops: [], complete: true };
  const out = make(input);
  onEvent({ type: 'plan', text: out.ops.map((o) => o.name).join(', ') });
  for (const o of out.ops) {
    if (signal?.aborted) throw new Error('stopped');
    if (o.op === 'delete') { onEvent({ type: 'delete', name: o.name }); continue; }
    onEvent({ type: 'begin', name: o.name });
    await sleep(out.ops.length > 1 ? 400 : 20);
    if (signal?.aborted) throw new Error('stopped');
    onEvent({ type: 'writing', name: o.name, chars: o.code.length });
    onEvent({ type: 'module', name: o.name, code: o.code });
  }
  return { ...out, complete: true };
}
