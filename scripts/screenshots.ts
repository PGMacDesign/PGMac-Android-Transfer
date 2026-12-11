// Regenerates the README screenshots in docs/screenshots/ from the demo phone and demo home
// folder in ./screenshots/demo.ts, so they never show anything from this computer. Run with
// `npm run screenshots` (it builds the UI first). The browser is headless: no window opens.
// First, as in the server entry: it sizes the thread pool before anything uses it.
import '../src/server/threadpool.ts';
import { rm, mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { buildDemoApp } from './screenshots/demo.ts';

const OUT = path.resolve(import.meta.dirname, '../docs/screenshots');
const WEB_ROOT = path.resolve(import.meta.dirname, '../dist/web');
const VIEWPORT = { width: 1280, height: 800 };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

async function post(
  page: Page,
  token: string,
  url: string,
  body: unknown,
): Promise<Record<string, unknown>> {
  return page.evaluate(
    async ([u, t, b]) => {
      const r = await fetch(u as string, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${t as string}` },
        body: JSON.stringify(b),
      });
      if (!r.ok) throw new Error(`${u as string}: ${r.status} ${await r.text()}`);
      return (await r.json()) as Record<string, unknown>;
    },
    [url, token, body] as const,
  );
}

/** Opens a folder and waits until its listing has arrived and rendered a row. */
async function open(page: Page, side: 'android' | 'mac', name: string) {
  const listed = page.waitForResponse(
    (r) => r.url().includes(`/api/fs/${side}/list`) && r.url().includes(encodeURIComponent(name)),
  );
  await page.locator(`.pane.${side} [data-name="${name}"]`).dblclick();
  await listed;
  await page.locator(`.pane.${side} [role="row"][data-name]`).first().waitFor();
}

/** How the demo home folder is shown, in place of its real temporary path. */
const SHOWN_HOME = process.platform === 'linux' ? '/home/demo' : '/Users/demo';

/**
 * The demo home lives in a temporary folder whose path is specific to this computer, so it is
 * shown as an ordinary home folder instead, in text and in tooltips.
 */
async function maskHome(page: Page, home: string) {
  await page.evaluate(
    ([real, shown]) => {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (n.nodeValue?.includes(real!)) n.nodeValue = n.nodeValue.split(real!).join(shown!);
      }
      for (const el of document.querySelectorAll('[title]')) {
        const t = el.getAttribute('title')!;
        if (t.includes(real!)) el.setAttribute('title', t.split(real!).join(shown!));
      }
    },
    [home, SHOWN_HOME],
  );
  const left = await page.locator('body').innerText();
  if (left.includes(home)) throw new Error('The demo home path is still on the page.');
}

async function shoot(page: Page, home: string, name: string) {
  // Let transitions and the progress bars settle before capturing.
  await page.waitForTimeout(400);
  await maskHome(page, home);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`  ${name}.png`);
}

/**
 * Playwright settings that would undo this script's guarantees: a remote browser would be sent
 * the page's token link, and debug mode opens a visible window and the Inspector.
 */
function refuseUnsafeEnv() {
  // Playwright's own lookup: the variable, then npm's config forms of it.
  const fromEnv = (name: string) =>
    process.env[name] ??
    process.env[`npm_config_${name.toLowerCase()}`] ??
    process.env[`npm_package_config_${name.toLowerCase()}`];
  // Any non-empty Selenium URL is used as one; debug mode has off values.
  const remote = fromEnv('SELENIUM_REMOTE_URL');
  const debug = fromEnv('PWDEBUG');
  const unsafe = [
    ...(remote ? ['SELENIUM_REMOTE_URL'] : []),
    ...(debug && debug !== '0' && debug !== 'false' ? ['PWDEBUG'] : []),
  ];
  if (unsafe.length) {
    throw new Error(
      `Unset ${unsafe.join(', ')} to take screenshots: they send the page elsewhere or open a window.`,
    );
  }
}

async function main() {
  refuseUnsafeEnv();
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    for (const theme of ['light', 'dark'] as const) {
      // A fresh server per theme, so each set starts from the same state.
      const port = await freePort();
      const { app, home, token } = await buildDemoApp(port, WEB_ROOT);
      try {
        await app.server.listen({ host: '127.0.0.1', port });
        const ctx = await browser.newContext({
          viewport: VIEWPORT,
          deviceScaleFactor: 2,
          colorScheme: theme,
          // Fixed, so the times shown don't depend on (or reveal) where they were captured.
          timezoneId: 'UTC',
          locale: 'en-US',
        });
        const page = await ctx.newPage();
        const base = `http://127.0.0.1:${port}`;
        await page.goto(`${base}/#token=${token}`);
        await page.getByRole('button', { name: 'Start Session' }).first().waitFor();
        console.log(theme);

        await page
          .locator('.pane.android')
          .getByRole('button', { name: 'Pair a new device' })
          .click();
        await page
          .getByRole('dialog', { name: 'Pair a new device' })
          .locator('canvas, svg')
          .first()
          .waitFor();
        await shoot(page, home, `pair-${theme}`);
        await page.keyboard.press('Escape');
        await post(page, token, '/api/pair/cancel', {});

        await page.getByRole('button', { name: 'Start Session' }).first().click();
        await page.getByRole('button', { name: 'End Session' }).waitFor();
        await open(page, 'android', 'DCIM');
        await open(page, 'android', 'Camera');
        await open(page, 'mac', 'Pictures');
        await open(page, 'mac', 'Phone photos');
        await shoot(page, home, `browse-${theme}`);

        const src = [
          'PXL_20261128_173012345.jpg',
          'PXL_20261128_172955120.jpg',
          'PXL_20261127_091544002.mp4',
        ].map((n) => `/sdcard/DCIM/Camera/${n}`);
        const plan = await post(page, token, '/api/transfers/plan', {
          from: 'android',
          srcPaths: src,
          destDir: path.join(home, 'Pictures', 'Phone photos'),
        });
        await post(page, token, '/api/transfers/commit', { batchId: plan.batchId, decisions: {} });
        await page.locator('.pane.android [data-name="PXL_20261128_173012345.jpg"]').click();
        await page
          .locator('.pane.android [data-name="PXL_20261127_091544002.mp4"]')
          .click({ modifiers: ['Shift'] });
        await shoot(page, home, `transfers-${theme}`);
        await ctx.close();
      } finally {
        await app.shutdown();
        await rm(path.dirname(home), { recursive: true, force: true });
      }
    }
  } finally {
    await browser.close();
  }
}

await main();
