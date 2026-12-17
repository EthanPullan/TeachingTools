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
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1300, height: 1400 } });
  const page = await ctx.newPage();
  const errors = [], external = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR ' + e.message));
  page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) external.push(r.url()); });
  const PDFLibNode = async buf => page.evaluate(async b64 => (await PDFLib.PDFDocument.load(Uint8Array.from(atob(b64), c => c.charCodeAt(0)))).getPageCount(), buf.toString('base64'));
  const copyInfo = () => page.evaluate(() => new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => { const m = {}; for (const a of g.result) for (const c of a.copies) m[c.code] = c; r(m); }; }; }));
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };

  await page.goto(URL);
  await page.evaluate(() => localStorage.setItem('teachingtools:rosters', JSON.stringify({ type: 'teachingtools-rosters', version: 1, classes: [
    { name: 'Science 9A', students: ['Zoe Adams', 'Ben Carter', 'Ada Lovelace', 'Nguyễn Văn An'] },
    { name: 'Science 9B', students: ['Omar Diaz', 'Mia Brown', 'Liam Chen'] }] })));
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
  const opts = await page.$$eval('#previewSel option', os => os.map(o => o.textContent.replace(/ · [2-9A-Z]{5}$/, '')));
  check('alphabetical by first name, spares last', JSON.stringify(opts) === JSON.stringify(['1 · Ada Lovelace', '2 · Ben Carter', '3 · Nguyễn Văn An', '4 · Zoe Adams', '5 · Spare', '6 · Spare']), opts);
  check('preview shows the name', (await page.textContent('.nbox .nm')) === 'Ada Lovelace');
  await page.selectOption('#order', 'last');
  await page.waitForTimeout(500);   // saving waits a moment after the last change
  const opts2 = await page.$$eval('#previewSel option', os => os.map(o => o.textContent.slice(4).replace(/ · [2-9A-Z]{5}$/, '')));
  check('by last name', JSON.stringify(opts2.slice(0, 4)) === JSON.stringify(['Zoe Adams', 'Nguyễn Văn An', 'Ben Carter', 'Ada Lovelace']), opts2);
  const codes1 = await page.evaluate(async () => (await new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result); }; }))[0]);
  await page.selectOption('#order', 'first');
  await page.waitForTimeout(400);
  const codes2 = await page.evaluate(async () => (await new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result); }; }))[0]);
  const byName = a => JSON.stringify(a.copies.filter(c => c.name).map(c => c.name + '=' + c.code).sort());
  check('each name keeps its code when the order changes', byName(codes1) === byName(codes2));
  check('codes are unique', new Set(codes2.copies.map(c => c.code)).size === codes2.copies.length);
  const qr = await page.evaluate(() => { const b = document.querySelector('.qrbox'), r = b.getBoundingClientRect(), sh = document.querySelector('.sheet').getBoundingClientRect();
    return { right: (sh.right - r.right) / sh.width * 612, bottom: (sh.bottom - r.bottom) / sh.height * 792, src: b.querySelector('img').src.length }; });
  check('QR in the bottom-right corner', Math.abs(qr.right - 21.6) < 2 && Math.abs(qr.bottom - 21.6) < 2 && qr.src > 1000, qr);
  check('nothing covered on a clean corner', await page.isHidden('#qrWarn'));
  // Drag the code on page 1 up onto the Name line: it should warn, and only page 1 moves.
  const q1 = await page.locator('.qrbox').boundingBox();
  await page.mouse.move(q1.x + 10, q1.y + 10); await page.mouse.down();
  await page.mouse.move(box.x + 200 * sx, box.y + 60 * sy, { steps: 6 }); await page.mouse.up();
  await page.waitForSelector('#qrWarn:not([hidden])', { timeout: 5000 }).catch(() => {});
  check('warns when the code covers the page', (await page.textContent('#qrWarn')).includes('page 1'), await page.textContent('#qrWarn'));
  check('reset button appears', await page.isVisible('#qrReset'));
  await page.click('#pgNext');
  const q2 = await page.evaluate(() => { const b = document.querySelector('.qrbox').getBoundingClientRect(), sh = document.querySelector('.sheet').getBoundingClientRect(); return (sh.right - b.right) / sh.width * 612; });
  check('page 2 keeps the corner', Math.abs(q2 - 21.6) < 2, q2);
  // A second name box, on page 2.
  await page.mouse.move(box.x + 100 * sx, box.y + 96 * sy); await page.mouse.down();
  await page.mouse.move(box.x + 330 * sx, box.y + 115 * sy, { steps: 5 }); await page.mouse.up();
  check('a name box on page 2 as well', (await page.textContent('#boxNote')).includes('pages 1, 2') && await page.isVisible('#boxClear'), await page.textContent('#boxNote'));
  await page.click('#pgPrev');
  await page.click('#qrReset');
  await page.waitForSelector('#qrWarn[hidden]', { state: 'attached', timeout: 5000 }).catch(() => {});
  check('back in the corner clears the warning', await page.isHidden('#qrWarn'));
  await shot('named');

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dlBtn')]);
  const out = path.join(tmp, 'out.pdf'); await dl.saveAs(out);
  check('file name', dl.suggestedFilename() === 'Unit 3 Test - class set.pdf', dl.suggestedFilename());
  const info = await page.evaluate(async b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const doc = await pdfjsLib.getDocument({ data: bytes }).promise, texts = [];
    for (const n of [1, 5, 9, 13, 17, 2]) texts.push((await (await doc.getPage(n)).getTextContent()).items.map(i => i.str).join(' '));
    return { pages: doc.numPages, texts };
  }, fs.readFileSync(out).toString('base64'));
  check('6 copies × (3 pages + blank back)', info.pages === 24, info.pages);
  check('20-character code at level H, version 2, with a short name', /^[2-9A-Z]{11}1ADALOVE$/.test(await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise;
    const pg = await doc.getPage(1), vp = pg.getViewport({ scale: 2 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    const x = c.getContext('2d'); await pg.render({ canvasContext: x, viewport: vp }).promise;
    const r = jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height); return r && r.version === 2 ? r.data : 'version ' + (r && r.version);
  }, fs.readFileSync(out).toString('base64'))));
  check('QR label on copy 1 page 1', /#1 · p1\/3 · [2-9A-Z]{5}/.test(info.texts[0]), info.texts[0]);
  check('QR label on copy 3 drops the accents it cannot write', info.texts[2].includes('Nguyen Van An'), info.texts[2]);
  check('the name prints on page 2 too', info.texts[5].includes('Ada Lovelace') && !info.texts[4].includes('Lovelace'), info.texts[5]);
  check('QR label on a spare', info.texts[4].includes('Spare') && info.texts[4].includes('#5 · p1/3'), info.texts[4]);
  const blank = await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise;
    return (await (await doc.getPage(4)).getTextContent()).items.length;
  }, fs.readFileSync(out).toString('base64'));
  check('blank backs have no code', blank === 0, blank);
  check('copy 1 named Ada', info.texts[0].includes('Ada Lovelace'), info.texts[0]);
  check('copy 2 named Ben', info.texts[1].includes('Ben Carter'), info.texts[1]);
  check('copy 3 (not in Helvetica) drawn as a picture', !info.texts[2].includes('Nguyễn') && info.texts[2].includes('Unit 3 Test'), info.texts[2]);
  check('spare has no name', !/Ada|Ben|Zoe|Nguy/.test(info.texts[4]), info.texts[4]);

  // ---- Scans: make a fake scan of the class set (150 dpi pictures, shuffled, some turned, one page lost,
  // one scanned twice, copy 6 never handed in, and a loose sheet with no code), then read it back.
  const scanB64 = await page.evaluate(async b64 => {
    const src = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise;
    const shots = [];
    const pic = async (draw, w, h, turn) => {
      const c = document.createElement('canvas'), side = turn === 90 || turn === 270, sw = side ? h : w, sh = side ? w : h;
      c.width = sw; c.height = sh; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, sw, sh);
      x.translate(sw / 2, sh / 2); x.rotate(turn * Math.PI / 180); x.translate(-w / 2, -h / 2);
      await draw(x);
      return { bytes: await new Promise(r => c.toBlob(b => b.arrayBuffer().then(r), 'image/jpeg', 0.6)), w: sw, h: sh };
    };
    for (let n = 1; n <= src.numPages; n++){
      const copy = Math.ceil(n / 4), pageNo = (n - 1) % 4 + 1;
      if (copy === 6) continue;                    // never handed in
      if (copy === 2 && pageNo === 3) continue;    // lost
      const pg = await src.getPage(n), vp = pg.getViewport({ scale: 150 / 72 });
      const turn = n % 3 === 0 ? 180 : n === 6 ? 90 : 0.8;
      const make = () => pic(x => pg.render({ canvasContext: x, viewport: vp }).promise, Math.round(vp.width), Math.round(vp.height), turn);
      shots.push(await make());
      if (copy === 1 && pageNo === 2) shots.push(await make());   // scanned twice
    }
    shots.push(await pic(x => { x.fillStyle = '#000'; x.font = '40px sans-serif'; x.fillText('Extra work, no code', 150, 300); }, 1275, 1650, 0));
    for (let i = shots.length - 1; i > 0; i--){ const j = (i * 7919) % (i + 1); [shots[i], shots[j]] = [shots[j], shots[i]]; }
    const d = await PDFLib.PDFDocument.create();
    for (const s of shots){ const im = await d.embedJpg(s.bytes), p = d.addPage([s.w * 72 / 150, s.h * 72 / 150]); p.drawImage(im, { x: 0, y: 0, width: p.getWidth(), height: p.getHeight() }); }
    const bytes = await d.save(); let t = ''; bytes.forEach(c => t += String.fromCharCode(c)); return btoa(t);
  }, fs.readFileSync(out).toString('base64'));
  const scanPdf = path.join(tmp, 'scan.pdf');
  fs.writeFileSync(scanPdf, Buffer.from(scanB64, 'base64'));
  if (process.env.KEEP) fs.copyFileSync(scanPdf, '/tmp/attest/fake-scan.pdf');
  await page.click('#views button[data-v=scans]');
  check('scans view shows the empty state', (await page.textContent('#scanView')).includes('No scans yet'));
  await page.setInputFiles('#scanFile', scanPdf);
  await page.waitForFunction(() => /Read the code on/.test(document.querySelector('#scanStatus').textContent), null, { timeout: 120000 });
  const status = await page.textContent('#scanStatus');
  // 5 copies × 4 pages − 1 lost + 1 twice + 1 loose = 21 pages; 5 blank backs and the loose page have no code
  check('read every code', status.includes('Read the code on 15 of 21 pages'), status);
  const stats = async () => (await page.textContent('#scanView .stats')).replace(/\s+/g, ' ');
  let st = await stats();
  check('summary', st.includes('21 pages scanned') && st.includes('5 blank') && st.includes('2 need a look') && st.includes('1 missing') && st.includes('5 of 6 copies handed in'), st);
  const rows = await page.$$eval('.ctable tbody tr', trs => trs.map(tr => ({ cls: tr.className, chips: [...tr.querySelectorAll('.chip')].map(c => c.className.replace('chip ', '') + ':' + c.textContent).join(' ') })));
  check('copy 1 complete', rows[0].chips === 'ok:p1 ok:p2 ok:p3', rows[0]);
  check('copy 2 is missing page 3', rows[1].chips === 'ok:p1 ok:p2 miss:p3', rows[1]);
  check('copy 6 not handed in', rows[5].cls === 'absent', rows[5]);
  const why = await page.$$eval('.flag .why', w => w.map(x => x.textContent));
  check('flags the page scanned twice and the loose page', why.some(t => t.includes('scanned twice')) && why.some(t => t.includes('No code could be read')), why);
  await shot('scans');
  // The loose page: put it with the suggested copy. The second scan of page 2: leave it out.
  const looseRow = page.locator('.flag', { hasText: 'No code could be read' });
  await looseRow.locator('select').first().selectOption({ index: 3 });
  await looseRow.locator('select').nth(1).selectOption('x');
  await looseRow.getByText('Put it there').click();
  await page.locator('.flag', { hasText: 'scanned twice' }).getByText('Leave this one out').click();
  st = await stats();
  check('nothing left to look at', st.includes('0 need a look'), st);
  const r3 = await page.$$eval('.ctable tbody tr', trs => [...trs[2].querySelectorAll('.chip')].map(c => c.textContent).join(' '));
  check('loose page is an extra for copy 3', r3 === 'p1 p2 p3 +1', r3);
  // Name the spare that was handed in.
  await page.fill('.ctable input[data-code]', 'New Student');
  await page.waitForTimeout(400);
  const [sd] = await Promise.all([page.waitForEvent('download'), page.click('#dlSorted')]);
  const sorted = path.join(tmp, 'sorted.pdf'); await sd.saveAs(sorted);
  const back = await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise, got = [];
    for (let n = 1; n <= doc.numPages; n++){
      const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1.5 }), c = document.createElement('canvas');
      c.width = vp.width; c.height = vp.height; const x = c.getContext('2d');
      await pg.render({ canvasContext: x, viewport: vp }).promise;
      const r = jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      if (!r){ got.push('-'); continue; }
      const L = r.location, up = Math.abs(L.topRightCorner.y - L.topLeftCorner.y) < 5 && L.topRightCorner.x > L.topLeftCorner.x;
      got.push(r.data + (up ? '' : '!'));
    }
    return got.join(' ');
  }, fs.readFileSync(sorted).toString('base64'));
  const info1 = await copyInfo();
  const backN = back.split(' ').map(t => { const m = /^\w{6}(\w{5})([1-9A-Z])\w*(!?)$/.exec(t); return m ? info1[m[1]].n + '.' + (parseInt(m[2], 36)) + m[3] : t; }).join(' ');
  check('sorted PDF: in order and upright', backN === '1.1 1.2 1.3 2.1 2.2 3.1 3.2 3.3 - 4.1 4.2 4.3 5.1 5.2 5.3', back + ' → ' + backN);
  check('spare keeps its typed name after a reload', await (async () => { await page.reload(); await page.click('#views button[data-v=scans]'); await page.waitForSelector('.ctable'); return (await page.inputValue('.ctable input[data-code]')) === 'New Student'; })());
  // ---- Marking: box two questions on the clean test, then mark them from the scans.
  await page.click('#views button[data-v=mark]');
  await page.waitForSelector('.sheet img[src]');
  const mb = await page.locator('.sheet').boundingBox(), mx = mb.width / 612, my = mb.height / 792;
  const drag = async (x0, y0, x1, y1) => { await page.mouse.move(mb.x + x0 * mx, mb.y + y0 * my); await page.mouse.down(); await page.mouse.move(mb.x + x1 * mx, mb.y + y1 * my, { steps: 5 }); await page.mouse.up(); };
  await drag(50, 45, 380, 85);          // the title line of page 1
  await page.click('#mNext');
  await drag(50, 45, 380, 85);          // the title line of page 2
  const qs = await page.$$eval('#qList input', i => i.map(x => x.value));
  check('two questions boxed', JSON.stringify(qs) === '["Q1","Q2"]', qs);
  await page.click('#markMode button[data-v=mark]');
  await page.waitForSelector('.mk-row');
  check('a row for every test handed in', (await page.$$('.mk-row')).length === 5);
  await page.waitForFunction(() => [...document.querySelectorAll('.mk-row .crops img')].every(i => i.complete && i.naturalWidth > 0), null, { timeout: 30000 });
  // Each crop should hold the dark title text, whichever way its page was scanned.
  const inks = await page.$$eval('.mk-row .crops img', ims => ims.map(im => {
    const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(im, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data;
    let dark = 0; for (let k = 0; k < d.length; k += 4) if (d[k] < 100) dark++;
    return Math.round(dark / (d.length / 4) * 1000) / 10;
  }));
  check('every answer is cut from the right place', inks.length === 5 && inks.every(v => v > 2), inks);
  await shot('marking');
  const rowsM = page.locator('.mk-row');
  await rowsM.nth(0).focus(); await page.keyboard.press('r');
  await page.keyboard.press('w');
  await page.keyboard.press('1');
  check('marked with the keyboard', (await page.textContent('#mMsg')).startsWith('3 of 5 marked · 2 right'), await page.textContent('#mMsg'));
  check('focus moved on', await page.evaluate(() => document.activeElement.dataset.k === '3'));
  await rowsM.nth(4).locator('.w').click();
  await page.click('#mkNext');
  check('on to Q2', (await page.$eval('#mkQ', s => s.selectedOptions[0].textContent)) === 'Q2' && (await page.textContent('#mMsg')).startsWith('0 of 5'));
  await page.waitForTimeout(400);
  await page.reload(); await page.click('#views button[data-v=mark]'); await page.click('#markMode button[data-v=mark]');
  await page.waitForSelector('.mk-row');
  check('marks kept after a reload', (await page.textContent('#mMsg')).startsWith('4 of 5 marked · 2 right'), await page.textContent('#mMsg'));

  // ---- Answer key: print it, "fill it in", scan it, and it shows above the answers while marking.
  await page.click('#views button[data-v=print]');
  const [kd] = await Promise.all([page.waitForEvent('download'), page.click('#keyBtn')]);
  check('answer key file', kd.suggestedFilename() === 'Unit 3 Test - answer key.pdf', kd.suggestedFilename());
  const keyScan = await page.evaluate(async b64 => {
    const src = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise;
    const d = await PDFLib.PDFDocument.create();
    for (let n = 1; n <= src.numPages; n++){
      const pg = await src.getPage(n), vp = pg.getViewport({ scale: 150 / 72, rotation: 180 }), c = document.createElement('canvas');
      c.width = vp.width; c.height = vp.height; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      await pg.render({ canvasContext: x, viewport: vp }).promise;
      const im = await d.embedJpg(await new Promise(r => c.toBlob(b => b.arrayBuffer().then(r), 'image/jpeg', 0.7)));
      const p = d.addPage([c.width * 72 / 150, c.height * 72 / 150]); p.drawImage(im, { x: 0, y: 0, width: p.getWidth(), height: p.getHeight() });
    }
    const bytes = await d.save(); let t = ''; bytes.forEach(ch => t += String.fromCharCode(ch)); return btoa(t);
  }, fs.readFileSync(await kd.path()).toString('base64'));
  const keyPdf = path.join(tmp, 'key-scan.pdf'); fs.writeFileSync(keyPdf, Buffer.from(keyScan, 'base64'));
  const keyText = await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise;
    return (await (await doc.getPage(1)).getTextContent()).items.map(i => i.str).join(' ');
  }, fs.readFileSync(await kd.path()).toString('base64'));
  check('key copy says ANSWER KEY', keyText.includes('ANSWER KEY') && keyText.includes('Key · p1/3'), keyText);
  await page.click('#views button[data-v=scans]');
  await page.setInputFiles('#scanFile', keyPdf);
  await page.waitForFunction(() => /Read the code on 3 of 4/.test(document.querySelector('#scanStatus').textContent), null, { timeout: 60000 });
  check('scans show the answer key apart', (await page.textContent('#scanView')).includes('Answer key') && (await page.$$('.ctable tbody tr')).length === 6);
  await page.click('#views button[data-v=mark]');
  await page.waitForSelector('.mk-key img');
  await page.waitForFunction(() => { const i = document.querySelector('.mk-key img'); return i.complete && i.naturalWidth > 0; }, null, { timeout: 30000 });
  check('marking shows the key above the answers', (await page.$$('.mk-row')).length === 5 && (await page.textContent('.mk-key')).includes('Answer key'));
  await shot('key');

  // ---- Results
  await page.click('#views button[data-v=results]');
  const res = await page.$$eval('#resView tbody tr', trs => trs.map(tr => [...tr.cells].map(td => td.textContent).join('|')));
  check('results: one row per marked test', res.length === 4, res);
  check('results: marks and totals', res[0] === '1|Ada Lovelace|✓|·|1 / 2 (1 question to mark)|–' && res[1].startsWith('2|Ben Carter|✗|·|0 / 2'), res);
  const foot = await page.$eval('#resView tfoot tr', tr => [...tr.cells].map(td => td.textContent).join('|'));
  check('results: % right per question', foot.includes('|50%|–|'), foot);
  const [csv] = await Promise.all([page.waitForEvent('download'), page.click('#csvOne')]);
  const csvText = fs.readFileSync(await csv.path(), 'utf8');
  check('CSV', csvText.includes('Copy,Student,Version,Q1 (/1),Q2 (/1),Score,Out of,Questions marked,Questions,%') && csvText.includes('1,Ada Lovelace,A,1,,1,2,1,'), csvText.slice(0, 200));
  await page.evaluate(() => { window.print = () => { window.__printed = true; }; });
  await page.click('#printReports');
  await page.waitForTimeout(200);
  check('a printed report per student', await page.evaluate(() => window.__printed && document.querySelectorAll('#printArea .rep').length === 4));
  // ---- Hand back: each student's scanned pages, upright, with ✓ / ✗ and the score.
  const [hb] = await Promise.all([page.waitForEvent('download'), page.click('#hbAll')]);
  check('hand-back file', hb.suggestedFilename() === 'Unit 3 Test - marked.pdf', hb.suggestedFilename());
  const hbInfo = await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise, pages = [];
    for (let n = 1; n <= doc.numPages; n++){
      const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      const x = c.getContext('2d'); await pg.render({ canvasContext: x, viewport: vp }).promise;
      const d = x.getImageData(0, 0, c.width, c.height).data; let green = 0, red = 0, gy = 0, ry = 0;
      for (let k = 0; k < d.length; k += 4){ const y = Math.floor(k / 4 / c.width);
        if (d[k + 1] > 100 && d[k] < 80 && d[k + 2] < 110){ green++; gy += y; } else if (d[k] > 170 && d[k + 1] < 90 && d[k + 2] < 90){ red++; ry += y; } }
      const text = (await pg.getTextContent()).items.map(i => i.str).join(' ');
      pages.push({ w: Math.round(vp.width), h: Math.round(vp.height), green, red, gy: green ? Math.round(gy / green) : null, text });
      if (n === 1) window.__hb1 = c.toDataURL();
    }
    return pages;
  }, fs.readFileSync(await hb.path()).toString('base64'));
  if (process.env.KEEP) fs.writeFileSync(path.join(tmp, 'handback-p1.png'), Buffer.from((await page.evaluate(() => window.__hb1)).split(',')[1], 'base64'));
  check('hand-back pages are upright and portrait', hbInfo.length >= 8 && hbInfo.every(p => p.h > p.w), hbInfo.map(p => p.w + 'x' + p.h));
  check('Ada: ✓ for Q1 near the top, and her score', hbInfo[0].green > 40 && hbInfo[0].gy < 130 && hbInfo[0].text.includes('1 / 2'), hbInfo[0]);
  const benP1 = hbInfo.findIndex((p, i) => i > 0 && p.text.includes('0 / 2'));
  check('Ben: ✗ for Q1 and his score', benP1 > 0 && hbInfo[benP1].red > 40, hbInfo[benP1]);
  await page.click('#resMode button[data-v=year]');
  const yr = await page.$$eval('#resView tbody tr', trs => trs.map(tr => [...tr.cells].map(td => td.textContent).join('|')));
  check('the year lists the students (still marking: …)', yr.length === 4 && yr[1] === 'Ben Carter|…|–|·', yr);
  await shot('results');
  // ---- Statistics: mark both questions for every scanned copy straight in storage, then read the suite.
  await page.waitForTimeout(400);
  await page.evaluate(() => new Promise(res => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => {
    const st = q.result.transaction('assessments', 'readwrite').objectStore('assessments'), g = st.getAll();
    g.onsuccess = () => { const a = g.result.find(x => x.title === 'Unit 3 Test'); const codes = Object.keys(a.marks[a.items[0].id]).concat(a.copies.filter(c => c.name === 'Zoe Adams').map(c => c.code));
      const pat = [[1, 1], [0, 0], [1, 0], [0, 1], [1, 1]]; a.marks = {}; a.items.forEach((it, j) => { a.marks[it.id] = {}; codes.forEach((c, i) => { a.marks[it.id][c] = pat[i % 5][j]; }); });
      st.put(a).onsuccess = () => res(); }; }; }));
  await page.reload(); await page.waitForTimeout(500);
  await page.click('#views button[data-v=results]'); await page.click('#resMode button[data-v=stats]');
  await page.waitForSelector('.tiles');
  const tilesT = await page.$$eval('.tile', ts => ts.map(t => t.textContent));
  check('statistics: six summary figures', tilesT.length === 6 && tilesT[0].startsWith('Mean') && tilesT[4].includes('KR-20'), tilesT);
  check('statistics: a row per question with discrimination', (await page.$$eval('.ctable.st:nth-of-type(1) tbody tr', t => t.length)) >= 2);
  check('statistics: score chart, question bars and question chart', (await page.$$('svg.chart')).length === 3 && (await page.$$('svg.chart .mark')).length >= 3);
  await page.hover('svg.chart .hit >> nth=1');
  check('statistics: a tooltip on hover', await page.evaluate(() => { const t = document.querySelector('.tip'); return !!t && !t.hidden && /student/.test(t.textContent); }));
  const [sc] = await Promise.all([page.waitForEvent('download'), page.click('#csvStats')]);
  const scT = fs.readFileSync(await sc.path(), 'utf8');
  check('statistics CSV', scT.includes('Discrimination (corrected point-biserial)') && scT.includes('KR-20,'), scT.slice(0, 160));
  await shot('statistics');
  await page.click('#resMode button[data-v=one]');
  // ---- Parts, scores and the overall grade.
  await page.click('#views button[data-v=mark]'); await page.click('#markMode button[data-v=box]');
  await page.click('#qList li:nth-child(2) .qpart');
  const qLabels = await page.$$eval('#qList li input', ins => ins.map(i => i.value));
  check('a question split into parts', qLabels.join(' ') === 'Q1 Q2a Q2b' && (await page.$$('#qList li.part')).length === 2, qLabels);
  check('the new part is ready for its box', (await page.textContent('#mMsg')).includes('Q2b'), await page.textContent('#mMsg'));
  await page.click('#markMode button[data-v=mark]');
  await page.selectOption('#mkQ', { label: 'Q1' }); await page.waitForSelector('.mk-row');
  await page.selectOption('#mkKind', 'score');
  check('switched to a score out of 4, right becomes 4', (await page.inputValue('#mkMax')) === '4' && (await page.locator('.mk-row').nth(0).locator('.rw button.pt:not(.half)').count()) === 5 &&
    (await page.locator('.mk-row').nth(0).locator('button[data-v="4"]').getAttribute('aria-pressed')) === 'true');
  await page.locator('.mk-row').nth(0).locator('button[data-v="3"]').click();
  await page.locator('.mk-row').nth(1).focus(); await page.keyboard.press('2');
  check('part marks by click and key', (await page.locator('.mk-row').nth(0).getAttribute('class')).includes('part') && (await page.locator('.mk-row').nth(1).locator('button[data-v="2"]').getAttribute('aria-pressed')) === 'true');
  await shot('score-marking');
  await page.locator('.mk-row').nth(0).locator('button.half').click();
  const halfOn = async n => [await page.locator('.mk-row').nth(n).locator('button[data-v="' + (n ? 1 : 3) + '"]').getAttribute('aria-pressed'), await page.locator('.mk-row').nth(n).locator('button.half').getAttribute('aria-pressed')].join();
  check('½ adds a half point (3 → 3.5)', (await halfOn(0)) === 'true,true', await halfOn(0));
  await page.locator('.mk-row').nth(1).focus(); await page.keyboard.press('Shift+Digit1');
  check('Shift + 1 gives 1.5', (await halfOn(1)) === 'true,true', await halfOn(1));
  await shot('half-marks');
  await page.locator('.mk-row').nth(0).locator('button.half').click();
  await page.locator('.mk-row').nth(1).focus(); await page.keyboard.press('2');
  check('½ again takes the half off', (await halfOn(0)) === 'true,false');
  check('Q1 shows its points in the list', (await page.textContent('#qList li:nth-child(1) .pts')) === '/4');
  await page.selectOption('#mkQ', { label: 'Q2b' }); await page.waitForSelector('.mk-row .r');
  await page.locator('.mk-row').nth(0).focus();
  for (const k of ['r', 'w', 'r', 'r', 'w']) await page.keyboard.press(k);
  check('the new part marked', (await page.textContent('#mMsg')).startsWith('5 of 5 marked · 3 right'), await page.textContent('#mMsg'));
  await page.click('#views button[data-v=results]');
  const hd = await page.$$eval('#resView thead tr', trs => trs.map(tr => [...tr.cells].map(c => c.textContent + (c.colSpan > 1 ? '*' + c.colSpan : '')).join('|')));
  check('results: parts under their question, with its total', hd[0] === '#|Student|Q1|Q2*3|Score|%' && hd[1] === 'Q2a|Q2b|Total', hd);
  const res2 = await page.$$eval('#resView tbody tr', trs => trs.map(tr => [...tr.cells].map(td => td.textContent).join('|')));
  check('results: points and totals', res2[0] === '1|Ada Lovelace|3|✓|✓|2 / 2|5 / 6|83%' && res2[1] === '2|Ben Carter|2|✗|✗|0 / 2|2 / 6|33%', res2.slice(0, 2));
  await page.selectOption('#gradeMode', 'map');
  const gcol = () => page.$$eval('#resView tbody tr', trs => trs.map(tr => tr.cells[tr.cells.length - 1].textContent).join(''));
  check('grade from the score: 50 / 65 / 80', (await gcol()).startsWith('41') && await page.isVisible('#cutsBox'), await gcol());
  await page.fill('#cut0', '30'); await page.dispatchEvent('#cut0', 'change');
  check('grade follows the cut-offs', (await gcol()).startsWith('42'), await gcol());
  await page.fill('#cut2', '20'); await page.dispatchEvent('#cut2', 'change');
  check('cut-offs that go down are refused', (await page.inputValue('#cut2')) === '80' && (await page.textContent('#toasts')).includes('Cut-offs'));
  await page.selectOption('#gradeMode', 'hand');
  await page.selectOption('#resView tbody tr:nth-child(1) select.gsel', '3');
  await page.click('#views button[data-v=mark]');
  const lastQ = await page.$eval('#mkQ', s => s.options[s.options.length - 1].textContent);
  await page.selectOption('#mkQ', { label: 'Overall grade (1–4)' }); await page.waitForSelector('.mk-row .sofar');
  check('the grade by hand comes after the last question', lastQ === 'Overall grade (1–4)' && (await page.textContent('.mk-row .sofar')).startsWith('Score 5 / 6'), lastQ);
  await page.locator('.mk-row').nth(1).focus(); await page.keyboard.press('2');
  check('grades given on the Mark tab and the Results tab', (await page.textContent('#mMsg')).startsWith('2 of 5 graded'), await page.textContent('#mMsg'));
  await page.click('#views button[data-v=results]');
  check('grade column shows both', (await page.$$eval('#resView tbody select.gsel', ss => ss.map(s => s.value).join(','))).startsWith('3,2'));
  const [csv2] = await Promise.all([page.waitForEvent('download'), page.click('#csvOne')]);
  const csv2T = fs.readFileSync(await csv2.path(), 'utf8');
  check('CSV with points, the part total and the grade', csv2T.includes('Q1 (/4),Q2a (/1),Q2b (/1),Q2 total,Score,Out of') && csv2T.includes('1,Ada Lovelace,A,3,1,1,2,5,6,3,3,83,3'), csv2T.slice(0, 260));
  // Reliability with points is Cronbach's alpha: check it against a calculation made here.
  await page.waitForTimeout(400);
  const stored = await page.evaluate(() => new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result.find(a => a.title === 'Unit 3 Test')); }; }));
  const codesAll = [...new Set(stored.items.flatMap(it => Object.keys(stored.marks[it.id] || {})))].filter(c => stored.items.every(it => typeof (stored.marks[it.id] || {})[c] === 'number'));
  const P = codesAll.map(c => stored.items.map(it => { const m = stored.marks[it.id][c]; return it.kind === 'score' ? m : m * (it.max || 1); }));
  const pv = xs => { const m = xs.reduce((a, b) => a + b, 0) / xs.length; return xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length; };
  const kI = stored.items.length, alpha = kI / (kI - 1) * (1 - stored.items.reduce((s, _, j) => s + pv(P.map(r => r[j])), 0) / pv(P.map(r => r.reduce((a, b) => a + b, 0))));
  await page.click('#resMode button[data-v=stats]'); await page.waitForSelector('.tiles');
  const rel = await page.$$eval('.tile', ts => ts[4].textContent);
  check('statistics with points: Cronbach’s alpha, as calculated', rel.includes('Cronbach') && rel.includes(alpha.toFixed(2)), { rel, alpha, n: codesAll.length });
  await shot('score-stats');
  check('statistics with points: out of 6', (await page.$$eval('.tile', ts => ts[0].textContent)).includes('/ 6'));
  // A 1–4 overlay on the score chart, from cut-offs in % or in points (30 / 65 / 80% from above: 2, 4, 5 of 6 points).
  check('1–4 overlay: off until ticked (grade chosen by hand)', !(await page.isChecked('#ovOn')) && (await page.$$('svg[aria-label^="How many students got each score"] path.lv')).length === 0);
  await page.check('#ovOn'); await page.waitForTimeout(200);
  check('1–4 overlay: score columns coloured by level, with a legend', (await page.$$('svg[aria-label$="coloured by 1–4 level"] path.lv')).length > 0 && (await page.textContent('#resView .card:nth-child(2) .legend')).includes('Level 4 (80% and up)'), await page.textContent('#resView .card:nth-child(2)'));
  await page.click('#ovUnit button[data-u=pts]'); await page.waitForTimeout(200);
  check('1–4 overlay: cut-offs turned into points', (await page.$$eval('input.ovCut', xs => xs.map(x => x.value).join())) === '2,4,5' && (await page.textContent('#resView .card:nth-child(2) .legend')).includes('Level 4 (5 points and up)'), await page.$$eval('input.ovCut', xs => xs.map(x => x.value).join()));
  await page.fill('input.ovCut[data-i="2"]', '4.5'); await page.dispatchEvent('input.ovCut[data-i="2"]', 'change'); await page.waitForTimeout(200);
  check('1–4 overlay: half-point cut-off kept', (await page.$$eval('input.ovCut', xs => xs.map(x => x.value).join())) === '2,4,4.5');
  await page.fill('input.ovCut[data-i="0"]', '9'); await page.dispatchEvent('input.ovCut[data-i="0"]', 'change'); await page.waitForTimeout(200);
  check('1–4 overlay: a cut-off past the total is refused', (await page.$$eval('input.ovCut', xs => xs.map(x => x.value).join())) === '2,4,4.5' && (await page.textContent('#toasts')).includes('up to 6'));
  await shot('overlay');
  page.once('dialog', d => d.accept());
  await page.click('#ovApply'); await page.waitForTimeout(200);
  check('1–4 overlay: used as the grade', (await page.inputValue('#gradeMode')) === 'map' && await page.isDisabled('#ovOn') && (await page.textContent('#gradeHint')).includes('Below 2 points is a 1'), await page.textContent('#gradeHint'));
  await page.selectOption('#gradeMode', 'hand'); await page.click('#ovUnit button[data-u=pct]'); await page.uncheck('#ovOn'); await page.waitForTimeout(200);
  // ---- More views: question bars, grades, present mode, a printed summary, the year as charts.
  const qNames = () => page.$$eval('svg[aria-label="How each question went"] text.qn', ts => ts.map(t => t.textContent));
  check('question bars: one per question, hardest first', (await qNames()).length === 3, await qNames());
  await page.click('#qOrder button[data-v=test]');
  check('question bars in test order', (await qNames()).join() === 'Q1,Q2a,Q2b', await qNames());
  check('grade chart counts the grades', await page.$$eval('svg[aria-label="How many students got each grade"] text.lbl', ts => ts.map(t => t.textContent).join()) === '0,1,1,0');
  await page.click('#presentBtn'); await page.waitForSelector('#present:not([hidden])');
  await shot('present-title');
  const slides = [];
  for (let i = 0; i < 8; i++){
    slides.push([await page.textContent('#prCount'), await page.textContent('#prSlide h2'), await page.textContent('#present')]);
    if (await page.isDisabled('#prNext')) break;
    await page.keyboard.press('ArrowRight');
  }
  if (slides[0]) await shot('present');
  check('present: title slide with the class average first', slides[0][1] === 'Unit 3 Test' && /Classaverage\d+%/.test(slides[0][2].replace(/\s+/g, '')), slides[0] && slides[0].slice(0, 2));
  check('present: steps through the charts', slides.map(x => x[1]).join('|') === 'Unit 3 Test|How the scores spread|How each question went|Grades', slides.map(x => x[0] + ' ' + x[1]));
  check('present: never shows a name', !slides.some(x => /Ada|Ben Carter|Zoe|Nguy/.test(x[2])));
  await page.keyboard.press('Escape');
  check('present: Esc leaves', await page.isHidden('#present'));
  await page.evaluate(() => { window.__printed2 = false; window.print = () => { window.__printed2 = true; }; });
  await page.click('#printSummary'); await page.waitForTimeout(200);
  await page.emulateMedia({ media: 'print' }); await shot('print-summary'); await page.emulateMedia({ media: 'screen' });
  check('a printed class summary with its charts', await page.evaluate(() => window.__printed2 && document.querySelector('#printArea .sum h1').textContent === 'Unit 3 Test' && document.querySelectorAll('#printArea .sum svg.chart').length === 3 && !/Ada|Ben Carter/.test(document.getElementById('printArea').textContent)));
  await page.evaluate(() => document.body.classList.remove('printing-reports'));
  await page.click('#resMode button[data-v=year]');
  check('the year: class average chart and a trend column', await page.isVisible('svg[aria-label="The class average across the year"]') && await page.isHidden('#presentBtn') && (await page.$$eval('#resView thead th', ths => ths.map(t => t.textContent))).includes('Trend'));
  await page.click('#resView [data-student]:has-text("Ada Lovelace")');
  check('the year: one student across the year, against the class', (await page.textContent('#resView .card h3')).startsWith('Ada Lovelace across the year') && await page.isVisible('svg[aria-label="One student’s % across the year"]') && (await page.textContent('#resView .legend')).includes('Class average'));
  await shot('year-student');
  await page.click('#yearPickClose');
  check('the year: back to the class', await page.isVisible('svg[aria-label="The class average across the year"]'));
  await page.click('#resMode button[data-v=stats]');
  await page.click('#resMode button[data-v=one]');
  const [hb2] = await Promise.all([page.waitForEvent('download'), page.click('#hbAll')]);
  const hb2T = await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise;
    return (await (await doc.getPage(1)).getTextContent()).items.map(i => i.str).join(' ');
  }, fs.readFileSync(await hb2.path()).toString('base64'));
  check('hand back shows the points and the grade', hb2T.includes('3/4') && hb2T.includes('5 / 6') && hb2T.includes('Grade 3'), hb2T);
  await shot('grades');
  // ---- Take off: start full, take off by button, key or a ✗ drawn on the answer; circles; undo.
  await page.click('#views button[data-v=mark]');
  await page.selectOption('#mkQ', { label: 'Q1' }); await page.waitForSelector('.mk-row .cw img');
  await page.selectOption('#mkKind', 'off');
  await page.fill('#mkMax', '20'); await page.dispatchEvent('#mkMax', 'change');
  const tally = n => page.locator('.mk-row').nth(n).locator('.tally').textContent();
  check('take off: a mark so far becomes one take-off', (await tally(0)) === '20 −1 = 19', await tally(0));
  await page.locator('.mk-row').nth(0).locator('button.full').click();
  check('take off: full marks', (await tally(0)) === '20 / 20', await tally(0));
  await page.locator('.mk-row').nth(0).focus();
  for (const k of ['1', '.', '.']) await page.keyboard.press(k);
  check('take off: several take-offs on one student, from the keyboard', (await tally(0)) === '20 −1 −0.5 −0.5 = 18', await tally(0));
  await page.keyboard.press('Backspace');
  check('take off: undo the last', (await tally(0)) === '20 −1 −0.5 = 18.5' && await page.evaluate(() => document.activeElement.dataset.k === '0'), await tally(0));
  await page.click('#mkTools button[data-tool=x2]');
  await page.waitForFunction(() => { const i = document.querySelector('.mk-row .cw img'); return i && i.complete && i.naturalWidth > 0; });
  const cwBox = await page.locator('.mk-row').nth(0).locator('.cw').boundingBox();
  const at = (fx, fy) => [cwBox.x + cwBox.width * fx, cwBox.y + cwBox.height * fy];
  await page.mouse.click(...at(0.7, 0.5));
  check('a ✗ drawn on the answer takes off 2', (await tally(0)) === '20 −1 −0.5 −2✗ = 16.5' && (await page.locator('.mk-row').nth(0).locator('svg.marks path').count()) === 1, await tally(0));
  await page.mouse.click(...at(0.7, 0.5));
  check('clicking the ✗ again removes it and gives the 2 back', (await tally(0)) === '20 −1 −0.5 = 18.5' && (await page.locator('.mk-row').nth(0).locator('svg.marks path').count()) === 0, await tally(0));
  await page.mouse.click(...at(0.7, 0.5));
  await page.click('#mkTools button[data-tool=o]');
  await page.mouse.move(...at(0.1, 0.2)); await page.mouse.down(); await page.mouse.move(...at(0.25, 0.5), { steps: 4 }); await page.mouse.move(...at(0.4, 0.8), { steps: 4 }); await page.mouse.up();
  check('a circle dragged around something', (await page.locator('.mk-row').nth(0).locator('svg.marks ellipse').count()) === 1);
  await shot('drawing');
  await page.locator('.mk-row').nth(1).focus(); await page.keyboard.press('Control+z');
  check('Ctrl+Z takes the circle back', (await page.locator('.mk-row').nth(0).locator('svg.marks ellipse').count()) === 0 && (await tally(0)).endsWith('= 16.5'));
  await page.mouse.move(...at(0.1, 0.2)); await page.mouse.down(); await page.mouse.move(...at(0.4, 0.8), { steps: 6 }); await page.mouse.up();
  await page.click('#mkTools button[data-tool=""]');
  await page.click('#views button[data-v=results]');
  check('results use what is left after the take-offs', (await page.$eval('#resView tbody tr', tr => tr.cells[2].textContent)) === '16.5');
  const [hb3] = await Promise.all([page.waitForEvent('download'), page.click('#hbAll')]);
  const hb3I = await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise, pg = await doc.getPage(1);
    const vp = pg.getViewport({ scale: 1 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    const x = c.getContext('2d'); await pg.render({ canvasContext: x, viewport: vp }).promise;
    const d = x.getImageData(0, 0, c.width, c.height).data; let red = 0; for (let k = 0; k < d.length; k += 4) if (d[k] > 170 && d[k + 1] < 90 && d[k + 2] < 90) red++;
    return { text: (await pg.getTextContent()).items.map(i => i.str).join(' '), red };
  }, fs.readFileSync(await hb3.path()).toString('base64'));
  check('hand back: the ✗ with its take-off, the circle and the score', hb3I.text.includes('16.5/20') && hb3I.text.includes('-2') && hb3I.red > 300, hb3I);
  // Clear one student's marks on this question (no question asked), then everyone's (asks first).
  await page.click('#views button[data-v=mark]'); await page.waitForSelector('.mk-row .cw');
  check('Clear is offered for the student with marks only', await page.locator('.mk-row').nth(0).locator('.clrrow').isVisible() && !(await page.locator('.mk-row').nth(1).locator('.clrrow').isVisible()) && !(await page.isDisabled('#mkTools button.clear')));
  await page.locator('.mk-row').nth(0).locator('.clrrow').click();
  check('clearing one student removes their ✗s and circles and gives the points back', (await tally(0)) === '20 −1 −0.5 = 18.5' && (await page.locator('.mk-row').nth(0).locator('svg.marks ellipse, svg.marks path').count()) === 0 && !(await page.locator('.mk-row').nth(0).locator('.clrrow').isVisible()), await tally(0));
  await page.click('#mkTools button[data-tool=x1]');
  for (const n of [1, 2]){ const bx2 = await page.locator('.mk-row').nth(n).locator('.cw').boundingBox(); await page.mouse.click(bx2.x + bx2.width * 0.6, bx2.y + bx2.height * 0.5); }
  await page.click('#mkTools button[data-tool=""]');
  page.once('dialog', d => { check('Clear all asks first, saying the scores are worked out again', d.message().includes('2 marks') && d.message().includes('2 students') && d.message().includes('worked out again'), d.message()); d.accept(); });
  await page.click('#mkTools button.clear');
  check('Clear all removes every student’s marks on this question', (await page.locator('svg.marks path').count()) === 0 && await page.isDisabled('#mkTools button.clear'));
  // Marks stay with the question they were drawn on, even where two questions' boxes overlap.
  await page.click('#markMode button[data-v=box]');
  while (!(await page.isDisabled('#mPrev'))) await page.click('#mPrev');
  await page.click('#qList li:nth-child(2) .qadd'); await drag(50, 45, 380, 85);
  await page.click('#markMode button[data-v=mark]');
  await page.selectOption('#mkQ', { label: 'Q1' }); await page.waitForSelector('.mk-row .cw img');
  await page.click('#mkTools button[data-tool=x1]');
  const q1b = await page.locator('.mk-row').nth(0).locator('.cw').boundingBox(); await page.mouse.click(q1b.x + q1b.width * 0.6, q1b.y + q1b.height * 0.5);
  await page.selectOption('#mkQ', { label: 'Q2a' }); await page.waitForSelector('.mk-row .cw img');
  const q2Paths = await page.locator('.mk-row').nth(0).locator('svg.marks path').count();
  await page.click('#mkTools button[data-tool=x]');
  const q2b = await page.locator('.mk-row').nth(0).locator('.cw').nth(1).boundingBox(); await page.mouse.click(q2b.x + q2b.width * 0.3, q2b.y + q2b.height * 0.5);
  const q2After = await page.locator('.mk-row').nth(0).locator('svg.marks path').count();
  await page.click('#mkTools button[data-tool=""]');
  await page.selectOption('#mkQ', { label: 'Q1' }); await page.waitForSelector('.mk-row .cw img');
  check('another question’s ✗s are not shown on this one', q2Paths === 0 && q2After === 1 && (await page.locator('.mk-row').nth(0).locator('svg.marks path').count()) === 1 && (await tally(0)).endsWith('= 17.5'), { q2Paths, q2After, t: await tally(0) });
  // Green ✓s on a Score question add up, from any mark already given, to no more than the most.
  await page.selectOption('#mkQ', { label: 'Q2a' }); await page.waitForSelector('.mk-row .cw img');
  await page.selectOption('#mkKind', 'score');
  const vrow = page.locator('.mk-row').nth(1), vcw = await vrow.locator('.cw').nth(1).boundingBox(), vat = fx => [vcw.x + vcw.width * fx, vcw.y + vcw.height * 0.5];
  const vt = () => vrow.locator('.tally').textContent();
  await page.click('#mkTools button[data-tool=v1]'); await page.mouse.click(...vat(0.2));
  check('a ✓ adds 1 to the mark given (0)', (await vt()) === '0 +1✓ = 1', await vt());
  await page.click('#mkTools button[data-tool=v2]'); await page.mouse.click(...vat(0.4)); await page.mouse.click(...vat(0.6));
  check('✓s stop at the most the question is out of', (await vt()) === '0 +1✓ +2✓ +2✓ = 4 (the most)' && (await vrow.locator('svg.marks path.ok').count()) === 3, await vt());
  await page.mouse.click(...vat(0.6));
  check('clicking a ✓ again takes it away', (await vt()) === '0 +1✓ +2✓ = 3', await vt());
  await vrow.focus(); await page.keyboard.press('Control+z');
  check('Ctrl+Z takes back the last ✓', (await vt()) === '0 +1✓ = 1', await vt());
  await page.click('#mkTools button[data-tool=""]');
  await vrow.locator('button[data-v="2"]').click();
  check('picking a number sets the mark; the ✓ stays drawn', !(await vrow.locator('.tally').isVisible()) && (await vrow.locator('button[data-v="2"]').getAttribute('aria-pressed')) === 'true' && (await vrow.locator('svg.marks path.ok').count()) === 1);
  await shot('green-ticks');
  // Full screen marking, and the answer key hidden or shown.
  await page.click('#fullBtn');
  check('full screen hides the header and the side panel', await page.evaluate(() => document.body.classList.contains('fullmark')) && !(await page.isVisible('.panel')) && !(await page.isVisible('header.toolbar')) && await page.isVisible('#mkQ'));
  check('the answer key is shown, with a button to hide it', await page.isVisible('.mk-key') && (await page.textContent('#keyToggle')) === 'Hide key');
  await page.click('#keyToggle');
  check('the key can be hidden', !(await page.isVisible('.mk-key')) && (await page.textContent('#keyToggle')) === 'Show key');
  await shot('full-screen');
  await page.locator('.mk-row').nth(0).focus(); await page.keyboard.press('k');
  check('K shows it again', await page.isVisible('.mk-key'));
  await page.click('#fullBtn');
  check('leaving full screen brings the panels back', await page.isVisible('.panel') && !(await page.evaluate(() => document.body.classList.contains('fullmark'))));
  await page.click('#views button[data-v=print]');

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

  // ---- Versions: a second PDF, alternating down the list, one copy changed by hand.
  const b64B = await page.evaluate(async () => {
    const d = await PDFLib.PDFDocument.create(), f = await d.embedFont('Helvetica');
    for (let i = 0; i < 2; i++){ const pg = d.addPage([612, 792]); pg.drawText('Version B, page ' + (i + 1), { x: 60, y: 720, size: 20, font: f }); }
    const bytes = await d.save(); let s = ''; bytes.forEach(c => s += String.fromCharCode(c)); return btoa(s);
  });
  const testB = path.join(tmp, 'Unit 3 Test B.pdf'); fs.writeFileSync(testB, Buffer.from(b64B, 'base64'));
  await page.selectOption('#classSel', 'c0');
  await page.fill('#spares', '0');
  await page.setInputFiles('#file', testPdf);
  await page.waitForSelector('.sheet img[src]');
  await page.mouse.move(box.x + 100 * sx, box.y + 96 * sy); await page.mouse.down();
  await page.mouse.move(box.x + 330 * sx, box.y + 115 * sy, { steps: 5 }); await page.mouse.up();
  await page.click('#verAdd');
  check('version B is shown', (await page.textContent('#verSeg button.active')) === 'B');
  check('download waits for version B', (await page.textContent('#dlNote')).includes('version B'), await page.textContent('#dlNote'));
  await page.setInputFiles('#file', testB);
  await page.waitForSelector('.sheet img[src]');
  check('versions alternate', (await page.textContent('#verNote')).includes('A: 2 · B: 2'), await page.textContent('#verNote'));
  check('page count mixes versions', (await page.textContent('#dlNote')).startsWith('4 copies = 12 pages'), await page.textContent('#dlNote'));
  await page.click('#verDetails summary');
  await page.selectOption('#verList select[data-code] >> nth=0', 'B');
  await shot('versions');
  check('one copy moved to B', (await page.textContent('#verNote')).includes('A: 1 · B: 3'), await page.textContent('#verNote'));
  const [vd] = await Promise.all([page.waitForEvent('download'), page.click('#dlBtn')]);
  const vout = path.join(tmp, 'versions.pdf'); await vd.saveAs(vout);
  const vers = await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise, got = [];
    for (let n = 1; n <= doc.numPages; n++){
      const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1.5 }), c = document.createElement('canvas');
      c.width = vp.width; c.height = vp.height; const x = c.getContext('2d');
      await pg.render({ canvasContext: x, viewport: vp }).promise;
      const r = jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      got.push(r ? r.data : '-');
    }
    return got.join(' ');
  }, fs.readFileSync(vout).toString('base64'));
  // copies: 1 Ada (B by hand), 2 Ben (B), 3 Nguyễn (A), 4 Zoe (B); A has 3 pages + a blank back
  const info2 = await copyInfo();
  const versN = vers.split(' ').map(t => { const m = /^\w{6}(\w{5})([1-9A-Z])\w*$/.exec(t); return m ? info2[m[1]].version + info2[m[1]].n + parseInt(m[2], 36) : t; }).join(' ');
  check('each copy prints its own version', versN === 'B11 B12 B21 B22 A31 A32 A33 - B41 B42', vers + ' → ' + versN);
  // ---- Marking one version at a time, and a sorted PDF per version.
  await page.click('#views button[data-v=mark]'); await page.click('#markMode button[data-v=mark]');
  check('the Mark tab offers one version at a time', await page.isVisible('#mkVer') && (await page.$$eval('#mkVer option', os => os.map(o => o.textContent).join('|'))) === 'All versions|Version A|Version B');
  await page.click('#views button[data-v=scans]');
  check('a sorted PDF per version is offered', await page.isVisible('#dlVer'));
  await page.click('#views button[data-v=print]');
  // ---- Unnamed copies with versions: alternate, or all of one version together.
  await page.click('#mode button[data-v=codes]');
  await page.fill('#nCopies', '5');
  check('print order offered for unnamed copies, without the by-hand list', await page.isVisible('#verOrder') && !(await page.isVisible('#verDetails')));
  const verSeq = () => page.evaluate(() => [...document.querySelectorAll('#verList select[data-code]')].map(s => s.value).join(''));
  check('unnamed copies alternate by default', (await verSeq()) === 'ABABA', await verSeq());
  await page.selectOption('#verOrder', 'grouped');
  check('unnamed copies grouped by version', (await verSeq()) === 'AAABB' && (await page.textContent('#verNote')).includes('A then B'), await verSeq());
  await page.click('#mode button[data-v=named]');
  check('print order hidden for named copies, by-hand list back', !(await page.isVisible('#verOrder')) && await page.isVisible('#verDetails'));
  // ---- Versions to the Seating Chart: test mode opens on that class, with each student's version on their desk.
  const [seat] = await Promise.all([ctx.waitForEvent('page'), page.click('#seatBtn')]);
  seat.on('pageerror', e => errors.push('SEATING ' + e.message));
  await seat.waitForLoadState(); await seat.waitForSelector('.desk');
  const sent = await page.evaluate(() => JSON.parse(localStorage.getItem('teachingtools:assessmentTracker:versions')));
  check('versions handed over by name', sent.className === 'Science 9A' && Object.keys(sent.versions).length === 4 && Object.values(sent.versions).every(v => /^[AB]$/.test(v)), sent);
  check('seating chart opens in test mode', await seat.evaluate(() => document.body.classList.contains('test-mode')));
  check('seating chart says how many of each', /A \d · B \d\./.test(await seat.textContent('#verText')), await seat.textContent('#verText'));
  await seat.click('#genBtn'); await seat.waitForTimeout(300);
  const badges = await seat.evaluate(() => [...document.querySelectorAll('.desk')].filter(d => !d.classList.contains('empty')).map(d => d.querySelector('.ver').textContent).sort().join(''));
  check('each seated student shows their version', badges === Object.values(sent.versions).sort().join(''), badges);
  await seat.close();

  // ---- Version B starts with version A's boxes; a change on B is B's own; it can go back to A's.
  check('version B uses version A’s name box', await page.isVisible('#nameShared') && (await page.textContent('#nameShared')).includes('Uses version A'), await page.textContent('#nameShared'));
  await page.click('#views button[data-v=mark]');
  await page.$eval('#markMode button[data-v=box]', b => b.click());
  await page.click('#qVerSeg button >> nth=0');
  await page.waitForTimeout(1000); await page.waitForSelector('.sheet img[src]');
  const mb2 = await page.locator('.sheet').boundingBox(), k = mb2.width / 612;
  await page.mouse.move(mb2.x + 50 * k, mb2.y + 45 * k); await page.mouse.down(); await page.mouse.move(mb2.x + 380 * k, mb2.y + 85 * k, { steps: 5 }); await page.mouse.up();
  await page.click('#qVerSeg button >> nth=1');
  await page.waitForTimeout(1000); await page.waitForSelector('.qb');
  check('version B shows version A’s question box', (await page.$$('.qb')).length === 1 && (await page.textContent('#qShared')).includes('uses version A'), await page.textContent('#qShared'));
  await page.click('.qb .tag button');
  check('removing it on B leaves A alone', (await page.$$('.qb')).length === 0 && (await page.textContent('#qShared')).includes('its own') && await page.isVisible('#qReuse'));
  page.once('dialog', d => d.accept());
  await page.click('#qReuse');
  check('back to version A’s boxes', (await page.$$('.qb')).length === 1 && await page.isHidden('#qReuse'));
  await page.click('#views button[data-v=print]');

  // ---- Already written: import a class's scanned tests, match names, stamp QR codes.
  await page.click('#newBtn'); await page.waitForTimeout(300);
  await page.fill('#title', 'Old Quiz');
  await page.click('#mode button[data-v=import]');
  check('import mode shows its importer', await page.isVisible('#impDrop') && !(await page.isVisible('#classSel')));
  const mkWritten = async (names) => Buffer.from(await page.evaluate(async names => {
    const d = await PDFLib.PDFDocument.create(), f = await d.embedFont('Helvetica'), fi = await d.embedFont('Helvetica-Oblique');
    for (const nm of names) for (let k = 0; k < 2; k++){
      const pg = d.addPage([612, 792]); pg.drawText('Old Quiz, page ' + (k + 1), { x: 60, y: 720, size: 20, font: f });
      if (!k){ pg.drawText('Name:', { x: 60, y: 680, size: 14, font: f }); pg.drawText(nm, { x: 110, y: 682, size: 16, font: fi }); }
      pg.drawText('answer ' + nm.length, { x: 80, y: 500 - k * 40, size: 14, font: fi });
    }
    const bytes = await d.save(); let t = ''; bytes.forEach(c => t += String.fromCharCode(c)); return btoa(t);
  }, names), 'base64');
  const w1 = path.join(tmp, 'Student 1.pdf'), w2 = path.join(tmp, 'Student 2.pdf'), wAll = path.join(tmp, 'Old Quiz class.pdf');
  fs.writeFileSync(w1, await mkWritten(['Ada L'])); fs.writeFileSync(w2, await mkWritten(['Ben C']));
  fs.writeFileSync(wAll, await mkWritten(['Ada Lovelace', 'Ben Carter', 'Nguyen Van An', 'Zoe Adams']));
  await page.setInputFiles('#impFile', [w2, w1]); await page.waitForTimeout(500);
  check('one PDF per student: one test each', (await page.textContent('#impNote')).startsWith('2 students.') && await page.isHidden('#impPerRow'), await page.textContent('#impNote'));
  await page.setInputFiles('#impFile', wAll); await page.waitForTimeout(500);
  await page.fill('#impPer', '2');
  await page.selectOption('#impClass', 'Science 9A');
  check('one big PDF: split by pages per student', (await page.textContent('#impNote')).startsWith('4 students, 2 pages each.'), await page.textContent('#impNote'));
  await page.click('#impBtn');
  await page.waitForSelector('#impDone:not([hidden])', { timeout: 30000 });
  await page.waitForSelector('.sheet img[src]');
  check('imported: the first student’s pages stand in for the test', (await page.textContent('#dropText')).includes('First student') && (await page.textContent('#pgLabel')) === 'Page 1 / 2');
  // the name box goes over where they wrote their name
  const ib = await page.locator('.sheet').boundingBox(), ik = ib.width / 612;
  await page.mouse.move(ib.x + 100 * ik, ib.y + 95 * ik); await page.mouse.down(); await page.mouse.move(ib.x + 330 * ik, ib.y + 118 * ik, { steps: 5 }); await page.mouse.up();
  check('import: a box over the handwritten name', (await page.textContent('#boxNote')).includes('handwritten name'), await page.textContent('#boxNote'));
  await page.click('#impNames'); await page.waitForSelector('.ctable input[data-code]');
  const guessed = await page.$$eval('.ctable input[data-code]', is => is.map(i => i.value));
  check('names guessed in alphabetical order', JSON.stringify(guessed) === JSON.stringify(['Ada Lovelace', 'Ben Carter', 'Nguyễn Văn An', 'Zoe Adams']), guessed);
  await page.waitForFunction(() => [...document.querySelectorAll('.ctable img.strip')].length === 4 && [...document.querySelectorAll('.ctable img.strip')].every(i => i.complete && i.naturalWidth > 0), null, { timeout: 30000 });
  const strips = await page.$$eval('.ctable img.strip', ims => ims.map(im => im.naturalWidth / im.naturalHeight));
  check('each row shows the name box as written', strips.every(r => r > 4), strips);
  await shot('import-names');
  await page.fill('.ctable input[data-code] >> nth=2', 'Nguyen Van An'); await page.press('.ctable input[data-code] >> nth=2', 'Tab');
  await page.click('#views button[data-v=print]'); await page.waitForTimeout(300);
  const [stp] = await Promise.all([page.waitForEvent('download'), page.click('#dlBtn')]);
  await shot('import-print');
  check('stamped file name', stp.suggestedFilename() === 'Old Quiz - with QR codes.pdf', stp.suggestedFilename());
  const stamped = await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise, got = [];
    for (let n = 1; n <= doc.numPages; n++){
      const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1.5 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      const x = c.getContext('2d'); await pg.render({ canvasContext: x, viewport: vp }).promise;
      const r = jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      const text = (await pg.getTextContent()).items.map(i => i.str).join(' ');
      got.push((r ? r.data : '-') + '|' + (text.match(/Nguyen Van An|Ada Lovelace|Ben Carter|Zoe Adams/) || [''])[0]);
    }
    return got;
  }, fs.readFileSync(await stp.path()).toString('base64'));
  const info3 = await copyInfo();
  const stN = stamped.map(t => { const [q, who] = t.split('|'); const m = /^\w{6}(\w{5})([1-9A-Z])(\w*)$/.exec(q); return m && info3[m[1]] ? info3[m[1]].n + '.' + m[2] + ':' + m[3] + ':' + who : t; });
  check('every imported page stamped with its own code', stN.join(' ') === '1.1:ADALOVE:Ada Lovelace 1.2:ADALOVE:Ada Lovelace 2.1:BENCART:Ben Carter 2.2:BENCART:Ben Carter 3.1:NGUYAN:Nguyen Van An 3.2:NGUYAN:Nguyen Van An 4.1:ZOEADAM:Zoe Adams 4.2:ZOEADAM:Zoe Adams', stN);
  check('import mode cannot switch back to printing', await (async () => { await page.click('#mode button[data-v=named]'); return (await page.textContent('#toasts')).includes('imported'); })());
  // a second class's PDF joins the same assessment
  check('importer stays open for another class', await page.isVisible('#impDrop') && (await page.textContent('#impBtn')).includes('Import another class') && (await page.inputValue('#impClass')) === '');
  const wB = path.join(tmp, 'Old Quiz 9B.pdf'); fs.writeFileSync(wB, await mkWritten(['Liam Chen', 'Mia Brown']));
  await page.setInputFiles('#impFile', wB); await page.waitForTimeout(500);
  await page.fill('#impPer', '2'); await page.selectOption('#impClass', 'Science 9B');
  await page.click('#impBtn');
  await page.waitForFunction(() => document.getElementById('impDoneNote').textContent.includes('6 students'), null, { timeout: 30000 });
  check('second batch added, both classes named', (await page.textContent('#impDoneNote')).includes('from Science 9A, Science 9B'), await page.textContent('#impDoneNote'));
  await page.waitForTimeout(1000); const info4 = Object.values(await copyInfo()).filter(c => c.cls);
  check('copies numbered on from the first batch', info4.map(c => c.n).sort((a, b) => a - b).join() === '1,2,3,4,5,6' && info4.filter(c => c.cls === 'Science 9B').map(c => c.n).sort().join() === '5,6', info4.map(c => c.n + c.cls));
  await page.click('#impNames'); await page.waitForSelector('.ctable input[data-code]');
  await page.waitForFunction(() => document.querySelectorAll('.ctable input[data-code]').length === 6, null, { timeout: 30000 });
  const guessed2 = await page.$$eval('.ctable input[data-code]', is => is.map(i => i.value));
  check('first class kept, second guessed from its own class', JSON.stringify(guessed2) === JSON.stringify(['Ada Lovelace', 'Ben Carter', 'Nguyen Van An', 'Zoe Adams', 'Liam Chen', 'Mia Brown']), guessed2);
  check('name suggestions cover both classes', await page.$$eval('#nameSuggest option', os => ['Zoe Adams', 'Omar Diaz'].every(n => os.some(o => o.value === n))));
  // ---- Bundle: one PDF per student across ticked assessments, with the answer key after each.
  await page.click('#views button[data-v=results]'); await page.waitForTimeout(400);
  const bunNames = await page.$$eval('#bunList label', ls => ls.map(l => l.textContent.trim()));
  check('bundle lists the assessments with scans', bunNames.some(t => t.startsWith('Unit 3 Test')) && bunNames.some(t => t.startsWith('Old Quiz')), bunNames);
  for (const lab of await page.$$('#bunList label')){ const cb = await lab.$('input'); if (!(await cb.isChecked())) await cb.check(); }
  await page.check('#bunKey');
  const bunFiles = []; const onDl = d => bunFiles.push(d); page.on('download', onDl);
  await page.click('#bunBtn');
  await page.waitForFunction(() => document.getElementById('toasts').textContent.includes('one per student'), null, { timeout: 60000 });
  await page.waitForTimeout(500); page.off('download', onDl);
  const bunPages = {};
  for (const d of bunFiles){ const doc = await PDFLibNode(fs.readFileSync(await d.path())); bunPages[d.suggestedFilename()] = doc; }
  if (process.env.KEEP){ const ada = bunFiles.find(d => d.suggestedFilename().endsWith('Ada Lovelace.pdf')); if (ada) fs.copyFileSync(await ada.path(), '/tmp/attest/bundle-ada.pdf'); }
  check('bundle: one PDF per named student, from both assessments', bunFiles.length === 8 && bunPages['Unit 3 Test, Old Quiz - Liam Chen.pdf'] === 2, bunPages);
  check('bundle: work, then the key, then the next assessment', bunPages['Unit 3 Test, Old Quiz - Ada Lovelace.pdf'] === 3 + 3 + 2 && bunPages['Unit 3 Test, Old Quiz - Ben Carter.pdf'] === 2 + 3 + 2, bunPages);
  check('bundle: says when there is no key to add', (await page.textContent('#toasts')).includes('No answer key or blank test to add for Old Quiz'), await page.textContent('#toasts'));
  for (const lab of await page.$$('#bunList label')) await (await lab.$('input')).uncheck();
  check('bundle needs a ticked assessment', await page.isDisabled('#bunBtn'));
  await page.check('#bunList label:has-text("Unit 3 Test") input'); await page.uncheck('#bunKey');
  const bun2 = []; const onDl2 = d => bun2.push(d); page.on('download', onDl2);
  await page.click('#bunBtn');
  await page.waitForFunction(() => document.getElementById('toasts').textContent.includes('Saved 5 PDFs, one per student'), null, { timeout: 60000 });
  await page.waitForTimeout(500); page.off('download', onDl2);
  const ada2 = bun2.find(d => d.suggestedFilename() === 'Unit 3 Test - Ada Lovelace.pdf');
  check('bundle of one, without the key', ada2 && await PDFLibNode(fs.readFileSync(await ada2.path())) === 3, bun2.map(d => d.suggestedFilename()));
  await shot('bundle');
  await page.click('#views button[data-v=print]'); await page.waitForTimeout(300);

  // ---- Mark bubbles: place them, print them, "fill them in" on a fake scan, read them back.
  await page.click('#newBtn'); await page.waitForTimeout(300);
  await page.setInputFiles('#file', testPdf); await page.waitForTimeout(600);
  await page.fill('#title', 'Bubble Quiz');
  await page.click('#mode button[data-v=codes]'); await page.fill('#nCopies', '3'); await page.dispatchEvent('#nCopies', 'change');
  await page.click('#views button[data-v=results]'); await page.selectOption('#gradeMode', 'hand');
  await page.click('#views button[data-v=mark]'); await page.click('#markMode button[data-v=box]');
  await page.waitForSelector('.sheet img[src]');
  const bb = await page.locator('.sheet').boundingBox(), bx = bb.width / 612, by = bb.height / 792;
  const at2 = (x, y) => [bb.x + x * bx, bb.y + y * by];
  const drag2 = async (x0, y0, x1, y1) => { await page.mouse.move(...at2(x0, y0)); await page.mouse.down(); await page.mouse.move(...at2(x1, y1), { steps: 5 }); await page.mouse.up(); };
  await drag2(50, 45, 380, 85); await drag2(50, 100, 380, 160);
  await page.click('#markMode button[data-v=mark]');
  await page.selectOption('#mkQ', { label: 'Q1' }); await page.selectOption('#mkKind', 'score');
  await page.click('#markMode button[data-v=box]');
  await page.click('#qList li:nth-child(1) .qbub'); await page.mouse.click(...at2(430, 50));
  await page.click('#qList li:nth-child(2) .qbub'); await page.mouse.click(...at2(430, 110));
  await page.click('#bubGrade'); await page.mouse.click(...at2(430, 200));
  check('bubbles placed for two questions and the grade', (await page.$$('.bub')).length === 3 && (await page.$$('#qList .qbub.on')).length === 2);
  await shot('bubbles-placed');
  await page.click('#views button[data-v=print]');
  const [bd] = await Promise.all([page.waitForEvent('download'), page.click('#dlBtn')]);
  const bubPdf = path.join(tmp, 'bubbles.pdf'); await bd.saveAs(bubPdf);
  await page.waitForTimeout(400);
  const bq = await page.evaluate(() => new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result.find(a => a.title === 'Bubble Quiz')); }; }));
  check('printing keeps the layout of each strip', bq.versions[0].bubbles.length === 3 && bq.versions[0].bubbles.every(b => b.spec && b.spec.rows), bq.versions[0].bubbles);
  // Fill in: copy 1 → Q1 3, Q2 ✓, grade 3; copy 2 → Q1 2½, Q2 both (unclear); copy 3 → Q1 blank, Q2 ✗, grade 4.
  const fills = { 1: { q0: [3], q1: [1], g: [3] }, 2: { q0: [2, 'h'], q1: [1, 0] }, 3: { q1: [0], g: [4] } };
  const bStrips = bq.versions[0].bubbles.map(b => ({ x: b.x * 612, y: b.y * 792, vals: b.spec.rows[0].vals, key: b.item === '__grade' ? 'g' : 'q' + bq.items.findIndex(i => i.id === b.item) }));
  const bubScan = await page.evaluate(async ({ b64, bStrips, fills }) => {
    const src = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise, shots = [];
    for (let n = 1; n <= src.numPages; n++){
      const copy = Math.ceil(n / 4), pageNo = (n - 1) % 4 + 1; if (pageNo === 4) continue;
      const pg = await src.getPage(n), vp = pg.getViewport({ scale: 150 / 72 }), w = Math.round(vp.width), h = Math.round(vp.height);
      const turn = copy === 2 && pageNo === 1 ? 180.6 : 0.8, c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
      x.translate(w / 2, h / 2); x.rotate(turn * Math.PI / 180); x.translate(-w / 2, -h / 2);
      await pg.render({ canvasContext: x, viewport: vp }).promise;
      if (pageNo === 1) for (const st of bStrips){
        for (const v of (fills[copy] || {})[st.key] || []){
          const k = st.vals.indexOf(v), cx = st.x + 3 + 16 * (k + 0.5) + (v === 'h' ? 4 : 0), cy = st.y + 3 + 9 + 8;
          x.fillStyle = '#2a2a2a'; x.beginPath(); x.arc(cx * 150 / 72, cy * 150 / 72, 5 * 150 / 72, 0, 7); x.fill();
        }
      }
      shots.push({ bytes: await new Promise(r => c.toBlob(b => b.arrayBuffer().then(r), 'image/jpeg', 0.6)), w, h });
    }
    const d = await PDFLib.PDFDocument.create();
    for (const s of shots){ const im = await d.embedJpg(s.bytes), p = d.addPage([s.w * 72 / 150, s.h * 72 / 150]); p.drawImage(im, { x: 0, y: 0, width: p.getWidth(), height: p.getHeight() }); }
    const bytes = await d.save(); let t = ''; bytes.forEach(c => t += String.fromCharCode(c)); return btoa(t);
  }, { b64: fs.readFileSync(bubPdf).toString('base64'), bStrips, fills });
  const bubScanPdf = path.join(tmp, 'bubble-scan.pdf'); fs.writeFileSync(bubScanPdf, Buffer.from(bubScan, 'base64'));
  await page.click('#views button[data-v=scans]');
  await page.setInputFiles('#scanFile', bubScanPdf);
  await page.waitForFunction(() => /Read the code on 9 of 9/.test(document.querySelector('#scanStatus').textContent), null, { timeout: 120000 });
  await page.click('#views button[data-v=mark]'); await page.click('#markMode button[data-v=mark]');
  await page.click('#readBub');
  await page.waitForFunction(() => /bubble strip/.test(document.querySelector('#toasts').textContent), null, { timeout: 60000 });
  const bubToast = await page.textContent('#toasts');
  await page.waitForTimeout(400);
  const readBack = async () => { const a = await page.evaluate(() => new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result.find(a => a.title === 'Bubble Quiz')); }; }));
    const byN = n => a.copies.find(c => c.n === n).code, m = (j, n) => { const v = (a.marks[a.items[j].id] || {})[byN(n)]; return v == null ? '·' : v; };
    return { q1: [1, 2, 3].map(n => m(0, n)).join(' '), q2: [1, 2, 3].map(n => m(1, n)).join(' '), g: [1, 2, 3].map(n => a.levels[byN(n)] || '·').join(' '), unclear: Object.values(a.bub[a.items[1].id] || {}).filter(e => e.unclear).length }; };
  const rb = await readBack();
  check('bubbles read: scores with a half, ✓ and ✗, grades', rb.q1 === '3 2.5 ·' && rb.q2 === '1 · 0' && rb.g === '3 · 4', { rb, bubToast });
  check('two bubbles filled in a row is unclear, left for the teacher', rb.unclear === 1 && bubToast.includes('1 unclear'), { rb, bubToast });
  await page.selectOption('#mkQ', { label: 'Q2' }); await page.waitForSelector('.mk-row .bubcrop');
  check('the Mark tab shows the bubbles as scanned and what was read', (await page.$$('.mk-row .bubcrop')).length === 3 && (await page.locator('.mk-row').nth(1).locator('.bubc').textContent()).includes('unclear'), await page.$$eval('.mk-row .bubc', b => b.map(x => x.textContent)));
  await shot('bubbles-read');
  // A mark given by hand is kept when the bubbles are read again.
  await page.selectOption('#mkQ', { label: 'Q1' }); await page.waitForSelector('.mk-row');
  await page.locator('.mk-row').nth(0).locator('button[data-v="4"]').click();
  await page.click('#readBub');
  await page.waitForTimeout(3000);
  const rb2 = await readBack();
  check('reading again keeps a mark given by hand', rb2.q1 === '4 2.5 ·', rb2);
  // ---- Compare classes: mark one question for Old Quiz's two classes, straight in storage.
  await page.waitForTimeout(600);
  await page.evaluate(() => new Promise(res => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => {
    const st = q.result.transaction('assessments', 'readwrite').objectStore('assessments'), g = st.getAll();
    g.onsuccess = () => { const a = g.result.find(x => x.title === 'Old Quiz'); a.items = [{ id: 'oq1', label: 'Q1' }]; a.marks = { oq1: {} };
      a.copies.forEach((c, i) => { a.marks.oq1[c.code] = i % 2; }); st.put(a).onsuccess = () => res(); }; }; }));
  await page.reload(); await page.waitForTimeout(600);
  await page.selectOption('#asmSel', { index: (await page.$$eval('#asmSel option', os => os.findIndex(o => o.textContent.startsWith('Old Quiz')))) }); await page.waitForTimeout(500);
  await page.click('#views button[data-v=results]'); await page.click('#resMode button[data-v=stats]'); await page.waitForTimeout(300);
  const clsLabels = await page.$$eval('svg[aria-label^="Each class"] text.qn', ts => ts.map(t => t.textContent));
  check('compare classes: a row per class', clsLabels.join() === 'Science 9A,Science 9B', clsLabels);
  check('compare classes: a dot per student', (await page.$$('svg[aria-label^="Each class"] circle.dot')).length === 6);
  await shot('classes');
  // One class at a time, then every class side by side.
  const stBtns = await page.$$eval('#stCls button', bs => bs.map(b => b.textContent));
  check('statistics: a button per class', stBtns.join() === 'Every student,Science 9A,Science 9B,Compare classes', stBtns);
  await page.click('#stCls button:has-text("Science 9B")'); await page.waitForTimeout(200);
  check('statistics: one class', (await page.textContent('#resView .card h3')).endsWith('· Science 9B') && (await page.textContent('#resView .card .sub')).includes('From the 2 students') && !(await page.$('svg[aria-label^="Each class"]')), await page.textContent('#resView .card .sub'));
  check('statistics: one class, its own students only', (await page.$$('#resView .card:last-child tbody tr')).length === 2);
  await page.click('#stCls button:has-text("Compare classes")'); await page.waitForTimeout(200);
  const cmpHead = await page.$$eval('#resView table.cmp thead th', ths => ths.map(t => t.textContent));
  check('compare: classes side by side', cmpHead.join() === ',Every student,Science 9A,Science 9B' && (await page.textContent('#resView table.cmp tbody tr:first-child')).replace(/\s+/g, '') === 'Students642', cmpHead);
  const qHead = await page.$$eval('#resView table.st:not(.cmp) thead th', ths => ths.map(t => t.textContent));
  check('compare: each question per class, with the gap', qHead.includes('Right · Science 9A') && qHead.includes('Right · Science 9B') && qHead.includes('Class gap'), qHead);
  check('compare: question bars per class with a legend', (await page.textContent('#resView .legend')).includes('Science 9A') && (await page.textContent('#resView .legend')).includes('Science 9B'));
  check('compare: students show their class', (await page.$$eval('#resView .card:last-child thead th', ths => ths.map(t => t.textContent))).includes('Class'));
  await shot('classes-compare');
  await page.click('#stCls button:has-text("Every student")');
  // Subjects: Old Quiz is Math, Unit 3 Test has none; each subject is its own grade book in the year.
  await page.click('#views button[data-v=print]'); await page.fill('#subject', ' Math '); await page.dispatchEvent('#subject', 'change'); await page.waitForTimeout(700);
  check('subject saved, trimmed', await page.inputValue('#subject') === 'Math' && (await page.$$eval('#asmSel optgroup', gs => gs.map(g => g.label))).join() === 'Math,No subject', await page.$$eval('#asmSel optgroup', gs => gs.map(g => g.label)));
  await page.click('#views button[data-v=results]'); await page.click('#resMode button[data-v=year]'); await page.waitForTimeout(300);
  const yHead = () => page.$$eval('#resView table thead th', ths => ths.map(t => t.textContent).join('|'));
  check('the year opens on the subject’s own grade book', (await page.inputValue('#yearSubject')) === 'math' && (await page.$$eval('#resView .card h3', hs => hs.map(h => h.textContent))).includes('The year · Math') && (await yHead()).includes('Old Quiz') && !(await yHead()).includes('Unit 3 Test'), await yHead());
  await page.selectOption('#yearSubject', '\u0001none'); await page.waitForTimeout(200);
  check('grade book for assessments with no subject', (await yHead()).includes('Unit 3 Test') && !(await yHead()).includes('Old Quiz'), await yHead());
  await page.selectOption('#yearSubject', ''); await page.waitForTimeout(200);
  check('every subject together', (await yHead()).includes('Unit 3 Test') && (await yHead()).includes('Old Quiz'), await yHead());
  await page.selectOption('#yearSubject', 'math'); await page.waitForTimeout(200);
  const [ycsv] = await Promise.all([page.waitForEvent('download'), page.click('#csvYear')]);
  const ycsvText = fs.readFileSync(await ycsv.path(), 'utf8');
  check('year CSV for one subject', ycsv.suggestedFilename() === 'Assessment results - Math - year.csv' && ycsvText.includes('Math,Old Quiz') && !ycsvText.includes('Unit 3 Test'), ycsv.suggestedFilename());
  await shot('subject-year');
  await page.selectOption('#yearSubject', '');
  await page.click('#resMode button[data-v=stats]');
  await page.click('#views button[data-v=print]'); await page.waitForTimeout(300);

  // ---- Backup: save every assessment to one file, open it in a fresh browser profile.
  const before = await page.evaluate(() => new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result.filter(a => a.title.trim() || a.versions[0].file).map(a => a.id + ':' + Object.keys(a.marks).length + ':' + a.scans.length).sort().join(' ')); }; }));
  await page.click('#bkBtn');
  check('backup is due before the first one', await page.evaluate(() => document.getElementById('bkBtn').classList.contains('due')));
  const [bk] = await Promise.all([page.waitForEvent('download'), page.click('#bkSave')]);
  const bkFile = path.join(tmp, bk.suggestedFilename()); await bk.saveAs(bkFile);
  check('backup file named by date', /^Assessment Tracker backup \d{4}-\d\d-\d\d\.atbackup$/.test(bk.suggestedFilename()), bk.suggestedFilename());
  check('no longer due after a backup', !(await page.evaluate(() => document.getElementById('bkBtn').classList.contains('due'))));
  const ctx2 = await browser.newContext({ acceptDownloads: true, viewport: { width: 1300, height: 1400 } });
  const p2 = await ctx2.newPage(); p2.on('pageerror', e => errors.push('RESTORE ' + e.message));
  await p2.goto(URL); await p2.waitForTimeout(500);
  p2.once('dialog', d => { check('restore asks first, naming what it adds', d.message().includes('Add ') && d.message().includes('Unit 3 Test'), d.message()); d.accept(); });
  await p2.click('#bkBtn'); await p2.setInputFiles('#bkFile', bkFile); await p2.waitForTimeout(1500);
  const after = await p2.evaluate(() => new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result.filter(a => a.title.trim() || a.versions[0].file).map(a => a.id + ':' + Object.keys(a.marks).length + ':' + a.scans.length).sort().join(' ')); }; }));
  check('restored assessments, marks and scans match', after === before && before.length > 0, { before, after });
  const fileCount = await p2.evaluate(() => new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('files').objectStore('files').count(); g.onsuccess = () => r(g.result); }; }));
  check('restored the PDFs and scans', fileCount >= 3, fileCount);
  await p2.selectOption('#asmSel', { index: (await p2.$$eval('#asmSel option', os => os.findIndex(o => o.textContent.startsWith('Unit 3 Test')))) });
  await p2.waitForTimeout(500); await p2.click('#views button[data-v=scans]'); await p2.waitForTimeout(800);
  check('restored scans open', (await p2.textContent('#scanPanel')).includes('page'), (await p2.textContent('#scanPanel')).slice(0, 200));
  p2.once('dialog', d => { errors.push('unexpected dialog ' + d.message()); d.dismiss(); });
  await p2.setInputFiles('#bkFile', bkFile); await p2.waitForTimeout(800);
  check('opening the same backup again changes nothing', (await p2.textContent('#toasts')).includes('already has everything'), await p2.textContent('#toasts'));
  fs.writeFileSync(path.join(tmp, 'junk.atbackup'), 'hello');
  await p2.setInputFiles('#bkFile', path.join(tmp, 'junk.atbackup')); await p2.waitForTimeout(300);
  check('a wrong file is refused', (await p2.textContent('#toasts')).includes('not an Assessment Tracker backup'));
  await ctx2.close();

  // ---- Reprints: a name that leaves the class and comes back keeps its printed code; a paper split over two
  // printings (pages carrying different codes for the same student) is joined back into one copy.
  await page.click('#newBtn'); await page.waitForTimeout(300);
  await page.selectOption('#classSel', 'c0');
  await page.setInputFiles('#file', testPdf); await page.waitForSelector('.sheet img[src]');
  await page.fill('#title', 'Reprint Quiz');
  { const rb = await page.locator('.sheet').boundingBox(), k = rb.width / 612;
    await page.mouse.move(rb.x + 100 * k, rb.y + 96 * k); await page.mouse.down(); await page.mouse.move(rb.x + 330 * k, rb.y + 115 * k, { steps: 5 }); await page.mouse.up(); }
  const rq = () => page.evaluate(() => new Promise(r => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => { const g = q.result.transaction('assessments').objectStore('assessments').getAll(); g.onsuccess = () => r(g.result.find(a => a.title === 'Reprint Quiz')); }; }));
  const [rp1] = await Promise.all([page.waitForEvent('download'), page.click('#dlBtn')]);
  const print1 = fs.readFileSync(await rp1.path());
  await page.waitForTimeout(600);
  const before1 = (await rq()).copies.filter(c => c.name).map(c => c.name + '=' + c.code).join();
  await page.selectOption('#classSel', ''); await page.waitForTimeout(200); await page.selectOption('#classSel', 'c0'); await page.waitForTimeout(600);
  const after1 = (await rq()).copies.filter(c => c.name).map(c => c.name + '=' + c.code).join();
  check('a class chosen again keeps the printed codes', before1 === after1 && before1.length > 0, { before1, after1 });
  // Make Ada's code change anyway (as an older version could), print again, then scan page 1 of the new print
  // with pages 2 and 3 of the old one: the paper a student actually handed in after the stacks got mixed.
  await page.evaluate(() => new Promise(res => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => {
    const st = q.result.transaction('assessments', 'readwrite').objectStore('assessments'), g = st.getAll();
    g.onsuccess = () => { const a = g.result.find(x => x.title === 'Reprint Quiz'); a.copies.find(c => c.name === 'Ada Lovelace').code = 'KKKKK'; st.put(a).onsuccess = () => res(); }; }; }));
  await page.reload(); await page.waitForTimeout(600);
  await page.selectOption('#asmSel', { index: (await page.$$eval('#asmSel option', os => os.findIndex(o => o.textContent.startsWith('Reprint Quiz')))) }); await page.waitForTimeout(600);
  const [rp2] = await Promise.all([page.waitForEvent('download'), page.click('#dlBtn')]);
  const print2 = fs.readFileSync(await rp2.path());
  const mixB64 = await page.evaluate(async ({ a, b }) => {
    const load = s => pdfjsLib.getDocument({ data: Uint8Array.from(atob(s), c => c.charCodeAt(0)) }).promise;
    const [d1, d2] = [await load(a), await load(b)], out = await PDFLib.PDFDocument.create();
    for (const [doc, n] of [[d2, 1], [d1, 2], [d1, 3]]){
      const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 150 / 72 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); await pg.render({ canvasContext: x, viewport: vp }).promise;
      const im = await out.embedJpg(await new Promise(r => c.toBlob(bl => bl.arrayBuffer().then(r), 'image/jpeg', 0.8)));
      const p = out.addPage([c.width * 72 / 150, c.height * 72 / 150]); p.drawImage(im, { x: 0, y: 0, width: p.getWidth(), height: p.getHeight() });
    }
    const bytes = await out.save(); let t = ''; bytes.forEach(ch => t += String.fromCharCode(ch)); return btoa(t);
  }, { a: print1.toString('base64'), b: print2.toString('base64') });
  const mixPdf = path.join(tmp, 'mixed-printings.pdf'); fs.writeFileSync(mixPdf, Buffer.from(mixB64, 'base64'));
  await page.click('#views button[data-v=scans]');
  await page.setInputFiles('#scanFile', mixPdf);
  await page.waitForFunction(() => /Read the code on 3 of 3/.test(document.querySelector('#scanStatus').textContent), null, { timeout: 60000 });
  await page.waitForTimeout(400);
  const adaRows = await page.$$eval('.ctable tbody tr', trs => trs.filter(tr => tr.textContent.includes('Ada Lovelace')).map(tr => tr.textContent));
  check('a paper from two printings is joined into one copy', adaRows.length === 1 && (await page.textContent('#toasts')).includes('two printings'), adaRows);
  const rqa = await rq();
  check('the joined pages sit on the current copy', rqa.scanPages.filter(p => (p.fix && p.fix.code) === 'KKKKK' || (!p.fix && p.code === 'KKKKK')).length === 3, rqa.scanPages.map(p => p.code + '>' + JSON.stringify(p.fix || '')));
  // Marked on paper: box just the total, then read each student's written mark while typing it in.
  await page.click('#views button[data-v=mark]'); await page.click('#markMode button[data-v=box]'); await page.waitForSelector('.sheet img[src]');
  page.once('dialog', d => d.accept('20'));
  await page.click('#qTotal'); await page.waitForTimeout(200);
  { const tb = await page.locator('.sheet').boundingBox(), k = tb.width / 612;
    await page.mouse.move(tb.x + 50 * k, tb.y + 45 * k); await page.mouse.down(); await page.mouse.move(tb.x + 330 * k, tb.y + 85 * k, { steps: 5 }); await page.mouse.up(); }
  await page.waitForTimeout(300);
  await page.waitForTimeout(300);
  check('overall mark: one Total question out of 20, boxed', (await rq()).items.length === 1 && (await rq()).items[0].label === 'Total' && (await rq()).items[0].max === 20 && (await rq()).versions[0].boxes.length === 1, (await rq()).items);
  await page.click('#views button[data-v=results]'); await page.click('#resMode button[data-v=one]');
  if ((await page.getAttribute('#typeBtn', 'aria-pressed')) !== 'true') await page.click('#typeBtn');
  await page.waitForFunction(() => { const im = document.querySelector('#resView img.tcrop'); return im && im.complete && im.naturalWidth > 0; }, null, { timeout: 30000 });
  check('overall mark: the written mark shows beside the box to type in', (await page.$$('#resView tbody tr')).length === 6 && (await page.$$('#resView img.tcrop')).length === 1, await page.$$eval('#resView tbody tr', trs => trs.map(t => t.textContent)));
  await page.locator('#resView tbody tr').nth(0).locator('input.tm').fill('17'); await page.locator('#resView tbody tr').nth(0).locator('input.tm').press('Enter');
  check('overall mark: typed total gives the score', (await page.textContent('#resView tbody tr:nth-child(1) td.sc')) === '17 / 20');
  await shot('overall-mark');
  await page.click('#typeBtn');
  // ...or the 1–4 grade written on the paper.
  await page.click('#views button[data-v=mark]'); await page.click('#markMode button[data-v=box]'); await page.waitForSelector('.sheet img[src]');
  await page.click('#qGradeBox');
  check('grade box: the grade becomes a 1–4 by hand', (await rq()).grade.mode === 'hand' || await page.evaluate(() => document.getElementById('mMsg').textContent.includes('1–4 grade')));
  { const tb = await page.locator('.sheet').boundingBox(), k = tb.width / 612;
    await page.mouse.move(tb.x + 50 * k, tb.y + 100 * k); await page.mouse.down(); await page.mouse.move(tb.x + 340 * k, tb.y + 125 * k, { steps: 5 }); await page.mouse.up(); }
  await page.waitForTimeout(500);
  check('grade box: drawn and kept apart from the questions', !!(await rq()).versions[0].gradeBox && (await rq()).versions[0].boxes.length === 1 && (await page.$$('.qb.grade')).length === 1);
  await page.click('#markMode button[data-v=mark]');
  await page.selectOption('#mkQ', { label: 'Overall grade (1–4)' });
  await page.waitForFunction(() => { const im = document.querySelector('.mk-row img.gcrop'); return im && im.complete && im.naturalWidth > 0; }, null, { timeout: 30000 });
  check('grade box: the Mark tab shows the written grade', (await page.$$('.mk-row img.gcrop')).length === 1);
  await page.click('#views button[data-v=results]'); await page.click('#typeBtn');
  await page.waitForFunction(() => document.querySelectorAll('#resView img.tcrop').length === 2 && [...document.querySelectorAll('#resView img.tcrop')].every(i => i.complete && i.naturalWidth > 0), null, { timeout: 30000 });
  await page.selectOption('#resView tbody tr:nth-child(1) select.gsel', '3'); await page.waitForTimeout(700);
  check('grade box: read and picked in Type in marks', (await rq()).levels && Object.values((await rq()).levels).includes(3));
  await shot('grade-box');
  // A student has one paper: once a copy of theirs is scanned, their other copies drop out of the list, and a mark
  // typed on one of those moves to the scanned copy.
  await page.click('#typeBtn'); await page.waitForTimeout(700);
  await page.evaluate(() => new Promise(res => { const q = indexedDB.open('teachingtools-assessment-tracker'); q.onsuccess = () => {
    const st = q.result.transaction('assessments', 'readwrite').objectStore('assessments'), g = st.getAll();
    g.onsuccess = () => { const a = g.result.find(x => x.title === 'Reprint Quiz'), ada = a.copies.find(c => c.name === 'Ada Lovelace'), ben = a.copies.find(c => c.name === 'Ben Carter');
      ada.code = 'ZZZZZ'; a.marks[a.items[0].id].ZZZZZ = 5; a.levels.ZZZZZ = 2; delete a.levels.KKKKK; a.marks[a.items[0].id][ben.code] = 9; st.put(a).onsuccess = () => res(); }; }; }));
  await page.reload(); await page.waitForTimeout(600);
  await page.selectOption('#asmSel', { index: (await page.$$eval('#asmSel option', os => os.findIndex(o => o.textContent.startsWith('Reprint Quiz')))) }); await page.waitForTimeout(600);
  await page.click('#views button[data-v=results]'); await page.click('#resMode button[data-v=one]'); await page.click('#typeBtn'); await page.waitForTimeout(800);
  const adaType = await page.$$eval('#resView tbody tr', trs => trs.filter(tr => tr.textContent.includes('Ada Lovelace')).map(tr => tr.dataset.code));
  const rqd = await rq();
  check('one row per student once their paper is scanned', adaType.join() === 'KKKKK', adaType);
  check('a mark typed on the other copy moves to the scanned one, unless it has its own', rqd.marks[rqd.items[0].id].KKKKK === 17 && rqd.marks[rqd.items[0].id].ZZZZZ == null && rqd.levels.KKKKK === 2 && rqd.levels.ZZZZZ == null, { m: rqd.marks, l: rqd.levels });
  check('students with no scan keep their own row', (await page.$$eval('#resView tbody tr', trs => trs.filter(tr => tr.textContent.includes('Ben Carter')).length)) === 1);
  await page.click('#typeBtn');
  await page.click('#views button[data-v=print]'); await page.waitForTimeout(300);

  // ---- Type in marks for tests marked on paper: no PDF, no scans.
  await page.click('#newBtn'); await page.waitForTimeout(300);
  await page.fill('#title', 'Paper Quiz'); await page.selectOption('#classSel', 'c0'); await page.waitForTimeout(200);
  await page.click('#views button[data-v=results]'); await page.click('#resMode button[data-v=one]');
  check('type-in button on this assessment', await page.isVisible('#typeBtn'));
  await page.click('#typeBtn');
  check('type in: every student listed, no questions yet', (await page.$$('#resView tbody tr')).length === 6 && (await page.textContent('#resView tbody')).includes('Spare') && (await page.textContent('#resView')).includes('No questions yet'));
  const answers = ['Q1', '1', 'Q2', '5']; const onDlg = d => d.accept(answers.shift()); page.on('dialog', onDlg);
  await page.click('#typeAddQ'); await page.waitForTimeout(150); await page.click('#typeAddQ'); await page.waitForTimeout(150);
  page.off('dialog', onDlg);
  check('type in: questions added without boxes', (await page.$$eval('#resView thead th', ths => ths.map(t => t.textContent))).join('|').includes('Q1✓ / ✗|Q2/ 5'));
  const tin = (q, row) => page.locator('#resView tbody tr').nth(row).locator('input.tm').nth(q);
  await tin(0, 0).fill('y'); await tin(0, 0).press('Enter');
  check('type in: Enter goes to the next student', await tin(0, 1).evaluate(e => e === document.activeElement));
  await page.keyboard.type('n'); await page.keyboard.press('Enter');
  await tin(1, 0).fill('3.5'); await tin(1, 0).press('Tab');
  await tin(1, 1).fill('7'); await tin(1, 1).press('Tab');
  check('type in: a mark over the points is refused', await tin(1, 1).evaluate(e => e.classList.contains('bad')) && (await page.textContent('#toasts')).includes('0 to 5'));
  await tin(1, 1).fill('2'); await tin(1, 1).press('Tab');
  const scs = await page.$$eval('#resView tbody td.sc', ts => ts.map(t => t.textContent));
  check('type in: the score adds up as you go', scs[0] === '4.5 / 6' && scs[1] === '2 / 6' && scs[2] === '·', scs);
  check('type in: ✓ and ✗ shown', (await tin(0, 0).inputValue()) === '✓' && (await tin(0, 1).inputValue()) === '✗');
  await page.selectOption('#gradeMode', 'hand');
  await page.selectOption('#resView tbody tr:nth-child(1) select.gsel', '3');
  await shot('type-in');
  await page.click('#typeBtn');
  const typedRows = await page.$$eval('#resView tbody tr', trs => trs.map(tr => [...tr.cells].map(td => td.textContent).join('|')));
  check('typed marks and grade show in the results', typedRows.length === 2 && typedRows[0].startsWith('1|Ada Lovelace|✓|3.5|4.5 / 6|75%') && (await page.inputValue('#resView tbody tr:nth-child(1) select.gsel')) === '3', typedRows);
  await page.click('#resMode button[data-v=year]');
  check('typed marks count in the year', (await page.$$eval('#resView thead th', ths => ths.map(t => t.textContent))).some(t => t.startsWith('Paper Quiz')));
  await page.click('#resMode button[data-v=one]');

  // ---- Delete a whole assessment from the header; an older backup doesn't bring it back.
  await page.selectOption('#asmSel', { index: (await page.$$eval('#asmSel option', os => os.findIndex(o => o.textContent.startsWith('Old Quiz')))) });
  await page.waitForTimeout(500); await page.click('#views button[data-v=results]'); await page.waitForTimeout(300);
  check('delete button in the header on any tab', await page.isVisible('#delBtn'));
  page.once('dialog', d => { check('delete asks first and warns about backups', d.message().includes('Old Quiz') && d.message().includes('older backup'), d.message()); d.accept(); });
  await page.click('#delBtn'); await page.waitForTimeout(800);
  check('deleted assessment is gone', !(await page.$$eval('#asmSel option', os => os.some(o => o.textContent.startsWith('Old Quiz')))));
  page.once('dialog', d => { errors.push('unexpected dialog ' + d.message()); d.dismiss(); });
  await page.setInputFiles('#bkFile', bkFile); await page.waitForTimeout(800);
  check('an older backup leaves it deleted', (await page.textContent('#toasts')).includes('stays deleted') && !(await page.$$eval('#asmSel option', os => os.some(o => o.textContent.startsWith('Old Quiz')))), await page.textContent('#toasts'));

  check('no errors', !errors.length, errors);
  check('no network requests', !external.length, external);
  await browser.close();
  if (!process.env.KEEP) fs.rmSync(tmp, { recursive: true, force: true }); else console.log('kept', tmp);
  console.log(passed + ' passed, ' + fails.length + ' failed');
  if (fails.length){ fails.forEach(f => console.log(' - ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
