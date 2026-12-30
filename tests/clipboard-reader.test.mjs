import {projectRoot,hostPath,hostImport} from './helpers/paths.mjs';import {png} from './helpers/image-fixtures.mjs';
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {execFileSync,spawn} from 'node:child_process';
const {createJiti}=await hostImport('pi-coding-agent/dist/core/extensions/jiti-loader.js');
const jiti=createJiti(import.meta.url,{alias:{'@earendil-works/pi-coding-agent':hostPath('pi-coding-agent/dist/index.js'),'@earendil-works/pi-tui':hostPath('pi-tui/dist/index.js')}});
const r=await jiti.import(projectRoot+'/src/clipboard/clipboard-reader.ts');
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'sydney-reader-test-'));
const saved=[];const save=async(bytes,ext)=>{const p=path.join(temp,`clip-${saved.length}${ext}`);await fs.writeFile(p,bytes);saved.push(p);return p;};
// A fake clipboard tool table: command -> (args) -> Buffer | null (empty/failed) ; missing command -> undefined (ENOENT).
const fake=table=>async(cmd,args)=>{const tool=table[cmd];if(!tool)return undefined;return tool(args);};
// tcp: the kernel TCP table (live SSH by default: "cannot tell"); exists: WSLg socket probe (none by default).
const linux=(env,table,{tcp=()=>undefined,exists=()=>false,ps}={})=>r.readUnixClipboard(save,temp,undefined,{...env},'linux',fake(table),async()=>undefined,async()=>undefined,ps,tcp,exists);
try{
 assert.equal(r.sniffImage(png(2,2)),'.png');assert.equal(r.sniffImage(Buffer.from('II*\0xxxx')),'.tiff');assert.equal(r.sniffImage(Buffer.from('hello')),undefined);
 assert.equal(r.preferredImageType(['TARGETS','image/bmp','image/png;q=1','text/plain']),'image/png;q=1');assert.equal(r.preferredImageType(['text/plain','image/svg+xml']),undefined);
 assert.deepEqual(r.filePathsFromUriList('copy\nfile:///tmp/a%20b.png\r\nfile:///tmp/c.txt\n# comment\nhttps://x/y.png\nfile:///tmp/D.JPEG'),['/tmp/a b.png','/tmp/D.JPEG']);
 const image=png(3,2);
 const wl={'wl-paste':a=>a[0]==='--list-types'?Buffer.from('text/plain\nimage/png\n'):a[1]==='image/png'?image:null};
 let paths=await linux({WAYLAND_DISPLAY:'wayland-0'},wl);assert.equal(paths.length,1);assert.deepEqual(await fs.readFile(paths[0]),image);assert.ok(paths[0].endsWith('.png'));
 const xclip={xclip:a=>a.includes('TARGETS')?Buffer.from('TARGETS\ntext/uri-list\nUTF8_STRING'):a.includes('text/uri-list')?Buffer.from('file:///pics/one.png\nfile:///pics/notes.md\nfile:///pics/two.webp'):null};
 assert.deepEqual(await linux({DISPLAY:':0'},xclip),['/pics/one.png','/pics/two.webp']);
 assert.deepEqual(await linux({DISPLAY:':0'},{xclip:()=>null}),[],'empty X11 clipboard is "no image", not an error');
 // Wayland tool missing -> falls back to xclip (XWayland).
 assert.deepEqual(await linux({WAYLAND_DISPLAY:'w',DISPLAY:':0'},xclip),['/pics/one.png','/pics/two.webp']);
 await assert.rejects(linux({DISPLAY:':0'},{}),e=>e instanceof r.ClipboardUnavailable&&/xclip/.test(e.message));
 assert.deepEqual(await r.readUnixClipboard(save,temp,undefined,{DISPLAY:':0'},'linux',fake({}),async()=>undefined,async()=>['/native/image.png']),['/native/image.png'],'native clipboard fallback remains available when tools are missing');
 await assert.rejects(linux({SSH_CONNECTION:'1 2 3 4'},{}),e=>e instanceof r.ClipboardUnavailable&&/RemoteForward/.test(e.message));
 assert.equal(r.isSsh({SSH_TTY:'/dev/pts/0'}),true);assert.equal(r.isSsh({}),false);assert.equal(r.isWsl({WSL_DISTRO_NAME:'Ubuntu'}),true);
 // WSL: WSLg has nothing, Windows clipboard has a screenshot.
 const wsl={'wl-paste':()=>null,wslpath:a=>Buffer.from(a[0]==='-w'?'C:\\x\\'+path.basename(a[1]):'/mnt/c/x/'+path.win32.basename(a[1])),'powershell.exe':a=>{assert.ok(a.includes('-STA'));return Buffer.from('\uFEFF{"paths":["C:\\\\x\\\\clipboard-1.png"]}\r\n');}};
 assert.deepEqual(await linux({WSL_DISTRO_NAME:'Ubuntu'},wsl),['/mnt/c/x/clipboard-1.png']);
 // WSL over SSH never reads the Windows host clipboard: with netsh portproxy every client looks like the WSL gateway.
 assert.deepEqual(r.powershellCandidates('C:\\ /mnt/c 9p rw 0 0\nE: /data/c drvfs rw 0 0\n'),['powershell.exe','/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe','/data/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe']);
 let psCalls=0;const counted={...wsl,'wl-paste':()=>{psCalls++;return null;},'powershell.exe':a=>{psCalls++;return wsl['powershell.exe'](a);}};
 await assert.rejects(linux({WSL_DISTRO_NAME:'U',SSH_CONNECTION:'172.24.224.1 6004 172.24.237.166 22'},counted),e=>e instanceof r.ClipboardUnavailable&&/RemoteForward/.test(e.message));
 assert.equal(psCalls,0,'neither WSLg nor the Windows clipboard is read over SSH');
 // Stale SSH environment: a zellij/tmux server started from an SSH login keeps SSH_CONNECTION after the connection
 // closed; panes attached later from the local terminal are local. The kernel TCP table decides.
 const hdr='  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
 const row=(lport,rport,st)=>`   0: 3FC76E64:${lport.toString(16).toUpperCase().padStart(4,'0')} 24DD7E64:${rport.toString(16).toUpperCase().padStart(4,'0')} ${st} 00000000:00000000 00:00000000 00000000  1001        0 1 1\n`;
 const sshEnv={SSH_CONNECTION:'100.126.221.36 55991 100.110.199.63 2222',SSH_TTY:'/dev/pts/3'};
 assert.equal(r.isRemoteSsh(sshEnv,()=>[hdr+row(2222,55991,'01')]),true,'established: live');
 assert.equal(r.isRemoteSsh(sshEnv,()=>[hdr+row(2222,55991,'06'),hdr+row(2222,40000,'01')]),false,'TIME_WAIT or another client: stale');
 assert.equal(r.isRemoteSsh(sshEnv,()=>[hdr]),false,'no connection: stale');
 assert.equal(r.isRemoteSsh(sshEnv,()=>undefined),true,'no /proc: assume live');
 assert.equal(r.isRemoteSsh({SSH_TTY:'/dev/pts/3'},()=>[hdr]),true,'no ports to check: assume live');
 assert.equal(r.isRemoteSsh({SSH_CLIENT:'100.126.221.36 55991 2222'},()=>[hdr+row(2222,55991,'01')]),true,'SSH_CLIENT ports');
 assert.equal(r.isRemoteSsh({},()=>[hdr]),false);
 // IPv6 table rows use the same port encoding.
 assert.equal(r.isRemoteSsh(sshEnv,()=>['',hdr+'   0: 0000000000000000FFFF00003FC76E64:08AE 0000000000000000FFFF000024DD7E64:DAB7 01 0 0 0 0 0 0 0\n']),true);
 // WSL with a stale SSH environment and no WAYLAND_DISPLAY: WSLg socket found, then the Windows clipboard.
 psCalls=0;const seen=[];
 const stale={...counted,'wl-paste':(a)=>{psCalls++;return null;}};
 const staleFake=async(cmd,args,_signal,env)=>{if(cmd==='wl-paste')seen.push(env.WAYLAND_DISPLAY+'@'+env.XDG_RUNTIME_DIR);return fake(stale)(cmd,args);};
 const got=await r.readUnixClipboard(save,temp,undefined,{WSL_DISTRO_NAME:'U',...sshEnv,XDG_RUNTIME_DIR:'/run/user/1001'},'linux',staleFake,async()=>{throw Error('bridge must not be tried');},async()=>undefined,undefined,()=>[hdr],p=>p==='/run/user/1001/wayland-0');
 assert.deepEqual(got,['/mnt/c/x/clipboard-1.png'],'stale SSH in WSL reads the Windows clipboard');
 assert.equal(psCalls,2,'WSLg then PowerShell');
 assert.deepEqual(seen,['wayland-0@/run/user/1001'],'WSLg socket restored for wl-paste');
 assert.equal(r.wslgWayland({WAYLAND_DISPLAY:'w'},()=>true),undefined);
 assert.deepEqual(r.wslgWayland({},p=>p==='/mnt/wslg/runtime-dir/wayland-0'),{XDG_RUNTIME_DIR:'/mnt/wslg/runtime-dir',WAYLAND_DISPLAY:'wayland-0'});
 // A live SSH connection in WSL is still remote: no Windows clipboard.
 psCalls=0;
 await assert.rejects(r.readUnixClipboard(save,temp,undefined,{WSL_DISTRO_NAME:'U',...sshEnv},'linux',fake(counted),async()=>undefined,async()=>undefined,undefined,()=>[hdr+row(2222,55991,'01')],()=>true),e=>/RemoteForward/.test(e.message));
 assert.equal(psCalls,0);
 // Real X11 round trip when Xvfb + xclip are installed: put a PNG on the clipboard, read it through the default runner.
 let real='skipped (needs xvfb-run and xclip)';
 const has=c=>{try{execFileSync('which',[c],{stdio:'ignore'});return true;}catch{return false;}};
 if(process.platform==='linux'&&has('Xvfb')&&has('xclip')){
  const display=':'+(90+Math.floor(Math.random()*9));const x=spawn('Xvfb',[display,'-screen','0','64x64x24'],{stdio:'ignore'});
  try{
   await new Promise(res=>setTimeout(res,800));const src=path.join(temp,'source.png');await fs.writeFile(src,image);
   const owner=spawn('xclip',['-selection','clipboard','-t','image/png','-i',src],{env:{...process.env,DISPLAY:display},stdio:'ignore'});
   await new Promise(res=>setTimeout(res,500));
   const got=await r.readUnixClipboard(save,temp,undefined,{DISPLAY:display},'linux');
   assert.equal(got.length,1);assert.deepEqual(await fs.readFile(got[0]),image);owner.kill();real='passed';
  }finally{x.kill();}
 }
 console.log(`PASS mime sniffing/preference, uri-list parsing, wl-paste image, xclip file list, empty clipboard, Wayland->X11 fallback, missing tools, SSH notice, WSL PowerShell bridge, no host clipboard over SSH, stale SSH environment treated as local (TCP table, WSLg socket); real X11 clipboard ${real}.`);
}finally{await fs.rm(temp,{recursive:true,force:true});}
process.exit(0);
