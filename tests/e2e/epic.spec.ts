import { _electron, expect, test as base, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AMAZON_TEST_KEY, FakeAmazon, PRODUCT } from '../fixtures/amazon-server';
import { FakeGog } from '../fixtures/gog-server';

const HEADLESS = ['--ozone-platform=headless', '--ozone-override-screen-size=1280,800'];
// A real 8x8 picture, so the app has something to decode and crop.
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mMwmHAAK2IYWhIAXvNgASzR+iMAAAAASUVORK5CYII=', 'base64');
const good = 'a'.repeat(32);
const test = base.extend<{ code: string; epic: { app: ElectronApplication; page: Page; root: string; env: Record<string, string>; gog: FakeGog } }>({
  code: [good, { option: true }],
  epic: async ({ code }, use) => {
    const root = await mkdtemp(join(tmpdir(), 'el-epic-'));
    const gog = new FakeGog();
    const amazon = new FakeAmazon();
    const server = createServer(async (request, response) => {
      if ((await gog.handle(request, response)) || (await amazon.handle(request, response))) return;
      if (request.url?.includes('.png')) return response.setHeader('content-type', 'image/png').end(picture);
      if (request.url === '/redirect') return response.setHeader('content-type', 'application/json').end(JSON.stringify({ authorizationCode: code }));
      response.setHeader('content-type', 'text/html').end('<title>Fake Epic</title><input autofocus><a href="/redirect">Log in</a>');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const env = { ...process.env } as Record<string, string>;
    delete env['EVERYLAUNCHER_DEMO_STATE'];
    await mkdir(join(root, 'steam/config'), { recursive: true });
    await mkdir(join(root, 'steam/userdata/1/config'), { recursive: true });
    await writeFile(join(root, 'steam/config/loginusers.vdf'), '"users"{"76561197960265729"{"timestamp" "5"}}');
    Object.assign(env, {
        EVERYLAUNCHER_TEST_APPIMAGE: '/apps/EveryLauncher.AppImage',
        EVERYLAUNCHER_DATA_DIR: join(root, 'data'),
        EVERYLAUNCHER_GAMES_DIR: join(root, 'games'),
        EVERYLAUNCHER_STEAM_ROOT: join(root, 'steam'),
        EVERYLAUNCHER_TEST_LEGENDARY: resolve('tests/fixtures/fake-legendary.py'),
        EVERYLAUNCHER_TEST_GOGDL: resolve('tests/fixtures/fake-gogdl.py'),
        EVERYLAUNCHER_TEST_UMU: resolve('tests/fixtures/fake-umu.py'),
        EVERYLAUNCHER_TEST_AMAZON_KEY: AMAZON_TEST_KEY,
        EVERYLAUNCHER_TEST_LOGIN: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    });
    const app = await _electron.launch({ args: [...HEADLESS, '.'], env });
    const page = await app.firstWindow();
    await use({ app, page, root, env, gog });
    await app.close().catch(() => {});
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  },
});

/** Capturing can fail while the computer is busy; that says nothing about the app. */
const shot = (page: Page, name: string) => expect(() => page.screenshot({ path: `test-results/shots/${name}.png` })).toPass({ timeout: 10_000 });

async function openLogin(app: ElectronApplication, page: Page): Promise<Page> {
  await expect(page.getByRole('button', { name: 'Go to Stores' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeFocused();
  const opened = app.waitForEvent('window');
  await page.keyboard.press('Enter');
  const login = await opened;
  await expect(login.getByRole('link', { name: 'Log in' })).toBeVisible();
  return login;
}

test('signs in through the store page and shows the library', async ({ epic: { app, page, root, env } }) => {
  const login = await openLogin(app, page);
  expect(await login.evaluate(() => [typeof (globalThis as never)['everylauncher'], typeof (globalThis as never)['require'], innerWidth, innerHeight]))
    .toEqual(['undefined', 'undefined', 1280, 640]);
  await login.getByRole('link', { name: 'Log in' }).click();
  await expect(page.getByRole('region', { name: 'Epic Games' })).toContainText('Ready');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('q');
  await expect(page.locator('[data-game]')).toHaveCount(2);
  await expect.poll(() => page.locator('[data-game="epic:abc"] img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(8);
  await shot(page, 'epic-covers');
  await page.keyboard.press('Enter');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
  await expect(button('Install')).toBeFocused();
  // Its page: description, facts, and screenshots that open full screen.
  await expect(page.getByText('A test game about testing.')).toBeVisible();
  await expect(page.locator('dl')).toContainText('Test Studio');
  await expect(page.locator('dl')).toContainText('1 February 2020');
  await expect.poll(() => page.locator('.hero img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(8); // the store's own picture
  await expect(button('Install')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(button('Screenshot 1')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect(button('Screenshot 6')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  const viewer = page.getByRole('dialog', { name: 'Apple Test screenshots' });
  await expect(viewer.getByRole('button', { name: /^Screenshot 2 of 6/ })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const third = viewer.getByRole('button', { name: /^Screenshot 3 of 6/ });
  await expect(third).toBeFocused();
  expect((await third.boundingBox())!.x).toBe(0);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(button('Screenshot 2')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(button('Install')).toBeFocused();
  expect(await page.locator('dialog [data-scroll]').evaluate((el) => el.scrollTop)).toBe(0);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Install Apple Test?' })).toContainText('Download: 1 MB. Space needed: 3 MB.');
  await expect(button(/Internal storage/)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Cancel install')).toBeFocused();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(button('Resume install')).toBeVisible();
  await button('Delete partial download').focus();
  await page.keyboard.press('Enter');
  await expect(button('Install')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button(/Internal storage/)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Play')).toBeFocused({ timeout: 10_000 });
  await page.keyboard.press('Enter');
  await expect(button('Stop game')).toBeFocused();
  await shot(page, 'epic-playing');
  await page.keyboard.press('Enter');
  await expect(button('Keep playing')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button('Stop game')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Keep playing')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(button('Play')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(button('Add to Steam')).toBeFocused();
  await shot(page, 'epic-add');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toContainText('now in your Steam library: artwork saved');
  const grid = join(root, 'steam/userdata/1/config/grid');
  expect((await readdir(grid)).map((f) => f.replace(/^\d+/, '')).sort()).toEqual(['.jpg', '_hero.jpg', 'p.jpg']);
  await expect(button('Update Steam artwork')).toBeVisible();
  await expect(button('Add to Steam')).toHaveCount(0);
  await expect(page.getByText('· In Steam')).toBeVisible();
  expect((await readFile(join(root, 'steam/userdata/1/config/shortcuts.vdf'))).toString('latin1')).toContain('--run epic:abc');

  // Start it the way its Steam shortcut does, next to the running app.
  const game = join(root, 'games/Epic/Apple Test');
  await rm(join(game, 'launched.json'));
  const direct = await _electron.launch({ args: [...HEADLESS, '.', '--run', 'epic:abc'], env });
  const closed = direct.waitForEvent('close');
  await expect.poll(() => readFile(join(game, 'launched.json'), 'utf8').catch(() => '')).toContain('-one');
  expect(direct.windows()).toHaveLength(0);
  await writeFile(join(game, 'quit'), '');
  await closed;

  // Steam's own "Exit game" ends our process, which has to take the game with it.
  await rm(join(game, 'quit'));
  await rm(join(game, 'launched.json'));
  await rm(join(game, 'stopped'), { force: true });
  const exited = await _electron.launch({ args: [...HEADLESS, '.', '--run', 'epic:abc'], env });
  await expect.poll(() => readFile(join(game, 'launched.json'), 'utf8').catch(() => '')).toContain('-one');
  exited.process().kill('SIGTERM');
  await expect.poll(() => readFile(join(game, 'stopped')).then(() => true, () => false)).toBe(true);

  // A newer version appears the next time the library is refreshed.
  await writeFile(join(root, 'data/epic/latest'), '2');
  await page.evaluate(() => window.everylauncher.library.refresh());
  // The page shows it after the next activity, such as playing once.
  await rm(join(game, 'launched.json'));
  await button('Play').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => readFile(join(game, 'launched.json')).then(() => true, () => false)).toBe(true);
  await writeFile(join(game, 'quit'), '');
  await expect(page.getByText('· Update available')).toBeVisible();
  await button('Update').focus();
  await page.keyboard.press('Enter');
  await expect(button('Cancel update')).toBeFocused();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByText('An update was interrupted.')).toBeVisible();
  await shot(page, 'epic-update');
  await button('Finish update').focus();
  await page.keyboard.press('Enter');
  await expect(button('Play')).toBeVisible({ timeout: 10_000 });
  await expect(button('Update')).toHaveCount(0);

  await button('Uninstall').focus();
  await expect(button('Uninstall')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Cancel')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(button('Install')).toBeVisible();

  // Its shortcut can still be removed. Steam is not running here, so that happens at once.
  // Where the focus is now depends on how long uninstalling took.
  await button('Install').focus();
  await page.keyboard.press('ArrowRight');
  await expect(button('Remove from Steam')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Cancel')).toBeFocused();
  await shot(page, 'epic-remove-shortcut');
  // While Steam runs, it offers to restart the device.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('steam:removeShortcut');
    ipcMain.handle('steam:removeShortcut', () => ({ ok: true, data: { removed: 0, waiting: 1, restartHelps: true } }));
  });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(button('Later')).toBeFocused();
  await shot(page, 'epic-restart');
  await page.keyboard.press('ArrowRight');
  await expect(button('Restart now')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button('Later')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Settings offers the same for every game that is no longer installed.
  await page.keyboard.press('q');
  await button('Preview Steam shortcuts').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('For games that are not installed: Apple Test.')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(button('Remove these from Steam')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toContainText('Removed 1 shortcut from Steam');
  await expect(button('Remove these from Steam')).toHaveCount(0);
  expect((await readFile(join(root, 'steam/userdata/1/config/shortcuts.vdf'))).toString('latin1')).not.toContain('epic');
  expect(await readdir(grid)).toEqual([]);
});

test('offers another try when a description cannot be loaded', async ({ epic: { app, page, gog } }) => {
  const login = await openLogin(app, page);
  await login.getByRole('link', { name: 'Log in' }).click();
  await expect(page.getByRole('region', { name: 'Epic Games' })).toContainText('Ready');
  gog.refuseDetails = 3;
  await page.keyboard.press('q');
  await page.locator('[data-game="epic:abc"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Loading the description')).toBeVisible();
  const again = page.getByRole('button', { name: 'Try again' });
  await expect(again).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(again).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('A test game about testing.')).toBeVisible();
  await expect(page.locator('dialog :focus')).toHaveCount(1);
});

test('Escape in the store page cancels', async ({ epic: { app, page } }) => {
  await openLogin(app, page);
  // A native key event: Playwright's own keyboard skips Electron's before-input-event.
  await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().find((c) => c.getURL().endsWith('/login'))!.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeFocused();
});

test('gamepad B cancels while the store page has focus, and A does not', async ({ epic: { app, page } }) => {
  await openLogin(app, page);
  const tap = (button: number) =>
    page.evaluate(async (n) => {
      const wait = () => new Promise((r) => setTimeout(r, 60));
      let down = false;
      const pad = { axes: [0, 0], get buttons() { return Array.from({ length: 17 }, (_, i) => ({ pressed: down && i === n })); } };
      navigator.getGamepads = () => [pad as unknown as Gamepad];
      document.hasFocus = () => false;
      await wait(); down = true; await wait(); down = false; await wait();
    }, button);
  await tap(0);
  await expect(page.getByRole('dialog')).toBeVisible();
  await tap(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test.describe('rejected sign-in', () => {
  test.use({ code: 'b'.repeat(32) });
  test('explains the problem and allows another try', async ({ epic: { app, page } }) => {
    const login = await openLogin(app, page);
    await login.getByRole('link', { name: 'Log in' }).click();
    await expect(page.getByRole('alert')).toContainText('did not accept');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test('explains why a game started from Steam cannot run', async ({ epic: { env } }) => {
  const app = await _electron.launch({ args: [...HEADLESS, '.', '--run', 'epic:gone'], env });
  const page = await app.firstWindow();
  await expect(page.getByRole('dialog')).toContainText('That game is not installed.');
  await expect(page.getByRole('button', { name: 'Close' })).toBeFocused();
  await shot(page, 'run-failed');
  const closed = app.waitForEvent('close');
  await page.keyboard.press('Escape').catch(() => {}); // the window is gone before the key is released
  await closed;
});

test('asks which save to keep, in the app and when started from Steam', async ({ epic: { app, page, root, env } }) => {
  const login = await openLogin(app, page);
  await login.getByRole('link', { name: 'Log in' }).click();
  await expect(page.getByRole('region', { name: 'Epic Games' })).toContainText('Ready');
  await page.evaluate(() => window.everylauncher.games.install({ ref: { store: 'epic', id: 'abc' }, location: 'internal' }));
  await expect.poll(() => readFile(join(root, 'data/epic/installed.json'), 'utf8').catch(() => '')).toContain('abc');
  const device = join(root, 'data/prefixes/epic/abc/drive_c/users/steamuser/AppData/LocalLow/Apple/test');
  const cloud = join(root, 'data/epic/cloud/abc');
  await mkdir(device, { recursive: true });
  await mkdir(join(cloud, '2020.01.01-00.00.00'), { recursive: true });
  await writeFile(join(device, 'slot1.sav'), 'mine');
  await writeFile(join(cloud, '2020.01.01-00.00.00/slot1.sav'), 'theirs');
  const game = join(root, 'games/Epic/Apple Test');
  const launched = () => readFile(join(game, 'launched.json')).then(() => true, () => false);

  await page.keyboard.press('q');
  await page.locator('[data-game="epic:abc"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('· Cloud saves')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  const question = page.getByRole('dialog', { name: 'Which Apple Test save do you want to keep?' });
  await expect(question.getByRole('button', { name: 'Do not play' })).toBeFocused();
  for (const name of [/Play without syncing/, /Use the cloud save/, /Keep the save on this device/]) {
    await page.keyboard.press('ArrowUp');
    await expect(question.getByRole('button', { name })).toBeFocused();
  }
  await shot(page, 'epic-save-question');
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  expect(await launched()).toBe(false);

  const direct = await _electron.launch({ args: [...HEADLESS, '.', '--run', 'epic:abc'], env });
  const closed = direct.waitForEvent('close');
  const asked = await direct.firstWindow();
  await expect(asked.getByRole('button', { name: 'Do not play' })).toBeFocused();
  await shot(asked, 'run-save-question');
  await asked.keyboard.press('ArrowUp');
  await asked.keyboard.press('ArrowUp');
  await expect(asked.getByRole('button', { name: /Use the cloud save/ })).toBeFocused();
  await asked.keyboard.press('Enter').catch(() => {}); // the window closes at once
  await expect.poll(launched).toBe(true);
  expect(direct.windows()).toHaveLength(0);
  expect(await readFile(join(device, 'slot1.sav'), 'utf8')).toBe('theirs');
  await writeFile(join(device, 'slot1.sav'), 'progress');
  await writeFile(join(game, 'quit'), '');
  await closed;
  const versions = (await readdir(cloud)).sort();
  expect(versions).toHaveLength(2);
  expect(await readFile(join(cloud, versions[1]!, 'slot1.sav'), 'utf8')).toBe('progress');

  // Playing from the app syncs by itself afterwards.
  await rm(join(game, 'launched.json'));
  await rm(join(game, 'quit'));
  await page.getByRole('button', { name: 'Play', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(launched).toBe(true);
  await writeFile(join(device, 'slot1.sav'), 'more');
  await writeFile(join(game, 'quit'), '');
  await expect(page.getByRole('status')).toContainText('save sync finished');
  const last = (await readdir(cloud)).sort().at(-1)!;
  expect(await readFile(join(cloud, last, 'slot1.sav'), 'utf8')).toBe('more');

  // Going back to an earlier save, with only the keyboard.
  const open = page.getByRole('button', { name: 'Save backups' });
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeFocused();
  for (let i = 0; i < 8 && !(await open.evaluate((button) => button === document.activeElement)); i++) {
    await page.keyboard.press(i < 4 ? 'ArrowRight' : 'ArrowDown');
  }
  await expect(open).toBeFocused();
  await page.keyboard.press('Enter');
  const list = page.getByRole('dialog', { name: 'Apple Test save backups' });
  const copies = list.getByRole('button', { name: /Copied when you played|Was on this device/ });
  await expect(copies).toHaveCount(3); // `progress`, `theirs` and `mine`, but not the one in use
  await expect(copies.first()).toBeFocused();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('button', { name: 'Back' })).toBeFocused();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
  await shot(page, 'epic-save-backups');
  await page.keyboard.press('Enter');
  const sure = page.getByRole('dialog', { name: 'Restore this save?' });
  await expect(sure.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await shot(page, 'epic-save-restore');
  await page.keyboard.press('Escape');
  await expect(sure).toHaveCount(0);
  await expect(copies.first()).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toContainText('save restore finished');
  await expect(list).toHaveCount(0);
  expect(await readFile(join(device, 'slot1.sav'), 'utf8')).toBe('progress');
  const restored = (await readdir(cloud)).sort().at(-1)!;
  expect(await readFile(join(cloud, restored, 'slot1.sav'), 'utf8')).toBe('progress');
});

test('installs, finishes and removes add-ons with the keyboard', async ({ epic: { app, page, root } }) => {
  await mkdir(join(root, 'data/epic'), { recursive: true });
  await writeFile(join(root, 'data/epic/add-ons'), '');
  const login = await openLogin(app, page);
  await login.getByRole('link', { name: 'Log in' }).click();
  await expect(page.getByRole('region', { name: 'Epic Games' })).toContainText('Ready');
  await page.keyboard.press('q');
  await page.locator('[data-game="epic:abc"]').focus();
  await page.keyboard.press('Enter');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
  await expect(button('Install')).toBeFocused();
  await page.keyboard.press('Enter');
  const prompt = page.getByRole('dialog', { name: 'Install Apple Test?' });
  await expect(prompt).toContainText('Download: 3 MB. Space needed: 9 MB.');
  await expect(button(/Internal storage/)).toBeFocused();
  await shot(page, 'epic-install-add-ons');
  await page.keyboard.press('ArrowUp');
  const choice = page.getByRole('switch');
  await expect(choice).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(prompt).toContainText('Download: 1 MB. Space needed: 3 MB.');
  await expect(choice).toHaveText('2 add-ons (2 MB): not included');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(button('Play')).toBeFocused({ timeout: 10_000 });

  await page.keyboard.press('ArrowRight');
  await expect(button('Add-ons')).toBeFocused();
  await page.keyboard.press('Enter');
  const list = page.getByRole('dialog', { name: 'Apple Test add-ons' });
  await expect(button('Install all 2 (2 MB)')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(button(/^Apple Extra Levels/)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(button('Back')).toBeFocused();
  await shot(page, 'epic-add-ons');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(list).toHaveCount(0);
  await expect(button('Cancel add-on install')).toBeFocused();
  await expect(page.getByRole('progressbar', { name: 'Add-on 1 of 2' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByText('An add-on was not finished.')).toBeVisible();
  await expect(button('Play')).toHaveCount(0);
  await expect(button('Delete unfinished add-on')).toBeVisible();
  await shot(page, 'epic-add-on-unfinished');
  await button('Finish add-ons').focus();
  await page.keyboard.press('Enter');
  await expect(button('Play')).toBeVisible({ timeout: 10_000 });

  await button('Add-ons').focus();
  await page.keyboard.press('Enter');
  await expect(button(/^Apple Extra Levels.*Installed/)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Cancel')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toContainText('add-on removal finished');
  await expect(list).toHaveCount(0);
  expect(await readdir(join(root, 'games/Epic/Apple Test/DLC'))).toEqual(['extra2']);
  await expect(page.locator(':focus')).toHaveCount(1);
});

test('signs in to GOG, installs and starts a game', async ({ epic: { app, page, root } }) => {
  await expect(page.getByRole('button', { name: 'Go to Stores' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeFocused();
  const region = page.getByRole('region', { name: 'GOG' });
  await page.keyboard.press('ArrowDown');
  await shot(page, 'stores');
  await expect(region.getByRole('button', { name: 'Sign in' })).toBeFocused();
  const opened = app.waitForEvent('window');
  await page.keyboard.press('Enter');
  const login = await opened;
  // GOG's human check rejects a browser that hides what it is.
  expect(await login.evaluate(() => navigator.userAgent)).toContain('Electron/');
  await login.getByRole('link', { name: 'Log in' }).click();
  await expect(region).toContainText('Ready');
  await page.keyboard.press('q');
  await expect(page.locator('[data-game]')).toHaveCount(2);
  await expect.poll(() => page.locator('[data-game="gog:7"] img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(8);
  await page.locator('[data-game="gog:7"]').focus();
  await page.keyboard.press('Enter');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
  await expect(button('Install')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button(/Internal storage/)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Play')).toBeFocused({ timeout: 10_000 });
  await expect(page.getByText('· Cloud saves')).toBeVisible();
  await page.keyboard.press('Enter');
  const bin = join(root, 'games/GOG/Gog Test/Bin');
  await expect.poll(() => readFile(join(bin, 'launched.json'), 'utf8').catch(() => '')).toContain('my file.conf');
  await writeFile(join(bin, 'quit'), '');
  await expect(page.getByRole('status')).toContainText('save sync finished');
});

test('signs in to Amazon, installs and starts a game', async ({ epic: { app, page, root } }) => {
  await expect(page.getByRole('button', { name: 'Go to Stores' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeFocused();
  const region = page.getByRole('region', { name: 'Amazon Games' });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(region.getByRole('button', { name: 'Sign in' })).toBeFocused();
  await shot(page, 'stores-amazon');
  const opened = app.waitForEvent('window');
  await page.keyboard.press('Enter');
  await (await opened).getByRole('link', { name: 'Log in' }).click();
  await expect(region).toContainText('Ready');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('q');
  const card = page.locator(`[data-game="amazon:${PRODUCT}"]`);
  await expect.poll(() => card.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(8);
  await card.focus();
  await page.keyboard.press('Enter');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
  await expect(button('Install')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button(/Internal storage/)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Play')).toBeFocused({ timeout: 10_000 });
  await expect(page.getByText('· Cloud saves')).toHaveCount(0);
  await page.keyboard.press('Enter');
  const bin = join(root, 'games/Amazon/Amazon Test/Bin');
  await expect.poll(() => readFile(join(bin, 'launched.json'), 'utf8').catch(() => '')).toContain('Game.exe');
  await writeFile(join(bin, 'quit'), '');
  await expect(button('Play')).toBeFocused();
});
