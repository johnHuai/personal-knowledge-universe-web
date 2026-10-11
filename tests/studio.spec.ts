import { test, expect } from '@playwright/test';
import type { UniverseData } from '@universe/knowledge';

test('Knowledge Studio persists editable knowledge and enforces publication boundaries', async ({ page, context }) => {
  test.setTimeout(120_000);
  const suffix = Date.now().toString(36);
  const domainName = `天文学验证 ${suffix}`;
  const domainSlug = `astronomy-${suffix}`;
  const typeId = `observation-${suffix}`;
  const nodeName = `星系观测 ${suffix}`;
  const nodeSlug = `galaxy-${suffix}`;
  const prerequisiteName = `观测基础 ${suffix}`;
  const roadmapName = `观测路线 ${suffix}`;
  const state = async (admin = false): Promise<UniverseData> => (await page.request.get(admin ? '/api/admin/state' : '/api/state')).json();
  const navigate = async (name: string) => page.getByRole('navigation', { name: '工作室导航' }).getByRole('button', { name, exact: true }).click();
  const saved = async (message: string) => expect(page.locator('.studio-notice[role="status"]')).toContainText(message);
  const saveForm = async (label: string) => {
    const form = page.locator('form').filter({ has: page.getByLabel(label, { exact: true }) });
    await form.getByRole('button', { name: /^(创建|保存修改)$/ }).click();
    // Consecutive node saves reuse the same success text. Wait for this save to
    // close the editor, rather than treating the previous notice as completion.
    if (label === '标题') await expect(form).toBeHidden();
  };
  const publishNode = async (title: string) => {
    await navigate('发布中心');
    await page.getByLabel(`选择发布 ${title}`, { exact: true }).check();
    await page.getByRole('button', { name: '发布所选 1 篇', exact: true }).click();
    await saved('所选内容已发布');
    await navigate('知识节点');
  };

  await page.goto('/studio');
  await expect(page.getByRole('heading', { name: /建立你的知识工作室|回到知识工作室/ })).toBeVisible();
  await page.getByLabel(/管理员密码/).fill('studio-e2e-passphrase-2026');
  await page.getByRole('button', { name: /^(创建工作室|进入工作室)$/ }).click();
  await expect(page.getByRole('heading', { name: '知识从这里生长' })).toBeVisible();

  await navigate('设置与类型');
  await page.getByLabel('类型标识（英文、数字、短横线）', { exact: true }).fill(typeId);
  const typeForm = page.locator('form').filter({ has: page.getByLabel('类型标识（英文、数字、短横线）', { exact: true }) });
  await typeForm.getByLabel('显示名称', { exact: true }).fill(`观测记录 ${suffix}`);
  await typeForm.getByRole('button', { name: '添加扩展字段' }).click();
  await typeForm.getByLabel('字段 1 标识', { exact: true }).fill('instrument');
  await typeForm.getByLabel('字段名称', { exact: true }).fill('观测仪器');
  await typeForm.getByRole('button', { name: '创建', exact: true }).click();
  await saved('内容类型已保存');

  await navigate('知识领域');
  await page.getByRole('button', { name: '新增领域', exact: true }).click();
  await page.getByLabel('领域名称', { exact: true }).fill(domainName);
  await page.getByLabel('英文名称', { exact: true }).fill('Astronomy');
  await page.getByLabel('链接标识 Slug', { exact: true }).fill(domainSlug);
  await page.getByLabel('领域描述', { exact: true }).fill('用于验证动态领域创建与内容发布。');
  await saveForm('领域名称');
  await saved('新领域已创建');
  const domain = (await state()).domains.find(item => item.slug === domainSlug)!;
  expect(domain).toBeTruthy();
  const publicPage = await context.newPage();
  await publicPage.goto(`/domains/${domainSlug}`);
  await expect(publicPage.getByRole('heading', { name: domainName, exact: true })).toBeVisible();

  await navigate('知识节点');
  await page.getByRole('button', { name: '新增节点', exact: true }).click();
  await page.getByLabel('标题', { exact: true }).fill(nodeName);
  await page.getByLabel('链接标识 Slug', { exact: true }).fill(nodeSlug);
  await page.getByLabel('所属领域', { exact: true }).selectOption(domain.id);
  await page.getByLabel('内容类型', { exact: true }).selectOption(typeId);
  await page.getByLabel('观测仪器', { exact: true }).fill('示例望远镜');
  await page.getByLabel('Markdown 正文', { exact: true }).fill('## 观测笔记\n\n这是一个示例，公式为 $E=mc^2$。\n\n```mermaid\ngraph LR\n  A[Question] --> B[Knowledge]\n```');
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await expect(page.locator('.studio-markdown-preview .katex')).toBeVisible();
  await expect(page.locator('.studio-markdown-preview .reader-diagram-svg svg')).toBeVisible({timeout:30000});
  await page.getByLabel('发布状态', { exact: true }).selectOption('published');
  await saveForm('标题');
  await saved('知识节点已创建');
  expect((await state()).entries.some(item => item.slug === nodeSlug)).toBe(false);
  expect((await page.request.get(`/api/entries/${nodeSlug}`)).status()).toBe(404);

  const editNode = async () => page.locator('.studio-list-row').filter({ hasText: nodeName }).getByRole('button', { name: '编辑', exact: true }).click();
  await editNode();
  await expect(page.getByLabel('观测仪器', { exact: true })).toHaveValue('示例望远镜');
  await page.getByLabel('发布状态', { exact: true }).selectOption('draft');
  await page.getByLabel('可见性', { exact: true }).selectOption('public');
  await saveForm('标题');
  await saved('知识节点已更新');
  expect((await page.request.get(`/api/entries/${nodeSlug}`)).status()).toBe(404);

  await editNode();
  await page.getByLabel('发布状态', { exact: true }).selectOption('published');
  await page.getByLabel('可见性', { exact: true }).selectOption('unlisted');
  await saveForm('标题');
  await saved('知识节点已更新');
  await publishNode(nodeName);
  expect((await state()).entries.some(item => item.slug === nodeSlug)).toBe(false);
  expect((await page.request.get(`/api/entries/${nodeSlug}`)).status()).toBe(200);
  await publicPage.goto(`/notes/${nodeSlug}`);
  await expect(publicPage.getByRole('heading', { name: nodeName, exact: true })).toBeVisible();

  await editNode();
  await page.getByLabel('可见性', { exact: true }).selectOption('public');
  await saveForm('标题');
  await saved('知识节点已更新');
  await publishNode(nodeName);
  const publishedNode = (await state()).entries.find(item => item.slug === nodeSlug)!;
  expect(publishedNode.metadata?.instrument).toBe('示例望远镜');

  await page.getByRole('button', { name: '新增节点', exact: true }).click();
  await page.getByLabel('标题', { exact: true }).fill(prerequisiteName);
  await page.getByLabel('所属领域', { exact: true }).selectOption(domain.id);
  await page.getByLabel('发布状态', { exact: true }).selectOption('published');
  await page.getByLabel('可见性', { exact: true }).selectOption('public');
  await saveForm('标题');
  await saved('知识节点已创建');
  await publishNode(prerequisiteName);
  const prerequisiteNode = (await state()).entries.find(item => item.title === prerequisiteName)!;

  await navigate('知识关系');
  await page.getByLabel('关系（由起点指向终点）', { exact: true }).selectOption('prerequisite');
  await page.getByLabel('后续知识（需要先修）', { exact: true }).selectOption(publishedNode.id);
  await page.getByLabel('先修知识（需要先掌握）', { exact: true }).selectOption(prerequisiteNode.id);
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await saved('知识关系已建立');
  expect((await state()).relations.some(item => item.sourceId === publishedNode.id && item.targetId === prerequisiteNode.id && item.type === 'prerequisite')).toBe(true);

  await navigate('学习路线');
  await page.getByRole('button', { name: '新增路线', exact: true }).click();
  await page.getByLabel('路线名称', { exact: true }).fill(roadmapName);
  await page.getByLabel('所属领域', { exact: true }).selectOption(domain.id);
  await page.getByLabel('可见性', { exact: true }).selectOption('public');
  await page.getByRole('button', { name: '添加步骤', exact: true }).click();
  await page.getByLabel('步骤 1 名称', { exact: true }).fill('开始观测');
  await page.getByLabel('步骤 1 关联节点', { exact: true }).selectOption(publishedNode.id);
  await page.getByRole('button', { name: '添加步骤', exact: true }).click();
  await page.getByLabel('步骤 2 名称', { exact: true }).fill('掌握基础');
  await page.getByLabel('步骤 2 关联节点', { exact: true }).selectOption(prerequisiteNode.id);
  await page.getByRole('button', { name: '上移步骤 2', exact: true }).click();
  await expect(page.getByLabel('步骤 1 名称', { exact: true })).toHaveValue('掌握基础');
  await page.getByRole('checkbox', { name: '完成', exact: true }).first().check();
  await saveForm('路线名称');
  await saved('学习路线已创建');
  const roadmap = (await state()).roadmaps.find(item => item.title === roadmapName)!;
  expect(roadmap.steps[0]).toMatchObject({ title: '掌握基础', entryId: prerequisiteNode.id, completed: true });
  expect(roadmap.steps[1]).toMatchObject({ title: '开始观测', completed: false });

  await navigate('导入与备份');
  await page.getByLabel('导入到领域', { exact: true }).selectOption(domain.id);
  await page.getByLabel('选择 Markdown 文件（可多选）', { exact: true }).setInputFiles({ name: `observation-${suffix}.markdown`, mimeType: 'text/markdown', buffer: Buffer.from(`---\ntitle: 导入笔记 ${suffix}\nvisibility: public\nstatus: published\n---\n\n参考 [[${nodeName}]]。`) });
  await expect(page.getByRole('heading', { name: '导入预览 · 1 个文件' })).toBeVisible();
  await page.getByRole('button', { name: '确认导入 1 个私有草稿', exact: true }).click();
  await saved('Markdown 导入完成');
  const imported = (await state(true)).entries.find(item => item.title === `导入笔记 ${suffix}`)!;
  expect(imported).toMatchObject({ visibility: 'private', status: 'draft' });
  expect((await state()).entries.some(item => item.id === imported.id)).toBe(false);

  await navigate('导入与备份');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 JSON', exact: true }).click();
  expect((await downloadPromise).suggestedFilename()).toMatch(/^knowledge-universe-.*\.json$/);
  await saved('知识库备份已生成');
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '回到知识工作室' })).toBeVisible();
  expect((await page.request.get('/api/admin/state')).status()).toBe(401);
  await publicPage.close();
});
