import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const password = 'studio-e2e-passphrase-2026';
async function login(page: Page) {
  const session = await (await page.request.get('/api/session')).json();
  await page.request.post(session.needsSetup ? '/api/setup' : '/api/login', { data: { password } });
}
async function note(page: Page, title: string, extra = {}) {
  const response = await page.request.post('/api/entries', { data: { title, slug: `performance-${Date.now()}`, type: 'note', domainId: 'mathematics', visibility: 'private', status: 'draft', body: '初始内容', ...extra } });
  expect(response.ok()).toBeTruthy(); return response.json();
}
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: '工作室导航' }).getByRole('button', { name, exact: true }).click();
async function edit(page: Page, title: string) {
  await nav(page, '知识节点');
  await page.locator('.studio-list-row').filter({ hasText: title }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByLabel('Markdown 正文', { exact: true })).toBeEnabled();
}

test('Studio login is independent of the public catalog and does not recheck the accepted login', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/')) calls.push(new URL(request.url()).pathname); });
  await page.route('**/api/public/catalog', route => route.abort());
  await page.goto('/studio');
  await page.getByLabel(/管理员密码/).fill(password);
  calls.length = 0;
  await page.getByRole('button', { name: /^(创建工作室|进入工作室)$/ }).click();
  await expect(page.getByRole('heading', { name: '知识从这里生长' })).toBeVisible();
  expect(calls.filter(path => path === '/api/login' || path === '/api/setup')).toHaveLength(1);
  expect(calls.filter(path => path === '/api/admin/state')).toHaveLength(1);
  expect(calls).not.toContain('/api/session');
  expect(calls).not.toContain('/api/public/catalog');
});

test('large math edits keep the preview stable during typing and save without reloading all state', async ({ page }) => {
  test.setTimeout(120000);
  await login(page);
  const body = Array.from({ length: 180 }, (_, i) => `## 定理 ${i}\n\n$$\n\\int_0^1 x^{${i}}\\,dx=\\frac{1}{${i+1}}\n$$\n\n`).join('');
  const entry = await note(page, '长文输入与保存检查', { body });
  await page.goto('/studio'); await edit(page, entry.title);
  const area = page.getByLabel('Markdown 正文', { exact: true });
  await expect(page.locator('.studio-markdown-preview .katex')).toHaveCount(180);
  await page.locator('.studio-markdown-preview .reader-prose').evaluate(element => {
    (window as any).previewMutations = 0;
    new MutationObserver(() => (window as any).previewMutations++).observe(element, { childList: true, subtree: true, characterData: true });
  });
  await area.focus(); await area.press('Control+End');
  await area.pressSequentially('instant text', { delay: 10 });
  expect(await area.inputValue()).toBe(body + 'instant text');
  expect(await page.evaluate(() => (window as any).previewMutations)).toBe(0);
  const reloads: string[] = [];
  page.on('request', request => { if (/\/api\/(admin\/state|session|public\/catalog)/.test(request.url())) reloads.push(request.url()); });
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(area).toBeHidden();
  expect(reloads).toEqual([]);
  const saved = await (await page.request.get(`/api/workbench/entries/${entry.id}`)).json();
  expect(saved.entry.body).toBe(body + 'instant text');
  expect((await page.request.get(`/api/public/entries/${entry.slug}`)).status()).toBe(404);
});

test('slow autosave serializes queued edits and preserves the final input', async ({ page }) => {
  await login(page); const entry = await note(page, '慢网速连续编辑检查');
  await page.goto('/studio'); await edit(page, entry.title);
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void; const firstStarted = new Promise<void>(resolve => { started = resolve; });
  let count = 0; let active = 0; let peak = 0; const statuses: number[] = [];
  await page.route(`**/api/workbench/entries/${entry.id}?history=omit`, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    count++; active++; peak = Math.max(peak, active);
    if (count === 1) { started(); await held; }
    const response = await route.fetch(); statuses.push(response.status());
    await route.fulfill({ response }); active--;
  });
  const area = page.getByLabel('Markdown 正文', { exact: true });
  await area.fill('第一段'); await firstStarted;
  await area.fill('第二段'); await page.waitForTimeout(1350);
  await area.fill('第三段：最后输入不能丢失'); await page.waitForTimeout(1350);
  release();
  await expect(page.locator('.autosave-state')).toHaveText('已保存 · 工作草稿');
  expect(peak).toBe(1); expect(statuses).toEqual([200, 200]);
  const saved = await (await page.request.get(`/api/workbench/entries/${entry.id}`)).json();
  expect(saved.entry.body).toBe('第三段：最后输入不能丢失');
  await expect(area).toHaveValue(saved.entry.body);
  await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
  await edit(page, entry.title); await expect(area).toHaveValue(saved.entry.body);
});

test('publishing scope is editable in place, stays private until publish, and blocks hidden domains', async ({ page }) => {
  await login(page); const entry = await note(page, '发布中心范围检查');
  const domain = await (await page.request.post('/api/domains', { data: { name: '私有领域检查', slug: `private-${Date.now()}`, visibility: 'private' } })).json();
  const hidden = await note(page, '隐藏领域中的笔记', { slug: `hidden-note-${Date.now()}`, domainId: domain.id, visibility: 'public' });
  await page.goto('/studio'); await nav(page, '发布中心');
  const select = page.getByLabel(`选择发布 ${entry.title}`, { exact: true });
  await expect(select).toBeDisabled();
  await page.getByLabel(`发布范围 ${entry.title}`, { exact: true }).selectOption('unlisted');
  await expect(select).toBeEnabled();
  expect((await page.request.get(`/api/public/entries/${entry.slug}`)).status()).toBe(404);
  await select.check(); await expect(select).toBeChecked();
  await expect(page.getByLabel(`选择发布 ${hidden.title}`, { exact: true })).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('section.studio-card').filter({ has: select }).screenshot({ path: 'artifacts/studio-performance/publish-mobile.png' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('section.studio-card').filter({ has: select }).screenshot({ path: 'artifacts/studio-performance/publish-desktop.png' });
  await page.getByRole('button', { name: '发布所选 1 篇', exact: true }).click();
  await expect(page.locator('.studio-notice').first()).toContainText('所选内容已发布');
  expect((await page.request.get(`/api/public/entries/${entry.slug}`)).status()).toBe(200);
  const publicState = await (await page.request.get('/api/state')).json();
  expect(publicState.entries.some((item: { id: string }) => item.id === entry.id)).toBe(false);
  expect((await page.request.get(`/api/public/entries/${hidden.slug}`)).status()).toBe(404);
});

test('switching notes keeps separate recovery copies and a late save cannot overwrite the next editor', async ({ page }) => {
  await login(page);
  const first = await note(page, '恢复副本 A');
  const second = await note(page, '恢复副本 B');
  await page.goto('/studio'); await edit(page, first.title);
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void; const startedPromise = new Promise<void>(resolve => { started = resolve; });
  await page.route(`**/api/workbench/entries/${first.id}?history=omit`, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    started(); await held; await route.fulfill({ response: await route.fetch() });
  });
  const area = page.getByLabel('Markdown 正文', { exact: true });
  await area.fill('A 已提交版本'); await startedPromise;
  await area.fill('A 最后输入尚未提交');
  page.on('dialog', dialog => dialog.accept());
  await page.locator('.studio-list-row').filter({ hasText: second.title }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(area).toBeEnabled();
  await area.fill('B 的编辑内容'); release();
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(area).toBeHidden();
  const stored = await (await page.request.get(`/api/workbench/entries/${second.id}`)).json();
  expect(stored.entry.body).toBe('B 的编辑内容');
  await page.getByRole('button', { name: '恢复编辑', exact: true }).click();
  await expect(page.getByLabel('标题', { exact: true })).toHaveValue(first.title);
  await expect(area).toHaveValue('A 最后输入尚未提交');
  // Closing preserves the last input, either in the completed save or in its
  // browser recovery copy (autosave can finish while scrolling to the button).
  await area.fill('A 关闭前最后一个字');
  await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
  const copies = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('universe:editing-recovery:v3')).map(key => JSON.parse(localStorage.getItem(key)!)));
  const latest = await (await page.request.get(`/api/workbench/entries/${first.id}`)).json();
  expect(copies.some(copy => copy.entry.body === 'A 关闭前最后一个字') || latest.entry.body === 'A 关闭前最后一个字').toBe(true);
});
