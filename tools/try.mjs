// Drives two pages against the real Claude and saves a screenshot after each
// request, to eyeball what the prompt produces.
// USE_CLAUDE_CODE=1 runs it on your Claude Code login instead of a key.
// Run: node tools/try.mjs <dir-for-screenshots> ["request" ...]
// Prefix a request with "b:" to have the second person ask, or with "say:" to
// have the first person just say it aloud (to try speech bubbles and the like).
// CAMERA=<file.mjpeg or .y4m> plays that file as everyone's camera, so hands and faces have something to find.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright-core';

const [dir, ...asks] = process.argv.slice(2);
const requests = asks.length ? asks : ['put us on a soccer field', 'b:give us a ball we can pick up by pinching and throw', 'show what I say in a speech bubble by my mouth', 'say:what a lovely day for football'];
const PORT = 8798;
const root = path.resolve(import.meta.dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn('node', ['--env-file-if-exists=.env.local', 'server/index.js'], { cwd: root, env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; process.stdout.write(d); });
server.stderr.on('data', (d) => { log += d; process.stdout.write(d); });
for (let i = 0; i < 100 && !log.includes('worldchat on'); i++) await sleep(100);

const browser = await chromium.launch({ channel: 'chrome', headless: process.env.HEADED !== '1', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', ...(process.env.CAMERA ? [`--use-file-for-fake-video-capture=${path.resolve(process.env.CAMERA)}`] : [])] });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const room = `try-${Date.now().toString(36)}`;
  const pages = {};
  for (const [k, name] of [['a', 'Ana'], ['b', 'Ben']]) {
    const p = pages[k] = await context.newPage();
    p.on('pageerror', (err) => console.log(`[${name}] page error: ${err.message}`));
    p.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') console.log(`[${name}] ${msg.text().slice(0, 300)}`); });
    await p.goto(`http://localhost:${PORT}/?room=${room}&name=${name}&auto=1&listen=0`);
    await p.waitForFunction(() => window.__wc.meId);
  }
  await sleep(2000);
  let i = 0;
  for (const raw of requests) {
    if (raw.startsWith('say:')) {
      const calls = await pages.a.evaluate(() => window.__wc.aiCalls);
      const started = Date.now();
      await pages.a.evaluate((t) => window.__wc.say(t), raw.slice(4));
      const answered = await pages.a.waitForFunction((n) => window.__wc.aiCalls > n, calls, { timeout: 20000 }).then(() => true, () => false);
      console.log(`\n#${++i} Ana says: ${raw.slice(4)}\n   ${answered ? `the small model answered after ${((Date.now() - started) / 1000).toFixed(1)}s` : 'no AI call was answered'}`);
      await sleep(800);
    } else {
      const who = raw.startsWith('b:') ? 'b' : 'a';
      const text = raw.replace(/^[ab]:/, '');
      const page = pages[who];
      const v0 = await page.evaluate(() => window.__wc.version);
      const started = Date.now();
      const secs = () => ((Date.now() - started) / 1000).toFixed(1);
      await page.fill('#text', text);
      await page.press('#text', 'Enter');
      await page.waitForFunction(() => ['building', 'fixing'].includes(window.__wc.kind), null, { timeout: 5000 }).catch(() => {});
      // When the first piece shows up on screen, and when the last one does.
      const first = await page.waitForFunction((v) => window.__wc.version > v || !['building', 'fixing'].includes(window.__wc.kind), v0, { timeout: 120000 }).then(secs);
      await page.waitForFunction(() => !['building', 'fixing'].includes(window.__wc.kind), null, { timeout: 120000 });
      const total = secs();
      await sleep(2500); // let errors and retries surface
      await page.waitForFunction(() => !['building', 'fixing'].includes(window.__wc.kind), null, { timeout: 120000 });
      const st = await page.evaluate(() => ({ kind: window.__wc.kind, status: window.__wc.status, version: window.__wc.version, needs: window.__wc.needs, steps: window.__wc.steps.map((s) => s.name) }));
      console.log(`\n#${++i} ${who === 'a' ? 'Ana' : 'Ben'}: ${text}\n   first piece ${first}s, finished ${total}s -> [${st.kind}] ${st.status}\n   pieces: ${st.steps.join(', ') || 'none'}  (v${st.version}, tracking: ${st.needs?.join(', ') || 'none'})`);
    }
    await pages.a.screenshot({ path: path.join(dir, `try-${i}-a.png`) });
    await pages.b.screenshot({ path: path.join(dir, `try-${i}-b.png`) });
  }
} finally {
  await browser.close();
  server.kill();
}
