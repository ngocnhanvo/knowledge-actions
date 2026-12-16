// Isolated, read-only audit of giangiao.com. No admin credentials or site mutations.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import lighthouse, { desktopConfig } from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';

const url = 'https://giangiao.com/';
const expectedOrigin = new URL(url).origin;
const outDir = 'audit-output';
fs.mkdirSync(outDir, { recursive: true });
const result = {
  audited_at_utc: new Date().toISOString(),
  url,
  tool: 'Playwright Chromium + Lighthouse 13.5.0 + optional Google PSI API',
  measurements_per_mode: 3,
  browser: {},
  lighthouse: { mobile: [], desktop: [] },
  pagespeed_insights: {}
};
const save = () => fs.writeFileSync(path.join(outDir, 'audit-results.json'), JSON.stringify(result, null, 2));
const num = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const median = numbers => {
  const a = numbers.filter(v => v !== null && v !== undefined).sort((x, y) => x - y);
  if (!a.length) return null;
  const i = Math.floor(a.length / 2);
  return a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2;
};

async function playwrightCheck(mode) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext(mode === 'mobile'
      ? { viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 2 }
      : { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const finalUrl = new URL(page.url());
    if (finalUrl.origin !== expectedOrigin) throw Error('Unexpected off-origin navigation');
    const bodyVisible = await page.locator('body').isVisible();
    const bodyLength = (await page.locator('body').innerText()).trim().length;
    const status = response?.status() ?? null;
    const ok = status !== null && status < 400 && bodyVisible && bodyLength > 20;
    result.browser[mode] = { ok, status, final_url: page.url(), body_visible: bodyVisible, body_length: bodyLength };
    await page.screenshot({ path: path.join(outDir, 'playwright-' + mode + '.png'), animations: 'disabled', timeout: 30000 });
    console.log('PLAYWRIGHT ' + mode + ' status=' + status + ' visible=' + bodyVisible + ' ok=' + ok);
    if (!ok) throw Error('Playwright smoke failed for ' + mode);
    await context.close();
  } finally { await browser.close(); save(); }
}

async function lighthouseCheck(mode, run) {
  const chrome = await chromeLauncher.launch({
    chromePath: chromium.executablePath(),
    chromeFlags: ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-background-networking']
  });
  try {
    const config = {
      port: chrome.port, logLevel: 'error', output: 'json',
      onlyCategories: ['performance'], maxWaitForLoad: 65000
    };
    // Lighthouse's Node API ignores preset in flags: pass official desktopConfig as argument #3.
    const audit = await lighthouse(url, config, mode === 'desktop' ? desktopConfig : undefined);
    const lhr = audit.lhr;
    const settings = lhr.configSettings || {};
    if (settings.formFactor !== mode || settings.screenEmulation?.mobile !== (mode === 'mobile')) {
      throw Error('Lighthouse configuration mismatch for ' + mode + ': formFactor=' + settings.formFactor);
    }
    console.log('LH_CONFIG ' + mode + ' formFactor=' + settings.formFactor + ' mobileEmulation=' + settings.screenEmulation.mobile);
    if (lhr.runtimeError) throw Error(lhr.runtimeError.message);
    const ms = key => num(lhr.audits?.[key]?.numericValue);
    const item = {
      run, score: num(lhr.categories?.performance?.score) === null ? null : Math.round(lhr.categories.performance.score * 100),
      fcp_ms: ms('first-contentful-paint'),
      lcp_ms: ms('largest-contentful-paint'),
      speed_index_ms: ms('speed-index'),
      tbt_ms: ms('total-blocking-time'),
      cls: ms('cumulative-layout-shift'),
      fetch_time: lhr.fetchTime,
      lighthouse_version: lhr.lighthouseVersion,
      final_url: lhr.finalDisplayedUrl
    };
    result.lighthouse[mode].push(item);
    fs.writeFileSync(path.join(outDir, 'lighthouse-' + mode + '-' + run + '.json'), JSON.stringify(lhr));
    console.log('LIGHTHOUSE ' + mode + ' run=' + run + ' score=' + item.score + ' LCP=' + Math.round(item.lcp_ms) + 'ms FCP=' + Math.round(item.fcp_ms) + 'ms');
    save();
  } finally { await chrome.kill(); }
}

async function psiCheck(mode) {
  const endpoint = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url='
    + encodeURIComponent(url) + '&strategy=' + mode.toUpperCase() + '&category=performance';
  try {
    const resp = await fetch(endpoint, { signal: AbortSignal.timeout(90000) });
    if (!resp.ok) {
      result.pagespeed_insights[mode] = { ok: false, http_status: resp.status };
      console.log('PSI_API ' + mode + ' unavailable HTTP=' + resp.status);
      return;
    }
    const psi = await resp.json();
    const lhr = psi.lighthouseResult;
    if (!lhr || lhr.runtimeError) throw Error('PSI returned no valid Lighthouse result');
    const item = {
      ok: true,
      score: Math.round(lhr.categories.performance.score * 100),
      fcp_ms: lhr.audits['first-contentful-paint']?.numericValue ?? null,
      lcp_ms: lhr.audits['largest-contentful-paint']?.numericValue ?? null,
      speed_index_ms: lhr.audits['speed-index']?.numericValue ?? null,
      tbt_ms: lhr.audits['total-blocking-time']?.numericValue ?? null,
      cls: lhr.audits['cumulative-layout-shift']?.numericValue ?? null,
      fetch_time: lhr.fetchTime,
      lighthouse_version: lhr.lighthouseVersion
    };
    result.pagespeed_insights[mode] = item;
    fs.writeFileSync(path.join(outDir, 'psi-' + mode + '.json'), JSON.stringify(psi));
    console.log('PSI_API ' + mode + ' score=' + item.score);
  } catch (err) {
    result.pagespeed_insights[mode] = { ok: false, error: String(err?.message || err).slice(0, 180) };
    console.log('PSI_API ' + mode + ' unavailable=' + result.pagespeed_insights[mode].error);
  }
  save();
}

let failed = false;
for (const mode of ['mobile', 'desktop']) {
  try { await playwrightCheck(mode); }
  catch (err) { failed = true; result.browser[mode] = { ok: false, error: String(err.message).slice(0, 180) }; console.log('PLAYWRIGHT_ERROR ' + mode + ' ' + err.message); }
}
for (const mode of ['mobile', 'desktop']) {
  for (let run = 1; run <= 3; run++) {
    try { await lighthouseCheck(mode, run); }
    catch (err) {
      console.log('LIGHTHOUSE_ERROR ' + mode + ' run=' + run + ' ' + String(err.message).slice(0, 180));
      result.lighthouse[mode].push({ run, error: String(err.message).slice(0, 180) });
      failed = true; save();
    }
  }
  await psiCheck(mode);
}
let summary = '# giangiao.com — Playwright + Lighthouse verification\n\n';
summary += 'UTC: ' + result.audited_at_utc + '. Mobile and Desktop each audited 3 times in sequential order. PSI API is separate from local Lighthouse measurements.\n\n';
summary += '| Metric (median of successful runs) | Mobile | Desktop |\n|---|---:|---:|\n';
const metrics = [
  ['Performance score', 'score', 0, ''],
  ['FCP', 'fcp_ms', 2, ' s'], ['LCP', 'lcp_ms', 2, ' s'],
  ['Speed Index', 'speed_index_ms', 2, ' s'], ['TBT', 'tbt_ms', 0, ' ms'], ['CLS', 'cls', 3, '']
];
for (const [label,key,digits,suffix] of metrics) {
  const val = mode => {
    const n = median(result.lighthouse[mode].map(r => num(r[key])));
    if (n === null) return 'N/A';
    return (suffix === ' s' ? n / 1000 : n).toFixed(digits) + suffix;
  };
  summary += '| ' + label + ' | ' + val('mobile') + ' | ' + val('desktop') + ' |\n';
}
summary += '\nPSI Mobile: ' + JSON.stringify(result.pagespeed_insights.mobile ?? {}) +
  '\nPSI Desktop: ' + JSON.stringify(result.pagespeed_insights.desktop ?? {}) + '\n';
fs.writeFileSync(path.join(outDir, 'summary.md'), summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
console.log(summary);
save();
if (failed) process.exitCode = 1;
