import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import { convertToPng, resizeImage, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { pasteImage as config } from '../../config';
import { ClipboardUnavailable, createClipboardReader, isRemoteSsh } from './clipboard-reader';
import { imageTokens, placeholder, tokenKey, withSize } from './image-token';
import { Osc5522Client, type ReadResult } from './osc5522';
type Prepared={path:string;mimeType:string;width:number;height:number};
export const clipboardDirectory=()=>config.directory.replace(/^~(?=[/\\])/,homedir());
const filename=(extension:string)=>join(clipboardDirectory(),`clipboard-${new Date().toISOString().replace(/[:.]/g,'-')}-${randomUUID()}${extension}`);
const mime:Record<string,string>={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.bmp':'image/bmp','.tif':'image/tiff','.tiff':'image/tiff'};
async function saveClipboardBytes(bytes:Buffer,extension:string){
  if(bytes.length>config.maxFileBytes)throw Error('Oversized image');
  await mkdir(clipboardDirectory(),{recursive:true});
  const path=filename(extension);await writeFile(path,bytes,{flag:'wx'});return path;
}
export async function prepareImage(source:string,signal?:AbortSignal):Promise<Prepared>{
  await mkdir(clipboardDirectory(),{recursive:true});
  const size=await stat(source);if(!size.isFile()||size.size>config.maxFileBytes)throw Error('Invalid or oversized image');
  let format=mime[extname(source).toLowerCase()];if(!format)throw Error('Unsupported image');
  let bytes=await readFile(source);
  // resizeImage returns small inputs unchanged, so formats models cannot take are transcoded first.
  if(format==='image/bmp'||format==='image/tiff'){
    const png=await convertToPng(bytes.toString('base64'),format);if(!png)throw Error('Image conversion failed');
    bytes=Buffer.from(png.data,'base64');format='image/png';
  }
  const result=await resizeImage(bytes,format,{maxWidth:config.maxEdge,maxHeight:config.maxEdge});
  if(!result||!['image/png','image/jpeg','image/gif','image/webp'].includes(result.mimeType))throw Error('Image decode failed');
  if(signal?.aborted)throw Error('Cancelled');
  const destination=filename(({ 'image/png':'.png','image/jpeg':'.jpg','image/gif':'.gif','image/webp':'.webp' } as Record<string,string>)[result.mimeType]);
  await writeFile(destination,Buffer.from(result.data,'base64'),{flag:'wx'});
  return {path:destination,mimeType:result.mimeType,width:result.width,height:result.height};
}
export async function cleanupClipboardFiles(protectedFiles=new Set<string>()){
  const directory=clipboardDirectory(),cutoff=Date.now()-config.retentionDays*86400000;
  await mkdir(directory,{recursive:true});
  for(const entry of await readdir(directory,{withFileTypes:true})){
    if(!entry.isFile()||!/^clipboard-.*\.(png|jpg|gif|webp|bmp|tiff)$/i.test(entry.name))continue;
    const path=join(directory,entry.name);if(protectedFiles.has(path))continue;
    try{if((await stat(path)).mtimeMs<cutoff)await unlink(path);}catch{}
  }
}
const extensionFor:Record<string,string>={'image/png':'.png','image/jpeg':'.jpg','image/webp':'.webp','image/gif':'.gif','image/bmp':'.bmp','image/tiff':'.tiff'};
/**
 * Paste-event mode must only be on while Pi owns the terminal. pi-tui turns bracketed paste (2004) off whenever
 * it releases the terminal (Ctrl+Z, external editor, exit) and on again when it resumes, so mode 5522 follows
 * those writes; otherwise a shell or editor running in between would receive OSC 5522 listings instead of pastes.
 */
const pasteModeOwner={active:false,installed:false};
function followBracketedPaste(){
  if(pasteModeOwner.installed)return;pasteModeOwner.installed=true;
  const stdout=process.stdout as any,original=stdout.write.bind(stdout);
  stdout.write=(chunk:any,...rest:any[])=>{
    if(pasteModeOwner.active&&typeof chunk==='string'){
      if(chunk.includes('\x1b[?2004l'))chunk='\x1b[?5522l'+chunk;
      else if(chunk.includes('\x1b[?2004h'))chunk=chunk+'\x1b[?5522h';
    }
    return original(chunk,...rest);
  };
  process.once('exit',()=>{if(pasteModeOwner.active)try{original('\x1b[?5522l');}catch{}});
}
type Services={read:(signal?:AbortSignal)=>Promise<string[]>;prepare:typeof prepareImage;cleanup:typeof cleanupClipboardFiles;
  /** Terminal output for OSC 5522; tests inject it. Defaults to process.stdout. */
  write?:(data:string)=>void};
export default function registerPasteImage(pi:ExtensionAPI, services?:Services){
  type Pending={source:string;ready:Promise<Prepared|undefined>;image?:Prepared};
  const pending=new Map<string,Pending>();const reader=createClipboardReader(clipboardDirectory(),saveClipboardBytes);
  const ops=services??{read:(signal?:AbortSignal)=>reader.read(signal),prepare:prepareImage,cleanup:cleanupClipboardFiles};
  let serial=0,generation=0,busy=false,lastCleanup=0;
  const controllers=new Set<AbortController>();
  const supported=(ctx:any)=>ctx.model?.input?.includes('image')===true;
  const reset=()=>{generation++;for(const controller of controllers)controller.abort();controllers.clear();pending.clear();};
  // ---- OSC 5522: read the clipboard through the terminal (local clipboard even over SSH) ----
  const osc=config.osc5522;
  let terminal:Osc5522Client|undefined,unsubscribe:(()=>void)|undefined,pasteMode=false,lastCtx:any;
  const write=services?.write??((data:string)=>{process.stdout.write(data);});
  const setPasteMode=(on:boolean)=>{if(on!==pasteMode){pasteMode=on;pasteModeOwner.active=on;write(on?'\x1b[?5522h':'\x1b[?5522l');}};
  const stopTerminal=()=>{setPasteMode(false);unsubscribe?.();unsubscribe=undefined;terminal?.dispose();terminal=undefined;};
  pi.on('session_start',(_event,ctx)=>{
    reset();stopTerminal();if(ctx?.mode!=='tui')return;lastCtx=ctx;
    if(!services)reader.warm();
    if(!osc.enabled||typeof ctx.ui.onTerminalInput!=='function')return;
    const client=new Osc5522Client({write,maxBytes:config.maxFileBytes,timeoutMs:osc.readTimeoutMs,name:'Pi (sydney-kit)',
      // The terminal's own paste key: text goes back into the editor as a bracketed paste, images become attachments.
      onPaste:(_event,choice)=>{if(choice?.kind!=='image')return true;if(lastCtx&&supported(lastCtx))return true;lastCtx?.ui.notify('当前模型不支持图片输入','warning');return false;},
      onImage:image=>{if(lastCtx&&supported(lastCtx))void attach(lastCtx,async()=>[await saveTerminalImage(image)]);},
      onError:error=>lastCtx?.ui.notify(`终端剪贴板读取失败（${error.message}）`,'warning')});
    terminal=client;
    unsubscribe=ctx.ui.onTerminalInput((data:string)=>client.handle(data));
    void client.query(osc.queryTimeoutMs).then(ok=>{if(ok&&terminal===client&&osc.pasteEvents)setPasteMode(true);});
  });
  const saveTerminalImage=(image:ReadResult)=>saveClipboardBytes(image.bytes,extensionFor[image.mime.split(';')[0].toLowerCase()]??'.png');
  pi.on('session_switch',reset);
  pi.on('session_shutdown',()=>{reset();reader.stop();stopTerminal();lastCtx=undefined;});
  if(!services)followBracketedPaste();
  /** Terminal first when it speaks OSC 5522; platform readers and the SSH bridge otherwise. */
  const readClipboard=async(signal:AbortSignal):Promise<string[]>=>{
    if(terminal?.supported){
      let image:ReadResult|undefined;
      try{image=await terminal.readImage();}
      catch{return ops.read(signal);/* EPERM, timeout, multiplexer: fall back */}
      if(image)return [await saveTerminalImage(image)];
      // No image type on the user's clipboard. Locally the platform reader can still resolve copied image
      // files; over SSH it would read the server's clipboard, so the terminal's answer is final.
      return isRemoteSsh()?[]:ops.read(signal);
    }
    try{return await ops.read(signal);}
    catch(error){
      // Say why the terminal path was skipped, so an SSH bridge warning is not the only clue.
      if(error instanceof ClipboardUnavailable&&isRemoteSsh()&&osc.enabled&&terminal&&terminal.supported===false)
        throw new ClipboardUnavailable(`当前终端未响应 OSC 5522 检测（kitty 0.44.1+ 或较新的 Ghostty 才支持，tmux 通常不转发），已改用剪贴板桥接：${error.message}`);
      throw error;
    }
  };
  async function attach(ctx:any,read:(signal:AbortSignal)=>Promise<string[]>){
    if(!supported(ctx)){ctx.ui.notify('当前模型不支持图片输入','warning');return;}
    if(busy){ctx.ui.notify('正在读取剪贴板图片，请稍候','info');return;}
    busy=true;const current=generation,abort=new AbortController();controllers.add(abort);let preparing=false;
    try{
      const paths=await read(abort.signal);
      if(current!==generation)return;
      if(!paths.length){ctx.ui.notify('剪贴板中没有图片','info');return;}
      if(!supported(ctx)){ctx.ui.notify('当前模型不支持图片输入','warning');return;}
      let queue=Promise.resolve();let notified=false;
      const tokens=paths.map(source=>{
        const token=placeholder(++serial),entry:Pending={source,ready:Promise.resolve(undefined)};
        // Show the token before decoding/resizing; serialize this batch to bound worker memory.
        entry.ready=queue.then(async()=>{
          if(current!==generation)return undefined;
          try{entry.image=await ops.prepare(source,abort.signal);return entry.image;}
          catch{if(current===generation&&!notified){notified=true;ctx.ui.notify('图片准备失败，请删除占位后重新粘贴','error');}return undefined;}
        });
        queue=entry.ready.then(()=>{});pending.set(token,entry);return token;
      });
      preparing=true;void queue.finally(()=>controllers.delete(abort));
      ctx.ui.pasteToEditor(' '+tokens.join(' '));
      if(Date.now()-lastCleanup>config.cleanupIntervalMs){
        lastCleanup=Date.now();
        const protectedFiles=new Set<string>();
        for(const [token,entry] of pending)if(ctx.ui.getEditorText().includes(token)){protectedFiles.add(entry.source);if(entry.image)protectedFiles.add(entry.image.path);}
        void ops.cleanup(protectedFiles).catch(()=>{});
      }
    }catch(error){if(current===generation)ctx.ui.notify(error instanceof ClipboardUnavailable?error.message:'读取或保存剪贴板图片失败，请重试',error instanceof ClipboardUnavailable?'warning':'error');}
    finally{busy=false;if(!preparing)controllers.delete(abort);}
  }
  pi.registerShortcut(config.shortcut,{description:'粘贴剪贴板图片',handler:async ctx=>{
    if(ctx.mode!=='tui')return;
    lastCtx=ctx;
    await attach(ctx,readClipboard);
  }});
  pi.on('input',async(event,ctx)=>{
    if(event.source!=='interactive')return;
    const selected:[string,Pending][]=[];const seen=new Set<string>();
    for(const match of imageTokens(event.text)){
      const key=tokenKey(match[0]),entry=pending.get(key);
      if(entry&&!seen.has(key)){selected.push([match[0],entry]);seen.add(key);}
    }
    if(!selected.length)return;
    const restore=()=>{if(ctx.mode==='tui'&&!ctx.ui.getEditorText().trim())ctx.ui.setEditorText(event.text);};
    if(!supported(ctx)){ctx.ui.notify('当前模型不支持图片输入，图片未发送','warning');restore();return {action:'handled' as const};}
    const current=generation;
    try{
      const images=[...(event.images??[])];let text=event.text;
      for(const [token,entry] of selected){
        const image=await entry.ready;if(!image)throw Error('Image preparation failed');
        images.push({type:'image' as const,data:(await readFile(image.path)).toString('base64'),mimeType:image.mimeType});
        text=text.split(token).join(withSize(token,image.width,image.height));
      }
      if(current!==generation)return {action:'handled' as const};
      if(!supported(ctx)){ctx.ui.notify('当前模型不支持图片输入，图片未发送','warning');restore();return {action:'handled' as const};}
      return {action:'transform' as const,text:text.trim(),images};
    }catch{if(current===generation){ctx.ui.notify('读取图片附件失败，消息未发送，请重新粘贴','error');restore();}return {action:'handled' as const};}
  });
  return { isImageToken: (token:string)=>pending.has(tokenKey(token)), get terminalClipboard(){return terminal?.supported===true;} };
}
