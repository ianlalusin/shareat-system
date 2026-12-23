import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';

const CARDS = [
  { file: 'barkada-bundle', photo: 'barkada.jpg', title: 'Barkada Bundle', price: '1,998', pax: 'up to 5 pax',
    paxl: 'same price for 3, 4 or 5 diners', facts: ['Unli samgyupsal', 'Free 1.5L Coke', 'Free 1 Kimbap'],
    foot: 'Extra guest ₱398 per head · Dine-in only · Not valid with other promos' },
  { file: 'squad-bundle', photo: 'squad.jpg', title: 'Squad Bundle', price: '3,998', pax: 'up to 10 pax',
    paxl: 'same price for 6 to 10 diners', facts: ['Unli samgyupsal', 'Free 3 × 1.5L Coke', 'Free 2 Kimbap'],
    foot: 'Extra guest ₱398 per head · Dine-in only · Not valid with other promos' },
];

const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const page = await b.newPage({ viewport: { width: 1200, height: 1200 }, deviceScaleFactor: 1 });
const html = readFileSync('card.html', 'utf8');
for (const c of CARDS) {
  await page.goto('file://' + process.cwd() + '/card.html', { waitUntil: 'networkidle' });
  await page.evaluate((c) => {
    document.getElementById('photo').style.backgroundImage = `url(${c.photo})`;
    document.getElementById('title').textContent = c.title;
    document.getElementById('price').textContent = c.price;
    document.getElementById('pax').textContent = c.pax;
    document.getElementById('paxl').textContent = c.paxl;
    document.getElementById('foot').textContent = c.foot;
    document.getElementById('facts').innerHTML = c.facts.map(f => `<span class="fact"><span class="dot"></span>${f}</span>`).join('');
  }, c);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  const png = await page.screenshot({ type: 'png' });
  for (const [w, suffix] of [[1200, ''], [800, '-800w'], [480, '-480w']]) {
    await sharp(png).resize(w, w).webp({ quality: 82, effort: 6 }).toFile(`${c.file}${suffix}.webp`);
  }
  console.log('rendered', c.file);
}
await b.close();
