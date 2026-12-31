// Draws the icon and the pictures for Steam: `npx electron packaging/art/render.mjs`
import { app, BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../..');
const [blue, yellow] = ['#6cb6ff', '#ffd33d'];

/** Three games and the one that is about to start. */
const mark = (size) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="${size}" height="${size}">
  <defs>
    <linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8ccaff"/><stop offset="1" stop-color="#3f86e0"/></linearGradient>
    <linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5a9df0"/><stop offset="1" stop-color="#2f62b8"/></linearGradient>
    <linearGradient id="c" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffe06b"/><stop offset="1" stop-color="#ffb82e"/></linearGradient>
  </defs>
  <rect x="8" y="8" width="84" height="84" rx="20" fill="url(#a)"/>
  <rect x="108" y="8" width="84" height="84" rx="20" fill="url(#b)"/>
  <rect x="8" y="108" width="84" height="84" rx="20" fill="url(#b)"/>
  <path d="M120 116 L184 150 L120 184 Z" fill="url(#c)" stroke="url(#c)" stroke-width="18" stroke-linejoin="round"/>
</svg>`;
const name = (size) => `<div style="font:700 ${size}px/1 Ubuntu,sans-serif;letter-spacing:-.02em;color:#f2f5f8;white-space:nowrap">Every<span style="color:${blue}">Launcher</span></div>`;
const stores = (size) => `<div style="font:500 ${size}px/1.5 Ubuntu,sans-serif;color:#b3bfcc;text-align:center">All your games in one place</div>`;
const backdrop = `background:radial-gradient(circle at 78% 20%,#24508a 0,transparent 55%),radial-gradient(circle at 12% 95%,#173a66 0,transparent 50%),#0d1117`;
/** Large, faint tiles behind the banner. */
const tiles = (width, height, size, lights = true) => {
  let result = '';
  const step = size * 1.18;
  for (let y = -1, row = 0; y * step < height + size; y++, row++) for (let x = -1; x * step < width + size; x++) {
    const lit = lights && (x * 7 + row * 5) % 11 === 0;
    result += `<rect x="${x * step + (row % 2) * step * 0.5}" y="${y * step}" width="${size}" height="${size}" rx="${size * 0.2}" fill="${lit ? yellow : blue}" opacity="${lit ? 0.16 : 0.03 + ((x * 3 + row * 4 + 21) % 5) * 0.018}"/>`;
  }
  return `<svg style="position:absolute;inset:0" width="${width}" height="${height}"><g transform="rotate(-12 ${width / 2} ${height / 2}) scale(1.15) translate(${-width * 0.06} ${-height * 0.06})">${result}</g></svg>`;
};
const page = (style, content) => `<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden;${style}">${content}</body>`;
const over = (style, content) => `<div style="position:relative;display:flex;align-items:center;${style}">${content}</div>`;

const pictures = {
  'src/shared/icon.png': [512, 512, page('', `<div style="width:480px;height:480px;border-radius:108px;display:flex;align-items:center;justify-content:center;background:linear-gradient(150deg,#22364f,#0d1117)">${mark(330)}</div>`)],
  'src/main/assets/portrait.png': [600, 900, page(backdrop, tiles(600, 900, 150, false) + over('flex-direction:column;gap:64px', mark(300) + `<div>${name(76)}<div style="height:18px"></div>${stores(29)}</div>`))],
  'src/main/assets/wide.png': [920, 430, page(backdrop, tiles(920, 430, 110) + over('gap:48px', mark(190) + `<div>${name(84)}<div style="height:12px"></div><div style="display:flex">${stores(30)}</div></div>`))],
  'src/main/assets/hero.png': [1920, 620, page(backdrop, tiles(1920, 620, 170))],
  'src/main/assets/logo.png': [1000, 260, page('', over('gap:40px', mark(180) + name(104)))],
};

app.on('window-all-closed', () => {}); // more follow
app.commandLine.appendSwitch('force-device-scale-factor', '1');
// Not awaited here: Electron only gets ready once this file has been run.
app.whenReady().then(async () => {
  for (const [file, [width, height, html]] of Object.entries(pictures)) {
    const window = new BrowserWindow({ width, height, useContentSize: true, frame: false });
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>${html}`)}`);
    await new Promise((done) => setTimeout(done, 400));
    const { debugger: page } = window.webContents;
    page.attach();
    await page.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await page.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    const { data } = await page.sendCommand('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
    await writeFile(join(root, file), Buffer.from(data, 'base64'));
    window.destroy();
  }
}).then(() => app.quit(), (error) => {
  console.error(error);
  app.exit(1);
});
