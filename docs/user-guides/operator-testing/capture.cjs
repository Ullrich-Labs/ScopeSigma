const { chromium, expect } = require('/app/node_modules/@playwright/test');
const fs = require('node:fs');
const OUT='/work';
const sourceRevision=process.env.SOURCE_REVISION, captureDate=process.env.CAPTURE_DATE;
if(!sourceRevision || !captureDate) throw new Error('SOURCE_REVISION and CAPTURE_DATE are required; use run.sh.');
const net=require('node:net');
const proxy=net.createServer(socket=>{const upstream=net.connect(3000,'app');socket.pipe(upstream);upstream.pipe(socket);upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());upstream.on('close',()=>socket.destroy());});
const shots={};
(async()=>{
 await new Promise(r=>proxy.listen(3401,'127.0.0.1',r));
 const browser=await chromium.launch({headless:true});
 const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
 const page=await context.newPage();globalThis.capturePage=page; page.setDefaultTimeout(30000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
 const btn=(n,p=page)=>p.getByRole('button',{name:n,exact:true});
 const lab=(n,p=page)=>p.getByLabel(n,{exact:true});
 const tab=(n,p=page)=>p.getByRole('tab',{name:n,exact:true});
 const modeMenu=(p=page)=>p.getByRole('button',{name:'Mode options',exact:true});
 const chooseMode=async(n,p=page)=>{await modeMenu(p).click();await p.getByRole('group',{name:'Mode',exact:true}).getByRole('button',{name:n,exact:true}).click();};
 const ensureEdit=async(p=page)=>{if(await btn('Viewing: switch to Editing',p).isVisible())await btn('Viewing: switch to Editing',p).click();await expect(btn('Editing: switch to Viewing',p)).toBeVisible();};
 const openAppMenu=async(n,p=page)=>{const trigger=n==='Profile'?p.getByRole('button',{name:/^(.+: profile|Profile)$/}):btn(n,p);if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();const group=p.getByRole('group',{name:n,exact:true});await expect(group).toBeVisible();return group;};
 const chooseMenuItem=async(n,item,p=page)=>{await (await openAppMenu(n,p)).getByRole('button',{name:item,exact:true}).click();};
 const projectSwitcher=(p=page)=>p.locator('button[data-project-switcher-trigger]');
 const openProjectSwitcher=async(p=page)=>{const trigger=projectSwitcher(p);await expect(trigger).toBeEnabled();if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();const popup=p.getByRole('group',{name:'Project switcher',exact:true});await expect(popup).toBeVisible();return popup;};
 const selectProject=async(id,p=page)=>{await (await openProjectSwitcher(p)).getByRole('listbox',{name:'Projects'}).locator(`[role=option][data-project-id="${id}"]`).click();await expect(projectSwitcher(p)).toHaveAttribute('data-project-id',id);};
 const setShowHidden=async(enabled,p=page)=>{const toggle=(await openProjectSwitcher(p)).getByRole('button',{name:'Show hidden projects',exact:true});if(await toggle.getAttribute('aria-pressed')!==String(enabled))await toggle.click();await expect(toggle).toHaveAttribute('aria-pressed',String(enabled));await p.keyboard.press('Escape');};
 async function shot(id,targets=[],region=null,p=page){
   // Wait for settled requests and real content, rather than photographing a spinner.
   await p.waitForLoadState('networkidle', {timeout:30000});
   await p.evaluate(()=>document.fonts.ready);
   const area=region??p.locator('body');
   await expect.poll(()=>area.getByText(/Loading|Refreshing…|Calculating…|Validating…|Saving…/i).evaluateAll(nodes=>
     nodes.filter(el=>el.checkVisibility()).length), {message:`${id}: capture region must finish loading`}).toBe(0);
   for(const [,target] of targets) await expect(target).toBeVisible();
   await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const vp=p.viewportSize();let clip=region?await region.boundingBox():{x:0,y:0,width:vp.width,height:vp.height};
   clip={x:Math.max(0,Math.floor(clip.x)),y:Math.max(0,Math.floor(clip.y)),width:Math.min(Math.ceil(clip.width),vp.width-Math.floor(clip.x)),height:Math.min(Math.ceil(clip.height),vp.height-Math.floor(clip.y))};
   const marks=[];for(const [label,l] of targets){const b=await l.boundingBox();if(!b)throw new Error(`${id}: missing annotation target ${label}`);const x=Math.max(clip.x,b.x),y=Math.max(clip.y,b.y),right=Math.min(clip.x+clip.width,b.x+b.width),bottom=Math.min(clip.y+clip.height,b.y+b.height);if(right<=x||bottom<=y)throw new Error(`${id}: annotation target is outside the screenshot: ${label}`);marks.push({label,x:x-clip.x,y:y-clip.y,w:right-x,h:bottom-y});}
   await p.screenshot({path:`${OUT}/screenshots/${id}.png`,clip});
   shots[id]={id,width:clip.width,height:clip.height,marks,sourceRevision,captureDate,capturedAt:new Date().toISOString()};
   fs.writeFileSync(`${OUT}/screenshots/manifest.json`,JSON.stringify(shots,null,2));console.log('CAPTURED',id);
 }
 const close=async()=>{if(await btn('Close details').count())await btn('Close details').click();};
 // Choose/Change in the amber bar opens the chooser in Details; New Change Set lives there (D-137 slice 8).
 const detailsPane=(p=page)=>p.getByRole('region',{name:'Details',exact:true});
 const paneEditor=(title,p=page)=>detailsPane(p).getByRole('region',{name:title,exact:true});
 const changeSetButton=(p=page)=>p.getByTestId('editing-bar').getByRole('button',{name:/^(Choose reason|Change)$/});
 const chooseChangeSet=async(name,p=page)=>{await changeSetButton(p).click();const chooser=paneEditor('Choose a Change Set',p);await chooser.getByRole('radio',{name,exact:true}).check();await chooser.getByRole('button',{name:'Use Change Set',exact:true}).click();await expect(chooser).toBeHidden();};
 const edit=async()=>{await close();await ensureEdit();await chooseChangeSet('USER-OPERATOR');await expect(btn('Phases')).toBeEnabled({timeout:30000});};
 const open=async(title,action)=>{await chooseChangeSet('USER-OPERATOR');await btn(title).click();await btn(action).click();await expect(paneEditor(action==='Retire item'?'Retire scope':action)).toBeVisible();};
 const saved=async()=>{await expect(btn('Editing: switch to Viewing')).toBeVisible({timeout:30000});await expect(page.locator('[data-tour="save-notice"]')).toBeVisible();await page.waitForLoadState('networkidle');};
 await page.goto('http://127.0.0.1:3401/');const aboutDetails=await (await page.request.get('http://127.0.0.1:3401/api/about')).json();expect(aboutDetails.sourceRevision).toBe(sourceRevision);await expect(projectSwitcher()).toBeVisible();await expect(page.getByRole('treegrid')).toBeVisible({timeout:60000});
 await (await openAppMenu('Settings')).getByRole('radio',{name:'Light',exact:true}).check();await page.keyboard.press('Escape');
 // D-097: practice creation requires an explicit browser-local name.
 await chooseMenuItem('Help','Guided tour');await lab('Your name',page.getByRole('dialog',{name:'Your name',exact:true})).fill('Operator guide author');await btn('Save name').click();await shot('tour-start',[['Fresh synthetic practice',btn('Create practice project and start')]],page.getByRole('dialog'));
 await btn('Create practice project and start').click();await expect(page.getByRole('region',{name:'Guided tour step',exact:true})).toBeVisible({timeout:60000});
 const practice=await projectSwitcher().getAttribute('data-project-id');const code=await projectSwitcher().locator('.project-switcher__code').textContent();
 fs.writeFileSync(`${OUT}/evidence/practice.json`,JSON.stringify({practice,code},null,2));
 await btn('Exit tour').click();console.log('EXIT TEXT',await page.getByRole('region',{name:'Guided tour step',exact:true}).innerText());
 // Continue capture after the normal confirmation; no practice edits are made by exiting.
 await btn('Confirm exit tour').click();
 const record=page.getByRole('region',{name:'Guided tour record',exact:true});await expect(record).toBeVisible();console.log('RECORD',await record.innerText());
 const closeRecord=record.getByRole('button').filter({hasText:/Close/});await closeRecord.click();
 await expect(page.getByTestId('expected-summary')).toContainText('64');
 const totals=[];
 const observe=async(stage,expected,quoted)=>{
   const read=async()=>({expected:(await page.getByTestId('expected-summary').innerText()).replace(/\s+/g,' ').trim(),quoted:(await page.getByTestId('quoted-summary').innerText()).replace(/\s+/g,' ').trim()});
   await expect.poll(read,{message:`Settled totals after ${stage}`}).toEqual({expected,quoted});
   const entry={stage,...await read()};totals.push(entry);console.log('TOTALS',JSON.stringify(entry));fs.writeFileSync(`${OUT}/evidence/practice-totals.json`,JSON.stringify(totals,null,2));
 };await observe('Tour start','64 h','69 h');
 await shot('orientation',[['Project switcher',projectSwitcher()],['Viewing is the starting mode',btn('Viewing: switch to Editing')]],page.locator('body'));
 await page.setViewportSize({width:1280,height:720});await shot('orientation-compact',[['Project switcher',projectSwitcher()],['Read the scope hierarchy',page.getByRole('treegrid')]]);await page.setViewportSize({width:1440,height:900});
 await chooseMenuItem('Help','Keyboard shortcuts');
 await shot('keyboard-shortcuts',[['Browser-local shortcut preference',lab('Single-key shortcuts')]],page.getByRole('dialog',{name:'Keyboard shortcuts',exact:true}));
 await page.getByRole('dialog',{name:'Keyboard shortcuts',exact:true}).getByRole('button',{name:'Close',exact:true}).click();
 await chooseMenuItem('Profile','Your name');await shot('your-name',[['Local attribution',page.getByRole('textbox',{name:'Your name',exact:true})]],page.getByRole('dialog'));await btn('Cancel').click();
 await lab('Search scope').fill('Control logic');await shot('search',[['Search scope',lab('Search scope')],['Open the matching work package',btn('Control logic')]],page.locator('.grid-toolbar').locator('..'));
 await btn('Control logic').click();await tab('Overview').click();await expect(page.getByRole('tabpanel',{name:'Overview',exact:true}).getByRole('heading',{name:'Effort breakdown',exact:true})).toBeVisible();await shot('overview',[['Work package details',page.locator('#details-title')],['Inspect each topic',page.getByRole('tablist',{name:'Item details'})]],detailsPane());
 await tab('Calculation').click();await expect(page.getByRole('heading',{name:'Calculation method',exact:true})).toBeVisible();await shot('calculation',[['Saved model version',page.getByRole('heading',{name:'Calculation method'})]],detailsPane());await close();await lab('Search scope').fill('');
 await btn('Estimates').click();await lab('Calculator profile').selectOption({label:'Direct Hours'});await expect(page.getByTestId('expected-summary').locator('..').locator(':scope > span')).toHaveText('Expected effort · Direct Hours');await expect(page.getByTestId('quoted-summary').locator('..').locator(':scope > span')).toHaveText('Quoted effort · Direct Hours');await btn('Export').click();await shot('review',[['Choose one calculator family',lab('Calculator profile')],['Inspect inputs and components',btn('Inputs')],['Export only visible rows',btn('Visible rows (.csv)')]]);await page.keyboard.press('Escape');
 await btn('Scope').click();await chooseMode('Editing');await changeSetButton().click();await paneEditor('Choose a Change Set').getByRole('button',{name:'New Change Set',exact:true}).click();await lab('Change Set code').fill('USER-OPERATOR');await lab('Change reason').selectOption('ESTIMATION_CORRECTION');await lab('Internal reason').fill('Synthetic operator practice: review titles, estimates, staffing and phase duration.');await lab('Customer explanation (optional)').fill('Synthetic guide practice only.');await btn('Create Change Set').click();await saved();await edit();await changeSetButton().click();await shot('edit-tools',[['Choose a reason in Details',paneEditor('Choose a Change Set')],['Create a separate reason',btn('New Change Set')]]);await paneEditor('Choose a Change Set').getByRole('button',{name:'Cancel',exact:true}).click();
 await open('Control logic','Edit item');await lab('Title').fill('Do not save this title');await btn('Cancel').click();await shot('discard',[['Keep or discard the draft',btn('Discard changes')]],detailsPane());await btn('Discard changes').click();
 await open('Control logic','Edit item');await lab('Title').fill('Control logic reviewed');await shot('item-editor',[['Change only the title',lab('Title')]],detailsPane());await page.setViewportSize({width:1280,height:720});await shot('item-editor-compact',[['Proposed title',lab('Title')],['Item editor at compact width',page.getByRole('heading',{name:'Edit item',exact:true})]]);await page.setViewportSize({width:1440,height:900});await btn('Save item').click();await saved();await observe('Title save','64 h','69 h');
 await shot('edit-mode',[['Edit remains on',btn('Editing: switch to Viewing')],['Amber editing bar',page.getByTestId('editing-bar')],['Editing under your local name',page.locator('.editing-bar__actor')],['Selected Change Set stays active',changeSetButton()]]);
 await edit();await open('Control logic reviewed','Edit estimate');await btn('Help: Direct expected effort · h').focus();await expect(page.getByRole('tooltip')).toBeVisible();await page.keyboard.press('Escape');await lab('Direct expected effort · h').fill('48');await shot('estimate-input',[['Expected engineering hours',lab('Direct expected effort · h')]],paneEditor('Edit estimate'));
 await lab('Allocation 1 hours').fill('48');await btn('Validate calculation').click();await expect(btn('Save estimate')).toBeEnabled();await btn('Save estimate').scrollIntoViewIfNeeded();await shot('estimate-preview',[['Read proposed totals',page.getByText('Proposed calculation',{exact:true})],['Commit only after preview',btn('Save estimate')]],paneEditor('Edit estimate'));
 await btn('Save estimate').click();await saved();await expect(page.getByTestId('expected-summary')).toContainText('72');await observe('Estimate 48 h saved','72 h','77.8 h');await shot('estimate-saved',[['Saved project total',page.getByTestId('expected-summary')]]);
 await edit();await open('Control logic reviewed','Edit estimate');await lab('Direct expected effort · h').fill('-1');await expect(btn('Validate calculation')).toBeDisabled();await expect(btn('Save estimate')).toBeDisabled();await btn('Cancel').click();if(await btn('Discard changes').isVisible())await btn('Discard changes').click();
 await open('Control logic reviewed','Edit item');await lab('Assignment 1 · %').fill('20');await btn('Add resource requirement').click();await lab('Resource 2').selectOption({label:'Service'});const phases=await lab('Phase for resource 2').locator('option').allTextContents();console.log('PHASE_OPTIONS',phases);
 await lab('Phase for resource 2').selectOption({label:phases.find(s=>s.includes('Implementation'))});await lab('Qualitative only').nth(1).uncheck();await lab('Assignment 2 · %').fill('200');await btn('Add resource requirement').click();await lab('Resource 3').selectOption({label:'Admin'});await lab('Assignment 2 · %').scrollIntoViewIfNeeded();await shot('staffing-editor',[['20% is 0.2 FTE',lab('Assignment 1 · %')],['200% is allowed',lab('Assignment 2 · %')]],detailsPane());await btn('Save item').click();await saved();await observe('20% PLC and 200% Service saved','72 h','77.8 h');
 await btn('Control logic reviewed').click();await tab('Resources').click();await expect(page.getByRole('table',{name:'Resource requirements and assignments',exact:true})).toContainText('160');await shot('staffing-result',[['Independent demand',page.getByRole('table',{name:'Resource requirements and assignments'})]],detailsPane());await tab('History').click();await expect(page.getByRole('heading',{name:'Revision history & change context',exact:true})).toBeVisible();await expect(page.locator('.history-entry').first()).toBeVisible();await shot('history',[['Saved before and after',page.getByRole('tab',{name:'History',exact:true})]],detailsPane());await close();
 await btn('Baselines').click();await btn('Create baseline').click();await lab('Baseline name').fill('After core practice');await btn('Validate project').click();await expect(btn('Confirm creation')).toBeEnabled();await shot('baseline-create',[['Whole-project validation',page.getByRole('dialog').getByText(/Ready at Saved state/)],['Freeze the exact saved state',btn('Confirm creation')]],page.getByRole('dialog'));await btn('Confirm creation').click();await expect(lab('Baseline A')).toBeVisible();await expect(page.getByTestId('delta-net')).toContainText('8');await shot('delta',[['Before and after snapshots',lab('Baseline A')],['B minus A',page.getByTestId('delta-net')],['Trace every contribution',btn('View all contributions')]]);
 await btn('View all contributions').click();const ledgerPane=page.getByRole('region',{name:'Details',exact:true});await shot('contributions',[['Exact signed contributions',ledgerPane.getByRole('status')]],ledgerPane);await btn('Close contributions').click();
 // Finish the core delta/export, then teach the recorded Plan before advanced revisions.
 const comparisonDownload=page.waitForEvent('download');await btn('Export').click();await btn('Download comparison report (.md)').click();
 const comparisonFile=await comparisonDownload;expect(await comparisonFile.failure()).toBeNull();
 await btn('Plan').click();
 await expect(page.getByRole('heading',{name:'No scheduled phases',exact:true})).toBeVisible();
 const planSummary=page.getByLabel('Project plan summary');
 await expect(planSummary).toContainText('0 of 3');
 const missingAll=page.getByRole('region',{name:'Not scheduled (3)',exact:true});
 await expect(missingAll.getByRole('listitem')).toHaveCount(3);
 for(const item of await missingAll.getByRole('listitem').all()) await expect(item).toContainText('Missing start date and end date');
 await page.getByText('Recorded phase dates and durations',{exact:true}).click();
 const planRecords=page.getByRole('table',{name:'Recorded phase plan · calendar days are inclusive',exact:true});
 await expect(planRecords).toBeVisible();
 for(const phase of ['Design','Implementation','Verification']){
   const row=planRecords.getByRole('row').filter({hasText:phase});
   await expect(row.getByRole('cell',{name:'—',exact:true})).toBeVisible();await expect(row).toContainText('Synthetic 80-hour period');
 }
 await page.locator('.plan-workspace').evaluate(e=>e.scrollTo(0,0));
 await shot('plan-unscheduled',[['Recorded project summary',planSummary],['All three phases need dates',missingAll],['Phase duration and calendar',planRecords]]);
 for(const [name,start,finish] of [['Design','2026-11-02','2026-11-13'],['Implementation','2026-11-16','2026-12-11']]){
   await btn('Scope').click();await expect(btn('Editing: switch to Viewing')).toBeEnabled();
   await edit();await btn('Phases').click();await btn(`Edit ${name}`).click();
   await lab('Start date').fill(start);await lab('End date').fill(finish);
   await expect(lab('Phase duration (days)')).toHaveValue(name==='Design'?'10':'20');
   if(name==='Implementation') await shot('phase-dates',[['Recorded start',lab('Start date')],['Recorded end',lab('End date')],['Working days derived from the dates',lab('Phase duration (days)')]],paneEditor('Edit phase'));
   await btn('Save phase').click();await saved();
 }
 await btn('Plan').click();
 await expect(planSummary).toContainText('2 Nov 2026');await expect(planSummary).toContainText('11 Dec 2026');
 await expect(planSummary).toContainText('40 calendar days, ~5.7 weeks');await expect(planSummary).toContainText('2 of 3');
 await expect(page.getByTestId('plan-bar')).toHaveCount(2);
 await expect(btn('Editing paused: switch to Editing')).toBeDisabled();
 await expect(page.getByRole('group',{name:'Editing tools',exact:true})).toHaveCount(0);
 const missingOne=page.getByRole('region',{name:'Not scheduled (1)',exact:true});
 await expect(missingOne).toContainText('Verification — Missing start date and end date');
 const planMarks=[['Recorded project span and counts',planSummary],['Recorded Design dates',page.getByTestId('plan-bar').first()]];
 // Never fake the clock: Today is annotated only if it exists in this real capture.
 const today=page.getByText('Today',{exact:true});if(await today.isVisible()) planMarks.push(['Today (dashed line)',today]);
 planMarks.push(['Verification still needs both dates',missingOne]);
 await shot('plan-dated',planMarks);
 await btn('Scope').click();await edit();await btn('Phases').click();await btn('Edit Implementation').click();await lab('Phase duration (days)').fill('40');await expect(lab('End date')).toHaveValue('2027-01-08');await shot('phase',[['Working days update the end date',lab('Phase duration (days)')]],paneEditor('Edit phase'));await btn('Save phase').click();await saved();await observe('Implementation duration doubled to 40 working days','72 h','77.8 h');
 await btn('Control logic reviewed').click();await tab('Resources').click();
 const phaseDemand=page.getByRole('table',{name:'Resource requirements and assignments',exact:true});
 const plcDemand=phaseDemand.getByRole('row').filter({has:page.getByText('PLC',{exact:true})});
 const serviceDemand=phaseDemand.getByRole('row').filter({has:page.getByText('Service',{exact:true})});
 const plcPhase=plcDemand.getByText('Implementation',{exact:true});
 await expect(plcPhase).toBeVisible();await expect(serviceDemand.getByText('Implementation',{exact:true})).toBeVisible();
 await expect(plcDemand.getByRole('cell').nth(2)).toHaveText(/^56\.8\s*40 working days × 7\.1 h\/day$/);
 await expect(serviceDemand.getByRole('cell').nth(2)).toHaveText(/^568\s*40 working days × 7\.1 h\/day$/);
 await shot('phase-demand',[['Effective Implementation phase',plcPhase],['PLC demand: 56.8 hours',plcDemand.getByRole('cell').nth(2)],['Service demand: 568 hours',serviceDemand.getByRole('cell').nth(2)]]);
 fs.writeFileSync(`${OUT}/evidence/demand-after-duration.txt`,await phaseDemand.innerText());await close();
 await edit();await open('Interface integration','Edit estimate');await lab('Use approved effort override').check();await lab('Override effort · h').fill('30');await lab('Override reason').fill('Synthetic user review');await lab('Allocation 1 hours').fill('30');await lab('Allocation 1 phase').selectOption({label:'Implementation'});await lab('Override reason').scrollIntoViewIfNeeded();await shot('override',[['Record an explicit reason',lab('Override reason')],['Approved replacement effort',lab('Override effort · h')]],paneEditor('Edit estimate'));await btn('Validate calculation').click();await expect(btn('Save estimate')).toBeEnabled();await paneEditor('Edit estimate').getByText('Override',{exact:false}).last().scrollIntoViewIfNeeded();await shot('override-preview',[['Previewed override result',btn('Save estimate')]],paneEditor('Edit estimate'));await btn('Save estimate').click();await saved();await observe('Interface override 30 h saved','88 h','93.8 h');
 await edit();await btn('Add').click();await page.getByRole('button',{name:/^Work package at top level/}).click();await lab('Title').fill('Handover notes');await paneEditor('Add work package').getByRole('combobox',{name:'Contract type',exact:true}).selectOption('EFFORT_BASED');const parentOptions=await lab('Parent group').locator('option').allTextContents();await lab('Parent group').selectOption({label:parentOptions.find(s=>s.includes('Engineering'))});await shot('new-item',[['A leaf owns one estimate',lab('Title')],['Place it in a group',lab('Parent group')]],detailsPane());await btn('Create item').click();await saved();await observe('Handover notes without estimate','88 h · partial','93.8 h · partial');await edit();await open('Handover notes','Create estimate');await expect(lab('Calculator version').locator('option:checked')).toContainText('Legacy');await shot('new-estimate',[['Defaults to the last saved estimate’s calculator; change it if needed',lab('Calculator version')]],detailsPane());await btn('Cancel').click();
 await open('Retirement practice','Retire item');await shot('retirement',[['Review every affected item',paneEditor('Retire scope').getByRole('table')],['Explicit acknowledgement',paneEditor('Retire scope').getByRole('checkbox')]],paneEditor('Retire scope'));await btn('Cancel').click();
 // Real two-tab conflict, only within this isolated synthetic practice project.
 await open('Control logic reviewed','Edit item');
 const pageB=await context.newPage();await pageB.goto('http://127.0.0.1:3401/');await expect(projectSwitcher(pageB)).toBeVisible();await setShowHidden(true,pageB);await selectProject(practice,pageB);await chooseMode('Editing',pageB);await chooseChangeSet('USER-OPERATOR',pageB);await expect(btn('Phases',pageB)).toBeEnabled();await btn('Control logic reviewed',pageB).click();await btn('Edit item',pageB).click();
 await lab('Title').fill('Control logic saved in A');await btn('Save item').click();await saved();await lab('Title',pageB).fill('Control logic proposed in B');await btn('Save item',pageB).click();await expect(pageB.getByRole('alert',{name:'Edit conflict'})).toBeVisible();await pageB.getByRole('alert',{name:'Edit conflict'}).scrollIntoViewIfNeeded();await shot('conflict',[['Compare original, proposal, and current value',pageB.getByRole('alert',{name:'Edit conflict'})]],detailsPane(pageB),pageB);await pageB.close();
 await chooseMenuItem('Settings','Download backup');await shot('backup',[['All projects are included',btn('Create and download backup')]],page.getByRole('dialog'));const backupPending=page.waitForEvent('download');await btn('Create and download backup').click();
 const backup=await backupPending;await backup.saveAs(`${OUT}/evidence/operator-backup.tar.gz`);
 await expect(page.getByRole('dialog')).toContainText('Download started.');
 await btn('Close backup dialog').click();
 const projects=await (await page.request.get('http://127.0.0.1:3401/api/projects')).json();await selectProject(projects.find(p=>p.code==='DEMO-M5').id);await btn('Baselines').click();await expect(page.getByTestId('delta-net')).toHaveText('+97.5');await shot('delta-example',[['Synthetic A to B',page.getByTestId('delta-net')],['Download a human-readable explanation',btn('Export')]]);
 await page.setViewportSize({width:1280,height:720});await shot('compact-delta',[['Same workflow at compact laptop width',lab('Comparison metric')]]);
 await context.storageState({path:`${OUT}/evidence/capture-storage.json`});
 fs.writeFileSync(`${OUT}/evidence/capture-checks.json`,JSON.stringify({errors,practice,code,shots:Object.keys(shots),sourceRevision,captureDate,origin:'isolated synthetic app via container-local http://127.0.0.1:3401',viewports:['1440x900','1280x720']},null,2));
 expect(errors).toEqual([]);await browser.close();proxy.close();process.exit(0);
})().catch(async e=>{console.error(e);const p=globalThis.capturePage;if(p&&!p.isClosed()){await p.screenshot({path:`${OUT}/evidence/capture-failure.png`}).catch(()=>{});fs.writeFileSync(`${OUT}/evidence/capture-failure.txt`,await p.locator('body').innerText().catch(()=>''));}process.exit(1)});
