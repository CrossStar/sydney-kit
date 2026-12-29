import {projectRoot,hostPath,hostImport} from './helpers/paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const {createJiti}=await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const jiti=createJiti(import.meta.url,{alias:{'@earendil-works/pi-coding-agent':hostPath('pi-coding-agent/dist/index.js')}});
const {SessionManager}=await hostImport('pi-coding-agent/dist/index.js');
const {default:register,resolveTarget,completeDirectories,copySession}=await jiti.import(projectRoot+'/src/sessions/cd.ts');
const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cd-test-')));
const assistant=text=>({role:'assistant',content:[{type:'text',text}],api:'x',provider:'x',model:'x',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'stop',timestamp:Date.now()});
try {
 const from=path.join(temp,'from'), to=path.join(temp,'to'), store=path.join(temp,'sessions');
 for (const d of [from,to,path.join(from,'src'),path.join(from,'.git'),path.join(from,'docs')]) fs.mkdirSync(d,{recursive:true});
 fs.writeFileSync(path.join(from,'file.txt'),'');

 // Path resolution: relative, absolute, ~, quotes.
 assert.equal(resolveTarget('../to',from),to);
 assert.equal(resolveTarget(to,from),to);
 assert.equal(resolveTarget('~','/x','/home/u'),'/home/u');
 assert.equal(resolveTarget('~/a','/x','/home/u'),path.join('/home/u','a'));
 assert.equal(resolveTarget(`"${to}"`,from),to);

 // Completion: directories only, hidden only when asked, nested prefixes keep their path.
 assert.deepEqual(completeDirectories('',from).map(i=>i.value),['docs/','src/']);
 assert.deepEqual(completeDirectories('.',from).map(i=>i.value),['.git/']);
 assert.deepEqual(completeDirectories('../t',from).map(i=>i.value),['../to/']);
 assert.deepEqual(completeDirectories('nope/',from),[]);

 // copySession: same entries and leaf, header cwd is the target, custom session dir kept.
 const sm=SessionManager.create(from,store);
 sm.appendMessage({role:'user',content:'你好',timestamp:Date.now()});
 sm.appendMessage(assistant('回答'));
 const copied=copySession(sm,to);
 assert.equal(path.dirname(copied),store,'custom session dir kept');
 const reopened=SessionManager.open(copied,store);
 assert.equal(reopened.getCwd(),to);
 assert.deepEqual(reopened.getEntries(),sm.getEntries());
 assert.equal(reopened.getLeafId(),sm.getLeafId());
 assert.notEqual(reopened.getSessionId(),sm.getSessionId());
 assert.equal(reopened.getHeader().parentSession,sm.getSessionFile(),'parentSession points at the replaced file');

 // The command: switches to the copy and trashes the original; refuses non-directories.
 const h={},commands={};
 register({on:(n,f)=>h[n]=f,registerCommand:(n,c)=>commands[n]=c});
 h.session_start({reason:'startup'},{cwd:from});
 assert.deepEqual(commands.cd.getArgumentCompletions('s').map(i=>i.value),['src/']);
 assert.equal(commands.cd.getArgumentCompletions('zzz'),null);
 const run=async(args,{cancel=false,landIn}={})=>{
  const notes=[];let switched;
  const ctx={cwd:from,hasUI:true,ui:{notify:(m,t)=>notes.push([t,m])},sessionManager:sm,waitForIdle:async()=>{},
   switchSession:async(file,opts)=>{switched=file;if(cancel)return{cancelled:true};
    const next=SessionManager.open(file);await opts.withSession({cwd:landIn??next.getCwd(),hasUI:true,ui:{notify:(m,t)=>notes.push([t,m])}});return{cancelled:false};}};
  await commands.cd.handler(args,ctx);
  return {notes,switched};
 };
 let r=await run('file.txt'); assert.equal(r.switched,undefined); assert.equal(r.notes[0][0],'error');
 r=await run('.'); assert.equal(r.switched,undefined,'same directory');
 r=await run(''); assert.match(r.notes[0][1],/当前目录/);
 const original=sm.getSessionFile(); assert.ok(fs.existsSync(original));
 r=await run('../to',{cancel:true});
 assert.ok(fs.existsSync(original),'cancelled: original kept');
 assert.equal(fs.existsSync(r.switched),false,'cancelled: copy removed');
 r=await run('../to',{landIn:from});
 assert.ok(fs.existsSync(original),'landed elsewhere: original kept');
 fs.unlinkSync(r.switched);
 r=await run('../to');
 assert.equal(SessionManager.open(r.switched).getCwd(),to);
 assert.equal(fs.existsSync(original),false,'original trashed');
 assert.equal(r.notes.at(-1)[0],'info');
 // In-memory sessions cannot move.
 const mem=SessionManager.inMemory(from);
 const notes=[];await commands.cd.handler('../to',{cwd:from,hasUI:true,ui:{notify:(m,t)=>notes.push(t)},sessionManager:mem});
 assert.deepEqual(notes,['warning']);
} finally { fs.rmSync(temp,{recursive:true,force:true}); }
console.log('PASS cd: resolve, complete, copy, switch, cancel, trash, in-memory');
