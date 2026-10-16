import { test, expect } from '@playwright/test';
import type { UniverseData } from '@universe/knowledge';

test('domain templates, visual connections, and dragged roadmap steps persist', async ({ page, context }) => {
  test.setTimeout(120_000);
  const suffix = Date.now().toString(36);
  const title = `模板领域 ${suffix}`;
  const slug = `template-${suffix}`;
  const state = async (): Promise<UniverseData> => (await page.request.get('/api/admin/state')).json();
  const navigate = async (name: string) => page.getByRole('navigation', { name: '工作室导航' }).getByRole('button', { name, exact: true }).click();
  const saved = async (message: string) => expect(page.locator('.studio-notice[role="status"]')).toContainText(message);
  await page.goto('/studio');
  await expect(page.getByRole('heading', { name: /建立你的知识工作室|回到知识工作室/ })).toBeVisible();
  await page.getByLabel(/管理员密码/).fill('studio-e2e-passphrase-2026');
  await page.getByRole('button', { name: /^(创建工作室|进入工作室)$/ }).click();
  await expect(page.getByRole('heading', { name: '知识从这里生长' })).toBeVisible();
  await navigate('知识领域');
  await page.getByRole('button', { name: '新增领域', exact: true }).click();
  await page.getByLabel('领域名称', { exact: true }).fill(title);
  await page.getByLabel('链接标识 Slug', { exact: true }).fill(slug);
  await page.getByLabel('领域模板', { exact: true }).selectOption('physics');
  await expect(page.locator('.studio-template-preview')).toContainText('实验与观测');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await saved('新领域已创建');
  const domain = (await state()).domains.find(item => item.slug === slug)!;
  expect(domain.template).toBe('physics');
  const publicPage = await context.newPage();
  await publicPage.goto(`/domains/${slug}`);
  await expect(publicPage.locator('.site-header')).toHaveAttribute('data-ready', 'true');
  const tabs = publicPage.locator('.tabs');
  await expect(tabs.getByRole('button', { name: /^方程/ })).toBeVisible();
  await tabs.getByRole('button', { name: /^实验与观测/ }).click();
  await expect(publicPage.getByRole('heading', { name: '还没有公开的实验与观测' })).toBeVisible();

  // Create two isolated nodes through the editor to exercise graph connections without seed-data assumptions.
  const names = [`图谱起点 ${suffix}`, `图谱终点 ${suffix}`];
  await navigate('知识节点');
  for (const name of names) {
    await page.getByRole('button', { name: '新增节点', exact: true }).click();
    await page.getByLabel('标题', { exact: true }).fill(name);
    await page.getByLabel('所属领域', { exact: true }).selectOption(domain.id);
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await saved('知识节点已创建');
  }
  const data = await state();
  const [source, target] = names.map(name => data.entries.find(entry => entry.title === name)!);
  await navigate('图谱编辑');
  await page.getByLabel('图谱领域', { exact: true }).selectOption(domain.id);
  await page.getByLabel('拖拽连线关系', { exact: true }).selectOption('related');
  const sourcePort = page.getByRole('button', { name: `从 ${source.title} 建立连接`, exact: true });
  const targetNode = page.getByRole('button', { name: `选择节点 ${target.title}`, exact: true });
  await sourcePort.scrollIntoViewIfNeeded();
  const from = (await sourcePort.boundingBox())!;
  const to = (await targetNode.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
  await saved('图谱关系已建立');
  const relation = (await state()).relations.find(item => item.sourceId === source.id && item.targetId === target.id)!;
  expect(relation.type).toBe('related');
  // Keyboard selection also exposes relation editing when a narrow screen makes pointer targets small.
  const edge = page.getByRole('button', { name: `编辑连线 ${source.title} 到 ${target.title}`, exact: true });
  await edge.focus();
  await page.keyboard.press('Enter');
  await page.getByLabel('图谱关系类型', { exact: true }).selectOption('prerequisite');
  await page.getByRole('button', { name: '保存图谱关系', exact: true }).click();
  await saved('图谱关系已更新');
  expect((await state()).relations.find(item => item.id === relation.id)?.type).toBe('prerequisite');

  const targetBox = (await targetNode.boundingBox())!;
  const originalPosition = await targetNode.getAttribute('transform');
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2 + 25, targetBox.y + targetBox.height / 2 + 45, { steps: 8 });
  await page.mouse.up();
  await expect(targetNode).not.toHaveAttribute('transform', originalPosition!);
  const movedPosition = await targetNode.getAttribute('transform');
  await page.getByRole('button', { name: '保存布局到账号', exact: true }).click();
  await saved('图谱布局已保存到账号');
  await navigate('知识领域');
  await navigate('图谱编辑');
  await page.getByLabel('图谱领域', { exact: true }).selectOption(domain.id);
  await expect(page.getByRole('button', { name: `选择节点 ${target.title}`, exact: true })).toHaveAttribute('transform', movedPosition!);

  await navigate('学习路线');
  await page.getByRole('button', { name: '新增路线', exact: true }).click();
  await page.getByLabel('路线名称', { exact: true }).fill(`拖动路线 ${suffix}`);
  await page.getByLabel('所属领域', { exact: true }).selectOption(domain.id);
  for (const [index, name] of ['基础知识', '后续知识'].entries()) {
    await page.getByRole('button', { name: '添加步骤', exact: true }).click();
    await page.getByLabel(`步骤 ${index + 1} 名称`, { exact: true }).fill(name);
  }
  await page.getByRole('button', { name: '拖动步骤 2 调整顺序', exact: true }).dragTo(page.locator('.studio-step').first());
  await expect(page.getByLabel('步骤 1 名称', { exact: true })).toHaveValue('后续知识');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await saved('学习路线已创建');
  expect((await state()).roadmaps.find(item => item.title === `拖动路线 ${suffix}`)?.steps.map(step => step.title)).toEqual(['后续知识', '基础知识']);
  await publicPage.close();
});

test('cloud gate only offers login and recovery, even with stale signup capability', async ({ page }) => {
  const requests: { email: string; password: string }[] = [];
  await page.route('**/api/studio/bootstrap?format=chunks', route => route.fulfill({ json: { session: { authenticated: false, needsSetup: false, mode: 'supabase', canSignup: true }, state: null } }));
  await page.route('**/api/login', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ status: 403, json: { error: '该账号尚未被授予管理权限。' } });
  });
  await page.goto('/studio');
  await expect(page.getByRole('heading', { name: '回到知识工作室' })).toBeVisible();
  await expect(page.getByRole('button', { name: /注册/ })).toHaveCount(0);
  await expect(page.getByText('仅站点管理员可登录，不开放注册。忘记密码时可通过管理员邮箱找回。')).toBeVisible();
  await page.getByLabel('管理员邮箱', { exact: true }).fill('unapproved@example.com');
  await page.getByLabel('管理员密码', { exact: true }).fill('unapproved-test-password');
  await page.getByRole('button', { name: '进入工作室', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('尚未被授予管理权限');
  await expect(page.getByRole('navigation', { name: '工作室导航' })).toHaveCount(0);
  expect(requests[0].email).toBe('unapproved@example.com');
  await page.getByRole('button', { name: '忘记密码？', exact: true }).click();
  await expect(page.getByRole('heading', { name: '找回管理员密码' })).toBeVisible();
  await page.getByRole('button', { name: '返回登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '回到知识工作室' })).toBeVisible();
  await expect(page.getByRole('button', { name: /注册/ })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: '工作室导航' })).toHaveCount(0);
});
