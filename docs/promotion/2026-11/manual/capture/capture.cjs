// Container-local proxy keeps every URL on loopback, as in the operator kit.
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
  const context = await browser.newContext({ viewport: { width:1440, height:900 }, deviceScaleFactor:2, reducedMotion:'reduce', colorScheme:'light' });
  context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  page = await context.newPage(); page.setDefaultTimeout(30000);
  const btn = (name,p=page) => p.getByRole('button',{name,exact:true});
  const lab = (name,p=page) => p.getByLabel(name,{exact:true});
  const pane = (p=page) => p.getByRole('region',{name:'Details',exact:true});
  const switcher = (p=page) => p.locator('button[data-project-switcher-trigger]');
  const chooseProject = async p => {
    await switcher(p).click();
    await p.getByRole('group',{name:'Project switcher',exact:true}).getByRole('option').filter({hasText:'DEMO-MANUAL'}).click();
    await expect(p.getByTestId('expected-summary')).toContainText('1 552 h');
  };
  const mode = async (value,p=page) => {
    // The menu can re-render while a save refreshes the workspace; reopen it until the click lands.
    await expect(async () => {
      await p.waitForLoadState('networkidle');
      if (!await p.getByRole('group',{name:'Mode',exact:true}).isVisible()) await btn('Mode options',p).click();
      await p.getByRole('group',{name:'Mode',exact:true}).getByRole('button',{name:value,exact:true}).click({timeout:3000});
    }).toPass({timeout:30000});
  };
  const changeSet = async (name,p=page) => {
    await p.getByTestId('editing-bar').getByRole('button',{name:/^(Choose reason|Change)$/}).click();
    await p.getByRole('radio',{name,exact:true}).check(); await btn('Use Change Set',p).click();
  };
  const shot = async (name,p=page,clip) => {
    await p.waitForLoadState('networkidle'); await p.evaluate(() => document.fonts.ready);
    await expect.poll(() => p.getByText(/Loading|Refreshing…|Calculating…|Validating…|Saving…/i).evaluateAll(nodes =>
      nodes.filter(el => el.checkVisibility()).length), {message:`${name}: wait for visible loading states to settle`}).toBe(0);
    const text = await p.locator('body').innerText();
    expect(text).not.toMatch(/ScopeSigma|About ScopeSigma|\.(?:arpa|internal|lan|local)\b|\.ts\.net\b|\b[a-z]+-(?:srv|server|vm|host)-\d+\b/);
    if(name!=='19-customer-report') await expect(p.locator('.brand__wordmark')).toHaveText('ScopeΣ');
    await p.screenshot({path:`/images/${name}.jpg`,type:'jpeg',quality:90,clip});
    fs.writeFileSync(`/work/${name}.txt`,text);
    manifest[name]={viewport:p.viewportSize(),deviceScaleFactor:2,sourceRevision,captureDate};
    console.log('CAPTURED',name);
  };
  await page.goto('http://127.0.0.1:3401/'); await expect(switcher()).toBeVisible();
  expect((await (await page.request.get('http://127.0.0.1:3401/api/about')).json()).sourceRevision).toBe(sourceRevision);
  await btn('Settings').click(); await page.getByRole('group',{name:'Settings',exact:true}).getByRole('radio',{name:'Light',exact:true}).check(); await page.keyboard.press('Escape');
  await chooseProject(page);
  await shot('01-scope-tree');
  await btn('Frame and guarding').click();
  await expect(pane().getByRole('heading',{name:'Effort breakdown',exact:true})).toBeVisible();
  await shot('02-details-overview');
  // Clear selection by closing, then reopen the empty pane for the profile frames.
  await btn('Close details').click(); await btn('Details').click();
  await mode('Editing');
  await lab('Your name',page.getByRole('dialog',{name:'Your name',exact:true})).fill('René U.');
  await lab('Initials (optional)').fill('RUL'); await shot('10-your-name'); await btn('Save name').click();
  await expect(page.getByTestId('editing-bar').getByRole('button',{name:'Choose reason',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:/^(.+: profile|Profile)$/}).click(); await shot('11-user-menu'); await page.keyboard.press('Escape');
  await page.getByTestId('editing-bar').getByRole('button',{name:'Choose reason',exact:true}).click(); await shot('12-change-set-chooser');
  await btn('New Change Set').click(); await lab('Change Set code').fill('SCOPE-04');
  await lab('Internal reason').fill('Conveyor speed raised after the customer review.');
  // Native popup lists are outside the page compositor. Expand the actual select
  // inline for this capture only, matching the approved 2026-11-08 treatment.
  await lab('Change reason').evaluate(el => { el.size=el.options.length; });
  await shot('13b-change-reasons'); await lab('Change reason').evaluate(el=>{el.size=1;});
  await lab('Change reason').selectOption('NEW_CUSTOMER_REQUIREMENT'); await btn('Create Change Set').click();
  await expect(btn('Create Change Set')).toBeHidden();
  await btn('Conveyor control').click(); await btn('Edit estimate').click();
  await lab('Direct expected effort · h').fill('52'); await lab('Allocation 1 hours').fill('52');
  await btn('Validate calculation').click(); await expect(btn('Save estimate')).toBeEnabled();
  await btn('Save estimate').scrollIntoViewIfNeeded(); await shot('14-estimate-preview');
  await btn('Cancel').click(); await expect(btn('Discard changes')).toBeVisible(); await shot('15-guard'); await btn('Discard changes').click();
  // A real stale save. The first tab writes; the second's proposal gets HTTP 409.
  await btn('Robot interface').click(); await btn('Edit item').click();
  const other=await context.newPage(); await other.goto('http://127.0.0.1:3401/'); await expect(switcher(other)).toBeVisible();
  await chooseProject(other); await mode('Editing',other); await changeSet('SCOPE-04',other);
  await btn('Robot interface',other).click(); await btn('Edit item',other).click();
  await lab('Title').fill('Robot interface (PROFINET)'); await btn('Save item').click(); await expect(btn('Save item')).toBeHidden();
  await lab('Title',other).fill('Robot interface and safety signals');
  const conflict=other.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/editing'));
  await btn('Save item',other).click(); expect((await conflict).status()).toBe(409);
  await expect(other.getByRole('alert',{name:'Edit conflict'})).toBeVisible();
  await other.getByRole('alert',{name:'Edit conflict'}).scrollIntoViewIfNeeded(); await shot('17-conflict',other); await other.close();
  // Restore the capture-only title through the normal editor, preserving history.
  await btn('Robot interface (PROFINET)').click(); await btn('Edit item').click(); await lab('Title').fill('Robot interface'); await btn('Save item').click();
  await expect(btn('Save item')).toBeHidden(); await mode('Viewing');
  await btn('Machine sequence').click(); await page.getByRole('tab',{name:'History',exact:true}).click();
  // The newest entry (the CLARIFY-03 estimate revision) opens expanded at the top of History.
  await expect(pane().getByRole('heading',{name:'Revision history & change context',exact:true})).toBeVisible();
  await expect(pane().getByText('CLARIFY-03',{exact:true}).first()).toBeVisible();
  await shot('04-details-history');
  await btn('Baselines').click(); await page.setViewportSize({width:1120,height:760});
  const offer = lab('Baseline A').getByRole('option',{name:/^A · offer/});
  await lab('Baseline A').selectOption(await offer.getAttribute('value'));
  await expect(lab('Baseline B').locator('option:checked')).toHaveText(/^B · revised/);
  await expect(page.getByTestId('delta-net')).toHaveText(/\+?72/);
  await expect(page.getByText('The change adds up exactly',{exact:true})).toBeVisible();
  for (const [name,value] of [['New work packages',/\+88/],['Removed work packages',/[−-]32/],['Changed estimate inputs',/\+16/]]) {
    await expect(page.getByRole('row').filter({has:btn(name)})).toContainText(value);
  }
  await shot('06-baselines-narrow');
  await page.setViewportSize({width:900,height:840});
  const summary = await page.getByRole('group',{name:'Comparison summary',exact:true}).boundingBox();
  const summaryTable = await page.getByRole('table',{name:'Comparison summaries',exact:true}).boundingBox();
  await shot('22-baseline-summary',page,{
    x:8,y:Math.floor(summary.y)-8,width:884,height:Math.ceil(summaryTable.y+summaryTable.height-summary.y)+16,
  });
  await page.setViewportSize({width:1120,height:760});
  await btn('Export').click(); await shot('18-export-narrow');
  const pending=context.waitForEvent('page'); await page.getByRole('link',{name:'Open customer report (new tab)',exact:true}).click();
  const report=await pending; await report.waitForLoadState('networkidle'); await report.setViewportSize({width:1120,height:760});
  await expect(report.getByTestId('customer-report-net')).toHaveText('+72');
  await expect(report.locator('.waterfall-equation')).toHaveText(/1.480 \+ 88 − 32 \+ 16 = 1.552 h/);
  await expect(report.locator('.bar-decrease').first()).toBeVisible();
  const answer = await report.locator('.customer-report-answer').boundingBox();
  await shot('19-customer-report',report,{x:0,y:0,width:1120,height:Math.ceil(answer.y+answer.height)+14});
  const drivers = report.getByRole('region',{name:'What changed the total',exact:true});
  const trend = report.getByRole('table',{name:'Values at saved baselines',exact:true});
  await expect(trend.locator('tbody tr')).toHaveCount(3);
  for (const [name,date,total] of [['Early estimate','2026-10-05','920'],['Offer estimate','2026-10-12','1480'],['Revised after design review','2026-10-26','1552']]) {
    const row = trend.getByRole('row',{name:new RegExp(name)});
    await expect(row).toContainText(date);
    expect((await row.getByRole('cell').nth(2).innerText()).replace(/\s/g,'')).toBe(total);
  }
  await drivers.screenshot({path:'/images/20-report-waterfall.jpg',type:'jpeg',quality:90});
  await trend.locator('..').screenshot({path:'/images/21-report-trend.jpg',type:'jpeg',quality:90});
  for (const name of ['20-report-waterfall','21-report-trend']) {
    manifest[name]={viewport:report.viewportSize(),deviceScaleFactor:2,sourceRevision,captureDate};
    console.log('CAPTURED',name);
  }
  const downloadPending=report.waitForEvent('download');
  await report.getByRole('link',{name:'Download Excel (.xlsx)',exact:true}).click();
  const download=await downloadPending;
  await download.saveAs('/work/demo-comparison.xlsx');
  await report.emulateMedia({media:'print'});
  await expect(report.getByTestId('customer-report-toolbar')).toBeHidden();
  await expect(report.getByRole('region',{name:'Appendix: details',exact:true})).toHaveCSS('break-before','page');
  await report.pdf({path:'/work/demo-comparison.pdf',format:'A4',displayHeaderFooter:false,printBackground:true});
  expect(errors).toEqual([]); expect(Object.keys(manifest)).toHaveLength(16);
  fs.writeFileSync('/work/manifest.json',JSON.stringify({sourceRevision,captureDate,errors,shots:manifest},null,2));
})().catch(async error => {
  console.error(error); if(page&&!page.isClosed()) { await page.screenshot({path:'/work/failure.png'}); fs.writeFileSync('/work/failure.txt',await page.locator('body').innerText()); }
  process.exitCode=1;
}).finally(async()=>{await browser?.close();proxy.close();});
