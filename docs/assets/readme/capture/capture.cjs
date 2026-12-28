const fs = require('node:fs');
const path = require('node:path');
const product = process.env.PRODUCT_NAME || 'ScopeΣ';
// Editorial copy only: PRODUCT_NAME never changes app data or visible UI labels.
const copy = {
  workspace: { projectCode: 'DEMO-LINE', alt: `${product} scope workspace: a synthetic packaging-line project as a tree of groups and work packages, with expected and quoted effort per row and project totals`, caption: 'Scope, estimates and rollups in one workspace' },
  'calculator-trace': { projectCode: 'DEMO-REVIEW', alt: `${product} calculation details: a synthetic work package with its published calculator model version and the expanded calculation trace`, caption: 'Every estimate keeps its inputs, components and trace' },
  'baseline-comparison': { projectCode: 'DEMO-M5', alt: `${product} baseline comparison: synthetic baselines A and B with the net effort delta and the work packages that were moved, renamed, removed or changed`, caption: 'See what was added, removed, moved or recalculated, and by how much' },
  'phases-resources': { projectCode: 'DEMO-M5', alt: `${product} resource requirements: a synthetic work package with its staffing phase, a 30% FTE assignment and the calculated demand in hours`, caption: 'Assign roles to a work package per phase as FTE; the demand in hours follows from the phase' },
};
function checkProjects(projects) {
  const allowed = new Set(['DEMO-LINE', 'DEMO-NEW', 'DEMO-REVIEW', 'DEMO-M5']);
  if (!Array.isArray(projects) || projects.some(p => !p || typeof p.code !== 'string')) throw Error('Invalid projects response; refusing to seed');
  const foreign = projects.filter(p => !allowed.has(p.code)).map(p => p.code);
  if (foreign.length) throw Error(`Foreign project codes; refusing to seed: ${foreign.join(', ')}`);
  console.log('Synthetic-only project guard passed');
}
// This mode needs no browser and exercises exactly the guard used before seeding.
if (process.argv[2] === '--check-projects') {
  checkProjects(JSON.parse(fs.readFileSync(process.argv[3], 'utf8')));
} else {
  capture().catch(async error => {
    console.error(error);
    const p = globalThis.capturePage;
    if (p && !p.isClosed()) {
      await p.screenshot({ path: '/work/failure.png' }).catch(() => {});
      fs.writeFileSync('/work/failure.txt', await p.locator('body').innerText().catch(() => ''));
    }
    process.exit(1);
  });
}
async function capture() {
  const { chromium, expect } = require('/app/node_modules/@playwright/test');
  const net = require('node:net');
  const themes = (process.env.THEMES || 'light dark').trim().split(/\s+/);
  if (themes.some(t => !['light', 'dark'].includes(t)) || new Set(themes).size !== themes.length) throw Error('THEMES must contain distinct light and/or dark');
  const sourceRevision = process.env.SOURCE_REVISION, captureDate = process.env.CAPTURE_DATE;
  if (!sourceRevision || !captureDate) throw Error('Use run.sh to stamp SOURCE_REVISION and CAPTURE_DATE');
  const out = '/work/assets';
  fs.mkdirSync(out, { recursive: true });
  const manifest = [];
  const proxy = net.createServer(socket => {
    const upstream = net.connect(3000, 'app');
    socket.pipe(upstream); upstream.pipe(socket);
    upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy()); upstream.on('close', () => socket.destroy());
  });
  await new Promise(resolve => proxy.listen(3401, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    for (const theme of themes) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
      const page = await context.newPage(); globalThis.capturePage = page;
      page.setDefaultTimeout(30000);
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      const btn = name => page.getByRole('button', { name, exact: true });
      const label = name => page.getByLabel(name, { exact: true });
      await page.goto('http://127.0.0.1:3401/');
      const projects = await (await page.request.get('http://127.0.0.1:3401/api/projects')).json();
      checkProjects(projects);
      await expect(page.locator('button[data-project-switcher-trigger]')).toBeVisible();
      await btn('Settings').click();
      await page.getByRole('group', { name: 'Settings', exact: true }).getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark', exact: true }).check();
      await page.keyboard.press('Escape');
      // Hide dev chrome and transient notifications, preserving summary bars.
      await page.addStyleTag({ content: 'nextjs-portal, [data-nextjs-toast], .message-stack .message-bar { display:none !important; }' });
      async function select(code) {
        const project = projects.find(p => p.code === code);
        if (!project) throw Error(`Missing seeded project ${code}`);
        await page.locator('button[data-project-switcher-trigger]').click();
        await page.getByRole('listbox', { name: 'Projects' }).locator(`[role=option][data-project-id="${project.id}"]`).click();
        await expect(page.locator('button[data-project-switcher-trigger]')).toHaveAttribute('data-project-id', project.id);
        await expect(btn('Viewing: switch to Editing')).toBeVisible();
      }
      async function close() {
        await expect(btn('Details')).toBeVisible();
        if (await btn('Details').getAttribute('aria-pressed') === 'true') await btn('Details').click();
        await expect(btn('Details')).toHaveAttribute('aria-pressed', 'false');
        await expect(page.getByRole('region', { name: 'Details', exact: true })).toHaveCount(0);
      }
      async function shot(id) {
        // Escape inside Details would close it; menus are closed by their own steps.
        await page.mouse.move(1, 899);
        await page.evaluate(() => document.activeElement?.blur());
        await page.waitForLoadState('networkidle');
        await page.evaluate(() => document.fonts.ready);
        await expect.poll(() => page.getByText(/Loading|Refreshing…|Calculating…|Validating…|Saving…/i).evaluateAll(nodes => nodes.filter(el => el.checkVisibility()).length), { message: `${id}: content must settle` }).toBe(0);
        await expect(page.getByRole('tooltip')).toHaveCount(0);
        await expect(btn('Viewing: switch to Editing')).toBeVisible();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const file = `${id}-${theme}.png`;
        await page.screenshot({ path: path.join(out, file), fullPage: false, animations: 'disabled' });
        const bytes = fs.statSync(path.join(out, file)).size;
        manifest.push({ id, theme, file, width: 1440, height: 900, bytes, ...copy[id], sourceRevision, captureDate });
        console.log(`CAPTURED ${file}: ${bytes} bytes`);
      }
      await select('DEMO-LINE'); await btn('Scope').click(); await close();
      await btn('Expand all').click(); await expect(page.getByRole('treegrid')).toBeVisible();
      await expect(page.getByRole('region', { name: 'Details', exact: true })).toHaveCount(0);
      await shot('workspace');
      await select('DEMO-REVIEW'); await btn('Scope').click(); await btn('Expand all').click();
      await btn('Sanitized programming fixed').click();
      await page.getByRole('tab', { name: 'Calculation', exact: true }).click();
      const trace = page.getByText('Technical details: full calculation trace', { exact: true });
      await trace.click();
      await trace.evaluate(el => { const scroller = el.closest('.details-pane__scroll'); scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 100; });
      await expect(trace.locator('..').locator('dl')).toBeVisible();
      await shot('calculator-trace');
      await close(); await select('DEMO-M5'); await btn('Baselines').click();
      for (const [name, text] of [['Baseline A', 'SYNTHETIC-A'], ['Baseline B', 'SYNTHETIC-B']]) {
        const option = label(name).locator('option').filter({ hasText: text });
        await expect(option).toHaveCount(1);
        await label(name).selectOption(await option.getAttribute('value'));
      }
      await expect(page.getByTestId('delta-net')).toHaveText('+97.5');
      await page.getByRole('tab', { name: 'Work packages', exact: true }).click();
      await shot('baseline-comparison');
      await btn('Scope').click(); await btn('Expand all').click();
      await btn('Sanitized programming fixed').click();
      await page.getByRole('tab', { name: 'Resources', exact: true }).click();
      const resources = page.getByRole('table', { name: 'Resource requirements and assignments', exact: true });
      await expect(resources).toContainText('30'); await expect(resources).toContainText('Synthetic staffing period');
      await shot('phases-resources'); await close();
      expect(errors).toEqual([]);
      await context.close();
    }
    fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  } finally { await browser.close(); proxy.close(); }
}
