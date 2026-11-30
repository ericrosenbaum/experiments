// One call. Holds who is here, the world's modules (with history for undo and
// rollback), the last shared-state snapshot, and the queue of Claude requests.
// A request's modules go live one at a time while Claude is still writing.
// It relays media signalling and state between browsers; it runs no world code.
import { DEFAULT_MODULES } from '../src/world/primitives.js';
import * as claude from './claude.js';

export const MAX_PLAYERS = 6;
const MAX_HISTORY = 30;
const MAX_REQUESTS = 300; // Claude code requests per room, so a leaked link has a ceiling
const MAX_QUEUE = 5;
const MAX_TRIAGE = 4; // utterances being checked at once
const TRANSCRIPT = 12;
const MAX_MODULES = 40;
const MAX_CODE = 40_000;
// ctx.ai, the small model that world code can call: sizes and rates.
const AI_MAX_PROMPT = 2000;
const AI_MAX_SYSTEM = 1000;
const AI_MAX_REPLY = 600;
const AI_PER_PERSON = 20; // a minute
const AI_PER_ROOM = 60; // a minute
const AI_AT_ONCE = 2; // per person
const AI_TOTAL = 2000; // per room, so a leaked link has a ceiling

const send = (ws, m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

export class Room {
  constructor(id) {
    this.id = id;
    this.clients = new Map(); // id -> {id, name, slot, ws, state}; insertion order = join order
    this.nextId = 1;
    this.version = 1;
    this.modules = { ...DEFAULT_MODULES };
    this.history = [];
    this.shared = {};
    this.transcript = [];
    this.recent = []; // for echo suppression
    this.chain = Promise.resolve();
    this.queued = 0;
    this.triaging = 0;
    this.model = claude.DEFAULT_MODEL;
    this.requests = 0;
    this.active = null; // the request Claude is writing right now
    this.last = null; // the change most recently applied, kept until it proves itself
    this.errorSeen = 0;
    this.aiTimes = [];
    this.aiTotal = 0;
  }

  get size() { return this.clients.size; }
  get hostId() { return this.clients.keys().next().value ?? null; }
  roster() { return [...this.clients.values()].map(({ id, name, slot }) => ({ id, name, slot })); }
  broadcast(m, except) { for (const c of this.clients.values()) if (c !== except) send(c.ws, m); }
  status(kind, text, by) { this.broadcast({ type: 'status', kind, text, by }); }

  add(ws, name) {
    const used = new Set([...this.clients.values()].map((c) => c.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const client = { id: `p${this.nextId++}`, name, slot, ws, state: null, aiTimes: [], aiBusy: 0 };
    const peers = [...this.clients.keys()];
    this.clients.set(client.id, client);
    const states = {};
    for (const c of this.clients.values()) if (c.state) states[c.id] = c.state;
    send(ws, {
      type: 'welcome', id: client.id, slot, peers, players: this.roster(), hostId: this.hostId,
      program: { version: this.version, modules: this.modules }, shared: this.shared, states, ai: claude.mode(),
      model: this.model, models: claude.mode() === 'mock' ? [] : claude.MODELS,
    });
    this.broadcast({ type: 'roster', players: this.roster(), hostId: this.hostId }, client);
    if (this.active) send(ws, this.progressOf(this.active));
    return client;
  }

  remove(client) {
    if (this.clients.get(client.id) !== client) return;
    this.clients.delete(client.id);
    this.broadcast({ type: 'roster', players: this.roster(), hostId: this.hostId, left: client.id });
  }

  handle(client, m) {
    switch (m.type) {
      case 'signal': {
        const to = this.clients.get(m.to);
        if (to) send(to.ws, { type: 'signal', from: client.id, data: m.data });
        break;
      }
      case 'state':
        client.state = m.s;
        this.broadcast({ type: 'state', id: client.id, s: m.s }, client);
        break;
      case 'shared':
        if (client.id !== this.hostId || !m.s || typeof m.s !== 'object') break;
        this.shared = m.s;
        this.broadcast({ type: 'shared', s: m.s }, client);
        break;
      case 'utter': this.heard(client, m.text, false); break;
      case 'ask': this.heard(client, m.text, true); break;
      case 'undo': this.enqueue(() => this.undo()); break;
      case 'error': this.onError(m); break;
      case 'ai': this.ai(client, m); break;
      case 'model':
        if (m.model === this.model || !claude.MODELS.some((x) => x.id === m.model)) break;
        this.model = m.model;
        this.broadcast({ type: 'model', model: this.model });
        break;
    }
  }

  // ---- hearing ----------------------------------------------------------

  heard(client, raw, typed) {
    const text = String(raw ?? '').trim().slice(0, 400);
    if (!text) return;
    const now = Date.now();
    if (!typed) {
      // One person's voice coming out of another's speakers gets recognised
      // twice. Keep whichever arrived first.
      const n = norm(text);
      this.recent = this.recent.filter((r) => now - r.at < 4000);
      if (n.length > 8 && this.recent.some((r) => r.id !== client.id && (r.n.includes(n) || n.includes(r.n)))) return;
      this.recent.push({ id: client.id, n, at: now });
    }
    const utterance = { id: client.id, name: client.name, text };
    const earlier = this.transcript.slice(-TRANSCRIPT);
    this.transcript.push(utterance);
    if (this.transcript.length > 50) this.transcript.splice(0, this.transcript.length - 50);
    this.broadcast({ type: 'heard', ...utterance, typed });
    const speaker = { id: client.id, name: client.name };
    if (!claude.available()) {
      if (typed) this.status('error', 'No Claude key on the server, so nothing can change. Add ANTHROPIC_API_KEY to .env.local and restart.');
      return;
    }
    if (typed) {
      if (/^undo\W*$/i.test(text)) this.enqueue(() => this.undo());
      else this.enqueue(() => this.change(speaker, text));
      return;
    }
    if (text.split(/\s+/).length < 2) return;
    // Checked right away, not in the queue, so talk during a build is not
    // held up behind it; only a real request waits its turn.
    if (this.triaging >= MAX_TRIAGE) return;
    this.triaging++;
    this.broadcast({ type: 'checking', n: this.triaging });
    claude.triage({ transcript: earlier, utterance }).then((verdict) => {
      if (verdict.kind === 'undo') this.enqueue(() => this.undo());
      else if (verdict.kind === 'change' && verdict.request) this.enqueue(() => this.change(speaker, verdict.request));
    }, (err) => console.error(`[${this.id}] triage:`, err.message)).finally(() => { this.triaging--; this.broadcast({ type: 'checking', n: this.triaging }); });
  }

  enqueue(job) {
    if (this.queued >= MAX_QUEUE) { this.status('error', 'Too many requests are waiting. Give me a moment.'); return; }
    this.queued++;
    this.chain = this.chain.then(job).catch((err) => console.error(`[${this.id}]`, err)).finally(() => { this.queued--; });
  }

  // ---- changing the world -----------------------------------------------

  progressOf(run) {
    return { type: 'progress', by: run.speaker.name, text: run.request, fixing: run.attempt > 0, plan: run.plan, steps: run.steps, chars: run.chars };
  }

  progress(run, throttled = false) {
    const now = Date.now();
    if (throttled && now - run.sentAt < 200) return;
    run.sentAt = now;
    this.broadcast(this.progressOf(run));
  }

  async change(speaker, request, failure = null, attempt = 0) {
    if (++this.requests > MAX_REQUESTS) { this.status('error', 'This room has used up its changes. Start a new room to keep going.'); return; }
    const run = this.active = {
      speaker, request, attempt, base: this.modules, from: this.version + 1, ops: [], steps: [], plan: '', chars: 0,
      landed: false, problem: null, fatal: null, sentAt: 0, abort: new AbortController(),
    };
    this.progress(run);
    const model = this.model;
    const started = Date.now();
    let out = null;
    let error = null;
    try {
      out = await claude.generate({
        players: this.roster(), speaker, modules: run.base,
        transcript: this.transcript.slice(-TRANSCRIPT), request, failure,
      }, { model, signal: run.abort.signal, onEvent: (e) => this.piece(run, e) });
      console.log(`[${this.id}] ${model} answered in ${((Date.now() - started) / 1000).toFixed(1)}s (${run.ops.length} piece${run.ops.length === 1 ? '' : 's'})`);
    } catch (err) { error = err; }
    this.active = null;

    if (run.problem) {
      // A piece had a typo, or broke in someone's browser: take the whole request back and ask once more.
      console.error(`[${this.id}] ${run.problem}`);
      if (run.landed) this.restore();
      if (attempt < 1) return this.change(speaker, request, { message: run.problem, ops: run.ops.concat(run.bad ?? []) }, attempt + 1);
      this.status('error', run.landed ? 'That did not work, so I put things back.' : 'I could not get that to work, so nothing changed.');
      return;
    }
    if (run.fatal) { this.status('error', run.fatal); return; }
    if (error) {
      console.error(`[${this.id}] generate:`, error.message);
      this.status('error', run.landed ? `Claude stopped part way (${error.message}). What arrived is in; say undo to take it back.` : `Claude could not answer: ${error.message}`);
      if (run.landed) this.last = { speaker, request, ops: run.ops, from: run.from, version: this.version, attempt };
      return;
    }
    if (!run.ops.length) { this.status('done', out.say || 'Nothing to change.'); return; }
    this.last = { speaker, request, ops: run.ops, from: run.from, version: this.version, attempt };
    this.status('done', out.complete ? out.say || 'Done.' : 'The answer was cut off, so only part of that is in.');
  }

  // One piece of Claude's answer has arrived.
  piece(run, e) {
    if (run.problem || run.fatal || this.active !== run) return;
    switch (e.type) {
      case 'plan': run.plan = e.text; this.progress(run); break;
      case 'begin': run.steps.push({ name: e.name, state: 'writing' }); run.chars = 0; this.progress(run); break;
      case 'writing': run.chars = e.chars; this.progress(run, true); break;
      case 'module': {
        const op = { op: 'upsert', name: e.name, code: e.code };
        const problem = checkOp(op);
        if (problem) { run.problem = problem; run.bad = [op]; run.abort.abort(); return; }
        this.land(run, op);
        break;
      }
      case 'delete':
        run.steps.push({ name: e.name, state: 'writing' });
        if (e.name in this.modules) this.land(run, { op: 'delete', name: e.name, code: '' });
        else run.steps.at(-1).state = 'removed';
        break;
    }
  }

  // Switch one finished module on for everyone. The first piece of a request
  // saves the world as it was, so undo takes back the whole request at once.
  land(run, op) {
    const next = { ...this.modules };
    if (op.op === 'delete') delete next[op.name]; else next[op.name] = op.code;
    if (Object.keys(next).length > MAX_MODULES) { run.fatal = 'The world has too many pieces. Ask me to remove some first.'; run.abort.abort(); return; }
    if (!run.landed) {
      run.landed = true;
      this.history.push(run.base);
      if (this.history.length > MAX_HISTORY) this.history.shift();
    }
    this.modules = next;
    this.version++;
    run.ops.push(op);
    const step = run.steps.findLast((s) => s.name === op.name);
    if (step) step.state = op.op === 'delete' ? 'removed' : 'done';
    run.chars = 0;
    this.broadcast({ type: 'program', version: this.version, modules: next });
    this.progress(run);
  }

  restore() {
    this.modules = this.history.pop();
    this.version++;
    this.last = null;
    this.broadcast({ type: 'program', version: this.version, modules: this.modules });
  }

  async undo() {
    if (!this.history.length) { this.status('done', 'Nothing to undo.'); return; }
    this.restore();
    this.status('done', 'Undone.');
  }

  // A browser reports that world code threw or froze.
  onError(m) {
    if (!Number.isInteger(m.version) || m.version > this.version) return;
    const message = `${m.module ? `module "${m.module}" ` : ''}${String(m.message).slice(0, 500)}`;
    const run = this.active;
    if (run) {
      // A piece that just landed is already misbehaving: stop writing; change() takes it from there.
      if (run.landed && m.version >= run.from && !run.problem) { run.problem = message; run.abort.abort(); }
      return;
    }
    if (this.errorSeen === this.version) return;
    const last = this.last;
    if (!last || last.version !== this.version || m.version < last.from) {
      if (m.version !== this.version) return;
      this.errorSeen = this.version;
      console.error(`[${this.id}] v${m.version} ${message}`);
      // Older code that broke later (say, when someone new joined). Each
      // browser has switched the module off; say so and leave it for a person to ask.
      this.status('error', `Something stopped working: ${message}. Ask me to fix it.`);
      return;
    }
    this.errorSeen = this.version;
    console.error(`[${this.id}] v${m.version} ${message}`);
    this.restore();
    if (last.attempt < 1) this.enqueue(() => this.change(last.speaker, last.request, { message, ops: last.ops }, last.attempt + 1));
    else this.status('error', 'That did not work, so I put things back.');
  }

  // ---- ctx.ai: world code asking the small model ---------------------------

  async ai(client, m) {
    const id = m.id;
    if (!Number.isSafeInteger(id)) return;
    const reply = (text, error) => send(client.ws, { type: 'ai', id, text, error });
    const prompt = typeof m.prompt === 'string' ? m.prompt : '';
    const system = typeof m.system === 'string' ? m.system : '';
    if (!prompt.trim() || prompt.length > AI_MAX_PROMPT || system.length > AI_MAX_SYSTEM) return reply(null, 'size');
    if (!claude.available()) return reply(null, 'unavailable');
    const now = Date.now();
    const recent = (times) => { while (times.length && now - times[0] > 60_000) times.shift(); return times.length; };
    if (client.aiBusy >= AI_AT_ONCE || recent(client.aiTimes) >= AI_PER_PERSON || recent(this.aiTimes) >= AI_PER_ROOM || this.aiTotal >= AI_TOTAL) return reply(null, 'limit');
    client.aiTimes.push(now);
    this.aiTimes.push(now);
    this.aiTotal++;
    client.aiBusy++;
    try {
      reply(String(await claude.ask({ system, prompt })).slice(0, AI_MAX_REPLY) || null);
    } catch (err) {
      console.error(`[${this.id}] ai:`, err.message);
      reply(null, 'failed');
    } finally { client.aiBusy--; }
  }
}

// Compile (never run) each module to catch typos before anyone's screen breaks.
function checkOp(o) {
  if (o.code.length > MAX_CODE) return `module "${o.name}" is too long`;
  try { new Function('ctx', `"use strict";\n${o.code}`); } catch (err) { return `module "${o.name}" has a syntax error: ${err.message}`; }
  return null;
}
