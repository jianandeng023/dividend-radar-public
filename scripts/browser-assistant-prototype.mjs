import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';

const base = process.env.RADAR_BROWSER_BASE_URL ?? 'http://127.0.0.1:3100';
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1920, height: 1200 }, reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(12000);
const errors = [];
const forbidden = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
await page.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith('/api/') || (url.protocol.startsWith('http') && url.origin !== new URL(base).origin)) {
    forbidden.push(url.pathname);
    return route.abort();
  }
  return route.continue();
});
const button = name => page.getByRole('button', { name, exact: true });
const center = page.getByRole('main', { name: '业务工作区' });
const assistant = page.getByRole('region', { name: '股息助手会话' });
const scope = () => page.getByLabel('下一条问题的研究范围', { exact: true });
const draft = () => page.getByRole('textbox', { name: '向股息助手提问' });
const width = async side => Number(await page.getByRole('separator', { name: side === 'left' ? '调整导航宽度' : '调整助手宽度' }).getAttribute('aria-valuenow'));
const drag = async (name, delta) => {
  const handle = page.getByRole('separator', { name });
  const box = await handle.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
};
try {
  await page.goto(`${base}/prototype/assistant`);
  await center.getByRole('heading', { name: '自选看板', exact: true }).waitFor();
  await page.waitForFunction(() => localStorage.getItem('dividend-radar:assistant-prototype:layout:v1') !== null);
  await mkdir('/tmp/dividend-radar-prototype', { recursive: true });
  assert.equal(await center.locator('tbody tr').count(), 6);
  assert.equal(await scope().inputValue(), '发现新股票');

  // Both columns collapse independently; the composer survives all four layouts.
  await draft().fill('先保留这个问题');
  await button('收起助手').click();
  await button('收起导航').click();
  assert.equal(await button('展开导航').isVisible(), true);
  assert.equal(await button('展开助手').isVisible(), true);
  await button('展开导航').click();
  await button('展开助手').click();
  assert.equal(await draft().inputValue(), '先保留这个问题');
  await draft().fill('');
  await page.screenshot({ path: '/tmp/dividend-radar-prototype/desktop.png' });

  const originalRight = await width('right');
  await drag('调整导航宽度', 40);
  assert.equal(await width('left'), 248);
  assert.equal(await width('right'), originalRight);
  await drag('调整助手宽度', -100);
  assert.equal(await width('right'), 520);
  assert.equal(await width('left'), 248);
  await page.getByRole('separator', { name: '调整助手宽度' }).press('Home');
  assert.equal(await width('right'), 360);
  await page.getByRole('separator', { name: '调整助手宽度' }).dblclick();
  assert.equal(await width('right'), 420);
  await page.reload();
  await center.getByRole('heading', { name: '自选看板', exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-label="调整导航宽度"]')?.getAttribute('aria-valuenow') === '248');
  assert.equal(await width('left'), 248);

  // Page browsing is independent of the next question's scope.
  await page.getByRole('button', { name: /^核心收息\s*3$/ }).click();
  assert.equal(await center.locator('tbody tr').count(), 3);
  await button('询问中国移动').click();
  assert.equal(await scope().inputValue(), '中国移动');
  await assistant.getByRole('button', { name: '查看中国神华依据', exact: true }).click();
  await assistant.getByRole('heading', { name: '逐年每股分红' }).waitFor();
  await button('询问中国移动').click();
  await draft().waitFor({ state: 'visible' });
  assert.equal(await draft().isVisible(), true, 'Explicit ask must reveal chat even when the scope is unchanged.');
  await page.getByRole('button', { name: /^默认自选\s*2$/ }).click();
  assert.equal(await scope().inputValue(), '中国移动');
  await center.getByLabel('搜索股票').fill('招商');
  assert.equal(await center.locator('tbody tr').count(), 1);
  await assistant.getByRole('button', { name: '查看中国神华详情', exact: true }).click();
  await center.getByRole('heading', { name: /中国神华/ }).waitFor();
  assert.equal(await scope().inputValue(), '中国移动');
  await button('返回原页面').click();
  assert.equal(await center.getByLabel('搜索股票').inputValue(), '招商');
  assert.equal(await center.locator('tbody tr').count(), 1);

  // In-flight mock generation captures its original context even when the next scope changes.
  await draft().fill('演示趋势变化');
  await button('发送问题').click();
  await scope().selectOption('中国平安');
  await button('收起助手').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="prototype-messages"] > div').length >= 4 && !document.querySelector('button[aria-label="停止生成"]'));
  await button('展开助手').click();
  assert.equal(await scope().inputValue(), '中国平安');
  assert.ok(await assistant.getByText('本轮范围：中国移动 · 固定示例数据', { exact: true }).isVisible());

  // A context change cannot silently discard an unsent draft.
  await draft().fill('这是我的草稿');
  await scope().selectOption('中国电信');
  const confirm = page.getByRole('dialog', { name: '保留未发送的草稿？' });
  await confirm.waitFor();
  await confirm.getByRole('button', { name: '继续编辑', exact: true }).click();
  assert.equal(await scope().inputValue(), '中国平安');
  assert.equal(await draft().inputValue(), '这是我的草稿');
  await scope().selectOption('中国电信');
  await confirm.getByRole('button', { name: '保留草稿并新建会话', exact: true }).click();
  assert.equal(await scope().inputValue(), '中国电信');
  assert.equal(await draft().inputValue(), '');
  await button('恢复').click();
  assert.equal(await scope().inputValue(), '中国平安');
  assert.equal(await draft().inputValue(), '这是我的草稿');
  await draft().fill('');

  // Candidate addition is a local confirmation and leaves the center's filters alone.
  const candidate = assistant.getByRole('article', { name: '中国神华候选' }).first();
  await candidate.getByRole('button', { name: '加入分组', exact: true }).click();
  await page.getByLabel('目标分组', { exact: true }).selectOption('observe');
  await button('确认加入').click();
  assert.equal(await center.getByLabel('搜索股票').inputValue(), '招商');
  assert.equal(await candidate.getByRole('button', { name: '已加入', exact: true }).isDisabled(), true);
  await center.getByLabel('搜索股票').fill('');
  await page.getByRole('button', { name: /^观察区\s*2$/ }).click();
  assert.equal(await center.locator('tbody tr').count(), 2);
  await candidate.getByRole('button', { name: '查看中国神华依据', exact: true }).click();
  await assistant.getByRole('heading', { name: '逐年每股分红' }).waitFor();
  await button('返回对话').click();

  // Common laptop heights keep the navigation toggle reachable.
  await page.setViewportSize({ width: 1366, height: 768 });
  const navToggle = await button('收起导航').boundingBox();
  assert.ok(navToggle && navToggle.y + navToggle.height <= 768, 'Navigation controls must fit a laptop viewport.');

  // Width expansion under pressure retains the center and each minimum size.
  await page.setViewportSize({ width: 1200, height: 900 });
  await button('收起导航').click();
  await page.getByRole('separator', { name: '调整助手宽度' }).press('End');
  await button('展开导航').click();
  assert.ok(await width('left') >= 180);
  assert.ok(await width('right') >= 360);
  assert.ok((await center.boundingBox()).width >= 520);

  // Narrow-screen views retain the current draft and do not overflow the page.
  await draft().fill('手机上继续的问题');
  await draft().focus();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('dialog', { name: '股息助手工作区' }).waitFor();
  assert.equal(await draft().inputValue(), '手机上继续的问题');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: '/tmp/dividend-radar-prototype/mobile.png' });
  await button('收起助手').click();
  await button('打开股息助手').click();
  assert.equal(await draft().inputValue(), '手机上继续的问题');
  await assistant.getByRole('button', { name: '查看中国神华详情', exact: true }).first().click();
  await center.getByRole('heading', { name: /中国神华/ }).waitFor();
  await button('打开股息助手').click();
  assert.equal(await draft().inputValue(), '手机上继续的问题');
  await page.setViewportSize({ width: 1920, height: 1200 });
  assert.equal(await draft().inputValue(), '手机上继续的问题');
  assert.deepEqual(forbidden, [], 'The prototype must never contact backend/AI APIs or external hosts.');
  assert.deepEqual(errors, [], 'No browser runtime errors.');
  console.log('PASS: independent collapse/resize, persistence, cross-column detail/context, in-flight mock reply, draft guard, local add, responsive layout; zero backend/AI requests.');
} finally {
  await context.close();
  await browser.close();
}
