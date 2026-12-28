import {projectRoot,hostPath,hostImport} from './helpers/paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const {createJiti}=await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const jiti=createJiti(import.meta.url,{alias:{'@earendil-works/pi-coding-agent':hostPath('pi-coding-agent/dist/index.js')}});
const {SessionManager}=await hostImport('pi-coding-agent/dist/index.js');
const {default:register,isEphemeral,ENTRY_TYPE}=await jiti.import(projectRoot+'/src/sessions/ephemeral.ts');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ephemeral-test-'));
const custom=enabled=>({type:'custom',customType:ENTRY_TYPE,data:{enabled}});
try {
 assert.equal(isEphemeral([]),false);
 assert.equal(isEphemeral([custom(true)]),true);
 assert.equal(isEphemeral([custom(true),custom(false)]),false,'last entry wins');
 assert.equal(isEphemeral([{type:'custom',customType:'other',data:{enabled:true}}]),false);

 // A real session file; the fake pi writes toggle entries through SessionManager.
 function setup(name){
  const dir=path.join(temp,name);
  const manager=SessionManager.create(temp,dir);
  manager.appendMessage({role:'user',content:'临时问题',timestamp:Date.now()});
  manager.appendMessage({role:'assistant',content:[{type:'text',text:'回答'}],api:'x',provider:'x',model:'x',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'stop',timestamp:Date.now()});
  const file=manager.getSessionFile();
  assert.ok(fs.existsSync(file),'session file flushed');
  const h={},commands={},shortcuts={},status={},notes=[];
  const pi={on:(n,f)=>h[n]=f,registerCommand:(n,c)=>commands[n]=c,registerShortcut:(k,c)=>shortcuts[k]=c,
   appendEntry:(t,d)=>manager.appendCustomEntry(t,d),exec:async()=>({code:1,stdout:'',stderr:''})};
  register(pi);
  const ctx={hasUI:true,ui:{setStatus:(k,v)=>status[k]=v,notify:m=>notes.push(m),theme:{fg:(_c,t)=>t}},sessionManager:manager};
  return {dir,manager,file,h,commands,shortcuts,status,notes,ctx};
 }

 { // toggle on, quit -> deleted
  const t=setup('quit');
  assert.ok(t.commands.ephemeral && t.shortcuts['alt+e']);
  await t.h.session_start({reason:'startup'},t.ctx);
  assert.equal(t.status.ephemeral,undefined);
  await t.commands.ephemeral.handler('',t.ctx);
  assert.equal(t.status.ephemeral,'\uf1f8');
  assert.equal(isEphemeral(t.manager.getBranch()),true,'state persisted in the branch');
  await t.h.session_shutdown({reason:'reload'},t.ctx);
  assert.ok(fs.existsSync(t.file),'reload keeps the session');
  await t.h.session_shutdown({reason:'quit'},t.ctx);
  assert.equal(fs.existsSync(t.file),false,'quit deletes the file');
 }
 { // toggle on then off -> kept
  const t=setup('off');
  await t.h.session_start({reason:'startup'},t.ctx);
  await t.commands.ephemeral.handler('',t.ctx);
  await t.shortcuts['alt+e'].handler(t.ctx);
  assert.equal(t.status.ephemeral,undefined);
  await t.h.session_shutdown({reason:'quit'},t.ctx);
  assert.ok(fs.existsSync(t.file));
 }
 { // switching away: shutdown(new) keeps, next session_start deletes the previous file
  const t=setup('switch');
  await t.h.session_start({reason:'startup'},t.ctx);
  await t.commands.ephemeral.handler('',t.ctx);
  await t.h.session_before_switch({},t.ctx);
  assert.equal(t.status.ephemeral,undefined,'indicator hidden before switching');
  await t.h.session_shutdown({reason:'new'},t.ctx);
  assert.ok(fs.existsSync(t.file),'still readable for the next runtime');
  const next=setup('switch-next');
  await next.h.session_start({reason:'new',previousSessionFile:t.file},next.ctx);
  assert.equal(fs.existsSync(t.file),false,'previous ephemeral session removed');
  assert.ok(fs.existsSync(next.file),'new session untouched');
  assert.equal(next.status.ephemeral,undefined);
 }
 { // previous non-ephemeral session is kept
  const prev=setup('keep');
  const next=setup('keep-next');
  await next.h.session_start({reason:'resume',previousSessionFile:prev.file},next.ctx);
  assert.ok(fs.existsSync(prev.file));
 }
 { // /tree navigation restores the branch's own state
  const t=setup('tree');
  await t.h.session_start({reason:'startup'},t.ctx);
  const before=t.manager.getLeafId();
  await t.commands.ephemeral.handler('',t.ctx);
  t.manager.branch(before);
  await t.h.session_tree({},t.ctx);
  assert.equal(t.status.ephemeral,undefined,'branch without the toggle is not ephemeral');
 }
 { // never deletes files outside the session directory
  const t=setup('guard');
  await t.h.session_start({reason:'startup'},t.ctx);
  await t.commands.ephemeral.handler('',t.ctx);
  const outside=path.join(temp,'outside.jsonl');fs.copyFileSync(t.file,outside);
  const ctx={...t.ctx,sessionManager:{...t.ctx.sessionManager,getSessionFile:()=>outside,getSessionDir:()=>t.dir,getBranch:()=>t.manager.getBranch()}};
  await t.h.session_shutdown({reason:'quit'},ctx);
  assert.ok(fs.existsSync(outside));
 }
 console.log('PASS ephemeral: toggle, quit/reload, switch, keep, tree, directory guard');
} finally { fs.rmSync(temp,{recursive:true,force:true}); }
