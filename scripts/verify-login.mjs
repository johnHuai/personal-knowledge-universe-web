import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {chromium} from '@playwright/test';

const base = process.env.VERIFY_URL || 'https://personal-knowledge-universe-seven.vercel.app';
const sessionResponse = await fetch(base + '/api/session');
assert.equal(sessionResponse.status, 200);
const session = await sessionResponse.json();
assert.deepEqual(session, {mode: 'supabase', authenticated: false, needsSetup: false, canSignup: false});
// No credentials: this cannot create an account or trigger a verification email.
const signup = await fetch(base + '/api/signup', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
assert.equal(signup.status, 403);
assert.match((await signup.json()).error, /不开放管理员注册/);
assert.equal((await fetch(base + '/api/admin/state')).status, 401);
await mkdir('artifacts', {recursive: true});
const browser = await chromium.launch({channel: 'chrome', headless: true, ...(process.env.HTTPS_PROXY ? {proxy: {server: process.env.HTTPS_PROXY}} : {})});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  for (const [label, viewport] of [['desktop', {width: 1440, height: 1000}], ['mobile', {width: 390, height: 844}]]) {
    await page.setViewportSize(viewport);
    await page.goto(base + '/studio');
    await page.getByRole('heading', {name: '回到知识工作室'}).waitFor();
    assert.equal(await page.getByRole('button', {name: /注册/}).count(), 0);
    assert.ok(await page.getByRole('button', {name: '进入工作室', exact: true}).isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({path: `artifacts/login-fix-${label}.png`, fullPage: true});
    await page.getByRole('button', {name: '忘记密码？', exact: true}).click();
    await page.getByRole('heading', {name: '找回管理员密码'}).waitFor();
    await page.getByRole('button', {name: '返回登录', exact: true}).click();
    await page.getByRole('heading', {name: '回到知识工作室'}).waitFor();
  }
  assert.deepEqual(errors, []);
  const report = {verifiedAt: new Date().toISOString(), url: base, session, signupStatus: signup.status, checks: ['registration endpoint closed', 'anonymous admin denied', 'desktop and mobile login only', 'recovery and return navigation'], pageErrors: errors};
  await writeFile('artifacts/login-fix-production.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
