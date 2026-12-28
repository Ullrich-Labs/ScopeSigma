// Project manager manual frames (#1009) from the synthetic DEMO-PLAN project (seed-pm.ts).
// Same rules as capture.cjs: container-local proxy on loopback, light theme, device scale 2,
// JPEG quality 90, no painted pixels. Nothing is saved except the two edits named below.
const { chromium, expect } = require('/app/node_modules/@playwright/test');
const fs = require('node:fs');
const net = require('node:net');
const sourceRevision = process.env.SOURCE_REVISION, captureDate = process.env.CAPTURE_DATE;
if (!sourceRevision || !captureDate) throw new Error('Use capture/run.sh.');
const proxy = net.createServer(socket => {
  const upstream = net.connect(3000, 'app'); socket.pipe(upstream); upstream.pipe(socket);
  upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy());
  socket.on('close', () => upstream.destroy()); upstream.on('close', () => socket.destroy());
});
let browser, page;
const manifest = {}, errors = [];
(async () => {
  await new Promise(resolve => proxy.listen(3401, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width:1440, height:900 }, deviceScaleFactor:2, reducedMotion:'reduce', colorScheme:'light', acceptDownloads:true });
  context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  page = await context.newPage(); page.setDefaultTimeout(30000);
  const btn = (name,p=page) => p.getByRole('button',{name,exact:true});
  const lab = (name,p=page) => p.getByLabel(name,{exact:true});
  const pane = () => page.getByRole('region',{name:'Details',exact:true});
  const field = name => pane().getByLabel(name,{exact:true});
  const paneScroll = () => pane().locator('.details-pane__scroll');
  const tab = name => page.getByRole('navigation',{name:'Workspace views',exact:true}).getByRole('button',{name,exact:true});
  const dialog = name => page.getByRole('dialog',{name,exact:true});
  const settle = async () => {
    await page.waitForLoadState('networkidle'); await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => page.getByText(/Loading|Refreshing…|Calculating…|Validating…|Saving…|Preparing/i).evaluateAll(nodes =>
      nodes.filter(el => el.checkVisibility()).length), {timeout:60000}).toBe(0);
  };
  // Scroll the Details pane so the heading sits just below the pane title.
  const scrollTo = async text => paneScroll().evaluate((scroller, wanted) => {
    const target=[...scroller.querySelectorAll('h2,h3,h4,legend,label')].find(el=>el.textContent.trim()===wanted);
    if(!target) throw new Error(`Missing ${wanted}`);
    scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
  }, text);
  const shot = async (name, target) => {
    await settle();
    const text = await page.locator('body').innerText();
    // The MS Project file keeps fixed ASCII identifiers (ScopeSigma ID, map names, status, file name); any other spelling fails.
    const visible = text.replace(/ScopeSigma (?:ID|code|first import|merge)|Removed in ScopeSigma|ScopeSigma-msproject-/g, '');
    expect(visible).not.toMatch(/ScopeSigma|\.(?:arpa|internal|lan|local)\b|\.ts\.net\b|\b[a-z]+-(?:srv|server|vm|host)-\d+\b/);
    await expect(page.locator('.brand__wordmark')).toHaveText('ScopeΣ');
    const path = `/images/${name}.jpg`;
    if (target) await target.screenshot({path,type:'jpeg',quality:90}); else await page.screenshot({path,type:'jpeg',quality:90});
    fs.writeFileSync(`/work/${name}.txt`, target ? await target.innerText() : text);
    manifest[name]={viewport:page.viewportSize(),deviceScaleFactor:2,element:Boolean(target),sourceRevision,captureDate};
    console.log('CAPTURED',name);
  };
  const mode = async value => expect(async () => {
    await page.waitForLoadState('networkidle');
    if (!await page.getByRole('group',{name:'Mode',exact:true}).isVisible()) await btn('Mode options').click();
    await page.getByRole('group',{name:'Mode',exact:true}).getByRole('button',{name:value,exact:true}).click({timeout:3000});
  }).toPass({timeout:30000});
  const leaveEditor = async () => { await btn('Cancel').click(); if (await btn('Discard changes').isVisible()) await btn('Discard changes').click(); };

  await page.goto('http://127.0.0.1:3401/'); await expect(page.locator('button[data-project-switcher-trigger]')).toBeVisible();
  expect((await (await page.request.get('http://127.0.0.1:3401/api/about')).json()).sourceRevision).toBe(sourceRevision);
  await btn('Settings').click(); await page.getByRole('group',{name:'Settings',exact:true}).getByRole('radio',{name:'Light',exact:true}).check(); await page.keyboard.press('Escape');

  // Project switcher with full names, then the project's Scope tab.
  await page.locator('button[data-project-switcher-trigger]').click();
  const switcher = page.getByRole('group',{name:'Project switcher',exact:true});
  await expect(switcher.getByRole('option').filter({hasText:'DEMO-MANUAL'})).toBeVisible();
  await shot('pm-19-switcher', switcher);
  await switcher.getByRole('option').filter({hasText:'DEMO-PLAN'}).click();
  await expect(page.getByTestId('expected-summary')).toContainText('568 h');
  await btn('PLC sequence').click();
  await expect(pane().getByRole('heading',{name:'PLC sequence',exact:true})).toBeVisible();
  await shot('pm-01-orientation');

  // Viewing-only frames. Full-window views use the compact 1120×760 window so their text stays legible on A4.
  await page.setViewportSize({width:1120,height:760});
  await tab('Staffing').click(); await expect(page.getByText('Department/Expertise × phase',{exact:true})).toBeVisible();
  await shot('pm-10-staffing');
  await page.setViewportSize({width:1440,height:900});
  await btn('FTE').click();
  await page.getByRole('row').filter({hasText:'Software'}).getByRole('cell').nth(2).click();
  await expect(pane()).toBeVisible();
  await shot('pm-11-staffing-fte');
  await page.setViewportSize({width:1120,height:760});
  await tab('Plan').click(); await page.getByRole('combobox',{name:'Timeline',exact:true}).selectOption({label:'Months'});
  await shot('pm-13-plan');
  await tab('Progress').click(); await expect(page.locator('dl[aria-label="Progress summary"]')).toContainText('Complete');
  await page.getByRole('group',{name:'Expand to',exact:true}).getByRole('button',{name:'Level 1',exact:true}).click();
  await shot('pm-15-progress');
  await tab('History').click();
  await page.getByRole('button').filter({hasText:'PROGRESS-W48'}).first().click();
  await shot('pm-16-history');
  await page.setViewportSize({width:1440,height:900});
  await tab('Scope').click();
  await btn('Export').click(); await btn('Export to MS Project…').click();
  await expect(btn('Download for MS Project (.xlsx)')).toBeEnabled();
  await shot('pm-18-msproject', dialog('Export to MS Project'));
  await page.keyboard.press('Escape'); await expect(dialog('Export to MS Project')).toBeHidden();
  await page.setViewportSize({width:1120,height:760});
  await btn('Export').click(); await expect(btn('Export to Jira…')).toBeVisible();
  await shot('pm-23-jira-menu');
  await btn('Export to Jira…').click();
  const jira = dialog('Export to Jira');
  await jira.getByRole('checkbox').first().check();
  await page.setViewportSize({width:1440,height:900});
  await shot('pm-17-jira', jira);
  await jira.getByRole('checkbox',{name:/^Export Controls software/}).check();
  await jira.locator('*').evaluateAll(nodes => nodes.forEach(n => { if (n.scrollHeight > n.clientHeight + 4 && getComputedStyle(n).overflowY !== 'visible') n.scrollTop = n.scrollHeight; }));
  await expect(jira.getByText(/^Run label:/)).toBeVisible();
  await shot('pm-24-jira-totals', jira);
  await page.keyboard.press('Escape');

  // Editing frames: nothing below is saved.
  await mode('Editing');
  await lab('Your name',dialog('Your name')).fill('René U.'); await lab('Initials (optional)').fill('RUL'); await btn('Save name').click();
  await page.getByTestId('editing-bar').getByRole('button',{name:'Choose reason',exact:true}).click();
  await expect(page.getByRole('radio',{name:/PLAN-01/})).toBeVisible();
  await shot('pm-02-change-set', pane());
  await page.getByRole('radio',{name:/PLAN-01/}).check(); await btn('Use Change Set').click();

  await btn('Mechanical design').click(); await btn('Add').click(); await page.getByRole('button',{name:/^Work package under/}).click();
  await field('Title').fill('Label sensor bracket');
  await field('Department/Expertise').selectOption({label:'Engineering'});
  await field('Contract type').selectOption({label:'Fixed price'});
  await shot('pm-03-add-work-package', pane());
  await scrollTo('Tags and dimensions'); await btn('New tag…').click();
  await dialog('New tag').getByLabel('Name',{exact:true}).fill('Customer option');
  await shot('pm-04-inline-create');
  await dialog('New tag').getByRole('button',{name:'Cancel',exact:true}).click(); await expect(dialog('New tag')).toBeHidden();
  await leaveEditor();

  await btn('PLC sequence').click(); await btn('Edit item').click();
  await scrollTo('Resource requirements');
  await shot('pm-09-resources', pane());
  await leaveEditor();

  await btn('PLC sequence').click(); await btn('Edit estimate').click();
  await expect(field('Calculator version')).toHaveValue(/.+/);
  await shot('pm-22-calculator-choice', pane());
  await field('Allocation 1 percent of expected hours').fill('20');
  await field('Allocation 3 hours').fill('');
  await btn('Allocate remaining to allocation 3').click();
  await expect(field('Allocation 3 hours')).toHaveValue(/^16(\.0+)?$/);
  await scrollTo('Manual phase allocations');
  await shot('pm-05-allocation', pane());
  await field('Calculator version').selectOption('PERT · 261124-v1');
  await field('Line 1 label').fill('Sequence logic');
  await field('Line 1 optimistic hours').fill('90'); await field('Line 1 most likely hours').fill('110'); await field('Line 1 pessimistic hours').fill('150');
  await btn('Add line').click();
  await field('Line 2 label').fill('Restart mode');
  await field('Line 2 optimistic hours').fill('8'); await field('Line 2 most likely hours').fill('12'); await field('Line 2 pessimistic hours').fill('20');
  await scrollTo('Calculation inputs');
  await shot('pm-06-pert', pane());
  await field('Calculator version').selectOption('Service · 261202-v1');
  await field('Base hours · h').fill('40'); await field('Experienced team').selectOption({label:'No'}); await field('FTE count').fill('2');
  await scrollTo('Calculation inputs');
  await shot('pm-07-service', pane());
  await leaveEditor();

  await btn('Phases').click(); await btn('Edit Commissioning').click();
  await expect(field('Milestone label')).toHaveValue('Acceptance');
  await shot('pm-08-phase-edit', pane());
  await leaveEditor(); await pane().getByRole('button',{name:'Close',exact:true}).click();

  await btn('Project setup').click();
  const setup = dialog('Project setup');
  await setup.getByRole('heading',{name:'Department/Expertise',exact:true}).evaluate(el => el.scrollIntoView({block:'start'}));
  await shot('pm-12-project-setup', setup);
  await setup.getByRole('button',{name:'Cancel',exact:true}).click();

  await tab('Baselines').click(); await btn('Create baseline').click();
  const create = dialog('Create whole-project baseline');
  await lab('Baseline name').fill('Plan after design review'); await lab('Version label').fill('Plan 2');
  await btn('Validate project').click(); await expect(create.getByText(/Ready/).first()).toBeVisible();
  await shot('pm-14-baseline-create', create);
  await page.keyboard.press('Escape');

  // A real Jira refusal: give one work package a 262-character title in its own Change Set, then export its group.
  await tab('Scope').click(); await mode('Editing');
  await page.getByTestId('editing-bar').getByRole('button',{name:'Change',exact:true}).click();
  await btn('New Change Set').click(); await lab('Change Set code').fill('CAPTURE-JIRA');
  await lab('Internal reason').fill('Manual capture: a title too long for Jira (synthetic example).');
  await lab('Change reason').selectOption('OTHER'); await btn('Create Change Set').click();
  await expect(btn('Create Change Set')).toBeHidden();
  await btn('Printer interface').click(); await btn('Edit item').click();
  const longTitle = 'Printer interface ' + 'with label layout, barcode check, reject handling and operator messages '.repeat(4);
  await field('Title').fill(longTitle.slice(0, 262));
  await btn('Save item').click(); await expect(btn('Save item')).toBeHidden();
  await btn('Export').click(); await btn('Export to Jira…').click();
  await jira.getByRole('checkbox',{name:/^Export Controls software/}).check();
  await expect(jira.getByText(/Export refused/).first()).toBeVisible();
  await jira.locator('*').evaluateAll(nodes => nodes.forEach(n => { if (n.scrollHeight > n.clientHeight + 4 && getComputedStyle(n).overflowY !== 'visible') n.scrollTop = n.scrollHeight; }));
  await shot('pm-25-jira-refused', jira);
  await page.keyboard.press('Escape');

  // Guided tour start, then its hidden practice project in the switcher (the tour creates that project).
  await tab('Scope').click();
  await page.getByRole('button',{name:/^Help/}).first().click(); await btn('Guided tour').click();
  const start = page.getByRole('dialog',{name:'Start guided tour',exact:true});
  await shot('pm-20-tour-start', start);
  await start.getByRole('button',{name:'Create practice project and start',exact:true}).click();
  await expect(start).toBeHidden(); await settle();
  await btn('Exit tour').click();
  await btn('Confirm exit tour').click();
  await page.locator('button[data-project-switcher-trigger]').click();
  const hiddenToggle = page.getByRole('button',{name:'Show hidden projects',exact:true});
  if (await hiddenToggle.getAttribute('aria-pressed') !== 'true') await hiddenToggle.click();
  if (!await switcher.isVisible()) await page.locator('button[data-project-switcher-trigger]').click();
  await expect(switcher.getByRole('option').filter({hasText:'DEMO-PLAN'})).toBeVisible();
  await expect(switcher.getByRole('option').filter({hasText:'Guided tour practice'}).first()).toBeVisible();
  await shot('pm-21-hidden-projects', switcher);
  await page.keyboard.press('Escape');

  expect(errors).toEqual([]); expect(Object.keys(manifest)).toHaveLength(25);
  fs.writeFileSync('/work/pm-manifest.json',JSON.stringify({sourceRevision,captureDate,errors,shots:manifest},null,2));
})().catch(async error => {
  console.error(error); if(page&&!page.isClosed()) { await page.screenshot({path:'/work/pm-failure.png'}); fs.writeFileSync('/work/pm-failure.txt',await page.locator('body').ariaSnapshot()); }
  process.exitCode=1;
}).finally(async()=>{await browser?.close();proxy.close();});
