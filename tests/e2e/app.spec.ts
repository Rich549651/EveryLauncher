import { _electron, expect, test as base, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMPTY_SHORTCUTS, mergeShortcuts } from '../../src/main/steam/shortcuts/merge';

interface Launched { app: ElectronApplication; page: Page; root: string; shortcuts: string }

const test = base.extend<{ demoState: string; launched: Launched }>({
  demoState: ['ready', { option: true }],
  launched: async ({ demoState }, use) => {
    const root = await mkdtemp(join(tmpdir(), 'el-e2e-'));
    const steam = join(root, 'steam');
    const shortcuts = join(steam, 'userdata/1/config/shortcuts.vdf');
    await mkdir(join(steam, 'config'), { recursive: true });
    await mkdir(join(steam, 'userdata/1/config'), { recursive: true });
    await mkdir(join(steam, 'userdata/2/config'), { recursive: true });
    // Tied timestamps, so the app has to ask.
    await writeFile(
      join(steam, 'config/loginusers.vdf'),
      '"users"{"76561197960265729"{"PersonaName" "Test One" "timestamp" "5"} "76561197960265730"{"PersonaName" "Test Two" "timestamp" "5"}}',
    );
    const foreign = { name: 'Emulator', exe: '/other/emu', startDir: '/other', launchOptions: '' };
    // Built by hand through our codec in an "other tool" folder.
    const file = mergeShortcuts(EMPTY_SHORTCUTS, { add: [foreign] }, { ledgerIds: new Set(), shimsDir: '/other' }).data;
    await writeFile(shortcuts, file);
    const app = await _electron.launch({
      args: ['--ozone-platform=headless', '--ozone-override-screen-size=1280,800', '.'],
      env: {
        ...(process.env as Record<string, string>),
        EVERYLAUNCHER_DATA_DIR: join(root, 'data'),
        EVERYLAUNCHER_GAMES_DIR: join(root, 'games'),
        EVERYLAUNCHER_STEAM_ROOT: steam,
        EVERYLAUNCHER_DEMO_STATE: demoState,
      },
    });
    const page = await app.firstWindow();
    const problems: string[] = [];
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    page.on('pageerror', (e) => problems.push(e.message));
    await expect(page.getByRole('tab', { name: 'Library' })).toBeVisible();
    await use({ app, page, root, shortcuts });
    await app.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
    expect(problems).toEqual([]);
  },
});

const press = async (page: Page, ...keys: string[]) => {
  for (const key of keys) await page.keyboard.press(key);
};
const focused = (page: Page) => page.locator(':focus');

/**
 * Walks the focus graph with arrow keys only. Every control in the active scope must be
 * reachable from the starting point, and must be able to get back to it.
 */
async function expectAllReachable(page: Page): Promise<number> {
  const setup = () =>
    page.evaluate(() => {
      const dialogs = document.querySelectorAll('dialog[open]');
      const scope = dialogs[dialogs.length - 1] ?? document.body;
      const items = [...scope.querySelectorAll<HTMLElement>('button, input')].filter((el) => el.getClientRects().length);
      items.forEach((el, i) => (el.dataset['walk'] = String(i)));
      return { count: items.length, start: Number((document.activeElement as HTMLElement).dataset['walk']) };
    });
  const { count, start } = await setup();
  const edges = new Map<number, Set<number>>();
  const queue = [start];
  while (queue.length) {
    const from = queue.shift()!;
    if (edges.has(from)) continue;
    const next = new Set<number>();
    edges.set(from, next);
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      await page.evaluate((i) => {
        const el = document.querySelector<HTMLElement>(`[data-walk="${i}"]`)!;
        el.focus({ preventScroll: true });
        el.scrollIntoView({ block: 'nearest' });
      }, from);
      await page.keyboard.press(key);
      const to = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const box = el.getBoundingClientRect();
        const visible = box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight - 64;
        const ring = parseFloat(getComputedStyle(el).outlineWidth) >= 3;
        return { id: Number(el.dataset['walk']), ok: visible && ring };
      });
      expect(to.ok, `focus ${to.id} is on screen with a ring`).toBe(true);
      next.add(to.id);
      queue.push(to.id);
    }
  }
  expect(edges.size, 'controls reached').toBe(count);
  for (const node of edges.keys()) {
    const seen = new Set([node]);
    for (const at of seen) edges.get(at)!.forEach((n) => seen.add(n));
    expect(seen.has(start), `control ${node} can get back`).toBe(true);
  }
  return count;
}

/** For people to look at, not an assertion. Capturing can fail briefly while the machine is busy. */
const shot = (page: Page, name: string) =>
  expect(async () => void (await page.screenshot({ path: `test-results/shots/${name}.png` }))).toPass({ timeout: 10_000 });

test('window is 1280x800 and isolated from Node', async ({ launched: { page } }) => {
  await expect(page.locator('[data-game]')).toHaveCount(24);
  expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([1280, 800]);
  expect(await page.evaluate(() => [typeof (globalThis as never)['require'], typeof (globalThis as never)['process']])).toEqual(['undefined', 'undefined']);
  const bad = await page.evaluate(() => window.everylauncher.games.launch({ ref: { store: 'epic', id: '--evil' } }));
  expect(bad).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
  const sizes = await page.evaluate(() =>
    [...document.querySelectorAll('body *')].filter((el) => el.textContent?.trim() && el.getClientRects().length).map((el) => parseFloat(getComputedStyle(el).fontSize)));
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
});

test('library: every card is reachable', async ({ launched: { page } }) => {
  await expect(page.locator('[data-game]:focus')).toHaveCount(1);
  await shot(page, 'library');
  expect(await expectAllReachable(page)).toBe(28);
});

test('other screens and dialogs: everything is reachable', async ({ launched: { page } }) => {
  await expect(page.locator('[data-game]:focus')).toHaveCount(1);
  await press(page, 'y');
  await expect(page.getByRole('dialog', { name: 'Filter games' })).toBeVisible();
  await expectAllReachable(page);
  await shot(page, 'filter');
  await press(page, 'Escape', 'Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectAllReachable(page);
  await shot(page, 'detail');
  await press(page, 'Escape', 'e');
  await expect(page.getByRole('region', { name: 'EA' })).toBeVisible();
  await expectAllReachable(page);
  await shot(page, 'stores');
  await press(page, 'e');
  await expect(page.getByRole('button', { name: 'Go to Library' })).toBeFocused();
  await expectAllReachable(page);
  await press(page, 'e');
  await expect(page.getByRole('button', { name: 'Test One' })).toBeVisible();
  await expectAllReachable(page);
  await shot(page, 'settings');
  await press(page, 'Escape');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectAllReachable(page);
  await shot(page, 'exit');
});

test('closing a dialog returns focus to where it was', async ({ launched: { page } }) => {
  await expect(page.locator('[data-game]:focus')).toHaveCount(1);
  await press(page, 'ArrowDown', 'ArrowRight');
  const id = await focused(page).getAttribute('data-game');
  await press(page, 'Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await press(page, 'Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await focused(page).getAttribute('data-game')).toBe(id);
});

test('install, cancel, uninstall', async ({ launched: { page } }) => {
  await expect(page.locator('[data-game]:focus')).toHaveCount(1);
  await press(page, 'ArrowRight', 'Enter');
  await expect(page.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
  await press(page, 'Enter');
  await expect(page.getByRole('button', { name: /Internal storage/ })).toBeFocused();
  await expectAllReachable(page);
  await shot(page, 'install');
  await page.getByRole('button', { name: /Internal storage/ }).focus();
  await press(page, 'Enter');
  // The Install button disappears; focus must land on its replacement.
  await expect(page.getByRole('button', { name: 'Cancel install' })).toBeFocused();
  await press(page, 'Enter');
  await expect(page.getByRole('status')).toContainText('cancelled');
  await expect(page.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
  await press(page, 'Enter');
  await expect(page.getByRole('button', { name: /Internal storage/ })).toBeFocused();
  await press(page, 'Enter');
  await expect(page.getByRole('button', { name: 'Play' })).toBeFocused({ timeout: 15_000 });
  await press(page, 'ArrowRight', 'Enter');
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await press(page, 'ArrowRight', 'Enter');
  await expect(page.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
});

test('set up and sign in to a launcher store', async ({ launched: { page } }) => {
  await expect(page.locator('[data-game]:focus')).toHaveCount(1);
  await press(page, 'e', 'ArrowDown');
  await expect(page.getByRole('button', { name: 'Set up EA App' })).toBeFocused();
  await press(page, 'Enter');
  const ea = page.getByRole('region', { name: 'EA', exact: true });
  await expect(ea.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await ea.getByRole('button', { name: 'Sign in' }).focus();
  await press(page, 'Enter');
  await expect(page.getByRole('button', { name: 'Continue' })).toBeFocused();
  await press(page, 'Enter');
  await expect(ea).toContainText('Ready');
  await press(page, 'q');
  await expect(page.locator('[data-game]')).toHaveCount(32);
});

test('settings: account choice, text entry and a read-only preview', async ({ launched: { page, root, shortcuts } }) => {
  const before = await readFile(shortcuts);
  await expect(page.locator('[data-game]:focus')).toHaveCount(1);
  await press(page, 'q');
  await expect(page.getByRole('button', { name: 'Preview Steam shortcuts' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Test One' })).toBeFocused();
  await press(page, 'Enter');
  await expect(page.getByRole('button', { name: 'Preview Steam shortcuts' })).toBeVisible();
  await press(page, 'ArrowDown');
  await expect(page.getByRole('button', { name: 'Preview Steam shortcuts' })).toBeFocused();
  await press(page, 'Enter');
  await expect(page.getByTestId('preview')).toContainText('Found 1 shortcuts: 1 from other tools');
  expect(await readFile(shortcuts)).toEqual(before);

  const field = page.getByLabel('New SteamGridDB API key');
  await press(page, 'ArrowDown');
  await expect(field).toBeFocused();
  await press(page, 'Enter');
  await page.keyboard.type('exyq1');
  await expect(field).toHaveValue('exyq1'); // letter shortcuts are off while typing
  await press(page, 'Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await press(page, 'ArrowDown', 'Enter');
  await expect(page.getByRole('status')).toContainText('Artwork key saved');
  expect(await readFile(join(root, 'data/config/secrets.json'), 'utf8')).toContain('exyq1');
});

test('gamepad drives the interface', async ({ launched: { page } }) => {
  await expect(page.locator('[data-game]:focus')).toHaveCount(1);
  const first = await focused(page).getAttribute('data-game');
  await page.evaluate(() => {
    const down = new Set<number>();
    const pad = { axes: [0, 0, 0, 0], get buttons() { return Array.from({ length: 17 }, (_, i) => ({ pressed: down.has(i) })); } };
    navigator.getGamepads = () => [pad as unknown as Gamepad, null];
    document.hasFocus = () => true;
    Object.assign(window, { tap: async (i: number) => {
      // Counted in frames, because the app reads the controller once per frame and frames can be late.
      const wait = async () => { for (let n = 0; n < 4; n++) await new Promise(requestAnimationFrame); };
      await wait(); down.add(i); await wait(); down.delete(i); await wait();
    } });
  });
  const tap = (i: number) => page.evaluate((n) => (window as unknown as { tap(n: number): Promise<void> }).tap(n), i);
  await tap(15);
  expect(await focused(page).getAttribute('data-game')).not.toBe(first);
  await tap(0);
  await expect(page.getByRole('dialog')).toBeVisible();
  await tap(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await tap(5);
  await expect(page.getByRole('tab', { name: 'Stores' })).toHaveAttribute('aria-selected', 'true');
});

test('exit closes the app', async ({ launched: { app, page } }) => {
  await expect(page.locator('[data-game]:focus')).toHaveCount(1);
  const closed = app.waitForEvent('close');
  await press(page, 'Escape', 'ArrowRight');
  await expect(page.getByRole('button', { name: 'Exit' })).toBeFocused();
  await press(page, 'Enter').catch(() => {}); // the window can close before the key is acknowledged
  await closed;
});

test.describe('signed out', () => {
  test.use({ demoState: 'signed-out' });
  test('empty library leads to sign-in with a code', async ({ launched: { page } }) => {
    await expect(page.getByRole('button', { name: 'Go to Stores' })).toBeFocused();
    await press(page, 'Enter');
    await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeFocused();
    await press(page, 'Enter');
    await expect(page.getByLabel('Authorization code')).toBeFocused();
    await expectAllReachable(page);
    await page.getByRole('button', { name: 'Continue' }).focus();
    await press(page, 'Enter');
    await expect(page.getByRole('alert')).toContainText('Enter the code first');
    await press(page, 'Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('failing store', () => {
  test.use({ demoState: 'error' });
  test('shows a focusable retry', async ({ launched: { page } }) => {
    await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
    await press(page, 'Enter');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
  });
});
