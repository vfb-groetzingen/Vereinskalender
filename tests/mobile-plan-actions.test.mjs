import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const plan = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
const annual = readFileSync(new URL('../assets/js/annual-events.js', import.meta.url), 'utf8');
const planHeader = plan.slice(plan.indexOf('function planHeader('), plan.indexOf('async function renderPlan('));
const disclosures = plan.slice(plan.indexOf('function bindMobileDisclosures('), plan.indexOf('function bindRoomControls('));
const annualMenu = annual.slice(annual.indexOf('function annualHeader('), annual.indexOf('function drawAnnualRangeView('));

test('plan header retains all original actions and exposes mobile controls to editors', () => {
  const context = {S:{publicContent:null,planMobileFiltersOpen:false,store:{isAdmin:()=>true}}, isEditor:()=>true, esc:x=>x, BASE:'/Vereinskalender'};
  vm.runInNewContext(`${planHeader}\n result = planHeader('Text');`, context);
  for(const s of ['plan-filter-options','plan-actions','plan-new-mobile','btn-new-plan','btn-import-plan','data-bulk-delete','data-export-target','data-print-view','/belegungsplan/gesamt','aria-expanded="false"']) assert.ok(context.result.includes(s),s);
});

test('plan header does not add editor controls for visitors', () => {
  const context = {S:{publicContent:null,planMobileFiltersOpen:true,store:{isAdmin:()=>false}}, isEditor:()=>false, esc:x=>x, BASE:''};
  vm.runInNewContext(`${planHeader}\n result = planHeader('Text');`, context);
  assert.ok(context.result.includes('aria-expanded="true"'));
  for(const id of ['plan-new-mobile','btn-new-plan','btn-import-plan','data-bulk-delete']) assert.ok(!context.result.includes(id),id);
  assert.ok(context.result.includes('plan-filter-options'));
});

test('mobile disclosure changes aria state and remembers plan filter across redraws', () => {
  const classes = new Set();
  const panel={id:'plan-filter-options', classList:{toggle:(x)=>{if(classes.has(x)){classes.delete(x);return false;}classes.add(x);return true;}}};
  const button={dataset:{mobileToggle:'plan-filter-options'}, setAttribute:(name,value)=>button[name]=value};
  const S={mobileFiltersOpen:false,planMobileFiltersOpen:false};
  const document={querySelectorAll:()=>[button],getElementById:()=>panel};
  const ctx={document,S};vm.runInNewContext(`${disclosures}\n bindMobileDisclosures();`,ctx);
  button.onclick(); assert.equal(button['aria-expanded'],'true'); assert.equal(S.planMobileFiltersOpen,true); assert.equal(S.mobileFiltersOpen,false);
  button.onclick(); assert.equal(button['aria-expanded'],'false'); assert.equal(S.planMobileFiltersOpen,false);
});

test('all three plan views retain the same filter and rendering entry points', () => {
  const render = plan.slice(plan.indexOf('async function renderPlan('),plan.indexOf('function bindPlan('));
  assert.equal((render.match(/\$\{planHeader\(/g)||[]).length,3);
  assert.equal((render.match(/id="plan-filter-options"/g)||[]).length,3);
  for(const fn of ['planMonthGrid(range, S.bookings)','planWeekBoard(range, groups)','class="timeline"']) assert.ok(render.includes(fn));
  assert.match(plan,/mobileNew\.onclick = \(\) => nb\?\.click\(\)/);
  for(const control of ['#p-prev','#p-next','#p-today','#p-date','#show-all','#hide-all','#cat-filter']) assert.ok(plan.includes(control),control);
});

test('event create menu preserves both existing actions and opens accessibly', () => {
  const classes=new Set(); const panel={classList:{toggle:x=>{if(classes.has(x)){classes.delete(x);return false;}classes.add(x);return true;}}};
  const button={setAttribute:(name,value)=>button[name]=value};
  const app={querySelector:s=>s==='#annual-create-toggle'?button:panel}; const context={app};
  vm.runInNewContext(`${annualMenu}\n result=annualHeader(); bindAnnualCreateMenu(app);`,context);
  assert.match(context.result,/id="annual-reminder-new"/);assert.match(context.result,/id="annual-new"/);
  button.onclick();assert.equal(button['aria-expanded'],'true');button.onclick();assert.equal(button['aria-expanded'],'false');
  assert.equal((annual.match(/bindAnnualCreateMenu\(app\);/g)||[]).length,2);
});

test('event day, week and month retain their navigation and day selection', () => {
  for(const text of ['annual-day-range','annual-week-range','annual-calendar-viewport','data-annual-view','bindAnnualDateButtons(app, store, setNotice)','data-edit-event','annual-errors-refresh']) assert.ok(annual.includes(text),text);
  assert.equal((annual.match(/class="annual-calendar-viewport"/g)||[]).length,2);
});

test('range and month views render and wire their original create buttons', () => {
  const helpers = annual.slice(annual.indexOf('function bindAnnualDateButtons('), annual.indexOf('async function loadErrorLog('));
  for(const view of ['day','week','month']) {
    const nodes=new Map();const makeNode=()=>({dataset:{},setAttribute(){},addEventListener(){},classList:{toggle(){return true;}}});
    const app={innerHTML:'',querySelector:s=>{if(!nodes.has(s))nodes.set(s,makeNode());return nodes.get(s);},querySelectorAll:()=>[]};
    const ctx={app,store:{},setNotice:()=>{},opened:[],console};
    const prefix=`let monthCursor=new Date(2026,5,10); let annualView=${JSON.stringify(view)}; let currentEvents=[];
      function esc(v){return String(v)} function monthName(d){return d.toLocaleDateString('de-DE',{month:'long',year:'numeric'})}
      function loadErrorLog(){} function openEventForm(...x){opened.push(x)};`;
    vm.runInNewContext(`${prefix}\n${helpers}\ndrawCalendar(app,store,setNotice);`,ctx);
    assert.match(ctx.app.innerHTML,/annual-calendar-viewport/);
    assert.match(ctx.app.innerHTML,/id="annual-create-toggle"/);
    nodes.get('#annual-reminder-new').onclick(); nodes.get('#annual-new').onclick();
    assert.equal(ctx.opened.length,2);
    assert.equal(ctx.opened[0][5],true);
    if(view==='day') {assert.equal(ctx.opened[0][4].month,6);assert.equal(ctx.opened[0][4].day,10);}
  }
});
