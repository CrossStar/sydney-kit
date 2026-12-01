import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { hostImport } from './helpers/paths.mjs';
const {createJiti}=await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const {persistentBackground,persistentRouteId,runtimeDigest,validateRuntime}=await createJiti(import.meta.url).import('../src/ssh/persistent-background.ts');
const files=Object.fromEntries(['cron.mjs','scheduler.mjs','daemon.mjs','shared.mjs','supervisor.mjs','windows-tree.mjs','remote-bridge.mjs','log-sources.mjs','slurm-watch.mjs'].map(k=>[k,'test']));
const bundle={protocol:2,files,sha256:runtimeDigest(files)};
const validated = validateRuntime(bundle);
assert.deepEqual(validated, bundle);
assert.notEqual(validated.files, bundle.files);
for (const missing of [['cron.mjs'], ['scheduler.mjs'], ['cron.mjs','scheduler.mjs']]) {
  const incomplete = Object.fromEntries(Object.entries(files).filter(([name]) => !missing.includes(name)));
  assert.throws(()=>validateRuntime({...bundle,files:incomplete,sha256:runtimeDigest(incomplete)}), /Invalid persistent/);
}
assert.throws(()=>validateRuntime({...bundle,protocol:1}), /Invalid persistent/);
assert.throws(()=>validateRuntime({...bundle,sha256:undefined}), /Invalid persistent/);
assert.throws(()=>validateRuntime({...bundle,files:{...files,'scheduler.mjs':'tampered'}}), /Invalid persistent/);
assert.throws(()=>validateRuntime({...bundle,sha256:'bad'}));
assert.equal(persistentRouteId({username:'a',host:'h',port:22,password:'one'}),persistentRouteId({username:'a',host:'h',port:22,password:'two'}));
assert.notEqual(persistentRouteId({username:'a',host:'h',port:22}),persistentRouteId({username:'b',host:'h',port:22}));
let capability = 1, schedules = 1;
const scheduleRecord={id:'schedule',ownerSession:'A',cwd:'/work',runs:[],events:[]};
let closed=0, connections=0; const requests=[];
const record={id:'same',cwd:'/work',name:'x',command:'true',status:'running',startedAt:1,outputFile:'/home/u/.pi/background-tasks-remote/tasks/same/output.log'};
const connect=async()=>{connections++;return Object.assign(new EventEmitter(), {destroy(){closed++;this.emit('close')},exec(command,callback){const s=new EventEmitter();s.stderr=new EventEmitter();s.close=()=>{};s.end=input=>{const req=JSON.parse(input);requests.push(req);const result=req.files?'/test/.pi/background-tasks-runtime/'+bundle.sha256:req.method==='ensure'?{protocol:'pi-background-tasks-remote',version:2,daemonProtocolVersion:2,sessionOwnership:capability,schedules,serviceRoot:'/home/u/.pi/background-tasks-remote'}:req.method==='schedule'?(req.params.action==='list'?{records:[scheduleRecord],diagnostics:['retained']}:req.params.action==='run_now'?{id:'schedule-1',scheduleId:'schedule',runIndex:1}:scheduleRecord):req.method==='logs'||req.method==='mirrorLogs'?{data:'aGk=',size:2,nextOffset:2,eof:true}:req.method==='list'?{records:[record],diagnostics:[],nextOffset:null}:req.method==='get'&&req.params.id==='legacy'?null:record;queueMicrotask(()=>{s.emit('data',Buffer.from(JSON.stringify({ok:true,result})));s.emit('close',0)});};callback(null,s)}})};
const adapter=persistentBackground(connect,bundle);
await assert.rejects(adapter.mirrorLogs('same',0,524289),/Invalid log range/);
assert.equal((await adapter.mirrorLogs('same',0,524288,undefined,'source-id')).size,2);
assert.ok(requests.some(request=>request.method==='mirrorLogs' && request.params.source==='source-id'));
assert.equal((await adapter.get('same')).id,'same');
assert.equal((await adapter.cancel('same')).id,'same');
assert.equal((await adapter.list('/work')).length,1);
assert.equal((await adapter.logs('same',0,10)).data,'aGk=');
await assert.rejects(adapter.logs('same',-1,10));
assert.equal(connections,5);assert.equal(closed,5);
await assert.rejects(persistentBackground(async()=>{throw Error('reconnect required')},bundle).get('same'),/reconnect required/);
record.ownerSession='A';
await adapter.start({...record});
await adapter.get('same','A');
await adapter.cancel('same','A');
await adapter.list('/work','A');
await adapter.logs('same',0,10,'A');
for (const method of ['start','get','cancel','list','logs']) assert.equal(requests.findLast(r=>r.method===method).params.ownerSession,'A');
for (const call of [()=>adapter.start({...record,ownerSession:'B'}),()=>adapter.get('same','B'),()=>adapter.cancel('same','B'),()=>adapter.list('/work','B')]) await assert.rejects(call(),/ownership mismatch/);
for (const owner of ['', 1, null]) await assert.rejects(adapter.get('same',owner),/Invalid ownerSession/);
capability=undefined;
const before=requests.length;
await assert.rejects(adapter.cancel('same','A'),/does not support session ownership/);
assert.equal(requests.slice(before).some(r=>r.method==='cancel'),false);
await adapter.get('same');
assert.equal(await adapter.get('legacy'),null);
capability=1;
for (const action of ['create','list','get','pause','resume','delete','run_now']) {
 const request={action,ownerSession:'A',cwd:'/work',scheduleId:'schedule',...(action==='create'?{launch:{cwd:'/work'}}:{})};
 const result=await adapter.schedule(request);
 assert.deepEqual(requests.findLast(r=>r.method==='schedule').params,request);
 if(action==='list') assert.deepEqual(result.diagnostics,['retained']);
}
for (const action of ['list','get','run_now']) await assert.rejects(adapter.schedule({action,ownerSession:'B',scheduleId:'schedule'}),/ownership mismatch/);
schedules=undefined;
const scheduleBefore=requests.length;
await assert.rejects(adapter.schedule({action:'run_now',ownerSession:'A',scheduleId:'schedule'}),/upgrade.*daemon/);
assert.equal(requests.slice(scheduleBefore).some(r=>r.method==='schedule'),false);
console.log('PASS persistent adapter validation, identity, session ownership, capability gate, logs, list and cancel');

async function diagnosticCase(emit, pattern) {
 let stream;
 const client=Object.assign(new EventEmitter(),{destroy(){this.emit('close')},exec(command,cb){
  stream=Object.assign(new EventEmitter(),{stderr:new EventEmitter(),close(){this.emit('close')},end(){queueMicrotask(()=>emit(stream))}});cb(null,stream);
 }});
 const call=persistentBackground(async()=>client,bundle).get('same');
 await assert.rejects(call,pattern);
 assert.equal(stream.listenerCount('data'),0);
 assert.equal(stream.stderr.listenerCount('data'),0);
 assert.equal(stream.listenerCount('exit'),0);
}
await diagnosticCase(s=>{s.stderr.emit('data',Buffer.from('sh: node: not found'));s.emit('exit',127);s.emit('close')},/bootstrap:.*127.*node: not found/);
await diagnosticCase(s=>s.emit('close',0),/bootstrap: Empty JSON/);
await diagnosticCase(s=>{s.emit('data',Buffer.from('{'));s.emit('close',0)},/Malformed or truncated JSON/);
await diagnosticCase(s=>s.emit('close'),/without verified exit status/);
await diagnosticCase(s=>s.emit('close',null,'TERM'),/terminated by signal/);
await diagnosticCase(s=>{s.emit('data',Buffer.from('{"ok":true,"result":"secret"}'));s.emit('close',127)},/exited with code 127/);
await diagnosticCase(s=>{s.stderr.emit('data',Buffer.from('warning'));s.emit('error',Error('secret'))},/bootstrap: SSH stream failed.*warning/);
await diagnosticCase(s=>{s.stderr.emit('data',Buffer.alloc(3*1024*1024,120))},e=>e.message.includes('output limit') && e.message.length<8500);
for(const error of ['ordinary failure',{message:'ordinary failure'}]) await diagnosticCase(s=>{s.emit('data',Buffer.from(JSON.stringify({ok:false,error})));s.emit('close',0)},/Bridge error: ordinary failure/);
for (const error of ['Unsafe runtime artifact: reason=permissions', {message:'Unsafe runtime artifact: reason=permissions'}]) {
 for (const status of [[1], [null,'TERM'], []]) await diagnosticCase(s=>{
  s.emit('data',Buffer.from(JSON.stringify({ok:false,error})));
  s.stderr.emit('data',Buffer.from('warning'));
  s.emit('close',...status);
 }, /bootstrap:.*(code 1|signal TERM|without verified exit status).*Bridge error: Unsafe runtime artifact: reason=permissions.*stderr tail: warning/);
}
for (const output of ['{SECRET', JSON.stringify({error:'SECRET'}), JSON.stringify({ok:false,error:{message:42,secret:'SECRET'}}), JSON.stringify({ok:true,error:'SECRET'})]) {
 await diagnosticCase(s=>{s.emit('data',Buffer.from(output));s.emit('close',1)}, e=>e.message.includes('code 1') && !e.message.includes('SECRET') && !e.message.includes('JSON'));
}
await diagnosticCase(s=>{s.emit('data',Buffer.from(JSON.stringify({ok:false,error:JSON.stringify(bundle)+'\u001b[31m'+ 'x'.repeat(10000)})));s.emit('close',1)},e=>e.message.length<8400 && !e.message.includes(bundle.sha256) && !e.message.includes('\u001b'));
// Exercise split UTF-8 and ssh2's exit-event status with argument-free close.
const unicodeRecord={...record,name:'你好'};
const unicodeConnect=async()=>Object.assign(new EventEmitter(),{destroy(){this.emit('close')},exec(cmd,cb){
 const s=Object.assign(new EventEmitter(),{stderr:new EventEmitter(),close(){this.emit('close')},end(input){
 const req=JSON.parse(input);const result=req.files?'/test/.pi/background-tasks-runtime/'+bundle.sha256:req.method==='ensure'?{protocol:'pi-background-tasks-remote',version:2,daemonProtocolVersion:2,serviceRoot:'/home/u/.pi/background-tasks-remote'}:unicodeRecord;
 queueMicrotask(()=>{s.stderr.emit('data',Buffer.from('warning'));for(const byte of Buffer.from(JSON.stringify({ok:true,result})))s.emit('data',Buffer.from([byte]));s.emit('exit',0);s.emit('close')});
 }});cb(null,s);
}});
assert.equal((await persistentBackground(unicodeConnect,bundle).get('same')).name,'你好');
console.log('PASS persistent stderr, exit verification, UTF-8, envelopes and cleanup diagnostics');
