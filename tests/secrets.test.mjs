import {projectRoot,hostPath,hostImport} from './helpers/paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
// Async: the socket server lives in this process, so a blocking spawnSync would deadlock.
const bash=command=>new Promise(res=>{const c=spawn('bash',['-c',command]);let stdout='',stderr='';c.stdout.on('data',d=>stdout+=d);c.stderr.on('data',d=>stderr+=d);c.on('close',status=>res({status,stdout,stderr}));});
const {createJiti}=await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const jiti=createJiti(import.meta.url,{alias:{'@earendil-works/pi-coding-agent':hostPath('pi-coding-agent/dist/index.js'),'@earendil-works/pi-tui':hostPath('pi-tui/dist/index.js')}});
const {SecretStore,seal,unseal,validName}=await jiti.import(projectRoot+'/src/secrets/store.ts');
const keyring=await jiti.import(projectRoot+'/src/secrets/keyring.ts');
const {default:register,referencedSecrets,redact,exportLines}=await jiti.import(projectRoot+'/src/secrets/index.ts');
const {SecretPrompt}=await jiti.import(projectRoot+'/src/secrets/prompt.ts');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'secrets-test-'));
// A keyring held in memory: tests the store without touching the real one.
const memKeyring=()=>{let key;const calls={save:0};return {calls,pick:async()=>({kind:'file',label:'memory',load:async()=>key,save:async k=>{calls.save++;key=k;}})};};
const paths={dpapiBlob:path.join(temp,'m.dpapi'),keyFile:path.join(temp,'m.key')};
try {
 // Crypto: the name is authenticated, so a value cannot be moved to another name.
 const k=Buffer.alloc(32,7);const s=seal(k,'A_KEY','hunter2');
 assert.equal(unseal(k,'A_KEY',s),'hunter2');
 assert.throws(()=>unseal(k,'B_KEY',s));
 assert.throws(()=>unseal(Buffer.alloc(32,8),'A_KEY',s));
 assert.ok(validName('GITHUB_TOKEN')&&!validName('github')&&!validName('1A')&&!validName('A-B'));

 // Store: values encrypted on disk, file 0600, master key created once in the keyring.
 const m=memKeyring();
 const file=path.join(temp,'secrets.json');
 const store=new SecretStore(file,paths,undefined,m.pick);
 await store.set('GITHUB_TOKEN','ghp_supersecretvalue123','GitHub CLI');
 await store.set('OPENAI_KEY','sk-another-secret-999');
 assert.equal(m.calls.save,1,'master key created once');
 const raw=fs.readFileSync(file,'utf8');
 assert.doesNotMatch(raw,/supersecret|another-secret/,'values are not in the file');
 if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.deepEqual((await store.list()).map(s=>[s.name,s.note]),[['GITHUB_TOKEN','GitHub CLI'],['OPENAI_KEY',undefined]]);
 // A second process (fresh store object, same keyring) decrypts.
 const again=new SecretStore(file,paths,undefined,m.pick);
 assert.deepEqual([...await again.reveal(['OPENAI_KEY','NOPE'])],[['OPENAI_KEY','sk-another-secret-999']]);
 // Keyring lost: a clear error, nothing decrypted.
 const lost=new SecretStore(file,paths,undefined,memKeyring().pick);
 await assert.rejects(lost.reveal(['OPENAI_KEY']),/主密钥/);
 await assert.rejects(store.set('bad name','x'),/大写/);
 assert.equal(await store.remove('OPENAI_KEY'),true);assert.equal(await store.remove('OPENAI_KEY'),false);

 // Keyring choice.
 const none=async()=>undefined;
 assert.equal((await keyring.chooseKeyring(undefined,paths,none,{},'linux',true)).kind,'dpapi');
 assert.equal((await keyring.chooseKeyring(undefined,paths,none,{},'darwin',false)).kind,'keychain');
 assert.equal((await keyring.chooseKeyring(undefined,paths,async()=>({code:0,stdout:'',stderr:''}),{DBUS_SESSION_BUS_ADDRESS:'x'},'linux',false)).kind,'secret-tool');
 assert.equal((await keyring.chooseKeyring(undefined,paths,none,{},'linux',false)).kind,'file');
 assert.equal((await keyring.chooseKeyring('file',paths,none,{},'linux',true)).kind,'file','recorded keyring wins');
 // DPAPI against real Windows when reachable (WSL or Windows).
 let dpapi='skipped (no powershell.exe)';
 const ring=keyring.dpapiKeyring(path.join(temp,'real.dpapi'));
 try{const key=Buffer.alloc(32,3);await ring.save(key);assert.deepEqual(await ring.load(),key);assert.doesNotMatch(fs.readFileSync(path.join(temp,'real.dpapi'),'utf8'),/AwMDAwMD/);dpapi='passed';}
 catch(e){if(!/找不到 powershell/.test(e.message))throw e;}

 // References and masking.
 assert.deepEqual(referencedSecrets('curl -H "x: $GITHUB_TOKEN" ${OPENAI_KEY} $HOME $GITHUB_TOKEN',['GITHUB_TOKEN','OPENAI_KEY']),['GITHUB_TOKEN','OPENAI_KEY']);
 assert.deepEqual(referencedSecrets('echo $GITHUB_TOKENS',['GITHUB_TOKEN']),[],'whole names only');
 assert.equal(redact('a sk-123456 b sk-123456',new Map([['K','sk-123456']])),'a [secret:K] b [secret:K]');
 assert.equal(redact('abc',new Map([['K','ab']])),'abc','too short to mask safely');

 // The extension end to end: tool_call rewrites the command, a real bash fetches the value over the socket once.
 await store.set('OPENAI_KEY',"it's a $ecret \"quoted\"");
 const h={},tools={},commands={};
 register({on:(n,f)=>h[n]=f,registerTool:t=>tools[t.name]=t,registerCommand:(n,c)=>commands[n]=c},store);
 assert.ok(tools.secret&&commands.secret);
 const ev={toolName:'bash',input:{command:'printf "%s|%s" "$OPENAI_KEY" "$GITHUB_TOKEN"'}};
 assert.equal(await h.tool_call({toolName:'bash',input:{command:'echo hi'}}),undefined,'no reference: untouched');
 assert.equal(await h.tool_call(ev),undefined);
 assert.doesNotMatch(ev.input.command,/\$ecret|supersecret/,'no value in the command');
 const out=await bash(ev.input.command);
 assert.equal(out.status,0,out.stderr);
 assert.equal(out.stdout,`it's a $ecret "quoted"|ghp_supersecretvalue123`);
 const replay=await bash(ev.input.command);
 assert.equal(replay.status,97,'token is single-use');assert.match(replay.stderr,/expired or unknown/);
 // Output masking.
 const res=await h.tool_result({content:[{type:'text',text:out.stdout},{type:'image',data:'x'}]});
 assert.equal(res.content[0].text,'[secret:OPENAI_KEY]|[secret:GITHUB_TOKEN]');
 assert.equal(await h.tool_result({content:[{type:'text',text:'clean'}]}),undefined);
 // Tool: list never shows values; request on an existing name does not prompt.
 const listed=await tools.secret.execute('1',{action:'list'},undefined,undefined,{});
 assert.match(listed.content[0].text,/\$GITHUB_TOKEN — GitHub CLI/);assert.doesNotMatch(listed.content[0].text,/supersecret/);
 assert.match((await tools.secret.execute('2',{action:'request',name:'GITHUB_TOKEN'},undefined,undefined,{hasUI:true})).content[0].text,/already stored/);
 await assert.rejects(tools.secret.execute('3',{action:'request',name:'lower'},undefined,undefined,{hasUI:true}),/UPPER_SNAKE_CASE/);
 // request with UI: the masked prompt returns the value, which is stored.
 const ui={custom:async factory=>{let result;const p=factory({requestRender(){}},{fg:(_c,t)=>t,bold:t=>t},{},v=>result=v);p.focused=true;
  p.handleInput('\x1b[200~new-token-value\n\x1b[201~');const shown=p.render(60).join('\n');assert.doesNotMatch(shown,/new-token/);assert.match(shown,/15 个字符/);
  p.handleInput('\x7f');p.handleInput('X');p.handleInput('\r');return result;}};
 const req=await tools.secret.execute('4',{action:'request',name:'NEW_TOKEN',note:'测试'},undefined,undefined,{hasUI:true,ui});
 assert.match(req.content[0].text,/Stored \$NEW_TOKEN/);
 assert.deepEqual([...await store.reveal(['NEW_TOKEN'])],[['NEW_TOKEN','new-token-valuX']]);
 // Esc cancels.
 const esc={custom:async factory=>{let r='unset';const p=factory({requestRender(){}},{fg:(_c,t)=>t,bold:t=>t},{},v=>r=v);p.handleInput('abc');p.handleInput('\x1b');return r;}};
 await assert.rejects(tools.secret.execute('5',{action:'request',name:'CANCELLED'},undefined,undefined,{hasUI:true,ui:esc}),/cancelled/);
 assert.equal(await store.has('CANCELLED'),false);
 // Undecryptable secret: the command is blocked with a reason, not run without it.
 const broken={};register({on:(n,f)=>broken[n]=f,registerTool(){},registerCommand(){}},new SecretStore(file,paths,undefined,memKeyring().pick));
 const blocked=await broken.tool_call({toolName:'bash',input:{command:'echo $GITHUB_TOKEN'}});
 assert.equal(blocked.block,true);assert.match(blocked.reason,/GITHUB_TOKEN/);
 h.session_shutdown();broken.session_shutdown?.();
 console.log(`PASS secrets: AES-GCM with name binding, 0600 store, keyring choice, $NAME injection via one-time token (real bash), output masking, masked prompt, cancel, blocked when locked; real DPAPI ${dpapi}`);
} finally { fs.rmSync(temp,{recursive:true,force:true}); }
