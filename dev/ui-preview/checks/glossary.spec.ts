// [INPUT]: 合成作品、真实术语表 IndexedDB 服务和本地预览故障场景。
// [OUTPUT]: 设置可发现性、凭证状态、建议回退和播放器状态的浏览器回归覆盖。
// [POS]: UI preview 的术语表专项验收；不替代实站与扩展权限窗口验收。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';

const zh: Readonly<Record<string, string>> = JSON.parse(readFileSync(new URL('../../../extension/locales/zh_CN.json', import.meta.url), 'utf8'));

async function expectVisibleEditorFocus(page: Page) {
  const focus = page.locator('.glossary-page :focus-visible');
  await expect(focus).toBeInViewport({ ratio: 0.75 });
  await expect.poll(() => focus.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
}

for (const language of ['en', 'zh_CN']) for (const theme of ['light', 'dark']) {
  test(`glossary full editor ${language} ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.goto(`/surface-frame.html?surface=settings&tab=ai&page=glossary&work=wikidata%3AQ45&glossary=1&language=${language}&theme=${theme}`);
    await expect(page.locator('.glossary-page h1')).toHaveText('The Glass Harbor');
    const row = page.locator('[data-glossary-entry="Q17"]');
    await expect(row).toBeVisible();
    await expect(row.getByText('Mira', { exact: true })).toBeVisible();
    await expect(row.getByText('米拉', { exact: true })).toBeVisible();
    await expect(row).toHaveAttribute('aria-label', /Mira/);
    await expect(row).toHaveAttribute('aria-label', /米拉/);
    await expect(row).toHaveAttribute('aria-label', /Wikidata/);
    const lena = page.locator('[data-glossary-entry="Q18"]');
    const raven = page.locator('[data-glossary-entry="Q19"]');
    await expect(lena).toHaveCount(0);
    await expect(raven).toHaveCount(0);
    const reveal = page.getByRole('button', { name: language === 'en' ? 'Not seen in subtitles yet · 2 (may contain spoilers)' : '还没在字幕里出现 · 2 条（可能剧透）', exact: true });
    await expect(reveal).toHaveAttribute('aria-expanded', 'false');
    await row.getByRole('button', { name: language === 'en' ? /^Edit:/ : /^编辑:/ }).click();
    const target = page.getByRole('textbox', { name: language === 'en' ? 'Target translation' : '目标译名', exact: true });
    await target.fill('Mira edited');
    await target.press('Enter');
    await expect(row).toContainText('Mira edited');
    await expect(page.locator('[data-glossary-form]')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: language === 'en' ? 'Glossary saved.' : '术语表已保存。' }).first()).toBeVisible();
    await row.getByRole('button', { name: language === 'en' ? /^Delete:/ : /^删除:/ }).click();
    await expect(row).toHaveCount(0);
    const undo = page.getByRole('button', { name: language === 'en' ? 'Undo' : '撤销', exact: true });
    await undo.focus();
    await undo.press('Enter');
    await expect(row).toContainText('Mira edited');
    await expect(row.getByRole('button', { name: language === 'en' ? /^Edit:/ : /^编辑:/ })).toBeFocused();
    await expect(page.getByRole('status').filter({ hasText: language === 'en' ? 'Entry restored.' : '已恢复词条。' }).first()).toBeVisible();
    await reveal.click();
    await expect(lena).toBeVisible();
    await expect(raven).toBeVisible();
    await reveal.click();
    await expect(lena).toHaveCount(0);
    await expect(raven).toHaveCount(0);
    const audit = await new AxeBuilder({ page }).include('.glossary-page').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(audit.violations).toEqual([]);
    await page.screenshot({ path: info.outputPath(`glossary-${language}-${theme}.png`), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`glossary-${language}-${theme}-390.png`), fullPage: true });
  });
}

for (const language of ['en', 'zh_CN']) {
  test(`glossary source status and attribution ${language}`, async ({ page }) => {
    await page.goto(`/surface-frame.html?surface=settings&tab=ai&glossary=1&language=${language}&theme=light`);
    await page.getByRole('button', { name: language === 'en' ? /^Data sources/ : /^数据源/ }).click();
    await expect(page.locator('.ai-glossary-section .glossary-attribution')).toContainText('CC BY-SA 4.0');
    await expect(page.locator('.ai-glossary-section a[href="https://www.tvmaze.com/"]')).toBeVisible();
    await expect(page.locator('.ai-glossary-section a[href="https://anilist.co/"]')).toBeVisible();
    for (const [status, copy] of [['missing', language === 'en' ? /subtitles can't match them yet/ : /字幕里暂时匹配不到/], ['partial', language === 'en' ? /TVmaze access is not authorized/ : /尚未授权访问 TVmaze/]] as const) {
      await page.goto(`/player-menu.html?glossary=1&glossary-status=${status}&state=ai&density=std&language=${language}&shadow=open`);
      await expect(page.locator('[data-instance="real"] [data-fid="glossary"]')).toHaveAttribute('aria-label', copy);
    }
  });
}

for (const theme of ['light', 'dark']) {
  test(`saved glossary stays discoverable with automatic lookups off at 390px ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/surface-frame.html?surface=settings&tab=ai&glossary=saved&language=zh_CN&theme=${theme}`);
    const section = page.locator('.ai-glossary-section');
    const glossary = section.getByRole('switch', { name: zh.aiGlossaryLabel });
    const manage = section.getByRole('button', { name: /管理术语表/ });
    await expect(glossary).toBeInViewport();
    await expect(glossary).not.toBeChecked();
    await expect(section.getByText(zh.aiGlossaryPaused, { exact: true })).toBeInViewport();
    await expect(section.getByText(/^1 部作品 · \d+ 条$/)).toBeInViewport();
    await expect(manage).toBeInViewport();
    await expect(section.getByText(/已授权来源/)).toHaveCount(0);
    await expect(section.getByText(zh.aiGlossaryEnhancementsPaused, { exact: true })).toBeVisible();
    for (const label of [zh.aiGlossaryInferenceLabel, zh.aiGlossaryPlotLabel]) {
      const preference = section.getByRole('switch', { name: label, exact: true });
      await expect(preference).toBeChecked();
      await expect(preference).toHaveAccessibleDescription(new RegExp(zh.aiGlossaryEnhancementsPaused));
    }
    await page.screenshot({ path: info.outputPath(`glossary-off-${theme}-390.png`) });

    await glossary.press('Space');
    await expect(glossary).toBeChecked();
    const sources = section.getByRole('button', { name: /^数据源/ });
    const usage = section.getByRole('button', { name: /AI 用量估算/ });
    await expect(sources).toHaveAttribute('aria-expanded', 'false');
    await expect(usage).toHaveAttribute('aria-expanded', 'false');
    await expect(section.getByRole('switch', { name: /Wikidata/ })).toBeHidden();
    await sources.press('Enter');
    await expect(section.getByRole('switch', { name: /Wikidata/ })).toBeChecked();
    await usage.press('Enter');
    await expect(usage).toHaveAttribute('aria-expanded', 'true');

    await glossary.press('Space');
    await expect(glossary).not.toBeChecked();
    await expect(section.getByText(zh.aiGlossaryPaused, { exact: true })).toBeVisible();
    await expect(section.getByText(/已授权来源/)).toHaveCount(0);
    await manage.press('Enter');
    await expect(page.locator('.glossary-page').getByRole('button', { name: /The Glass Harbor/ })).toBeVisible();
  });

  test(`suggestion decisions, retry, and undo keep keyboard focus visible at 390px ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/surface-frame.html?surface=drawer&drawer=1&tab=ai&glossary=1&glossary-review-error=acceptInference&language=zh_CN&theme=${theme}`);
    const editor = page.locator('.glossary-page');
    const suggestions = editor.getByRole('button', { name: /AI 术语建议/ });
    await suggestions.press('Enter');
    const lantern = editor.locator('.glossary-inference-row').filter({ hasText: 'Lantern Guild' });
    const raven = editor.locator('.glossary-inference-row').filter({ hasText: 'Raven' });
    await expect(lantern.getByRole('textbox')).toBeHidden();
    const optionalTarget = lantern.getByRole('button', { name: zh.glossaryInferenceAddTarget, exact: true });
    await optionalTarget.press('Enter');
    const target = lantern.getByRole('textbox');
    await expect(target).toBeFocused();
    await target.fill('灯笼公会');
    const accept = lantern.getByRole('button', { name: '接受建议 Lantern Guild', exact: true });
    await accept.press('Enter');
    await expect(editor.getByRole('alert')).toBeVisible();
    await expect(lantern).toBeVisible();
    await expect(target).toHaveValue('灯笼公会');
    await expectVisibleEditorFocus(page);
    await page.screenshot({ path: info.outputPath(`glossary-inference-error-${theme}-390.png`) });

    await accept.press('Enter');
    await expect(lantern).toHaveCount(0);
    const accepted = editor.locator('[data-glossary-entry]').filter({ hasText: 'Lantern Guild' });
    await expect(accepted).toContainText('灯笼公会');
    await expectVisibleEditorFocus(page);
    const undo = editor.getByRole('button', { name: zh.glossaryUndoAction, exact: true });
    await undo.press('Enter');
    await expect(lantern).toBeVisible();
    await expect(accepted).toHaveCount(0);
    await expectVisibleEditorFocus(page);

    await accept.press('Enter');
    await expect(lantern).toHaveCount(0);
    const dismiss = raven.getByRole('button', { name: '忽略建议 Raven', exact: true });
    await dismiss.press('Enter');
    await expect(raven).toHaveCount(0);
    await expectVisibleEditorFocus(page);
    await page.screenshot({ path: info.outputPath(`glossary-inference-last-${theme}-390.png`) });
    await undo.press('Enter');
    await expect(raven).toBeVisible();
    await expectVisibleEditorFocus(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });

  test(`compact player shows partial glossary status before opening at 390px ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/player-menu.html?glossary=1&glossary-status=partial&state=ai&size=narrow&density=compact&shadow=open&language=zh_CN&frame=${theme === 'dark' ? 'dark' : 'bright'}`);
    const panel = page.locator('[data-instance="real"] .bl2-video-panel');
    const trigger = panel.locator('button[data-fid="glossary"]');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    const warning = trigger.getByText(/尚未授权访问 TVmaze/);
    await expect(warning).toBeInViewport();
    expect((await warning.boundingBox())?.height).toBeGreaterThanOrEqual(12);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: info.outputPath(`glossary-partial-closed-${theme}-390.png`) });

    await trigger.press('Enter');
    const quick = panel.locator('.glossary-region');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(quick.getByText(/尚未授权访问 TVmaze/)).toBeVisible();
    await expect(quick.getByRole('button', { name: '返回', exact: true })).toBeFocused();
  });
}

test('TMDB separates credential, permission, activation, retry, and confirmed removal', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/surface-frame.html?surface=settings&tab=ai&glossary=1&tmdb-permission=deny-once&tmdb-check=network&language=zh_CN&theme=dark');
  const section = page.locator('.ai-glossary-section');
  await section.getByRole('button', { name: /^数据源/ }).press('Enter');
  const tmdb = section.locator('.tmdb-settings');
  const setup = tmdb.getByRole('button', { name: zh.aiTmdbSetupAction, exact: true });
  await expect(tmdb.getByText(zh.aiTmdbNeedsKey, { exact: true })).toBeVisible();
  await setup.press('Enter');
  const credential = tmdb.getByLabel(zh.aiTmdbCredentialLabel, { exact: true });
  await expect(credential).toBeFocused();
  await expect(credential).toHaveValue('');
  await credential.fill('preview-only-tmdb-credential');
  await tmdb.getByRole('button', { name: zh.aiTmdbSaveKey, exact: true }).press('Enter');

  const authorize = tmdb.getByRole('button', { name: zh.aiTmdbAuthorizeAction, exact: true });
  const enable = tmdb.getByRole('button', { name: zh.aiTmdbEnableAction, exact: true });
  await expect(authorize).toBeFocused();
  await expect(enable).toBeHidden();
  await authorize.press('Enter');
  await expect(tmdb.getByRole('alert')).toHaveText(zh.aiTmdbPermissionDenied);
  await expect(authorize).toBeFocused();
  await authorize.press('Enter');
  await expect(enable).toBeFocused();
  await enable.press('Enter');
  await expect(tmdb.getByText(zh.aiTmdbCheckNetwork, { exact: true })).toBeVisible();
  await tmdb.getByRole('button', { name: zh.aiTmdbRetryAction, exact: true }).press('Enter');
  await expect(tmdb.getByText(zh.aiTmdbConnectionVerified, { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('glossary-tmdb-verified-dark-390.png') });

  await tmdb.getByRole('button', { name: zh.aiTmdbManageAction, exact: true }).press('Enter');
  await expect(credential).toHaveValue('');
  const remove = tmdb.getByRole('button', { name: zh.aiTmdbRemoveKey, exact: true });
  const confirmation = page.getByRole('alertdialog', { name: zh.aiTmdbConfirmRemoveTitle, exact: true });
  await remove.press('Enter');
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  await expect(remove).toBeFocused();
  await expect(tmdb.getByText(zh.aiTmdbConnectionVerified, { exact: true })).toBeVisible();
  await remove.press('Enter');
  await confirmation.getByRole('button', { name: zh.aiTmdbConfirmRemoveAction, exact: true }).press('Enter');
  await expect(confirmation).toBeHidden();
  await expect(tmdb.getByText(zh.aiTmdbKeyRemoved, { exact: true })).toBeVisible();
  await expect(remove).toBeHidden();
  await expect(credential).toHaveValue('');
});

test('glossary drawer uses the shared editor and Escape cancels without closing', async ({ page }, info) => {
  await page.setViewportSize({ width: 405, height: 900 });
  await page.goto('/surface-frame.html?surface=drawer&drawer=1&tab=ai&glossary=1&language=en&theme=dark');
  await expect(page.locator('.glossary-page h1')).toHaveText('The Glass Harbor');
  await page.locator('[data-glossary-entry="Q17"]').getByRole('button', { name: /^Edit:/ }).click();
  const source = page.getByRole('textbox', { name: 'Source term', exact: true });
  await source.fill('Mira');
  await source.press('Escape');
  await expect(page.locator('[data-glossary-form]')).toHaveCount(0);
  await expect(page.locator('.glossary-page')).toBeVisible();
  await expect(page.locator('[data-glossary-entry="Q17"] [data-glossary-edit]')).toBeFocused();
  await page.screenshot({ path: info.outputPath('glossary-drawer.png'), fullPage: true });
});

test('glossary quick view has no inputs and fits supported player densities', async ({ page }, info) => {
  for (const density of ['std', 'compact', 'min', 'bar', 'tiny']) {
    await page.goto(`/player-menu.html?glossary=1&state=ai&shadow=open&density=${density}&language=en&frame=bright&size=${density === 'std' ? 'standard' : 'narrow'}`);
    const panel = page.locator('[data-instance="real"] .bl2-video-panel');
    const trigger = panel.locator('[data-fid="glossary"]');
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-label', /The Glass Harbor/);
    await trigger.click();
    if (density === 'bar' || density === 'tiny') await expect(panel.locator('.glossary-region')).toHaveCount(0);
    else {
      await expect(panel.locator('.glossary-quick')).toBeVisible();
      await expect(panel.locator('input')).toHaveCount(0);
      await expect(panel.locator('.glossary-quick')).toContainText('Mira');
      await expect(panel.locator('.glossary-quick')).not.toContainText('Lena Vale');
      const firstTerm = await panel.locator('.glossary-quick-entries li').first().boundingBox();
      const region = await panel.locator('.glossary-region').boundingBox();
      expect(firstTerm && region && firstTerm.y + firstTerm.height <= region.y + region.height).toBe(true);
    }
    const box = await panel.boundingBox();
    expect(box?.width).toBeLessThanOrEqual(density === 'std' ? 1100 : 360);
    expect(box?.height).toBeLessThanOrEqual(density === 'std' ? 650 : 520);
    await page.screenshot({ path: info.outputPath(`glossary-player-${density}.png`), fullPage: true });
  }
});
