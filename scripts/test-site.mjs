import {chromium, devices, expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdir} from 'node:fs/promises';
import {resolve, extname, sep} from 'node:path';

const root = resolve('site/public');
const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const file = resolve(root, '.' + pathname, pathname.endsWith('/') ? 'index.html' : '');
  if (!file.startsWith(root + sep)) { response.writeHead(403).end(); return; }
  try {
    const data = await readFile(file);
    response.setHeader('content-type', {'.html':'text/html', '.css':'text/css', '.svg':'image/svg+xml'}[extname(file)] ?? 'application/octet-stream');
    response.end(data);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

async function checkContrast(page) {
  const failures = await page.evaluate(() => {
    const rgb = color => color.match(/[\d.]+/g).map(Number);
    const luminance = color => rgb(color).slice(0, 3).map(value => {
      const channel = value / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
    const background = element => {
      for (let node = element; node; node = node.parentElement) {
        const color = getComputedStyle(node).backgroundColor;
        if ((rgb(color)[3] ?? 1) === 1) return color;
      }
      throw Error('missing opaque page background');
    };
    const failures = [];
    for (const element of document.body.querySelectorAll('*')) {
      if (!element.checkVisibility() || ![...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())) continue;
      const style = getComputedStyle(element);
      const size = parseFloat(style.fontSize);
      const minimum = size >= 24 || (size >= 18.66 && parseFloat(style.fontWeight) >= 700) ? 3 : 4.5;
      const ratio = contrast(style.color, background(element));
      if (ratio < minimum) failures.push({element: element.className || element.tagName, ratio, minimum});
    }
    const focused = document.activeElement;
    if (focused?.matches(':focus-visible')) {
      const style = getComputedStyle(focused);
      const ratio = contrast(style.outlineColor, background(focused.parentElement));
      if (style.outlineStyle === 'none' || ratio < 3) failures.push({element:'focus outline', ratio, minimum:3});
    }
    return failures;
  });
  assert.deepEqual(failures, [], `contrast failures at ${page.url()}`);
}

// Pages uploads this directory immediately after the browser checks.
async function renderPreview(browser) {
  const svg = await readFile('docs/assets/social-preview.svg');
  const page = await browser.newPage({viewport:{width:1200,height:630}, javaScriptEnabled:false});
  try {
    await page.route('**/*', route => route.abort());
    await page.goto('data:image/svg+xml;base64,' + svg.toString('base64'));
    await expect(page.locator('svg > title')).toHaveText('Savior — Does AI need to know how you feel?');
    await expect(page.locator('svg text')).toHaveText([
      'savior.', 'Does AI need to know', 'how you feel?',
      'A local prompt filter for Claude Code.',
      'OFFLINE AFTER SETUP · OPEN SOURCE · IN DEVELOPMENT',
    ]);
    return await page.screenshot({path:resolve(root, 'social-preview.png')});
  } finally {
    await page.close();
  }
}

let browser;
try {
  browser = await chromium.launch();
  const renderedPreview = await renderPreview(browser);
  await mkdir('.cache/site', {recursive:true});
  for (const colorScheme of ['light', 'dark']) {
    for (const width of [1440, 640, 390, 320]) {
      const context = await browser.newContext({viewport:{width,height:900}, javaScriptEnabled:false, reducedMotion:'reduce', colorScheme});
      const page = await context.newPage();
      const requests = [];
      page.on('request', request => requests.push(request.url()));
      await page.goto(origin, {waitUntil:'networkidle'});
      await expect(page).toHaveTitle('Savior — Does AI need to know how you feel?');
      assert.equal(await page.locator('html').evaluate(element => getComputedStyle(element).colorScheme), colorScheme);
      await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', await page.title());
      await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', 'https://savior.yourmood.ai/');
      await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
      const preview = await page.locator('meta[property="og:image"]').getAttribute('content');
      assert.equal(preview, 'https://savior.yourmood.ai/social-preview.png');
      const previewResponse = await context.request.get(origin + new URL(preview).pathname);
      assert.equal(previewResponse.status(), 200);
      const previewBytes = await previewResponse.body();
      assert.deepEqual(previewBytes, renderedPreview);
      assert.equal(previewBytes.subarray(1, 4).toString(), 'PNG');
      assert.equal(previewBytes.readUInt32BE(16), 1200);
      assert.equal(previewBytes.readUInt32BE(20), 630);
      await expect(page.locator('#hero-title')).toContainText('Does AI need to know');
      await expect(page.locator('.slogan-support')).toContainText('replace selected words');
      await expect(page.locator('#demo')).toContainText('can miss a phrase');
      await expect(page.locator('.privacy')).toContainText('does not hide your account, IP address, identity, or all emotional signals');
      await expect(page.locator('.privacy')).toContainText('If processing fails, that submission stops.');
      for (const selector of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) {
        await expect(page.locator(selector)).toHaveAttribute('content', /in development/);
      }
      await expect(page.getByRole('list', {name:'Further reading'}).getByRole('link')).toHaveCount(3);
      await expect(page.locator('.draft .prompt-text')).toContainText('Fix this damn timeout.');
      await expect(page.locator('.outbound .prompt-text')).toContainText('Fix this [redacted] timeout.');
      await expect(page.locator('.outbound .prompt-text')).toContainText('Keep the test.');
      await expect(page.locator('.release-pill')).toBeVisible();
      await expect(page.locator('.release-pill')).toHaveText('Unreleased · Under construction');
      await expect(page.locator('body')).toHaveAttribute('data-release-status', 'unreleased');
      await expect(page.locator('script, form, iframe')).toHaveCount(0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.keyboard.press('Tab');
      await expect(page.locator('.skip')).toBeFocused();
      await checkContrast(page);
      await page.keyboard.press('Enter');
      await page.locator('#manifesto').getByRole('link', {name:'See the local example'}).click();
      await expect(page.locator('#interception-title')).toBeInViewport();
      await page.locator('.release-pill').click();
      await expect(page.locator('#install-title')).toBeInViewport();
      await page.locator('#install-notice').scrollIntoViewIfNeeded();
      await expect(page.locator('#install-notice')).toContainText('After building from source');
      await expect(page.locator('pre')).toContainText('./target/release/savior rewrite');
      assert.equal(await page.locator('.draft').evaluate(e => getComputedStyle(e).animationName), 'none');
      const pill = await page.locator('.release-pill').boundingBox();
      assert.ok(pill.y >= 0 && pill.x >= 0 && pill.x + pill.width <= width);
      await page.locator('.installation .button').focus();
      await checkContrast(page);
      await page.screenshot({path:`.cache/site/install-${colorScheme}-${width}.png`});
      await page.goto(origin + '/assurance/');
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://savior.yourmood.ai/assurance/');
      await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', await page.title());
      await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /What Savior tests in Claude Code/);
      await expect(page.locator('h1')).toHaveText('What Savior covers');
      await expect(page.locator('main')).toContainText('without filtering');
      await expect(page.locator('main')).toContainText('does not make you anonymous');
      await checkContrast(page);
      await page.screenshot({path:`.cache/site/assurance-${colorScheme}-${width}.png`, fullPage:true});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.goto(origin + '/404.html');
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, follow');
      await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
      await checkContrast(page);
      await page.screenshot({path:`.cache/site/404-${colorScheme}-${width}.png`});
      await page.getByRole('link', {name:'Return to Savior'}).click();
      await expect(page.locator('h1')).toContainText('Does AI need to know');
      assert.ok(requests.every(url => url.startsWith(origin + '/')));
      await page.screenshot({path:`.cache/site/home-${colorScheme}-${width}.png`, fullPage:true});
      await context.close();
    }
  }
  const appearance = await browser.newPage({javaScriptEnabled:false, colorScheme:'light'});
  await appearance.goto(origin);
  const lightBackground = await appearance.locator('body').evaluate(element => getComputedStyle(element).backgroundColor);
  await appearance.emulateMedia({colorScheme:'dark'});
  await expect.poll(() => appearance.locator('body').evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(lightBackground);
  await checkContrast(appearance);
  await appearance.emulateMedia({media:'print'});
  assert.equal(await appearance.locator('body').evaluate(element => getComputedStyle(element).backgroundColor), lightBackground);
  assert.equal(await appearance.locator('html').evaluate(element => getComputedStyle(element).colorScheme), 'light');
  await checkContrast(appearance);
  for (const colorScheme of ['light', 'no-preference']) {
    await appearance.emulateMedia({media:'screen', colorScheme});
    assert.equal(await appearance.locator('body').evaluate(element => getComputedStyle(element).backgroundColor), lightBackground);
  }
  await appearance.close();
  for (const device of ['iPhone 13', 'iPhone 13 landscape']) {
    const phone = await browser.newPage({...devices[device], colorScheme:'dark', reducedMotion:'no-preference', javaScriptEnabled:false});
    await phone.goto(origin);
    for (const scroll of [0, 160]) {
      await phone.evaluate(y => window.scrollTo(0, y), scroll);
      const art = await phone.locator('.hero-art').boundingBox();
      const title = await phone.locator('#hero-title').boundingBox();
      const message = await phone.locator('.hero-message').boundingBox();
      assert.ok(art.width > 0 && art.height > 0 && art.y + art.height <= Math.min(title.y, message.y), device);
      for (const selector of ['.orbit-one', '.orbit-two']) {
        const orbit = phone.locator(selector);
        const visible = await orbit.evaluate(element => element.checkVisibility({opacityProperty:true, visibilityProperty:true}));
        assert.ok(visible, `${device}: hidden ${selector}`);
        const box = await orbit.boundingBox();
        assert.ok(box && box.width > 0 && box.height > 0 &&
          box.x >= art.x && box.x + box.width <= art.x + art.width &&
          box.y >= art.y && box.y + box.height <= art.y + art.height,
          `${device}: ${selector} outside artwork`);
      }
    }
    await phone.close();
  }
  const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'no-preference'});
  await page.goto(origin);
  await page.locator('.draft').scrollIntoViewIfNeeded();
  const before = await page.locator('.draft').evaluate(e => getComputedStyle(e).transform);
  await page.mouse.wheel(0, 250);
  await expect.poll(() => page.locator('.draft').evaluate(e => getComputedStyle(e).transform)).not.toBe(before);
  await page.screenshot({path:'.cache/site/parallax.png'});
  console.log('site browser checks passed: light/dark, contrast, live preference, print, desktop, narrow layouts, no javascript, reduced motion, local requests, scrolling');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
