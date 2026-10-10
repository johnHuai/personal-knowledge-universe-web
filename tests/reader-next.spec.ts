import {test,expect} from '@playwright/test';

test('reading settings persist and display equations expose copy and deep links',async({page,context})=>{
 await context.grantPermissions(['clipboard-read','clipboard-write']);
 await page.goto('/notes/riemannian-metric');
 await expect(page.locator('.site-header')).toHaveAttribute('data-ready','true');
 await page.locator('.reader-controls summary').click();
 await page.getByRole('button',{name:'暖纸',exact:true}).click();
 await expect(page.locator('.reader-page')).toHaveAttribute('data-reader-theme','paper');
 await page.getByLabel('正文宽度').selectOption('wide');
 await expect(page.locator('.reader-page')).toHaveClass(/reader-width-wide/);
 const equation=page.locator('.reader-equation').first();
 await expect(equation).toBeVisible();
 await equation.getByRole('button',{name:/复制公式/}).click();
 await expect(equation.getByRole('button')).toHaveText('已复制');
 expect(await page.evaluate(()=>navigator.clipboard.readText())).not.toBe('');
 await page.reload();
 await expect(page.locator('.reader-page')).toHaveAttribute('data-reader-theme','paper');
 await expect(page.locator('.reader-page')).toHaveClass(/reader-width-wide/);
 await page.setViewportSize({width:390,height:844});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('public catalog omits full bodies while reader and search fetch requested content',async({page,request})=>{
 const response=await request.get('/api/public/catalog');expect(response.ok()).toBe(true);
 const catalog=await response.json();expect(catalog.entries.length).toBeGreaterThan(0);
 expect(catalog.entries.every((entry:{body:string})=>entry.body==='')).toBe(true);
 const reading=await request.get('/api/public/entries/riemannian-metric');expect(reading.ok()).toBe(true);expect((await reading.json()).body.length).toBeGreaterThan(0);
 await page.goto('/');await expect(page.locator('.site-header')).toHaveAttribute('data-ready','true');
 await page.keyboard.press('Control+k');
 const searched=page.waitForResponse(response=>response.url().includes('/api/public/search?')&&response.url().includes('q='));
 await page.getByRole('textbox',{name:'搜索知识宇宙'}).fill('流形');await searched;
 await expect(page.locator('.search-results>button').first()).toBeVisible();
 await page.keyboard.press('Escape');await page.goto('/collections');await expect(page.locator('.topics-page')).toBeVisible();
});
