import { test, expect, type Page } from '@playwright/test';
import type { UniverseData } from '@universe/knowledge';

async function login(page: Page) {
  await page.goto('/studio');
  await page.getByLabel(/管理员密码/).fill('studio-e2e-passphrase-2026');
  await page.getByRole('button', { name: /^(创建工作室|进入工作室)$/ }).click();
  await expect(page.getByRole('heading', { name: '知识从这里生长' })).toBeVisible();
}
async function navigate(page: Page, name: string) {
  await page.getByRole('navigation', { name: '工作室导航' }).getByRole('button', { name, exact: true }).click();
}

test('unsaved inbox blocks navigation, recovers locally and becomes a private note', async ({ page }) => {
  await login(page); await page.setViewportSize({ width: 390, height: 844 });
  await navigate(page, '灵感收件箱');
  const idea = `待研究问题 ${Date.now().toString(36)}`;
  await page.getByLabel('快速记录', { exact: true }).fill(idea);
  page.once('dialog', dialog => dialog.dismiss());
  await navigate(page, '总览');
  await expect(page.getByLabel('快速记录', { exact: true })).toHaveValue(idea);
  page.once('dialog', dialog => dialog.accept());
  await navigate(page, '总览'); await navigate(page, '灵感收件箱');
  await page.getByRole('button', { name: '恢复上次未保存内容' }).click();
  await expect(page.getByLabel('快速记录', { exact: true })).toHaveValue(idea);
  await page.getByRole('button', { name: '收进收件箱', exact: true }).click();
  await expect(page.locator('.studio-notice')).toContainText('想法已收进收件箱');
  const item = page.locator('section.studio-card').filter({ has: page.locator('.inbox-body', { hasText: idea }) });
  await item.getByRole('button', { name: '整理为私有笔记' }).click();
  await expect(page.getByRole('heading', { name: '编辑知识节点' })).toBeVisible();
  await expect(page.getByLabel('可见性', { exact: true })).toHaveValue('private');
  await expect(page.getByLabel('Markdown 正文', { exact: true })).toContainText(idea);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('home settings and bibliography import persist and private aliases are searchable', async ({ page }) => {
  await login(page);
  const initial = await (await page.request.get('/api/workbench/site')).json();
  const suffix = Date.now().toString(36);
  try {
    await navigate(page, '首页与领域模板');
    await page.getByLabel('首页主标题', { exact: true }).fill(`我的科研笔记 ${suffix}`);
    await page.getByRole('button', { name: '保存首页与模板', exact: true }).click();
    await expect(page.locator('.studio-notice')).toContainText('首页与领域模板已保存');
    const site = await (await page.request.get('/api/workbench/site')).json();
    expect(site.home.title).toBe(`我的科研笔记 ${suffix}`);
    await navigate(page, '文献与符号');
    await page.getByLabel('文献原文', { exact: true }).fill(`@article{curvature${suffix}, title={Geometry ${suffix}}, author={Doe, Jane}, year={2024}, doi={10.1000/example}}`);
    await page.getByRole('button', { name: '预览文献导入', exact: true }).click();
    await expect(page.locator('.studio-import-preview')).toContainText(`Geometry ${suffix}`);
    await page.getByRole('button', { name: '确认导入 1 条文献', exact: true }).click();
    await expect(page.locator('.studio-notice')).toContainText('文献已导入为私有草稿');
    const state: UniverseData = await (await page.request.get('/api/admin/state')).json();
    const paper = state.entries.find(entry => entry.title === `Geometry ${suffix}`)!;
    expect(paper).toMatchObject({ status: 'draft', visibility: 'private' });
    await page.request.put(`/api/entries/${paper.id}`, { data: { ...paper, metadata: { ...paper.metadata, aliases: `中文别名${suffix}` } } });
    await navigate(page, '私人知识搜索');
    await page.getByLabel('私人知识搜索', { exact: true }).fill(`中文别名${suffix}`);
    await expect(page.locator('.private-search-result')).toContainText(`Geometry ${suffix}`);
    const publicSearch = await (await page.request.get(`/api/public/search?q=${encodeURIComponent(suffix)}`)).json();
    expect(JSON.stringify(publicSearch)).not.toContain(paper.id);
  } finally { await page.request.put('/api/workbench/site', { data: initial }); }
});

test('password recovery submits the optional authenticator code without persisting credentials', async ({ page }) => {
  let body: Record<string, string> | undefined;
  await page.route('**/api/reset-password', async route => {
    body = route.request().postDataJSON();
    await route.fulfill({ status: 200, json: { reset: true } });
  });
  await page.goto('/studio#type=recovery&access_token=isolated-test-token');
  await expect(page.getByRole('heading', { name: '重置管理员密码' })).toBeVisible();
  await page.getByLabel('新密码', { exact: true }).fill('isolated-reset-password-2026');
  await page.getByLabel('再次输入新密码', { exact: true }).fill('isolated-reset-password-2026');
  await page.getByLabel('认证器验证码（已启用双因素时填写）').fill('123456');
  await page.getByRole('button', { name: '保存新密码' }).click();
  await expect(page.getByRole('status')).toContainText('密码已重置');
  expect(body).toEqual({ accessToken: 'isolated-test-token', password: 'isolated-reset-password-2026', code: '123456' });
  expect(page.url()).not.toContain('isolated-test-token');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('isolated-reset-password');
});

test('operations distinguishes scheduler readiness and server-backed downloads', async ({ page }) => {
  await login(page);
  await page.route('**/api/operations', route => route.fulfill({ json: {
    checkedAt: '2026-10-10T00:00:00Z', mode: 'local', health: { database: 'ok', latencyMs: 1 },
    counts: { entries: 1, domains: 1, relations: 0, roadmaps: 0 }, storage: { files: 0, bytes: 0 },
    backup: { plan: { enabled: true, interval: 'weekly', destination: 'cloud' }, due: false,
      scheduler: { configured: false, status: 'unconfigured', message: '计划已保存，定时任务尚未配置' },
      lastSuccess: '2026-10-10T00:00:00Z', history: [
        { id: 'browser-download', at: '2026-10-10T00:00:00Z', status: 'success', downloadable: false, message: '浏览器完整备份已生成' },
        { id: 'cloud-archive', at: '2026-10-09T00:00:00Z', status: 'success', downloadable: true, message: '私有云端副本' },
      ] }, release: { version: '0.4.0', deploymentUrl: '', commit: '', gitConnected: false }, incidents: [],
  } }));
  await navigate(page, '运行与账号');
  await expect(page.getByText(/定时执行：尚未配置/)).toBeVisible();
  await expect(page.getByRole('link', { name: '下载完整备份 ZIP' })).toHaveCount(1);
  await expect(page.getByRole('link', { name: '下载完整备份 ZIP' })).toHaveAttribute('href', '/api/operations/backups/cloud-archive');
  await expect(page.getByText('Git 自动发布').locator('..')).toContainText('尚未连接');
});

test('saved private drafts have a complete owner preview and remain unavailable to visitors', async ({ page, browser }) => {
  await login(page);
  const state: UniverseData = await (await page.request.get('/api/admin/state')).json();
  const suffix = Date.now().toString(36);
  const result = await page.request.post('/api/entries', { data: { title: `私有证明 ${suffix}`, slug: `private-proof-${suffix}`, domainId: state.domains[0].id,
    type: 'theorem', status: 'draft', visibility: 'private', body: '## 几何直觉 {#intuition}\n\n正文只用于验收。',
    metadata: { assumptions: '有限维空间。', statement: '预览中的结论。', proofs: JSON.stringify([{ id: 'stable-proof', title: '第一种证明', body: '私有推导内容。' }]) },
  } });
  expect(result.ok()).toBe(true); const entry = await result.json();
  await page.goto(`/studio/preview/${entry.id}#proof-stable-proof`);
  await expect(page.getByRole('heading', { name: `私有证明 ${suffix}`, exact: true })).toBeVisible();
  await expect(page.locator('#academic-assumptions')).toContainText('有限维空间');
  await expect(page.locator('#proof-stable-proof')).toHaveAttribute('open', '');
  await expect(page.locator('#proof-stable-proof')).toContainText('私有推导内容');
  await page.getByRole('button', { name: '手机', exact: true }).click();
  await expect(page.frameLocator('iframe.preview-phone').getByRole('heading', { name: `私有证明 ${suffix}`, exact: true })).toBeVisible();
  const visitor = await browser.newContext();
  try {
    expect((await visitor.request.get(`http://127.0.0.1:5173/api/workbench/preview/${entry.id}`)).status()).toBe(401);
    expect((await visitor.request.get(`http://127.0.0.1:5173/api/public/entries/${entry.slug}`)).status()).toBe(404);
  } finally { await visitor.close(); }
});
