/* ==========================================================================
   Taskio — download site checks
   The public page is a standalone HTML file, so these tests guard its
   self-containment, links, release asset coverage and developer credit.
   ========================================================================== */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { JSDOM } from 'jsdom';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'index.html');
const html = fs.readFileSync(SITE, 'utf8');
const { window } = new JSDOM(html);
const { document } = window;

const ARTIFACTS = [
  '-Setup-x64.exe',
  '-win-x64-portable.zip',
  '-arm64.dmg',
  '-x64.dmg',
  '-amd64.deb',
  '-x86_64.AppImage',
];

test('the download site is standalone and complete', () => {
  assert.match(html, /^<!doctype html>/i);
  assert.equal(document.documentElement.lang, 'en');
  assert.ok(document.title.includes('Taskio'));
  assert.ok(document.querySelector('meta[name="description"]')?.content.includes('offline'));

  assert.equal(
    document.querySelectorAll('link[rel="stylesheet"], script[src]').length,
    0,
    'the page must not depend on external stylesheets or scripts'
  );
  assert.ok(html.includes('api.github.com/repos/'), 'the page should query the GitHub releases API');
  assert.ok(html.includes("const repo = 'shankhalam/taskio'"), 'the repository slug should be explicit');
  assert.ok(!html.includes('__CSS'), 'no template placeholders should remain');
  assert.ok(!html.includes('__BODY'), 'no template placeholders should remain');
  assert.ok(!html.includes('__JS'), 'no template placeholders should remain');

  assert.ok(document.body.textContent.includes('Shan Khalam'), 'developer credit must be visible');
  assert.ok(html.includes('MIT License'), 'license should be mentioned');
  assert.ok(html.includes('No telemetry'), 'privacy promise should be stated');
  assert.ok(html.includes("location.hash.indexOf('#/') === 0"), 'old app links should redirect to /app/');
  assert.ok(html.includes('display-mode: standalone'), 'installed copies should open the app');
});

test('the download site reflects the V2.0.1 release and feature set', () => {
  const pill = document.querySelector('[data-release-version]');
  assert.ok(pill, 'the release version pill should exist');
  assert.equal(pill.textContent.trim(), '2.0.1');

  assert.ok(
    document.querySelector('meta[property="og:description"]')?.content.includes('15 modules'),
    'social description should mention 15 modules'
  );
  const stats = [...document.querySelectorAll('.stat')].map((node) => `${node.querySelector('b')?.textContent || ''} ${node.querySelector('span')?.textContent || ''}`.trim());
  assert.ok(stats.includes('15 Modules'), 'stat band should report 15 modules');
  for (const stale of ['16 Modules', '16 modules', '41 Print templates']) {
    assert.ok(!document.body.textContent.includes(stale), `stale site copy remains: ${stale}`);
  }
  assert.ok(document.querySelector('meta[name="description"]')?.content.includes('optional cloud sync'));
  assert.ok(html.includes('Taskio-2.0.1-arm64.dmg'), 'checksum example should use the current version');
  assert.ok(html.includes('Taskio-2.0.1-Setup-x64.exe'), 'Windows checksum example should use the current version');
  assert.ok(html.includes('Fifteen tools'), 'feature heading should describe 15 modules');

  const text = document.body.textContent.replace(/\s+/g, ' ');
  for (const feature of [
    'Newspaper', 'Music Player', 'QR & Barcode Generator',
    'Optional Cloud Sync', '45', 'Offline by default', 'printable calendars',
  ]) {
    assert.ok(text.includes(feature), `download page should describe ${feature}`);
  }
  assert.ok(/purchase and shopping lists/i.test(text), 'practical templates should be listed');
  assert.ok(/Official OAuth|official OAuth/i.test(text), 'optional cloud sync should be explained honestly');
  assert.ok(/disconnecting never deletes local data/i.test(text), 'sync disconnect data safety should be stated');

  assert.ok(!/no cloud sync|no built-in cloud sync|Twelve tools|34 printable|12 modules/i.test(html), 'V1 feature copy must not remain');
  assert.ok(!/Taskio-1\.0\.0/.test(html), 'V1 checksum examples must not remain');
});

test('download buttons cover every published artifact', () => {
  const assets = new Set(
    [...document.querySelectorAll('[data-asset]')]
      .flatMap((link) => link.dataset.asset.split('|'))
  );

  for (const artifact of ARTIFACTS) {
    assert.ok(assets.has(artifact), `missing download button for ${artifact}`);
  }

  for (const link of document.querySelectorAll('[data-asset]')) {
    assert.match(
      link.getAttribute('href'),
      /^https:\/\/github\.com\/shankhalam\/taskio\/releases/,
      `${link.dataset.asset} should fall back to a GitHub release link`
    );
    assert.equal(link.dataset.download, '', 'download links should be marked for enhancement');
  }

  assert.ok(
    [...document.querySelectorAll('a[href]')].some((link) =>
      link.href.includes('github.com/shankhalam/taskio')
    ),
    'the site should link to the GitHub repository'
  );
});

test('in-page links and ids are valid', () => {
  const ids = new Set();
  for (const node of document.querySelectorAll('[id]')) {
    assert.ok(!ids.has(node.id), `duplicate id: ${node.id}`);
    ids.add(node.id);
  }

  for (const link of document.querySelectorAll('a[href^="#"]')) {
    const target = link.getAttribute('href').slice(1);
    if (!target) continue;
    assert.ok(ids.has(target), `broken in-page link: #${target}`);
  }

  assert.ok(ids.has('features'));
  assert.ok(ids.has('privacy'));
  assert.ok(ids.has('downloads'));
  assert.ok(ids.has('faq'));
  const appLinks = [...document.querySelectorAll('[data-app-link]')];
  assert.equal(appLinks.length, 4, 'all app entry points should be marked');
  for (const link of appLinks) {
    assert.equal(link.getAttribute('href'), 'app/', 'the app must be linked under /app/');
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'app', 'assets', 'icons', 'favicon.svg')));
});

test('the Pages staging script produces the documented layout', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'taskio-site-'));
  try {
    execFileSync('bash', [path.join(ROOT, 'scripts', 'stage-site.sh'), output], {
      cwd: ROOT,
      stdio: 'pipe',
    });

    const read = (...parts) => fs.readFileSync(path.join(output, ...parts), 'utf8');
    assert.equal(read('index.html'), html, 'the download page should be the site root');
    assert.ok(read('app', 'index.html').includes('Taskio'));
    assert.ok(fs.existsSync(path.join(output, 'sw.js')), 'legacy worker cleanup should be published');
    assert.ok(fs.existsSync(path.join(output, 'app', 'sw.js')));
    assert.ok(fs.existsSync(path.join(output, 'app', 'manifest.webmanifest')));
    assert.ok(fs.existsSync(path.join(output, 'app', 'css', 'base.css')));
    assert.ok(fs.existsSync(path.join(output, 'app', 'js', 'app.js')));
    assert.ok(fs.existsSync(path.join(output, 'app', 'js', 'core', 'sync.js')));
    assert.ok(fs.existsSync(path.join(output, 'app', 'js', 'core', 'qr.js')));
    assert.ok(fs.existsSync(path.join(output, 'app', 'js', 'core', 'barcode.js')));
    assert.ok(fs.existsSync(path.join(output, 'app', 'js', 'core', 'news.js')));
    assert.ok(fs.existsSync(path.join(output, 'app', 'js', 'core', 'reader.js')));
    assert.ok(!fs.existsSync(path.join(output, 'app', 'js', 'modules', 'planner.js')), 'removed planner module should not be published');
    assert.ok(fs.existsSync(path.join(output, 'app', 'js', 'modules', 'prints.js')));
    assert.ok(fs.existsSync(path.join(output, 'app', 'assets', 'icons', 'icon-512.png')));
    assert.ok(fs.existsSync(path.join(output, '.nojekyll')));
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});
