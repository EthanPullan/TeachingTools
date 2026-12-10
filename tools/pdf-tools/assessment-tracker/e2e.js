// Browser checks for the Assessment Tracker: drives the real page over file:// in Chromium.
// Run:  node tools/pdf-tools/assessment-tracker/e2e.js [screenshot-folder]
// Needs Playwright + Chromium. Exits non-zero if any check fails. Not part of the shipped tool.
const path = require('node:path');
const fs = require('node:fs');
let pw; try { pw = require('playwright'); } catch (e) { pw = require('/opt/node22/lib/node_modules/playwright'); }

const URL = 'file://' + path.join(__dirname, 'index.html');
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const fails = []; let passed = 0;
const check = (name, ok, detail) => { if (ok) passed++; else { fails.push(name + (detail !== undefined ? '  → ' + JSON.stringify(detail) : '')); console.log('  FAIL', name, detail !== undefined ? JSON.stringify(detail) : ''); } };
const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'at-e2e-'));

(async () => {
  const browser = await pw.chromium.launch();
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1300, height: 900 } });
  const page = await ctx.newPage();
  const errors = [], external = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR ' + e.message));
  page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) external.push(r.url()); });
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };

  await page.goto(URL);
  await page.evaluate(() => localStorage.setItem('teachingtools:rosters', JSON.stringify({ type: 'teachingtools-rosters', version: 1, classes: [
    { name: 'Science 9A', students: ['Zoe Adams', 'Ben Carter', 'Ada Lovelace', 'Nguyễn Văn An'] }] })));
  // A three-page test with a Name line on page 1, made with the page's own pdf-lib.
  const b64 = await page.evaluate(async () => {
    const d = await PDFLib.PDFDocument.create(), f = await d.embedFont('Helvetica');
    for (let i = 0; i < 3; i++){
      const pg = d.addPage([612, 792]);
      pg.drawText('Unit 3 Test, page ' + (i + 1), { x: 60, y: 720, size: 20, font: f });
      if (i === 0){ pg.drawText('Name:', { x: 60, y: 680, size: 12, font: f }); pg.drawLine({ start: { x: 100, y: 678 }, end: { x: 330, y: 678 }, thickness: 1 }); }
    }
    const bytes = await d.save(); let s = ''; bytes.forEach(c => s += String.fromCharCode(c)); return btoa(s);
  });
  const testPdf = path.join(tmp, 'Unit 3 Test.pdf');
  fs.writeFileSync(testPdf, Buffer.from(b64, 'base64'));
  await page.reload(); await page.waitForTimeout(300);

  await page.selectOption('#classSel', 'c0');
  check('count line', (await page.textContent('#countLine')).replace(/\s+/g, ' ').includes('4 named + 2 spare = 6 copies'));
  await page.setInputFiles('#file', testPdf);
  await page.waitForSelector('.sheet img[src]');
  check('title taken from the file', (await page.inputValue('#title')) === 'Unit 3 Test');
  check('download waits for a name box', await page.isDisabled('#dlBtn'));

  const box = await page.locator('.sheet').boundingBox(), sx = box.width / 612, sy = box.height / 792;
  await page.mouse.move(box.x + 100 * sx, box.y + 96 * sy); await page.mouse.down();
  await page.mouse.move(box.x + 330 * sx, box.y + 115 * sy, { steps: 5 }); await page.mouse.up();
  await page.waitForTimeout(200);
  check('download ready', !(await page.isDisabled('#dlBtn')));
  const opts = await page.$$eval('#previewSel option', os => os.map(o => o.textContent));
  check('alphabetical by first name, spares last', JSON.stringify(opts) === JSON.stringify(['1 · Ada Lovelace', '2 · Ben Carter', '3 · Nguyễn Văn An', '4 · Zoe Adams', '5 · Spare', '6 · Spare']), opts);
  check('preview shows the name', (await page.textContent('.nbox .nm')) === 'Ada Lovelace');
  await page.selectOption('#order', 'last');
  await page.waitForTimeout(500);   // saving waits a moment after the last change
  const opts2 = await page.$$eval('#previewSel option', os => os.map(o => o.textContent.slice(4)));
  check('by last name', JSON.stringify(opts2.slice(0, 4)) === JSON.stringify(['Zoe Adams', 'Nguyễn Văn An', 'Ben Carter', 'Ada Lovelace']), opts2);
  const codes1 = await page.evaluate(async () => (await new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result); }; }))[0]);
  await page.selectOption('#order', 'first');
  await page.waitForTimeout(400);
  const codes2 = await page.evaluate(async () => (await new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result); }; }))[0]);
  const byName = a => JSON.stringify(a.copies.filter(c => c.name).map(c => c.name + '=' + c.code).sort());
  check('each name keeps its code when the order changes', byName(codes1) === byName(codes2));
  check('codes are unique', new Set(codes2.copies.map(c => c.code)).size === codes2.copies.length);
  await shot('named');

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dlBtn')]);
  const out = path.join(tmp, 'out.pdf'); await dl.saveAs(out);
  check('file name', dl.suggestedFilename() === 'Unit 3 Test - class set.pdf', dl.suggestedFilename());
  const info = await page.evaluate(async b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const doc = await pdfjsLib.getDocument({ data: bytes }).promise, texts = [];
    for (const n of [1, 5, 9, 13, 17]) texts.push((await (await doc.getPage(n)).getTextContent()).items.map(i => i.str).join(' '));
    return { pages: doc.numPages, texts };
  }, fs.readFileSync(out).toString('base64'));
  check('6 copies × (3 pages + blank back)', info.pages === 24, info.pages);
  check('copy 1 named Ada', info.texts[0].includes('Ada Lovelace'), info.texts[0]);
  check('copy 2 named Ben', info.texts[1].includes('Ben Carter'), info.texts[1]);
  check('copy 3 (not in Helvetica) drawn as a picture', !info.texts[2].includes('Nguy') && info.texts[2].includes('Unit 3 Test'), info.texts[2]);
  check('spare has no name', !/Ada|Ben|Zoe|Nguy/.test(info.texts[4]), info.texts[4]);

  await page.uncheck('#duplex');
  check('single-sided: no blank backs', (await page.textContent('#dlNote')).startsWith('6 copies × 3 pages = 18 pages'));
  await page.check('#duplex');

  await page.waitForTimeout(500);
  await page.reload(); await page.waitForSelector('.sheet img[src]');
  check('kept after a reload', (await page.inputValue('#title')) === 'Unit 3 Test' && (await page.textContent('#dlNote')).includes('Last downloaded'));

  await page.click('#mode button[data-v=codes]');
  await page.fill('#nCopies', '12');
  check('unnamed copies', (await page.textContent('#countLine')).includes('12 unnamed copies') && !(await page.isDisabled('#dlBtn')));
  await shot('unnamed');

  await page.click('#newBtn');
  await page.waitForTimeout(400);
  const nOpts = (await page.$$('#asmSel option')).length, t = await page.inputValue('#title');
  check('new assessment is blank', t === '' && nOpts === 2, { t, nOpts });

  check('no errors', !errors.length, errors);
  check('no network requests', !external.length, external);
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(passed + ' passed, ' + fails.length + ' failed');
  if (fails.length){ fails.forEach(f => console.log(' - ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
