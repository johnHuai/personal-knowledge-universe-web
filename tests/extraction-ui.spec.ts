import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Entry, UniverseData } from '@universe/knowledge';

const password = 'studio-e2e-passphrase-2026';
const endpoint = '/api/workbench/extraction';
async function login(page: Page) {
  const session = await (await page.request.get('/api/session')).json();
  const response = await page.request.post(session.needsSetup ? '/api/setup' : '/api/login', { data: { password } });
  expect(response.ok()).toBeTruthy();
}
async function createNote(page: Page, title: string, body: string): Promise<Entry> {
  const response = await page.request.post('/api/entries', { data: {
    title, slug: `extraction-${crypto.randomUUID()}`, type: 'note', domainId: 'mathematics',
    visibility: 'private', status: 'draft', body,
  } });
  expect(response.status()).toBe(201);
  return response.json();
}
const state = async (page: Page): Promise<UniverseData> => (await page.request.get('/api/admin/state')).json();
async function chooseSource(page: Page, title: string) {
  await page.goto('/studio');
  await page.getByRole('navigation', { name: '工作室导航' }).getByRole('button', { name: '知识提取', exact: true }).click();
  await page.getByLabel('筛选来源笔记', { exact: true }).fill(title);
  await page.getByLabel(`提取来源 ${title}`, { exact: true }).check();
}
async function analyze(page: Page, refresh = false) {
  const pending = page.waitForResponse(response => response.url().endsWith(`${endpoint}/preview`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: refresh ? '更新关系与路线预览' : '分析所选笔记', exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(200);
  return response.json();
}
async function saveExtraction(page: Page) {
  const pending = page.waitForResponse(response => response.url().endsWith(`${endpoint}/confirm`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: '保存提取结果', exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(201);
  await expect(page.getByRole('heading', { name: '提取结果已保存', exact: true })).toBeVisible();
  return response.json();
}
async function publish(page: Page, id: string) {
  const editor = await (await page.request.get(`/api/workbench/entries/${id}`)).json();
  const draft = await page.request.put(`/api/workbench/entries/${id}`, { data: { entry: { visibility: 'public' }, baseVersion: editor.version } });
  expect(draft.status()).toBe(200);
  const saved = await draft.json();
  const published = await page.request.post(`/api/workbench/entries/${id}/publish`, { data: { baseVersion: saved.version } });
  expect(published.status()).toBe(200);
}

test('extraction reviews selected knowledge, preserves originals, reuses results and exposes only public provenance', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await login(page);
  const suffix = Date.now().toString(36);
  const title = `提取浏览器检查 ${suffix}`;
  const definition = `测试度量 ${suffix}`;
  const theorem = `测试三角不等式 ${suffix}`;
  const concept = `暂不提取的概念 ${suffix}`;
  const body = `# 原笔记完整保留\n\n这是完整笔记的上下文。\n\n## 定义 1（${definition}）\n\n度量满足非负性、对称性和三角不等式。\n\n$$d(x,z) \\leq d(x,y)+d(y,z)$$\n\n## 定理 2（${theorem}）\n\n前置知识：[[${definition}]]\n\n在度量空间中，三角不等式可以迭代使用。\n\n## 概念：${concept}\n\n这一段仍然只保留在原笔记中。`;
  const source = await createNote(page, title, body);
  await chooseSource(page, title);
  await page.getByLabel('路线名称', { exact: true }).fill(`度量学习路线 ${suffix}`);
  const first = await analyze(page);
  expect(first.candidates.map((item: { type: string }) => item.type)).toEqual(['definition', 'theorem', 'concept']);
  expect(first.candidates.every((item: { status: string }) => item.status === 'new')).toBe(true);
  const definitionCard = page.locator('.extraction-candidate').filter({ has: page.getByLabel(`提取条目 ${definition}`, { exact: true }) });
  await expect(definitionCard).toContainText('新建私有草稿');
  await definitionCard.getByText('查看原文片段', { exact: true }).click();
  await expect(definitionCard.locator('.katex')).toBeVisible();
  await page.getByLabel(`提取条目 ${concept}`, { exact: true }).uncheck();
  await expect(page.getByRole('button', { name: '保存提取结果', exact: true })).toBeHidden();
  const selected = await analyze(page, true);
  expect(selected.candidates.filter((item: { selected: boolean }) => item.selected)).toHaveLength(2);
  expect(selected.roadmap.mode).toBe('prerequisites');
  const stepTitles = selected.roadmap.steps.map((step: { title: string }) => step.title);
  expect(stepTitles.indexOf(definition)).toBeLessThan(stepTitles.indexOf(theorem));
  expect(stepTitles).not.toContain(concept);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole('button', { name: '保存提取结果', exact: true })).toBeEnabled();
  await page.setViewportSize({ width: 1440, height: 1000 });
  const saved = await saveExtraction(page);
  expect(saved.createdEntryIds).toHaveLength(2);
  expect(saved.reusedEntryIds).toHaveLength(0);
  const after = await state(page);
  const children = after.entries.filter(entry => saved.createdEntryIds.includes(entry.id));
  expect(children).toHaveLength(2);
  expect(children.every(entry => entry.status === 'draft' && entry.visibility === 'private')).toBe(true);
  expect(after.entries.find(entry => entry.id === source.id)?.body).toBe(body);
  expect(after.entries.some(entry => entry.title === concept)).toBe(false);
  const definitionEntry = children.find(entry => entry.type === 'definition')!;
  const theoremEntry = children.find(entry => entry.type === 'theorem')!;
  expect(after.relations.some(edge => edge.sourceId === source.id && edge.targetId === definitionEntry.id && edge.type === 'contains')).toBe(true);
  expect(after.relations.some(edge => edge.sourceId === theoremEntry.id && edge.targetId === definitionEntry.id && edge.type === 'prerequisite')).toBe(true);
  expect(after.roadmaps.find(route => route.id === saved.roadmapId)?.visibility).toBe('private');
  const publicBefore = await (await page.request.get('/api/state')).json();
  expect(publicBefore.entries.some((entry: Entry) => saved.createdEntryIds.includes(entry.id))).toBe(false);

  const repeated = await analyze(page);
  expect(repeated.candidates.filter((item: { status: string }) => item.status === 'existing')).toHaveLength(2);
  await page.getByLabel(`提取条目 ${concept}`, { exact: true }).uncheck();
  await analyze(page, true);
  const reused = await saveExtraction(page);
  expect(reused.createdEntryIds).toEqual([]);
  expect([...reused.reusedEntryIds].sort()).toEqual([...saved.createdEntryIds].sort());
  expect(reused.createdRelationIds).toEqual([]);
  expect(reused.roadmapId).toBe(saved.roadmapId);
  expect((await state(page)).entries).toHaveLength(after.entries.length);

  await publish(page, definitionEntry.id);
  await publish(page, theoremEntry.id);
  const visitor = await browser.newContext();
  const reader = await visitor.newPage();
  try {
    await reader.goto(`http://127.0.0.1:5173/notes/${definitionEntry.slug}`);
    await expect(reader.getByRole('heading', { level: 1, name: definition })).toBeVisible();
    await expect(reader.getByRole('heading', { name: /来源笔记/ })).toBeHidden();
    await expect(reader.locator(`a[href="/notes/${source.slug}"]`)).toHaveCount(0);
    const visible = await (await visitor.request.get(`http://127.0.0.1:5173/api/public/entries/${definitionEntry.slug}`)).json();
    expect(Object.keys(visible.metadata || {}).some(key => key.startsWith('internalExtraction'))).toBe(false);
    expect(JSON.stringify(visible)).not.toContain(source.id);

    await publish(page, source.id);
    await reader.goto(`http://127.0.0.1:5173/notes/${source.slug}`);
    await expect(reader.getByRole('heading', { name: /本文知识条目/ })).toBeVisible();
    await expect(reader.locator('.reader-note-knowledge').getByRole('link', { name: definition, exact: false })).toBeVisible();
    await expect(reader.locator('.reader-note-knowledge').getByRole('link', { name: theorem, exact: false })).toBeVisible();
    await expect(reader.locator('.reader-prose')).toContainText('这一段仍然只保留在原笔记中。');
    await reader.goto(`http://127.0.0.1:5173/notes/${definitionEntry.slug}`);
    await expect(reader.getByRole('heading', { name: /来源笔记/ })).toBeVisible();
    await expect(reader.locator('.reader-source-notes').getByRole('link', { name: title, exact: true })).toHaveAttribute('href', `/notes/${source.slug}`);
  } finally { await visitor.close(); }
});

test('a changed source invalidates the extraction preview without creating knowledge or a roadmap', async ({ page }) => {
  await login(page);
  const suffix = Date.now().toString(36);
  const title = `提取过期预览 ${suffix}`;
  const source = await createNote(page, title, `## 定义：版本检查 ${suffix}\n\n这是预览时的定义。`);
  await chooseSource(page, title);
  await analyze(page);
  const before = await state(page);
  const editor = await (await page.request.get(`/api/workbench/entries/${source.id}`)).json();
  const changedBody = `${editor.entry.body}\n\n这里新增了必须重新核对的条件。`;
  const edit = await page.request.put(`/api/workbench/entries/${source.id}`, { data: { entry: { body: changedBody }, baseVersion: editor.version } });
  expect(edit.status()).toBe(200);
  const pending = page.waitForResponse(response => response.url().endsWith(`${endpoint}/confirm`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: '保存提取结果', exact: true }).click();
  expect((await pending).status()).toBe(409);
  await expect(page.locator('.extraction-panel').getByRole('alert')).toContainText('请重新预览');
  await expect(page.getByRole('heading', { name: '提取结果已保存', exact: true })).toBeHidden();
  const after = await state(page);
  expect(after.entries.map(entry => entry.id).sort()).toEqual(before.entries.map(entry => entry.id).sort());
  expect(after.relations).toEqual(before.relations);
  expect(after.roadmaps).toEqual(before.roadmaps);
  const current = await (await page.request.get(`/api/workbench/entries/${source.id}`)).json();
  expect(current.entry.body).toBe(changedBody);
  const fresh = await analyze(page);
  expect(fresh.candidates[0].body).toContain('必须重新核对的条件');
  await expect(page.getByRole('button', { name: '保存提取结果', exact: true })).toBeEnabled();
});
