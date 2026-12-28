from pathlib import Path
import json,base64,html,re,hashlib,os
from datetime import date
p=Path(__file__).resolve().parent
modules=json.loads((p/'modules.json').read_text());shots=json.loads((p/'screenshots/manifest.json').read_text())
missing=sorted(set(f['shot'] for m in modules for f in m['frames'])-set(shots))
if missing: raise SystemExit('Missing screenshots: '+', '.join(missing))
case_count=sum(len(m['cases']) for m in modules)
core_minutes=sum(m['minutes'] for m in modules if m['tier']=='Core')
full_minutes=sum(m['minutes'] for m in modules)
core_indexes=[i+1 for i,m in enumerate(modules) if m['tier']=='Core']
advanced_indexes=[i+1 for i,m in enumerate(modules) if m['tier']=='Advanced']
core_route=f'1–{core_indexes[-2]}, then {core_indexes[-1]}'
full_route=f'1–{len(modules)}'
advanced_route=f'{advanced_indexes[0]}–{advanced_indexes[-1]}'
source_revision=os.environ.get('SOURCE_REVISION','')
capture_date=os.environ.get('CAPTURE_DATE','')
if not re.fullmatch(r'[0-9a-f]{40}',source_revision):
    raise SystemExit('SOURCE_REVISION must be a full Git revision; use run.sh or set it explicitly.')
recorded={(v.get('sourceRevision'),v.get('captureDate')) for v in shots.values()}
if recorded!={(source_revision,capture_date)}:
    raise SystemExit(f'Screenshot provenance {sorted(recorded)} does not match SOURCE_REVISION/CAPTURE_DATE; recapture or use run.sh.')
try: date.fromisoformat(capture_date)
except ValueError: raise SystemExit('CAPTURE_DATE must be an ISO date; use run.sh or set it explicitly.')
replacements={
    '__CONTENT_HASH__':hashlib.sha256((p/'modules.json').read_bytes()).hexdigest(),
    '__SOURCE_REVISION__':source_revision,'__CAPTURE_DATE__':capture_date,
    '__MODULE_COUNT__':str(len(modules)),'__CASE_COUNT__':str(case_count),
    '__CORE_MINUTES__':str(core_minutes),'__FULL_MINUTES__':str(full_minutes),
    '__ADVANCED_MINUTES__':str(full_minutes-core_minutes),
    '__CORE_ROUTE__':core_route,'__FULL_ROUTE__':full_route,'__ADVANCED_ROUTE__':advanced_route,
}
def substitute(text):
    for token,value in replacements.items(): text=text.replace(token,value)
    return text
template=substitute((p/'template.html').read_text())
# README.txt is a source template; render only the copied build output.
(p/'README.txt').write_text(substitute((p/'README.txt').read_text()))
for embedded,filename in [(False,'preview.html'),(True,'onboarding.html')]:
    ss={}
    for k,v in shots.items():
        src=p/'screenshots'/f'{k}.png'
        ss[k]={**v,'src':('data:image/png;base64,'+base64.b64encode(src.read_bytes()).decode()) if embedded else str(src)}
    rendered=template.replace('__MODULES__',json.dumps(modules,ensure_ascii=False).replace('</','<\\/')).replace('__SHOTS__',json.dumps(ss).replace('</','<\\/'))
    (p/filename).write_text(rendered)
esc=html.escape
instructions='''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ScopeΣ operator test instructions</title><style>body{font:16px/1.55 system-ui;max-width:1000px;margin:30px auto;padding:0 20px;color:#15382e}h1,h2{line-height:1.2}section{margin:40px 0;border-top:2px solid #bfd1c5;padding-top:20px}li{margin:22px 0}p{margin:8px 0}.expect{border-left:3px solid #699744;padding-left:12px}small{color:#496357}a{color:#146751}table{border-collapse:collapse;width:100%}td,th{padding:8px;border:1px solid #ccc;text-align:left}@media print{section{break-before:page}li{break-inside:avoid}nav{display:none}}</style><h1>ScopeΣ operator test instructions</h1><p>Companion to onboarding.html · __MODULE_COUNT__ features · __CASE_COUNT__ checks · about __FULL_MINUTES__ minutes (core __CORE_MINUTES__).</p><p>Use a fresh synthetic practice project in an isolated environment. Core-only: features __CORE_ROUTE__. Full route: features __FULL_ROUTE__, with advanced features __ADVANCED_ROUTE__ before the final backup check. Watching a walkthrough does not pass a test. Record observations and download results in onboarding.html, or write on this printout.</p><p>App URL: __________ Actual tested revision: __________ TOUR code: __________ Change Set: __________ Tester/date: __________ Viewport: __________</p><p>Reference screenshots: source __SOURCE_REVISION__, captured __CAPTURE_DATE__. These are training data. This guide is not original-source validation, pilot approval or V0 acceptance.</p><nav><ol>'''
instructions+=''.join(f'<li><a href="#{m["id"]}">{esc(m["title"])}</a> · {m["tier"]}</li>' for m in modules)+'</ol></nav>'
for i,m in enumerate(modules):
    instructions+=f'<section id="{m["id"]}"><small>Feature {i+1} · {m["tier"]} · about {m["minutes"]} minutes</small><h2>{esc(m["title"])}</h2><p><b>Goal:</b> {esc(m["goal"])}</p><p><b>Expected outcome:</b> {esc(m["outcome"])}</p><p><b>Training scope:</b> {esc(m["scope"])}</p><p><b>Starting state:</b> {esc(m["pre"])}</p><ol>'
    for c in m['cases']:
        instructions+=f'<li><b>{c["id"]} · {esc(c["title"])}</b><p><b>Do:</b> {esc(c["do"])}</p><p class="expect"><b>Expect:</b> {esc(c["expect"])}</p><p>□ Not tested □ Pass □ Fail □ Blocked □ Skipped</p><p>Actual result / screenshot filename: __________________________________________</p></li>'
    instructions+='</ol><p>If it differs: record case ID, project, field/button, expected and actual result; preserve the failed state.</p></section>'
instructions+='</html>'
(p/'testing-instructions.html').write_text(substitute(instructions))
# Portable instructions and content must agree, with an explicit snapshot checkpoint oracle.
checkpoints=[('Fresh practice / title save',64,69),('48 h estimate / staffing / core baseline / Plan dates',72,77.8),('Override 30 h',88,93.8),('Add Handover notes 12 h',100,105.8),('Retire prepared 10 h package',90,94.8)]
(p/'evidence/content-checks.json').write_text(json.dumps({'moduleCount':len(modules),'caseCount':case_count,'coreMinutes':core_minutes,'fullMinutes':full_minutes,'coreRoute':core_route,'fullRoute':full_route,'advancedRoute':advanced_route,'sourceRevision':source_revision,'captureDate':capture_date,'screenshots':len(shots),'allFrameAssetsExist':not missing,'uniqueCaseIds':len(set(c['id'] for m in modules for c in m['cases']))==case_count,'orderedCheckpoints':checkpoints,'selfContained':True},indent=2))
manifest={f.name:hashlib.sha256(f.read_bytes()).hexdigest() for f in [p/'onboarding.html',p/'testing-instructions.html',p/'modules.json',p/'README.txt']}
(p/'evidence/artifact-sha256.json').write_text(json.dumps(manifest,indent=2))
print('Built',len(modules),'features;',sum(len(m['cases']) for m in modules),'checks;',len(shots),'screenshots;',round((p/'onboarding.html').stat().st_size/1024),'KB self-contained HTML')
