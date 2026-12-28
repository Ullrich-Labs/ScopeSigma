const { chromium, expect } = require('/app/node_modules/@playwright/test');
const fs = require('node:fs');
const OUT='/work';
const invalidOnly=process.env.CAPTURE_ONLY==='invalid-estimate';
if(process.env.CAPTURE_ONLY&&!invalidOnly)throw new Error('Unsupported CAPTURE_ONLY scene.');
const sourceRevision=process.env.SOURCE_REVISION, captureDate=process.env.CAPTURE_DATE;
if(!sourceRevision || !captureDate) throw new Error('SOURCE_REVISION and CAPTURE_DATE are required; use run.sh.');
const net=require('node:net');
const proxy=net.createServer(socket=>{const upstream=net.connect(3000,'app');socket.pipe(upstream);upstream.pipe(socket);upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());upstream.on('close',()=>socket.destroy());});
const shots=JSON.parse(fs.readFileSync(`${OUT}/screenshots/manifest.json`));
(async()=>{
 await new Promise(r=>proxy.listen(3401,'127.0.0.1',r));
 const browser=await chromium.launch({headless:true});
 const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce',storageState:`${OUT}/evidence/capture-storage.json`});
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
 const chooseProjectAction=async(n,p=page)=>{const item=(await openProjectSwitcher(p)).getByRole('button',{name:n,exact:true});await expect(item).toBeEnabled();await item.click();};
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
 const edit=async(changeSet='USER-OPERATOR')=>{await close();await ensureEdit();await chooseChangeSet(changeSet);await expect(btn('Phases')).toBeEnabled({timeout:30000});};
 const open=async(title,action)=>{await chooseChangeSet('USER-OPERATOR');await btn(title).click();await btn(action).click();await expect(paneEditor(action)).toBeVisible();};
 const saved=async()=>{await expect(btn('Editing: switch to Viewing')).toBeVisible({timeout:30000});await expect(page.locator('[data-tour="save-notice"]')).toBeVisible();await page.waitForLoadState('networkidle');};

 await page.goto('http://127.0.0.1:3401/');await expect(page.getByRole('treegrid')).toBeVisible({timeout:60000});const practice=JSON.parse(fs.readFileSync(`${OUT}/evidence/practice.json`)).practice;await setShowHidden(true);await selectProject(practice);await expect(btn('Control logic saved in A')).toBeVisible();
 if(!invalidOnly){
   await btn('Control logic saved in A').click();
   await tab('History').click();
   await expect(page.getByRole('heading',{name:'Revision history & change context',exact:true})).toBeVisible();
   const entry=page.locator('.history-entry')
     .filter({has:page.locator('.history-change-summary').getByText('Scope · Title',{exact:true})})
     .filter({has:page.getByText('Control logic saved in A',{exact:true})});
   const fields=entry.locator('.history-fields');
   if(await fields.getAttribute('open')===null)await fields.locator('summary').click();
   const table=entry.locator('.history-comparison');
   await expect(table).toContainText('Control logic reviewed');
   await expect(table).toContainText('Control logic saved in A');
   await table.scrollIntoViewIfNeeded();
   await shot('history-comparison',[['Before and after saved values',table]],table);
   await close();
 }
 await edit();await open('Control logic saved in A','Edit estimate');
 const invalidInput=lab('Direct expected effort · h');await expect(invalidInput).toHaveValue('48');await invalidInput.fill('-1');
 await expect(btn('Validate calculation')).toBeDisabled();await expect(btn('Save estimate')).toBeDisabled();
 const invalidField=invalidInput.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " editing-field ")][1]');
 const invalidLabel=invalidField.locator('label'),rejection=invalidField.getByRole('alert');
 await expect(invalidLabel).toHaveText('Direct expected effort · h*');await expect(invalidLabel).toBeVisible();
 await expect(invalidInput).toHaveValue('48');await expect(rejection).toBeVisible();await expect(rejection).toContainText('Value not accepted.');
 await invalidField.scrollIntoViewIfNeeded();
 await shot('invalid-estimate',[['Field and rejection message',invalidField]],invalidField);
 const frame=await invalidField.boundingBox();
 for(const target of [invalidLabel,invalidInput,rejection]){const box=await target.boundingBox();expect(box.x).toBeGreaterThanOrEqual(frame.x);expect(box.y).toBeGreaterThanOrEqual(frame.y);expect(box.x+box.width).toBeLessThanOrEqual(frame.x+frame.width);expect(box.y+box.height).toBeLessThanOrEqual(frame.y+frame.height);}
 const invalidEvidence={sourceRevision,captureDate,captureToolRevision:process.env.CAPTURE_TOOL_REVISION??null,label:await invalidLabel.innerText(),retainedValue:await invalidInput.inputValue(),rejection:await rejection.innerText(),image:shots['invalid-estimate'],onlyScene:invalidOnly,pageErrors:errors};
 fs.writeFileSync(`${OUT}/evidence/invalid-estimate-checks.json`,JSON.stringify(invalidEvidence,null,2));
 await btn('Cancel').click();
 if(invalidOnly){const about=await (await page.request.get('http://127.0.0.1:3401/api/about')).json();expect(about.sourceRevision).toBe(sourceRevision);expect(errors).toEqual([]);await browser.close();proxy.close();console.log('TARGETED CAPTURE PASS: invalid-estimate only; label, retained 48 and rejection visible.');process.exit(0);}
 // Additional D-112 controls, using only isolated synthetic projects.
 await edit();await setShowHidden(true);const switcher=await openProjectSwitcher();
 await expect(projectSwitcher()).toContainText('Hidden');
 await shot('hidden-projects',[['Find hidden practice projects',switcher.getByRole('button',{name:'Show hidden projects',exact:true})],['Selected hidden project',projectSwitcher()],['Show it in the project list again',switcher.getByRole('button',{name:'Unhide',exact:true})]]);await page.keyboard.press('Escape');
 // Set Field help through Help before opening the pane editor.
 const fieldHelp=(await openAppMenu('Help')).getByRole('button',{name:'Field help',exact:true});if(await fieldHelp.getAttribute('aria-pressed')!=='true')await fieldHelp.click();await expect(fieldHelp).toHaveAttribute('aria-pressed','true');await page.keyboard.press('Escape');
 await open('Handover notes','Create estimate');await btn('Help: Calculator version').focus();await expect(page.getByRole('tooltip')).toBeVisible();
 await shot('field-help',[['Open calculator help',btn('Help: Calculator version')],['Meaning, expected input and example',page.getByRole('tooltip')]]);await page.keyboard.press('Escape');await btn('Cancel').click();
 await chooseProjectAction('New project…');await lab('Project code').fill(`OPS-GUIDE-${practice.slice(-8)}`);await lab('Project name').fill('Operator guide practice · synthetic');
 const createDialog=page.getByRole('dialog',{name:'Create project',exact:true});
 await expect(createDialog.getByText('Project code and name cannot be changed later. Check the spelling before creating the project.',{exact:true})).toBeVisible();
 await expect(createDialog.getByText('The first group uses the project name as its starting title. You can edit the group title separately.',{exact:true})).toBeVisible();
 await shot('new-project',[['Stable project code',lab('Project code')],['Synthetic project name',lab('Project name')],['Create only after review',btn('Create project')]]);
 await btn('Create project').click();
 await expect(paneEditor('Choose a Change Set')).toBeVisible();
 await expect(btn('Editing: switch to Viewing')).toBeVisible();
 await expect(page.locator('[data-tour="save-notice"]')).toHaveText('Project created. To start editing, choose a Change Set (BOOTSTRAP · Create project is ready), then open Project setup.');
 await shot('project-created',[['Editing stays on',btn('Editing: switch to Viewing')],['Choose the first Change Set',paneEditor('Choose a Change Set')],['Next steps',page.locator('[data-tour="save-notice"]')]]);
 await paneEditor('Choose a Change Set').getByRole('button',{name:'Cancel',exact:true}).click();
 const projects=await (await page.request.get('http://127.0.0.1:3401/api/projects')).json();
 const demo=projects.find(p=>p.code==='DEMO-EDIT');
 await selectProject(demo.id);await edit('EDITING-SETUP');
 await btn('Project setup').click();await btn('Add tag').click();await lab('Tag name').fill('Guide practice');
 await shot('project-setup',[['Controlled tag draft',lab('Tag name')],['Machine is a controlled dimension',page.getByRole('heading',{name:'Dimensions',exact:true})]]);
 await btn('Cancel').click();if(await btn('Discard changes').isVisible())await btn('Discard changes').click();
 // Export offers the project-file download in its menu, with field help rather than a dialog.
 const exportResponse=await page.request.get(`http://127.0.0.1:3401/api/projects/${demo.id}/export`);expect(exportResponse.ok()).toBe(true);
 const exported=await exportResponse.json();
 await btn('Export').click();const downloadPending=page.waitForEvent('download');await btn('Project file (.json)').click();const downloaded=await downloadPending;expect(await downloaded.failure()).toBeNull();
 // The browser temporary download is discarded; no transfer file is saved to the repo.
 await downloaded.delete();await btn('Help: Export project').focus();await expect(page.getByRole('tooltip')).toBeVisible();
 await shot('project-export',[['Export menu for the project JSON file',btn('Export')],['What project export contains',page.getByRole('tooltip')]]);await page.keyboard.press('Escape');
 const importFile=structuredClone(exported);importFile.project.code='OPS-IMPORT-GUIDE';importFile.project.name='Imported guide practice · synthetic';
 await chooseProjectAction('Import project…');await lab('Project JSON file').setInputFiles({name:'operator-guide-import.synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(importFile))});await btn('Preview import').click();
 await expect(page.getByRole('region',{name:'Import preview',exact:true})).toContainText('No blocking errors.');
 await shot('import-preview',[['Review before creating a project',page.getByRole('region',{name:'Import preview',exact:true}).getByRole('heading',{name:'Preview',exact:true})],['Synthetic transfer file',btn('Select file for Project JSON file: operator-guide-import.synthetic.json')],['Validate changed code/name before import',btn('Validate changes')]]);
 fs.writeFileSync(`${OUT}/evidence/import-preview.txt`,await page.getByRole('dialog').innerText());await btn('Cancel').click();if(await btn('Discard changes').isVisible())await btn('Discard changes').click();
 const refreshFile=structuredClone(exported);
 const changeTitle=node=>{if(node.type==='WORK_PACKAGE'){node.title+=' · file review';return true;}return (node.children??[]).some(changeTitle);};expect(changeTitle(refreshFile.scope)).toBe(true);
 await chooseProjectAction('Refresh from file…');await lab('Project refresh JSON file').setInputFiles({name:'operator-guide-refresh.synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(refreshFile))});await btn('Preview refresh').click();
 const refreshSummary=page.getByRole('region',{name:'Refresh preview',exact:true});await expect(refreshSummary).toContainText('No blocking errors.');await expect(refreshSummary).toContainText('· 1 change ·');
 const changes=page.getByRole('region',{name:'Refresh changes',exact:true});
 await changes.locator('details').first().locator('summary').click();await refreshSummary.scrollIntoViewIfNeeded();
 await shot('refresh-preview',[['Review the base sequence and preview summary',refreshSummary.getByRole('heading',{name:'Preview',exact:true})],['Before and after project hours',refreshSummary.getByRole('table')],['Review the file change',changes.locator('summary').first()]]);
 fs.writeFileSync(`${OUT}/evidence/refresh-preview.txt`,await page.getByRole('dialog').innerText());await btn('Cancel').click();if(await btn('Discard changes').isVisible())await btn('Discard changes').click();
 await chooseMenuItem('Help','About ScopeΣ');const about=page.getByRole('dialog',{name:'About ScopeΣ',exact:true});
 await shot('about',[['About ScopeΣ',about.getByRole('heading')],['Build and database details',about.locator('summary')],['Copy recorded details',btn('Copy details')]]);await btn('Close').click();
 await selectProject(projects.find(p=>p.code==='DEMO-M5').id);await btn('Baselines').click();await expect(page.getByTestId('delta-net')).toHaveText('+97.5');
 const reportPending=context.waitForEvent('page');await btn('Export').click();await page.getByRole('link',{name:'Open customer report (new tab)',exact:true}).click();const report=await reportPending;await report.waitForLoadState('networkidle');
 await expect(report.getByTestId('customer-report-net')).toHaveText('+97.5');
 await shot('customer-report',[['Customer headline',report.locator('.customer-report-answer > h2')],['Adds up exactly',report.locator('.waterfall-reconciles')],['Download a spreadsheet',report.getByRole('link',{name:'Download Excel (.xlsx)',exact:true})],['Print or save PDF',btn('Print or save as PDF',report)]],null,report);
 await report.setViewportSize({width:1280,height:720});await shot('customer-report-compact',[['Report controls',report.getByTestId('customer-report-toolbar')],['Reconciled change',report.getByTestId('customer-report-net')]],null,report);
 const internal=report.getByRole('checkbox',{name:'Include internal reasons'});
 await expect(internal).not.toBeChecked();
 await internal.check();
 await report.getByRole('combobox',{name:/Branch depth/}).selectOption({label:'1 level'});
 await Promise.all([
   report.waitForURL(url=>url.searchParams.get('internal')==='1'&&url.searchParams.get('levels')==='1'),
   btn('Apply options',report).click(),
 ]);
 await expect(internal).toBeChecked();
 await expect(report.getByTestId('customer-report-net')).toHaveText('+97.5');
 await internal.uncheck();
 await Promise.all([
   report.waitForURL(url=>!url.searchParams.has('internal')),
   btn('Apply options',report).click(),
 ]);
 await expect(internal).not.toBeChecked();
 await report.evaluate(()=>{window.print=()=>{document.body.dataset.printInvoked='yes';};});
 await btn('Print or save as PDF',report).click();
 await expect(report.locator('body')).toHaveAttribute('data-print-invoked','yes');
 await report.setViewportSize({width:1440,height:900});await report.emulateMedia({media:'print'});await expect(report.getByTestId('customer-report-toolbar')).not.toBeVisible();await report.evaluate(()=>scrollTo(0,0));
 await shot('report-print',[['Print headline',report.locator('.customer-report-answer > h2')],['Exact report totals',report.locator('.customer-report-totals')]],null,report);await report.close();
 await page.setViewportSize({width:1280,height:720});await shot('compact-delta',[['Same workflow at compact laptop width',lab('Comparison metric')]]);
 // Keep vocabulary mutations on their own synthetic copy, after all existing scenes.
 await page.setViewportSize({width:1440,height:900});await btn('Scope').click();
 await selectProject(demo.id);await edit('EDITING-SETUP');
 const evidence=(name,text)=>fs.writeFileSync(`${OUT}/evidence/vocabulary-${name}.txt`,text);
 const dialog=()=>page.getByRole('dialog');
 const pane=()=>page.getByRole('region',{name:'Details',exact:true});
 const cancelDraft=async()=>{await btn('Cancel').click();if(await btn('Discard changes').isVisible())await btn('Discard changes').click();};
 const vocabularyFile=structuredClone(exported);vocabularyFile.project.code=`OPS-VOCAB-${practice.slice(-8)}`;vocabularyFile.project.name='Vocabulary guide practice · synthetic';
 expect(projects.some(p=>p.code===vocabularyFile.project.code),'Vocabulary capture needs a fresh synthetic copy; existing projects are never reset.').toBe(false);
 await chooseProjectAction('Import project…');
 await lab('Project JSON file').setInputFiles({name:'vocabulary-practice.synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(vocabularyFile))});
 await btn('Preview import').click();const vocabularyPreview=page.getByRole('region',{name:'Import preview',exact:true});
 await expect(vocabularyPreview).toContainText('No blocking errors.');
 for(const checkbox of await vocabularyPreview.getByRole('checkbox').all())await checkbox.check();
 await lab('Internal reason').fill('Synthetic vocabulary guide copy of DEMO-EDIT.');
 evidence('import-preview',await dialog().innerText());
 await dialog().getByRole('button',{name:'Import project',exact:true}).click();await expect(dialog()).toHaveCount(0,{timeout:30000});
 await expect(projectSwitcher()).toContainText(vocabularyFile.project.code);
 await expect(page.locator('[data-tour="save-notice"]')).toHaveText('Project imported. Before manual edits, choose another Change Set or create one with a reason.');
 const vocabularyProject=await projectSwitcher().getAttribute('data-project-id');
 await chooseMode('Editing');await changeSetButton().click();await paneEditor('Choose a Change Set').getByRole('button',{name:'New Change Set',exact:true}).click();await lab('Change Set code').fill('USER-VOCAB');
 await lab('Change reason').selectOption('OTHER');await lab('Internal reason').fill('Synthetic operator guide vocabulary evidence only.');await btn('Create Change Set').click();await saved();
 const vocabularyEdit=()=>edit('USER-VOCAB');
 const vocabularyOpen=async(title,action)=>{await vocabularyEdit();await btn(title).click();await btn(action).click();await expect(action==='Edit item'?paneEditor('Edit item'):dialog()).toBeVisible();};
 const baseline=async(name)=>{
   await btn('Baselines').click();await btn('Create baseline').click();await lab('Baseline name').fill(name);await btn('Validate project').click();
   await expect(btn('Confirm creation')).toBeEnabled();evidence(`baseline-${name==='Before rename'?'a':'b'}`,await dialog().innerText());
   await btn('Confirm creation').click();await expect(dialog()).toHaveCount(0);await btn('Scope').click();
 };
 const readTotals=async()=>({expected:(await page.getByTestId('expected-summary').innerText()).trim(),quoted:(await page.getByTestId('quoted-summary').innerText()).trim()});
 await baseline('Before rename');await vocabularyEdit();
 const oldExportResponse=await page.request.get(`http://127.0.0.1:3401/api/projects/${vocabularyProject}/export`);expect(oldExportResponse.ok()).toBe(true);
 const oldExport=await oldExportResponse.text();evidence('old-export',oldExport);
 const beforeRename=await readTotals();
 await btn('Project setup').click();await btn('Rename Cell A').click();await lab('New name').fill('Cell North');
 await shot('vocabulary-rename',[['Current name',dialog().getByText('Cell A',{exact:true})],['New name',lab('New name')],['Save this name',btn('Save name')]]);
 evidence('rename-dialog',await dialog().innerText());await btn('Save name').click();await saved();
 const machineChoices=async()=>{await page.getByRole('button',{name:/^Filters( \(\d+ active\))?$/}).click();await page.getByRole('group',{name:'Filters',exact:true}).getByRole('button',{name:/^Machine( \d+ selected)?$/}).click();
   const labels=await page.getByRole('dialog',{name:'Filter Machine',exact:true}).locator('label').allTextContents();await page.keyboard.press('Escape');return labels;};
 await expect.poll(machineChoices).toEqual(['(Select all)','Unassigned','Cell North']);
 const afterRename=await readTotals();expect(afterRename).toEqual(beforeRename);
 for(const title of ['Control logic','Interface integration','Practice work package']){
   const row=page.getByRole('row').filter({has:btn(title)});await expect(row).toContainText('Cell North');
 }
 evidence('daily',JSON.stringify({beforeRename,afterRename,filter:await machineChoices()},null,2)+'\n\n'+await page.getByRole('treegrid').innerText());
 await vocabularyEdit();await btn('Project setup').click();const northEntry=dialog().locator('.detail-note').filter({has:btn('Rename Cell North')});
 await northEntry.locator('summary').click();await expect(northEntry).toContainText('Key: CELL_A');evidence('technical-details',await northEntry.innerText());
 await btn('Retire Pilot scope').click();await expect(btn('Retire choice')).toBeDisabled();await lab('I understand this cannot be undone.').check();
 await shot('vocabulary-retire',[['Read the permanent effect',dialog().getByText(/^Retired choices stay on items/)],['Acknowledge final retirement',lab('I understand this cannot be undone.')],['Retire this choice',btn('Retire choice')]]);
 evidence('retire-dialog',await dialog().innerText());await btn('Retire choice').click();await saved();expect(await readTotals()).toEqual(beforeRename);
 await vocabularyEdit();await btn('Project setup').click();const retiredTag=dialog().locator('.detail-note').filter({hasText:'REVIEW · Pilot scope · Retired'});
 await expect(retiredTag).toHaveText('REVIEW · Pilot scope · Retired');await expect(retiredTag.getByRole('button')).toHaveCount(0);
 const north=dialog().locator('.detail-note').filter({has:btn('Rename Cell North')});await expect(btn('Retire Cell North')).toBeVisible();
 await shot('vocabulary-setup',[['Rename an active choice',btn('Rename Cell North')],['Retired tag has no actions',retiredTag],['Renamed Machine choice',north]]);
 evidence('setup',await dialog().innerText());await btn('Cancel').click();await baseline('After rename');
 await btn('Baselines').click();
 for(const [label,name] of [['Baseline A','Before rename'],['Baseline B','After rename']]){
   const option=lab(label).locator('option').filter({hasText:name});await lab(label).selectOption(await option.getAttribute('value'));
 }
 await tab('Summary').click();await lab('Group comparison').selectOption({label:'Machine'});await page.waitForLoadState('networkidle');
 const historicalName='Cell North (called "Cell A" in Before rename)';
 const historicalRow=page.getByRole('row').filter({has:btn(historicalName)});
 // Zero rows are hidden by default, but the UI can show them without changing effort.
 const zeroHidden=await historicalRow.count()===0;if(zeroHidden)await lab('Changed only').uncheck();
 await expect(historicalRow).toBeVisible();await expect(page.getByTestId('delta-net')).toHaveText(/^0(?:\.0+)?$/);
 await historicalRow.scrollIntoViewIfNeeded();await shot('vocabulary-old-names',[['Names saved at each baseline',historicalRow]]);
 evidence('old-names',`Exact label: ${historicalName}\nZero row hidden with Changed only: ${zeroHidden}\nEffort change needed: no; Changed only can be unchecked.\n\n`+await page.getByRole('region',{name:'Baseline comparison',exact:true}).innerText());
 await btn('Scope').click();await vocabularyEdit();await chooseProjectAction('Refresh from file…');
 await lab('Project refresh JSON file').setInputFiles({name:'vocabulary-old-export.synthetic.json',mimeType:'application/json',buffer:Buffer.from(oldExport)});
 const blockedResponse=page.waitForResponse(r=>r.url().endsWith(`/api/projects/${vocabularyProject}/refresh/preview`)&&r.request().method()==='POST');
 await btn('Preview refresh').click();const blockedData=await (await blockedResponse).json();
 const blocked=page.getByRole('region',{name:'Refresh preview',exact:true}).getByRole('alert').filter({hasText:'Errors block refresh'});
 await expect(blocked).toBeVisible();await expect(btn('Refresh project')).toBeDisabled();
 evidence('refresh-preview',await dialog().innerText());
 expect(blockedData.errors.some(error=>error.rule==='E28')).toBe(true);
 evidence('refresh-e28',`Rendered error line(s):\n${(await blocked.getByRole('listitem').allTextContents()).join('\n')}\n\nAPI E28 evidence:\n${JSON.stringify(blockedData.errors.filter(error=>error.rule==='E28'),null,2)}`);
 await blocked.scrollIntoViewIfNeeded();
 const blockedMarks=[['Errors block refresh',blocked]];
 const refreshBox=await btn('Refresh project').boundingBox();if(refreshBox&&refreshBox.y>=0&&refreshBox.y+refreshBox.height<=900)blockedMarks.push(['Refresh is disabled',btn('Refresh project')]);
 await shot('refresh-vocabulary-blocked',blockedMarks);await cancelDraft();
 // Live UI checks that do not change any guide screenshot or baseline totals.
 await vocabularyOpen('Control logic','Edit item');const retainedTag=lab('REVIEW: Pilot scope · Retired');await expect(retainedTag).toBeChecked();
 evidence('item-with-tag',await paneEditor('Edit item').innerText()+'\nRetired tag checkbox checked: '+await retainedTag.isChecked());await btn('Cancel').click();
 await btn('Control logic').click();await tab('Tags & Dimensions').click();await expect(pane()).toContainText('Pilot scope · Retired');evidence('item-drawer',await pane().innerText());await close();
 await vocabularyEdit();await btn('Add').click();await page.getByRole('button',{name:/^Work package at top level/}).click();
 const newItem=paneEditor('Add work package');
 await newItem.getByLabel('Title',{exact:true}).fill('Vocabulary check without tags');
 await newItem.getByLabel('Department/Expertise',{exact:true}).selectOption({label:'Software'});
 await newItem.getByRole('combobox',{name:'Contract type',exact:true}).selectOption('EFFORT_BASED');
 await btn('Create item').click();await saved();
 await vocabularyOpen('Vocabulary check without tags','Edit item');await expect(paneEditor('Edit item').getByRole('group',{name:'Item tags',exact:true}).getByText(/Pilot scope/)).toHaveCount(0);
 evidence('item-without-tag',await paneEditor('Edit item').innerText()+'\nPilot scope offered: false');await btn('Cancel').click();
 await vocabularyEdit();await btn('Project setup').click();await btn('Add tag').click();await lab('Tag category').fill('REVIEW');await lab('Tag name').fill('Pilot scope');await btn('Save setup').click();
 await expect(dialog().getByRole('alert')).toBeVisible();evidence('duplicate-tag',await dialog().innerText());console.log('VOCABULARY DUPLICATE TAG',await dialog().getByRole('alert').innerText());
 await btn('Remove tag').click();await btn('Cancel').click();
 await btn('Project setup').click();await btn('Rename Cell B').click();await lab('New name').fill('Cell North');await btn('Save name').click();
 await expect(dialog().getByRole('alert')).toBeVisible();evidence('duplicate-name',await dialog().innerText());console.log('VOCABULARY DUPLICATE NAME',await dialog().getByRole('alert').innerText());await cancelDraft();await btn('Cancel').click();
 evidence('checks',JSON.stringify({sourceRevision,captureDate,projectId:vocabularyProject,beforeRename,afterRename,retirementTotalsUnchanged:true,historicalName,zeroHidden,effortChanged:false,oldExportUsedUnchanged:true,retiredTagRetained:true,retiredTagNotOffered:true,technicalKey:'CELL_A'},null,2));
 // D-119 close-up: import a valid blank-type fixture, then reject only the unsaved Q draft.
 // Keep a separate synthetic blank-type scene; the editor also offers Blank (no type).
 await vocabularyEdit();
 const sizeFile=structuredClone(exported);sizeFile.project.code=`OPS-SIZE-${practice.slice(-8)}`;sizeFile.project.name='Size validation practice · synthetic';
 const sizeNode=(function find(node){if(node.estimate?.model==='legacy_psp')return node;for(const child of node.children??[]){const found=find(child);if(found)return found;}})(sizeFile.scope);
 expect(sizeNode).toBeTruthy();
 sizeNode.estimate.inputs.workPackageType='';
 sizeNode.estimate.inputs.selectedEffortOverride={hours:sizeNode.estimate.calculated.expectedEffortHours,reason:'Synthetic blank-type fixture; retain its allocated effort.',sourceFormula:null};
 expect(sizeNode.estimate.inputs.sizeOrDirectHours).toBe('S');
 expect(projects.some(p=>p.code===sizeFile.project.code),'Size capture needs a fresh synthetic project.').toBe(false);
 await chooseProjectAction('Import project…');await lab('Project JSON file').setInputFiles({name:'size-practice.synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(sizeFile))});await btn('Preview import').click();
 const sizePreview=page.getByRole('region',{name:'Import preview',exact:true});await expect(sizePreview).toContainText('No blocking errors.');
 for(const checkbox of await sizePreview.getByRole('checkbox').all())await checkbox.check();
 await lab('Internal reason').fill('Synthetic valid blank-type fixture for an unsaved Size error screenshot.');
 await dialog().getByRole('button',{name:'Import project',exact:true}).click();await expect(dialog()).toHaveCount(0,{timeout:30000});
 await expect(projectSwitcher()).toContainText(sizeFile.project.code);
 await expect(page.locator('[data-tour="save-notice"]')).toHaveText('Project imported. Before manual edits, choose another Change Set or create one with a reason.');
 await chooseMode('Editing');await changeSetButton().click();await paneEditor('Choose a Change Set').getByRole('button',{name:'New Change Set',exact:true}).click();await lab('Change Set code').fill('USER-SIZE');
 await lab('Change reason').selectOption('OTHER');await lab('Internal reason').fill('Synthetic operator guide size validation only.');await btn('Create Change Set').click();await saved();
 await edit('USER-SIZE');
 await btn(sizeNode.title).click();await btn('Edit estimate').click();
 await expect(lab('Work package type')).toHaveValue('');await expect(lab('Size or direct hours')).toHaveValue('S');
 const type=lab('Work package type');await type.selectOption({index:1});
 await expect(type.locator('option',{hasText:'Blank (no type)'})).toHaveCount(1);
 await type.selectOption({label:'Blank (no type)'});await expect(type).toHaveValue('');await expect(lab('Size or direct hours')).toHaveValue('S');
 await btn('Help: Work package type').focus();await expect(page.getByRole('tooltip')).toContainText('or Blank (no type) to clear it.');await page.keyboard.press('Escape');
 await lab('Size or direct hours').fill('Q');
 const sizeField=lab('Size or direct hours').locator('..');
 const sizeMessage='“Q” is not a size. Without a work package type it counts as 0 base and planning hours. Choose a type and a size (XS–XL or hours), or clear the size.';
 await expect(sizeField).toContainText(sizeMessage);await expect(btn('Validate calculation')).toBeDisabled();await expect(btn('Save estimate')).toBeDisabled();
 await sizeField.scrollIntoViewIfNeeded();await shot('legacy-size-error',[['Correct Size before preview or save',sizeField]],sizeField);
 fs.writeFileSync(`${OUT}/evidence/legacy-size-error.txt`,await paneEditor('Edit estimate').innerText());
 await cancelDraft();
 await btn(sizeNode.title).click();await btn('Edit estimate').click();await expect(lab('Size or direct hours')).toHaveValue('S');await expect(lab('Work package type')).toHaveValue('');await btn('Cancel').click();
 fs.writeFileSync(`${OUT}/evidence/supplement-checks.json`,JSON.stringify({errors,shots:Object.keys(shots),sourceRevision,captureDate,exportDownload:true,transferScenesPreviewOnly:true,vocabularyProjectImported:true,refreshPreviewOnly:true},null,2));
 expect(errors).toEqual([]);await browser.close();proxy.close();process.exit(0);
})().catch(async e=>{console.error(e);const p=globalThis.capturePage;if(p&&!p.isClosed()){await p.screenshot({path:`${OUT}/evidence/supplement-failure.png`}).catch(()=>{});fs.writeFileSync(`${OUT}/evidence/supplement-failure.txt`,await p.locator('body').innerText().catch(()=>''));}process.exit(1)});
