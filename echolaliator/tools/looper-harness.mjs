// Runs the looper's end-to-end test (looper/test/harness.html) in a headless
// browser and says whether the output matches looper/test/expected.json.
//
//   node tools/looper-harness.mjs            compare
//   node tools/looper-harness.mjs --update   write expected.json from this run
//
// Needs Playwright with a Chromium (npm i playwright; npx playwright install chromium).
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(0);
const browser = await chromium.launch();
let code = 1;
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${server.address().port}/looper/test/harness.html`);
  await page.waitForFunction(() => window.harness, null, { timeout: 120000 }).catch(() => {});
  const h = await page.evaluate(() => window.harness && { pass: window.harness.pass, problems: window.harness.problems, result: window.harness.result, timing: window.harness.timing });
  if (!h) console.log('The test did not finish.', errors.join('\n'));
  else if (process.argv.includes('--update')) {
    fs.writeFileSync(path.join(root, 'looper/test/expected.json'), JSON.stringify(h.result).replace(/\],\[/g, '],\n[') + '\n');
    console.log(`expected.json written: ${h.result.sounds} sounds, ${h.result.seconds} seconds.`, 'timing (ms):', JSON.stringify(h.timing));
    code = 0;
  } else {
    console.log(h.pass ? 'PASS' : 'FAIL', `${h.result.sounds} sounds, at most ${h.result.mostAtOnce} at once, ${h.result.seconds} seconds.`, 'timing (ms):', JSON.stringify(h.timing));
    for (const p of h.problems.slice(0, 30)) console.log('  ' + p);
    if (errors.length) console.log('page errors:', errors.join('\n'));
    code = h.pass && !errors.length ? 0 : 1;
  }
} finally { await browser.close(); server.close(); }
process.exit(code);
