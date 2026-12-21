/**
 * T-691 S1 - the REAL-LAYOUT half of the form-layout guard. jsdom has no layout, so this drives a headless Chromium (Edge or Chrome) over the
 * DevTools protocol against a running dev server and measures the boxes on `/dev/form-grid` (development only, see that page).
 * It is NOT part of `vitest`: it needs a server, a seeded org and a session, so it runs on BIBO / CI (the laptop does not). The static half is
 * `apps/erp/tests/t691-form-grid-guard.test.ts`.
 *
 *   BASE=http://localhost:9669 TOKEN=<session token> [PROD_BUILD=1 when BASE serves `next start`] [BROWSER=<path to msedge/chrome>] node apps/erp/browser-tests/t691-form-layout.mjs
 *
 * For each width in {360, 390, 768, 1280, 1920, 2560}, and again at a 125% root font (20px) at 390 and 1920, for the page form, a 42rem body, a
 * 26rem body and the real `lg` dialog, it asserts (spec 691 "Tests"):
 *   1 column lines  every field's left AND right edge sits on a column line of the form's own grid; the track count follows the form's
 *                   width in rem (< 40rem: 1, < 56rem: 3, else 4)
 *   2 row alignment controls in one grid row have the same top even when one label wraps to two lines
 *   3 span minimum  S >= 1 track, M >= 2 tracks (when the grid has them), L = the whole row; no overlap
 *   4 phone max 3   on a narrow form no row has more than 3 controls; a row of 3 holds only `tiny` controls, each >= 5.5rem; a row of 2 >= 8rem each;
 *                   no horizontal scroll
 *   5 wide cap      a page form <= 72rem, the `lg` dialog <= 64rem, never more than 4 fields in a row
 *   7 actions       the primary button is inside the viewport, and at >= 768 it is the rightmost button; at most 3 buttons in a row
 *                   (full width at 390 belongs to T-691 S3 and is NOT asserted here)
 * The FieldGroup 1-or-4-children throw (8) is a unit test in the guard file.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:9669';
const TOKEN = process.env.TOKEN ?? '';
const PORT = Number(process.env.CDP_PORT ?? 9345);
const CANDIDATES = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const browserPath = CANDIDATES.find((p) => existsSync(p));
if (!browserPath || !TOKEN) {
  console.error('set TOKEN (a session token) and, if no Edge/Chrome is found, BROWSER');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Measured IN THE PAGE: everything for one form (the `[data-sample]` element), returned as plain numbers. */
const MEASURE = `((formSel, rootPx) => {
  const form = document.querySelector(formSel);
  if (!form) return { error: 'no form ' + formSel };
  const gridBox = form.querySelector('.erp-form-grid');
  const tracks = form.querySelector('.erp-form-tracks');
  const cs = getComputedStyle(tracks);
  const cols = cs.gridTemplateColumns.split(' ').map(parseFloat).filter((n) => !Number.isNaN(n));
  const gap = parseFloat(cs.columnGap) || 0;
  const t = tracks.getBoundingClientRect();
  const pad = parseFloat(cs.paddingLeft) || 0;
  const lines = []; let x = t.left + pad;
  cols.forEach((w) => { lines.push([x, x + w]); x += w + gap; });
  const box = gridBox.getBoundingClientRect();
  const fields = [...form.querySelectorAll('.erp-form-field')].map((f) => {
    const r = f.getBoundingClientRect(); const c = f.querySelector('.erp-field-control').getBoundingClientRect();
    const input = f.querySelector('input,select,textarea'); const ir = input ? input.getBoundingClientRect() : c;
    return { l: r.left, r: r.right, t: r.top, w: r.width, ctop: c.top, iw: ir.width, size: (/erp-fs-([SML])/.exec(f.className) || [])[1], tiny: f.hasAttribute('data-tiny'), label: f.querySelector('.erp-field-label').textContent.trim().slice(0, 24) };
  });
  const buttons = [...form.querySelectorAll('button[type=submit], [data-dialog-actions] button')].map((b) => { const r = b.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, primary: b.type === 'submit' }; });
  const body = form.closest('.erp-dialog-body');
  // A dialog scrolls inside its own body; a page form is judged by its own boxes (the app shell around it is not this guard's business).
  const hscroll = body ? body.scrollWidth > body.clientWidth + 1 : (box.right > window.innerWidth + 1 || fields.some((f) => f.r > window.innerWidth + 1));
  return { cols, gap, lines, boxW: box.width, boxL: box.left, boxR: box.right, fields, buttons, rootPx, vw: window.innerWidth, vh: window.innerHeight, hscroll };
})`;

const failures = [];
let checks = 0;
function expect(cond, msg) {
  checks += 1;
  if (!cond) failures.push(msg);
}
const near = (a, b, tol = 0.5) => Math.abs(a - b) <= tol;

function judge(name, m, opts) {
  if (m.error) { expect(false, `${name}: ${m.error}`); return; }
  const rem = m.rootPx;
  const wRem = m.boxW / rem;
  const wantCols = wRem < 40 ? 1 : wRem < 56 ? 3 : 4;
  const n = m.cols.length;
  expect(n === wantCols, `${name}: form is ${wRem.toFixed(1)}rem wide, expected ${wantCols} tracks, grid has ${n}`);
  const narrow = n === 1;
  expect(m.fields.length >= 8, `${name}: expected the fixture's fields, found ${m.fields.length}`);
  // 1 column lines
  if (!narrow) {
    const starts = new Set();
    for (const f of m.fields) {
      const onLeft = m.lines.some(([a]) => near(f.l, a)); const onRight = m.lines.some(([, b]) => near(f.r, b));
      expect(onLeft && onRight, `${name}: "${f.label}" edges ${f.l.toFixed(1)}..${f.r.toFixed(1)} are not on a column line`);
      starts.add(Math.round(f.l * 2));
    }
    expect(starts.size <= n, `${name}: ${starts.size} distinct left edges for ${n} tracks`);
  } else {
    for (const f of m.fields) expect(f.l >= m.boxL - 0.5 && f.r <= m.boxR + 0.5, `${name}: "${f.label}" leaves the form box`);
  }
  // rows: cluster by field top
  const rows = new Map();
  for (const f of m.fields) { const k = Math.round(f.t); (rows.get([...rows.keys()].find((x) => Math.abs(x - k) <= 1) ?? k) ?? rows.set(k, []).get(k)).push(f); }
  // 2 row alignment
  for (const [top, fs] of rows) expect(fs.every((f) => near(f.ctop, fs[0].ctop)), `${name}: controls in the row at ${top} are not on one line (${fs.map((f) => f.ctop.toFixed(1)).join(', ')})`);
  // 3 span minimum, no overlap
  const track = m.cols[0];
  for (const f of m.fields) {
    const span = f.size === 'L' ? n : f.size === 'M' ? Math.min(2, n) : 1;
    if (!narrow) expect(f.w >= span * track + (span - 1) * m.gap - 0.5, `${name}: "${f.label}" (${f.size}) is ${f.w.toFixed(1)}px, narrower than ${span} track(s)`);
    if (!narrow && f.size === 'L') expect(near(f.w, m.boxW, 1) || f.w >= n * track, `${name}: "${f.label}" (L) is not the whole row`);
  }
  for (const [, fs] of rows) {
    const sorted = [...fs].sort((a, b) => a.l - b.l);
    for (let i = 1; i < sorted.length; i += 1) expect(sorted[i].l >= sorted[i - 1].r - 0.5, `${name}: "${sorted[i].label}" overlaps its neighbour`);
  }
  // 4 phone max 3
  if (narrow) {
    for (const [top, fs] of rows) {
      expect(fs.length <= 3, `${name}: ${fs.length} controls in the row at ${top}`);
      if (fs.length === 3) for (const f of fs) expect(f.tiny && f.iw >= 5.5 * rem - 0.5, `${name}: "${f.label}" in a triple is ${f.iw.toFixed(1)}px or not tiny (min 5.5rem)`);
      if (fs.length === 2) for (const f of fs) expect(f.iw >= 8 * rem - 0.5, `${name}: "${f.label}" in a pair is ${f.iw.toFixed(1)}px (min 8rem)`);
    }
  }
  expect(!m.hscroll, `${name}: horizontal scroll`);
  // 5 wide cap
  for (const [top, fs] of rows) expect(fs.length <= 4, `${name}: ${fs.length} fields in the row at ${top}`);
  if (opts.page) expect(m.boxW <= 72 * rem + 0.5, `${name}: page form is ${wRem.toFixed(1)}rem wide, cap is 72rem`);
  if (opts.dialog) expect(opts.dialogW <= 64 * rem + 0.5, `${name}: dialog is ${(opts.dialogW / rem).toFixed(1)}rem wide, cap is 64rem`);
  // 7 actions
  if (m.buttons.length) {
    const primary = m.buttons.find((b) => b.primary);
    expect(primary && primary.l >= -0.5 && primary.r <= m.vw + 0.5 && primary.t >= -0.5 && primary.b <= m.vh + 0.5, `${name}: the primary button is outside the viewport (${primary ? [primary.l, primary.t, primary.r, primary.b].map((n) => n.toFixed(0)).join(',') : 'none'} in ${m.vw}x${m.vh})`);
    if (m.vw >= 768 && primary) expect(m.buttons.every((b) => b.r <= primary.r + 0.5), `${name}: the primary is not the rightmost button`);
    const perRow = new Map();
    for (const b of m.buttons) perRow.set(Math.round(b.t), (perRow.get(Math.round(b.t)) ?? 0) + 1);
    expect([...perRow.values()].every((c) => c <= 3), `${name}: more than 3 buttons in a row`);
  }
}

(async () => {
  const dir = mkdtempSync(join(tmpdir(), 't691-browser-'));
  const proc = spawn(browserPath, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${dir}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 60 && !target; i += 1) {
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ }
    if (!target) await sleep(500);
  }
  if (!target) { console.error('browser did not start'); process.exit(2); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pending = {};
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending[m.id]) { pending[m.id](m.result ?? m); delete pending[m.id]; } };
  const send = (method, params = {}) => new Promise((r) => { id += 1; pending[id] = r; ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
  await send('Network.enable'); await send('Page.enable');
  // Production build: `__Host-` name, which browsers accept only with Secure (allowed on http://localhost). Dev/test: plain name.
  const prodBuild = process.env.PROD_BUILD === '1';
  await send('Network.setCookie', { name: prodBuild ? '__Host-shareat_session' : 'shareat_session', value: TOKEN, url: `${BASE}/`, path: '/', secure: prodBuild });

  const runs = [[360, 16], [390, 16], [768, 16], [1280, 16], [1920, 16], [2560, 16], [390, 20], [1920, 20]];
  for (const [width, rootPx] of runs) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 1080, deviceScaleFactor: 1, mobile: width < 500 });
    await send('Page.navigate', { url: `${BASE}/dev/form-grid` });
    for (let i = 0; i < 120; i += 1) { await sleep(1000); if (await evaluate('!!document.querySelector("[data-fixture=page] .erp-form-tracks")')) break; }
    await evaluate(`document.documentElement.style.fontSize='${rootPx}px'; (()=>{const s=document.createElement('style');s.textContent='nextjs-portal{display:none!important}';document.head.append(s)})()`);
    await sleep(500);
    const tag = `${width}px@${rootPx}`;
    for (const [fixture, opts] of [['page', { page: true }], ['body-md', {}], ['body-sm', {}]]) {
      judge(`${tag} ${fixture}`, await evaluate(`${MEASURE}('[data-fixture=${fixture}] [data-sample]', ${rootPx})`), opts);
    }
    for (let i = 0; i < 8 && !(await evaluate('!!document.querySelector(".erp-dialog:modal")')); i += 1) {
      await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Open fixture dialog'))?.click()`);
      await sleep(1000);
    }
    await sleep(500);
    const dialogW = await evaluate(`document.querySelector('.erp-dialog:modal')?.getBoundingClientRect().width ?? 0`);
    judge(`${tag} dialog`, await evaluate(`${MEASURE}('.erp-dialog:modal [data-sample]', ${rootPx})`), { dialog: true, dialogW });
    console.log(`${tag}: done (${checks} checks so far, ${failures.length} failures)`);
  }
  ws.close();
  spawnSync(process.platform === 'win32' ? 'taskkill' : 'kill', process.platform === 'win32' ? ['/PID', String(proc.pid), '/T', '/F'] : ['-9', String(proc.pid)]);
  if (failures.length) { console.error(`\nFAILED ${failures.length} of ${checks}:\n- ${failures.slice(0, 60).join('\n- ')}`); process.exit(1); }
  console.log(`\nPASSED ${checks} checks`);
  process.exit(0);
})();
