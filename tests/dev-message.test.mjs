import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('dev controls accept messages only from the expected cross-origin parent', async () => {
  const bundle = await build({
    entryPoints: ['src/dev/dev.ts'],
    bundle: true,
    format: 'iife',
    write: false,
    define: { __TRACE_VIEWER_VERSION__: '""', __TRACE_VIEWER_LOGO__: '""' },
  });
  const server = http.createServer((req, res) => {
    if (req.url === '/dev.js') return res.end(bundle.outputFiles[0].text);
    if (req.url === '/fixtures/') return res.end('[]');
    if (req.url === '/dev') return res.end('<div id="app"></div><input id="pick" type="file"><script src="/dev.js"></script>');
    if (req.url === '/sender') return res.end('<!doctype html>');
    const port = server.address().port;
    const childHost = req.url === '/wrong-origin' || req.url === '/reverse' ? 'localhost' : '127.0.0.1';
    res.end(`<iframe src="http://${childHost}:${port}/dev"></iframe><iframe src="/sender"></iframe>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const port = server.address().port;

    async function prepare(path, host = 'localhost') {
      await page.goto(`http://${host}:${port}${path}`);
      const frame = page.frames().find((item) => item.url().endsWith('/dev'));
      assert.ok(frame);
      await frame.waitForSelector('.pbdd-toolbar');
      await frame.evaluate(() => {
        const button = document.createElement('button');
        button.id = 'test-control';
        button.addEventListener('click', () => { document.body.dataset.clicks = String(Number(document.body.dataset.clicks || 0) + 1); });
        document.body.append(button);
        const picker = document.querySelector('.pbdd-picker');
        picker.innerHTML = '<option value="first">First</option><option value="second">Second</option>';
        picker.addEventListener('change', () => { document.body.dataset.picked = picker.value; });
      });
      return frame;
    }

    async function waitForMessage(frame, send) {
      await frame.evaluate(() => {
        window.testMessage = new Promise((resolve) => window.addEventListener('message', () => resolve(), { once: true }));
      });
      await send();
      await frame.evaluate(() => window.testMessage);
    }

    const child = await prepare('/');
    await page.evaluate(() => window.frames[0].postMessage({ type: 'dev-click', selector: '#test-control' }, '*'));
    await child.waitForFunction(() => document.body.dataset.clicks === '1');
    await waitForMessage(child, () =>
      page.evaluate(() => window.frames[0].postMessage({ type: 'dev-pick', label: 'Second' }, '*')),
    );
    assert.equal(await child.evaluate(() => document.body.dataset.picked), 'second');
    const sender = page.frames().find((item) => item.url().endsWith('/sender'));
    assert.ok(sender);
    await waitForMessage(child, () =>
      sender.evaluate(() => window.parent.frames[0].postMessage({ type: 'dev-click', selector: '#test-control' }, '*')),
    );
    assert.equal(await child.evaluate(() => document.body.dataset.clicks), '1');

    const wrongOriginChild = await prepare('/wrong-origin');
    await waitForMessage(wrongOriginChild, () =>
      page.evaluate(() => window.frames[0].postMessage({ type: 'dev-click', selector: '#test-control' }, '*')),
    );
    assert.equal(await wrongOriginChild.evaluate(() => document.body.dataset.clicks), undefined);

    const reverseChild = await prepare('/reverse', '127.0.0.1');
    await page.evaluate(() => window.frames[0].postMessage({ type: 'dev-click', selector: '#test-control' }, '*'));
    await reverseChild.waitForFunction(() => document.body.dataset.clicks === '1');
  } finally {
    await browser?.close();
    server.close();
    await once(server, 'close');
  }
});
