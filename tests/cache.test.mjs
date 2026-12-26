import {projectRoot,hostRoot,hostPath,hostImport} from './helpers/paths.mjs';
import assert from 'node:assert/strict';
const {createJiti}=await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const {initTheme}=await hostImport('pi-coding-agent/dist/index.js');
const {theme}=await hostImport('pi-coding-agent/dist/modes/interactive/theme/theme.js');
const {visibleWidth}=await hostImport('pi-tui/dist/index.js');
const jiti=createJiti(import.meta.url,{alias:{'@earendil-works/pi-coding-agent':hostPath('pi-coding-agent/dist/index.js'),'@earendil-works/pi-tui':hostPath('pi-tui/dist/index.js')}});
const {default:install}=await jiti.import(projectRoot+'/src/tools/compact.ts');
initTheme('dark');let resolver;install({on(){},registerToolRenderer:f=>resolver=f});
const {renderShellCommand}=await jiti.import(projectRoot+'/src/tools/shell-command.ts');
const multiline=renderShellCommand(theme,100,{command:'"/usr/bin/python" app.py\nuname -a'},{isError:true,content:[]},{expanded:true,cwd:'/tmp'}).join('\n');
assert.ok(multiline.includes('✗'));
assert.ok(multiline.includes('python'));
assert.ok(multiline.includes('uname'));
assert.ok(multiline.includes('failed'));
let calls=0;const measured={get colors(){return theme.colors},fg:(...args)=>{calls++;return theme.fg(...args)}};
const r=resolver('read',()=>undefined),args={path:'test.ts'},ctx={state:{},args,cwd:'F:/Workspace',expanded:true,isError:false,isPartial:false,durationMs:10};
let c=r.renderCall(args,measured,ctx);
const result={content:[{type:'text',text:'const x = 1;\n'+ 'console.log(x);\n'.repeat(100)}],details:{}};
const update=(partial=false)=>r.renderResult(result,{expanded:ctx.expanded,isPartial:partial},measured,{...ctx,isPartial:partial});
update();const first=c.render(80);const count=calls;assert.deepEqual(c.render(80),first);assert.equal(calls,count,'unchanged renders must not style again');
const copy=c.render(80);copy[0]='CORRUPTED';assert.notEqual(c.render(80)[0],'CORRUPTED');
// Host can recreate render callbacks with identical data.
c=r.renderCall(args,measured,ctx);update();assert.deepEqual(c.render(80),first);assert.equal(calls,count);
result.content[0].text='const updated = "中文";';update(true);
assert.ok(c.render(80).join('\n').includes('updated'));assert.ok(!c.render(80).join('\n').includes('console.log'));
ctx.expanded=false;update();assert.equal(c.render(80).length,1);
ctx.expanded=true;update();assert.ok(c.render(80).length>1);
const narrow=c.render(20);assert.ok(narrow.every(l=>visibleWidth(l)<=20));
const dark=c.render(80);initTheme('light');const light=c.render(80);assert.notDeepEqual(light,dark,'palette changes invalidate colored lines');
args.path='new.ts';c=r.renderCall(args,measured,ctx);update();assert.ok(c.render(80)[0].includes('new.ts'));
ctx.isError=true;result.content[0].text='read failed';update();assert.ok(c.render(80)[0].includes('✗'));
c.render(80);const before=calls;c.invalidate();c.render(80);assert.ok(calls>before);
// Shell cache: compare every miss against the uncached renderer, including streaming mutations.
const {compact:cfg}=await jiti.import(projectRoot+'/config.ts');
for(const name of ['bash','powershell']) {
  const renderer=resolver(name,()=>undefined);
  const args={command:'printf 中文',displayLines:5};
  const ctx={state:{},cwd:'/tmp',expanded:false,isPartial:false,executionStarted:true,durationMs:100};
  const result={content:[{type:'text',text:'中文 é 🙂 output\n'.repeat(2000)}],details:{exitCode:0}};
  let component=renderer.renderCall(args,measured,ctx);
  const update=()=>renderer.renderResult(result,{expanded:ctx.expanded,isPartial:ctx.isPartial},measured,ctx);
  update();
  const check=(width=80)=>{
    const actual=component.render(width);
    assert.deepEqual(actual,renderShellCommand(theme,width,args,result,ctx.state.context));
    const n=calls;actual[0]='CORRUPTED';component.render(width);assert.equal(calls,n,`${name}: repeated render must skip styling`);
  };
  check();
  component=renderer.renderCall(args,measured,ctx);update();
  const n=calls;component.render(80);assert.equal(calls,n,'recreated callbacks retain cache');
  const miss=(change,width=80)=>{change();const before=calls;check(width);assert.ok(calls>before,`${name}: invalidation`);};
  for(const [key,value] of Object.entries({expanded:true,isPartial:true,isError:true,durationMs:2500,cwd:'/changed',executionStarted:false})) miss(()=>{ctx[key]=value;update();});
  miss(()=>{args.command='uname -a';component=renderer.renderCall(args,measured,ctx);update();});
  miss(()=>{result.content[0].text='new stream 中文';update();});
  for(const [key,value] of Object.entries({exitCode:2,stderr:'failure stderr',displayLines:2})) miss(()=>{result.details[key]=value;update();});
  for(const [key,value] of Object.entries({nameWidth:12,indent:'    ',ellipsis:'~',errorLines:1,showExpandedArgs:!cfg.showExpandedArgs})) {
    const old=cfg[key];if(Object.is(old,value))continue;miss(()=>{cfg[key]=value;});cfg[key]=old;check();
  }
  miss(()=>{},20);check(80);
  miss(()=>initTheme('dark'));miss(()=>initTheme('light'));
  const old=process.env.NO_COLOR;miss(()=>{process.env.NO_COLOR='1';});
  if(old===undefined)delete process.env.NO_COLOR;else process.env.NO_COLOR=old;
  check();miss(()=>component.invalidate());assert.deepEqual(component.render(0),[]);
}
console.log('PASS: shell cache hits, update invalidation, configuration, theme, width and array isolation.');
console.log('PASS: layout hit, recreated callbacks, copy isolation, in-place stream update, expand/collapse, width, live theme, args, errors and invalidation.');
