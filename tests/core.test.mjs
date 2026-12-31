import {projectRoot,hostRoot,hostPath,hostImport} from './helpers/paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const {createJiti}=await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const {visibleWidth}=await hostImport('pi-tui/dist/index.js');
const {createEventBus}=await hostImport('pi-coding-agent/dist/core/event-bus.js');
const root=projectRoot;
const jiti=createJiti(import.meta.url,{alias:{'typebox':hostPath('../typebox/build/index.mjs'),'@earendil-works/pi-ai':hostPath('pi-ai/dist/index.js'),'@earendil-works/pi-coding-agent':hostPath('pi-coding-agent/dist/index.js'),'@earendil-works/pi-tui':hostPath('pi-tui/dist/index.js')}});
const {default:entry}=await jiti.import(root+'/index.ts');
const {features}=await jiti.import(root+'/config.ts');

features.sessions=false;features.userMessage=false;features.appearance=false;features.diff=false;features.pasteImage=false;features.models=false;features.compactStyle=false;features.ephemeral=false;features.context=false;features.cd=false;features.secrets=false;
const {initTheme}=await hostImport('pi-coding-agent/dist/index.js');initTheme('dark');
const theme={fg:(_,s)=>s};
let resolver;
features.footer=false;features.compact=false;
let baseEvents=0;await entry({events:createEventBus(),on(){baseEvents++}});
for(const footer of [false,true])for(const compact of [false,true]){
 features.footer=footer;features.compact=compact;let events=0,commands=0,renders=0;
 await entry({events:createEventBus(),on(){events++},registerCommand(){commands++},registerToolRenderer(r){resolver=r;renders++}});
 assert.equal(commands,footer?1:0);assert.equal(renders,compact?1:0);assert.equal(events>baseEvents,footer,'footer subscribes to session events; the compact renderer is stateless');
}
features.footer=false;features.compact=false;
const {default:interfaceEntry}=await jiti.import(root+'/entries/interface.ts');
for(const enabled of [false,true]) {
 features.sessions=enabled;
 const commands=[];
 const api={events:createEventBus(),on(){},registerCommand(name){commands.push(name);}};
 await interfaceEntry(api);
 await interfaceEntry(api);
 assert.deepEqual(commands,enabled?['sessions']:[], 'interface owns sessions and deduplicates registration');
}
features.sessions=false;
features.footer=true;features.compact=true;
for(const name of ['bash','read','edit','write','grep','unknown_mcp'])for(const expanded of [false,true]){
 const r=resolver(name,()=>undefined);
 const ctx={state:{},cwd:'F:/Workspace',expanded,isError:false,durationMs:1234};
 const args={path:'F:\\Workspace\\中文.txt',command:name==='bash'?"powershell.exe -NoProfile -Command '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding; Get-Process'":undefined};
 const component=r.renderCall(args,theme,ctx);
 const diff=Array.from({length:10},(_,i)=>`+ ${i+1} 中文`).join('\n');
 r.renderResult({content:[{type:'text',text:Array.from({length:100},(_,i)=>'中文输出 '+i).join('\n')}],details:name==='edit'?{diff}:{}},{expanded,isPartial:false},theme,ctx);
 for(const width of [0,1,20,80,120])for(const line of component.render(width))assert.ok(visibleWidth(line)<=width,`${name} overflow ${width}`);
 if(!expanded&&!['edit','grep','bash','powershell'].includes(name))assert.equal(component.render(80).length,1);
 if(!expanded&&name==='grep')assert.ok(component.render(80).length>1);
 assert.ok(component.render(80)[0].startsWith(name==='edit'||name==='write'?'✎':'✓'));
 assert.ok(!component.render(80).some(l=>/[\u2502\u251c\u2570\u256d]/.test(l)));
 if(expanded&&name!=='edit')assert.ok(component.render(80).some(l=>l.includes('中文输出 99')));
 ctx.isError=true;r.renderResult({content:[{type:'text',text:'error1\nerror2\nerror3\nerror4'}]}, {expanded:false,isPartial:false},theme,ctx);assert.equal(component.render(80).length,4);assert.ok(component.render(80)[0].startsWith('✗'));assert.ok(component.render(80)[1].startsWith('    '));
}
const {renderWrite}=await jiti.import(root+'/src/tools/write-presenter.ts');
const writeText=(content,details,ctx={})=>renderWrite(theme,100,{path:'/tmp/a.ts',content},{details},{cwd:'/tmp',...ctx},'',undefined).join('\n');
assert.match(writeText('',undefined),/written · empty/);
assert.equal(writeText('',undefined).split('\n').length,1);
assert.doesNotMatch(writeText('',undefined),/[▸▾]/);
// Built-in write returns no details: show the content, never claim a diff was unavailable.
assert.match(writeText('a\nb\n',undefined),/written · 2 lines/);
assert.doesNotMatch(writeText('a\nb\n',undefined),/Diff unavailable/);
// Host convention: an empty patch means the content did not change.
assert.match(writeText('x',{patch:''}),/unchanged/);
assert.doesNotMatch(writeText('x',{patch:''}),/[▸▾]/);
assert.match(writeText('x',undefined,{isError:true}),/failed/);
assert.match(writeText('x',{}, {isPartial:true,executionStarted:true}),/writing/);
assert.match(writeText(Array.from({length:20},(_,i)=>`line${i}`).join('\n'),{}, {isPartial:true}),/earlier lines/);
assert.match(writeText(Array.from({length:20},(_,i)=>`line${i}`).join('\n'),{}, {expanded:true}),/line19/);
const old=projectRoot+'/tests/fixtures/original-footer.ts';
const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'sydney-footer-'));
const fixtureSource=fs.readFileSync(fs.existsSync(old)?old:old+'.bak','utf8');
// Preserve the historical rendering oracle, updating only the required model label.
fs.writeFileSync(fixture+'/original.ts',fixtureSource.replace('ctx.model?.id ?? "no-model"','ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "no-model"'));
let original;
try { original=await jiti.import(fixture+'/original.ts'); } finally { fs.rmSync(fixture,{recursive:true,force:true}); }
const migrated=await jiti.import(root+'/src/ui/footer.ts');
for(const width of [1,20,64,65,80,85,120])for(const percent of [0,79,80,89,90,100]){
 const render=(install)=>{let hook,component;install({on:(n,f)=>{if(n==='session_start')hook=f},registerCommand(){},getThinkingLevel:()=> 'medium'});hook({}, {mode:'tui',model:{provider:'test-provider',id:'model',reasoning:true},sessionManager:{getCwd:()=> 'F:\\Workspace'},getContextUsage:()=>({percent}),ui:{setFooter:f=>{component=f({requestRender(){}},theme,{onBranchChange:()=>()=>{},getGitBranch:()=> 'main',getExtensionStatuses:()=>new Map([['b','中文'],['a','ready']])})}}});return component.render(width)};
 assert.deepEqual(render(original.default),render(migrated.default));
}
const sdk=await hostImport('pi-coding-agent/dist/index.js');

const temp=fs.mkdtempSync(path.join(os.tmpdir(),'sydney-kit-'));
try {
 for(const [name,args] of [['write',{path:'sample.txt',content:'hello\n'}],['read',{path:'sample.txt'}],['edit',{path:'sample.txt',edits:[{oldText:'hello',newText:'hello Sydney'}]}],['bash',{command:'rg hello sample.txt'}],['bash',{command:"powershell.exe -NoProfile -Command 'Write-Output ok'"}],['bash',{command:"powershell.exe -NoProfile -Command '1..1000'"}]]){
 const factory=sdk['create'+name[0].toUpperCase()+name.slice(1)+'ToolDefinition'];
 const result=await factory(temp).execute('smoke',args,undefined,undefined,{cwd:temp,sessionManager:{getSessionId:()=> 'sydney-kit-test',getSessionFile:()=>undefined}});
 const r=resolver(name,()=>undefined),ctx={state:{},cwd:temp,expanded:false,isError:false};
 const c=r.renderCall(args,theme,ctx);r.renderResult(result,{expanded:false,isPartial:false},theme,ctx);
 assert.ok(c.render(80).every(l=>visibleWidth(l)<=80));if(name!=='edit'&&name!=='write'&&name!=='bash')assert.equal(c.render(80).length,1);
 if(name==='write')assert.ok(c.render(80).some(l=>l.includes('hello')));
 }
 await assert.rejects(()=>sdk.createReadToolDefinition(temp).execute('missing',{path:'missing.txt'},undefined,undefined,{cwd:temp}));
}finally{fs.rmSync(temp,{recursive:true,force:true})}
// Decoupled: tools of other extensions are never parsed by name. One with its own renderer keeps it;
// one without gets the generic one-line summary from its first known argument.
{
 const own={renderCall:()=> 'own call',renderResult:()=> 'own result'};
 assert.equal(resolver('web_search',()=>own),own,'foreign renderer is kept');
 assert.equal(resolver('bg_run',()=>({name:'bg_run',execute(){},renderCall:own.renderCall})).renderCall,own.renderCall);
 for (const name of ['web_search','bg_status','ask_user_question','mcp__web__web_search']) {
  const r=resolver(name,()=>({name,execute(){}})),ctx={state:{},cwd:'F:/Workspace',expanded:false,isError:false};
  const c=r.renderCall({query:'中文测试'},theme,ctx);r.renderResult({details:{totalResults:3,status:'running'},content:[{type:'text',text:'line 1\nline 2'}]},{expanded:false,isPartial:false},theme,ctx);
  const lines=c.render(80);
  assert.equal(lines.length,1,`${name}: generic one-line summary, no plugin-specific previews`);
  assert.ok(lines[0].includes('中文测试'),name);assert.ok(!/results|running/.test(lines[0]),`${name}: details not interpreted`);
  for(const w of [1,20,80,120])assert.ok(c.render(w).every(l=>visibleWidth(l)<=w));
 }
}
for(const [name,args,details,text,icon,expected] of [
 ['read',{path:'F:/Workspace/a.ts',offset:10,limit:6},{},'const value = 1;','✓','从第 10 行'],
 ['bash',{command:'node test.js'},{exitCode:1,stderr:'Actual failure'},'normal output\nnoise','✗','Actual failure'],
 ['bash',{command:'node test.js'},{exitCode:0},'Error is just a string in this successful output','✓','exit 0'],
 ['mcp__custom__lookup',{queries:['中文','test']},{},'result','✓','中文'],
 ['find',{pattern:'*.ts',path:'F:/Workspace'},{},'F:/Workspace/a.ts\nF:/Workspace/b.ts','✓','a.ts'],
 ['grep',{pattern:'hello',path:'F:/Workspace'},{matchCount:1},'F:/Workspace/a.ts:12:hello','✓','a.ts:12'],
 ['ls',{path:'F:/Workspace'},{},'src/\nREADME.md','✓','src/'],
]) {
 const r=resolver(name,()=>undefined),ctx={state:{},cwd:'F:/Workspace',expanded:false,isError:false};
 const c=r.renderCall(args,theme,ctx);r.renderResult({details,content:[{type:'text',text}]},{expanded:false,isPartial:false},theme,ctx);
 assert.ok(c.render(80)[0].startsWith(icon),name);assert.ok(c.render(80).some(l=>l.includes(expected)),name);
 for(const w of [1,20,80,120])assert.ok(c.render(w).every(l=>visibleWidth(l)<=w));
 r.renderResult({details,content:[{type:'text',text}]},{expanded:true,isPartial:false},theme,ctx);
 assert.ok(!c.render(80).some(l=>l.trim()==='参数'));
}
console.log('PASS: built-in read/bash/find/grep/ls presenters, pending vs completed states, output-first expansion and widths.');
console.log('PASS: foreign tools keep their own renderer or get the generic summary; no plugin-specific parsing.');
console.log('PASS: actual built-in rg/PowerShell/read/write/edit/long-output/missing-file smoke; component widths; feature flags; footer output equality across 42 fixtures.');
