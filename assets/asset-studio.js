'use strict';
(()=>{
 const P=window.BustPackage,$=id=>document.getElementById(id);let stack=[],source=null,sourceHash=null,openedPackage=null,expandedArchive=false,hiddenRows=new Set(),fromBuilder=false,fileId=null,openSeq=0,openDefaults=null,restoring=false,page=0,busy=false,guard=null,running=Promise.resolve(),gameFrom=null;
 const EXPANDED_MSG='This data comes from a Community Edition disc, so it is for viewing and extracting only. Open the original game disc (.bin) to export.';
 const RECORD_MSG='This roster record only fits the Community Edition disc it came from, so it is for viewing only. Open the original game disc (.bin) to export it.';
 // Why the selection may not leave the page, or '' when it may.
 const blockedReason=()=>{
  if(expandedArchive){if(stack.length===1)return EXPANDED_MSG;if(P.isRosterRecord(stack[1].data))return RECORD_MSG;}
  // Community Edition disc: the piece, or the file it was unpacked from, must be original (export-guard.js).
  return guard&&guard.locked&&!stack.slice(1).some(c=>guard.fileOk(c.data))?guard.message:'';
 };
 const labels={package:'Complete native package',model:'3D model & skeleton',animation:'Skeletal animation',camera:'Camera / path data',commands:'Commands / move data',stage:'Stage package',texture:'Texture / palette',sound:'Sound bank',code:'Executable code',data:'Other native data'};
 for(const kind of P.kinds){const opt=document.createElement('option');opt.value=kind;opt.textContent=labels[kind];$('kind').append(opt);}
 const current=()=>stack.at(-1);
 const fmt=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(2)+' MiB';
 function status(s,error=false){$('status').textContent=s;$('status').classList.toggle('error',error);}
 function download(bytes,name,type='application/octet-stream'){const url=URL.createObjectURL(new Blob([bytes],{type})),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}
 function button(label,fn){const b=document.createElement('button');b.textContent=label;b.onclick=fn;return b;}
 // The open game's rights (disc-access.js); a loose file or package has none, so nothing is locked.
 const setAccess=access=>{if(window.DiscAccess){DiscAccess.use(access);DiscAccess.show($('readOnlyNote'));}};
 let syncSend=()=>{};
 function controls(){const c=current(),yes=!!c&&!busy,blocked=blockedReason();$('package').disabled=$('extract').disabled=!yes||!!blocked;$('package').title=$('extract').title=blocked;$('back').disabled=busy||stack.length<=1;$('decode').disabled=!yes||!P.identify(c.data).compression;$('package').textContent='Download '+P.extensions[$('game').value]+' package';$('sourceFile').disabled=busy;const f=$('forgetFile');if(f){f.hidden=!fromBuilder;f.disabled=busy;}syncSend();}
 function action(fn){if(busy)return running;busy=true;controls();return running=(async()=>{try{await fn();}catch(e){status(e.message,true);}finally{busy=false;controls();}})();}
 function touchSavedWork(){if(savedBar&&source&&!restoring)savedBar.touch();}
 function captureOpenDefaults(){const s=$('status');openDefaults={game:$('game').value,kind:$('kind').value,name:$('name').value,dependencies:$('dependencies').value,status:s.textContent,statusError:!!(s.classList&&typeof s.classList.contains==='function'&&s.classList.contains('error')),rootKind:stack[0]?stack[0].kind:null};}
 function entrySnapshot(){const c=current();if(!c||stack.length<=1)return null;const last=c.path.split('/').pop();return {path:c.path,index:/^\d+$/.test(last)?Number(last):null};}
 function hasSavedWork(){if(!source||!openDefaults)return false;const c=current();if(c&&c.path!=='/')return true;return $('game').value!==openDefaults.game||$('kind').value!==openDefaults.kind||$('name').value!==openDefaults.name||$('dependencies').value!==openDefaults.dependencies;}
 function snapshotSavedWork(){return {v:1,entry:entrySnapshot(),search:'',fields:{game:$('game').value,kind:$('kind').value,name:$('name').value,dependencies:$('dependencies').value}};}
 function resolveEntry(entry){
  if(entry===null||entry===undefined)return [stack[0]];
  if(typeof entry!=='object'||typeof entry.path!=='string'||!entry.path.startsWith('/'))return null;
  if(entry.path==='/')return entry.index===null||entry.index===undefined?[stack[0]]:null;
  const parts=entry.path.split('/').filter(Boolean);if(!parts.length||parts.length>=16)return null;
  const last=parts[parts.length-1];
  if(/^\d+$/.test(last)){if(entry.index!==null&&entry.index!==undefined&&entry.index!==Number(last))return null;}else if(entry.index!==null&&entry.index!==undefined)return null;
  const next=[stack[0]];
  for(const part of parts){
   const top=next.at(-1);
   if(part==='decoded'){const info=P.identify(top.data);if(!info.compression)return null;let data;try{data=P.decompress(top.data);}catch(e){return null;}next.push({data,path:top.path+'/decoded',transforms:[...top.transforms,{at:top.path,method:info.compression}],kind:null});}
   else if(/^\d+$/.test(part)){const idx=Number(part);if(next.length===1&&hiddenRows.has(idx))return null;let entries;try{entries=P.directory(top.data);}catch(e){return null;}if(!entries)return null;const hit=entries.find(e=>e.index===idx);if(!hit||hit.size===0)return null;next.push({data:hit.data,path:(top.path==='/'?'':top.path)+'/'+hit.index,transforms:[...top.transforms],kind:null});}
   else return null;
  }
  return next.at(-1).path===entry.path?next:null;
 }
 function applySavedWork(data,seq){
  if(seq!==openSeq||!source||!data||typeof data!=='object'||data.v!==1)return false;
  if(data.fields!==undefined&&(!data.fields||typeof data.fields!=='object'))return false;
  const next=resolveEntry(data.entry);if(!next)return false;
  const fields=data.fields||{},hasGame=typeof fields.game==='string'&&Object.prototype.hasOwnProperty.call(P.extensions,fields.game),hasKind=typeof fields.kind==='string'&&P.kinds.includes(fields.kind),hasName=typeof fields.name==='string',hasDeps=typeof fields.dependencies==='string';
  if(next.length===1&&!hasGame&&!hasKind&&!hasName&&!hasDeps)return false;
  // Select the entry before putting fields back so restored values win over selection defaults.
  restoring=true;
  try{
   stack=next;page=0;
   if(stack.length>1){const last=current().path.split('/').pop();if(/^\d+$/.test(last))$('name').value=P.safeName(source.name.replace(/\.[^.]+$/,''))+'_entry'+last;}
   else if(openDefaults){$('game').value=openDefaults.game;$('name').value=openDefaults.name;$('dependencies').value=openDefaults.dependencies;stack[0].kind=openDefaults.rootKind;}
   render();
   status(stack.length>1?(blockedReason()||'Selected '+current().path):(openDefaults?openDefaults.status:''),stack.length===1&&openDefaults?openDefaults.statusError:false);
   if(hasGame)$('game').value=fields.game;
   if(hasKind){$('kind').value=fields.kind;current().kind=fields.kind;}
   if(hasName)$('name').value=fields.name.slice(0,200);
   if(hasDeps)$('dependencies').value=fields.dependencies;
   controls();
  }finally{restoring=false;}
  return true;
 }
 function resetToOpened(seq){
  if(seq!==openSeq||!source||!openDefaults)return;
  restoring=true;
  try{stack=[stack[0]];stack[0].kind=openDefaults.rootKind;page=0;$('game').value=openDefaults.game;$('name').value=openDefaults.name;$('dependencies').value=openDefaults.dependencies;render();$('kind').value=openDefaults.kind;status(openDefaults.status,openDefaults.statusError);controls();}finally{restoring=false;}
 }
 function openSavedWork(fileKey,name,seq){if(!savedBar||!fileKey)return;savedBar.open({fileKey,name,snapshot:snapshotSavedWork,hasWork:hasSavedWork,apply:data=>applySavedWork(data,seq),onStartOver:()=>resetToOpened(seq)}).catch(()=>{});}
 function render(){
  const c=current();if(!c){controls();return;}const info=P.identify(c.data);$('kind').value=c.kind||info.kind;$('sourceSummary').replaceChildren();
  const title=document.createElement('strong');title.textContent=source.name;$('sourceSummary').append(title,document.createTextNode(c.path+' · '+fmt(c.data.length)),document.createElement('br'),document.createTextNode(info.label));
  if(openedPackage){$('sourceSummary').append(document.createElement('br'),document.createTextNode('Opened package: payload checksum verified.'));}
  let entries=null;try{entries=P.directory(c.data);}catch(e){status('Archive inspection: '+e.message,true);}
  if(entries&&stack.length===1&&hiddenRows.size)entries=entries.filter(e=>!hiddenRows.has(e.index));
  $('archive').replaceChildren();if(entries){const pages=Math.ceil(entries.length/30);page=Math.min(page,pages-1);const head=document.createElement('p');head.className='small';head.textContent=entries.length+' entries · select a row to inspect or package it.';$('archive').append(head);
   for(const e of entries.slice(page*30,page*30+30)){const unused=e.size===0,label=unused?'Unused':P.identify(e.data).label,b=button('',unused?null:()=>{if(stack.length>=16){status('Maximum archive depth reached.',true);return;}stack.push({data:e.data,path:(c.path==='/'?'':c.path)+'/'+e.index,transforms:[...c.transforms],kind:null});page=0;$('name').value=P.safeName(source.name.replace(/\.[^.]+$/,''))+'_entry'+e.index;render();status(blockedReason()||'Selected '+current().path);touchSavedWork();});
    b.disabled=unused;b.setAttribute('aria-label',(unused?'Entry ':'Inspect entry ')+e.index+': '+label);for(const [text,cls] of [[String(e.index),''],[label,'entry-type'],[fmt(e.size),'entry-size']]){const span=document.createElement('span');span.textContent=text;span.className=cls;b.append(span);}$('archive').append(b);}
   if(pages>1){const pager=document.createElement('div');pager.className='archive-pages';const prev=button('← Previous',()=>{page--;render();}),next=button('Next →',()=>{page++;render();});prev.disabled=page===0;next.disabled=page>=pages-1;pager.append(prev,document.createTextNode((page+1)+' / '+pages),next);$('archive').append(pager);}
  }controls();
 }
 async function openSource({name,bytes,exe=null},seq){
  const raw=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);let pkg=null,data=raw,expanded=false,directory=null;
  if(P.isPackage(raw)){pkg=await P.unpack(raw);if(seq!==openSeq)return false;}
  else if(P.isCompressedArchive(raw)){if(!window.LocalBust2)throw Error('The compressed BUST2.BIN reader did not load.');status('Expanding compressed '+name+'…');const archive=await window.LocalBust2.open(raw);if(seq!==openSeq)return false;if(archive.compressed){data=await window.LocalBust2.expand(archive);if(seq!==openSeq)return false;expanded=true;directory=archive.entries;}}
  const hash=await P.sha256(raw);if(seq!==openSeq)return false;source={name};sourceHash=hash;openedPackage=pkg;expandedArchive=expanded;hiddenRows=new Set();fromBuilder=false;gameFrom=null;openDefaults=null;page=0;guard=null;setAccess(null);
  if(pkg&&P.isMod&&P.isMod(pkg.manifest)){const m=pkg.manifest;openedPackage=null;$('game').value=m.game;$('name').value=m.name;
   $('dependencies').value=m.changes.map(c=>c.label+' -> '+(c.kind==='song'?'song track '+c.track:c.targets.map(t=>'/'+t.row+(t.member!=null?'/'+t.member:'')).join(', '))).join('\n');
   stack=[{data:pkg.payload,path:'/',transforms:[],kind:'package'}];render();
   status('Mod file opened: '+m.changes.length+' change(s), every checksum verified. The list shows each change and its target; apply it in the Mod Builder.');return false;}
  if(pkg){const m=pkg.manifest;$('game').value=m.game;$('name').value=m.name;$('dependencies').value=m.dependencies.join('\n');stack=[{data:pkg.payload,path:m.source.path,transforms:m.source.transforms||[],kind:m.kind}];}
  else{if(/\.bust$/i.test(name))$('game').value='bag1';if(/\.bust3$/i.test(name)||P.identify(data).label.startsWith('DS2001'))$('game').value='ds2001';if(/BUST2\.BIN$/i.test(name)||expanded)$('game').value='bag2';$('name').value=P.safeName(name.replace(/\.[^.]+$/,''));$('dependencies').value='';stack=[{data,path:'/',transforms:[],kind:null}];}
  const top=stack[0].data;
  if(window.LocalCatalog&&typeof window.LocalCatalog.hiddenRows==='function'&&top.length>=4&&top[0]===0x44&&top[1]===0x46&&top[2]===0x32&&top[3]===0x5f){
   try{hiddenRows=new Set(window.LocalCatalog.hiddenRows(top,directory));}catch(e){hiddenRows=new Set();}
  }
  if(!pkg&&window.DiscAccess&&(exe||String.fromCharCode(...top.subarray(0,4))==='DF2_'))setAccess(DiscAccess.of({archive:raw,exe}));
  if(!pkg&&window.ExportGuard)guard=window.ExportGuard.create({bust2:top,exe:exe&&exe.bytes?exe.bytes:null});
  render();status(pkg?'Package opened. Native payload integrity verified.':expanded?EXPANDED_MSG:'Source ready. Select an archive entry or package the complete file.');return true;
 }
 async function openPickedFile(file){
  if(!file)return;
  const seq=++openSeq;if(savedBar)savedBar.close();
  let name=file.name,bytes,from='',exe=null,isDisc=false;
  if(window.GameFile&&typeof GameFile.isDiscImage==='function'&&window.DiscImage&&await GameFile.isDiscImage(file)){
   if(seq!==openSeq)return;
   isDisc=true;status('Reading the disc image '+file.name+'…');
   const image=await DiscImage.open(file);if(seq!==openSeq)return;
   const first=typeof GameFile.firstGameMessage==='function'?GameFile.firstGameMessage(file.name,image.files):null;if(first)throw Error(first);
   if(!image.files.some(f=>f.path==='BUST2.BIN'))throw Error(file.name+' has no BUST2.BIN, so it is not a Bust a Groove 2 disc.');
   bytes=await image.readFile('BUST2.BIN');if(seq!==openSeq)return;
   const isBoot=window.GameVersion&&typeof GameVersion.isBootFile==='function'?p=>GameVersion.isBootFile(p):p=>/^S[A-Z]{3}_\d{3}\.\d{2}$/.test(p);
   const boot=image.files.find(f=>isBoot(f.path));
   if(boot){exe={name:boot.path,bytes:await image.readFile(boot.path)};if(seq!==openSeq)return;}
   name='BUST2.BIN';from=file.name;
  }else{
   if(window.GameFile&&typeof GameFile.loneFileMessage==='function'){
    const msg=await GameFile.loneFileMessage(file);if(seq!==openSeq)return;
    if(msg)throw Error(msg);
   }
   if(file.size>P.MAX)throw Error('Choose a file no larger than 256 MiB.');
   bytes=new Uint8Array(await file.arrayBuffer());if(seq!==openSeq)return;
  }
  const opened=await openSource({name,bytes,exe},seq);if(seq!==openSeq)return;
  fileId=null;
  if(isDisc&&window.GameFile&&typeof GameFile.save==='function'){
   GameFile.save({name,from,bytes,exe,discSha:null}).then(id=>{fileId=id||null;}).catch(()=>{});
  }
  captureOpenDefaults();
  // Start restore without holding busy=true so opening another file mid-restore wins.
  if(opened)openSavedWork(sourceHash,source.name,seq);
 }
 $('sourceFile').onchange=()=>action(()=>openPickedFile($('sourceFile').files[0]));
 const savedBar=window.SavedWorkBar&&typeof SavedWorkBar.attach==='function'?SavedWorkBar.attach({container:$('savedWorkBar'),page:'asset-studio'}):null;
 $('back').onclick=()=>{stack.pop();page=0;render();status('Selected '+current().path);touchSavedWork();};
 $('decode').onclick=()=>action(async()=>{const c=current(),info=P.identify(c.data),data=P.decompress(c.data);if(stack.length>=16)throw Error('Maximum archive depth reached.');stack.push({data,path:c.path+'/decoded',transforms:[...c.transforms,{at:c.path,method:info.compression}],kind:null});page=0;render();status('Decompressed for inspection. The original source is unchanged.');touchSavedWork();});
 $('game').onchange=()=>{controls();touchSavedWork();};
 $('kind').onchange=()=>{if(current())current().kind=$('kind').value;touchSavedWork();};
 $('name').oninput=$('name').onchange=touchSavedWork;
 $('dependencies').oninput=$('dependencies').onchange=touchSavedWork;
 $('package').onclick=()=>action(async()=>{if(blockedReason())throw Error(blockedReason());const c=current(),deps=$('dependencies').value.split('\n').map(x=>x.trim()).filter(Boolean);const m=openedPackage?.manifest;
  const packed=await P.pack(c.data,{game:$('game').value,kind:$('kind').value,name:$('name').value.trim(),filename:m?.source.filename||source.name,path:c.path,archiveHash:m?.source.archive_sha256||sourceHash,transforms:c.transforms,dependencies:deps});
  download(packed.bytes,packed.filename);status('Saved '+packed.filename+' · '+fmt(c.data.length)+' native bytes · SHA-256 recorded.');});
 // Hand the selected data to the ROM Builder (build-queue.js): same package as "Download", queued instead.
 if(window.BuildQueue){
  BuildQueue.banner('To put a single file back into the game, pick it under Single files and send it to the ROM Builder.');
  const send=BuildQueue.button($('package'),'Send to the ROM Builder',async()=>{if(blockedReason())throw Error(blockedReason());const c=current();if(!c)throw Error('Choose a file first.');if($('game').value!=='bag2')throw Error('Only Bust a Groove 2 packages go into BUST2.BIN.');
   const deps=$('dependencies').value.split('\n').map(x=>x.trim()).filter(Boolean),m=openedPackage?.manifest;
   const packed=await P.pack(c.data,{game:'bag2',kind:$('kind').value,name:$('name').value.trim(),filename:m?.source.filename||source.name,path:c.path,archiveHash:m?.source.archive_sha256||sourceHash,transforms:c.transforms,dependencies:deps});
   return {tool:'Asset Exporter',kind:'package',label:'Asset Exporter: '+packed.filename,bytes:packed.bytes,data:{path:c.path}};},(msg,err)=>status(msg,err));
  syncSend=()=>{if(send){const locked=!!window.DiscAccess&&DiscAccess.isReadOnly();send.disabled=$('package').disabled||locked;send.title=locked?DiscAccess.current.reason:'';}};new MutationObserver(()=>syncSend()).observe($('package'),{attributes:true,attributeFilter:['disabled']});syncSend();
 }
 $('extract').onclick=()=>{if(blockedReason()){status(blockedReason(),true);return;}const c=current(),m=openedPackage?.manifest;const filename=stack.length===1?(m?.source.path==='/'?m.source.filename:openedPackage?P.safeName(m.name)+'.native.bin':source.name):P.safeName($('name').value)+'.native.bin';download(c.data,filename);status('Extracted '+filename+'. Bytes match the selected payload.');};
 function clearSource(){
  stack=[];source=null;sourceHash=null;openedPackage=null;expandedArchive=false;hiddenRows=new Set();fromBuilder=false;gameFrom=null;fileId=null;openDefaults=null;page=0;guard=null;setAccess(null);
  $('sourceSummary').textContent='No file selected.';$('archive').replaceChildren();$('name').value='Untitled';$('dependencies').value='';$('sourceFile').value='';
  status('Choose a file to begin.');
 }
 if($('forgetFile'))$('forgetFile').onclick=()=>action(async()=>{
  openSeq++;
  if(savedBar)await savedBar.close();
  if(window.GameFile)await GameFile.clear();
  clearSource();
 });
 controls();
 async function openShared(rec,where=', opened on another page'){
  const seq=++openSeq;if(savedBar)savedBar.close();
  const name=rec.name||'BUST2.BIN';
  const opened=await openSource({name,bytes:rec.bytes,exe:rec.exe||null},seq);if(seq!==openSeq)return;
  fromBuilder=!!rec.id;gameFrom=rec.from||name;fileId=rec.id||null;$('game').value='bag2';controls();
  status('Using '+name+(rec.from?' from '+rec.from:'')+where+'. Select an archive entry, or choose another file.');
  captureOpenDefaults();
  if(opened)openSavedWork(sourceHash,source.name,seq);
 }
 let ready=(async()=>{
  const seq=openSeq;
  const prev=$('status').textContent;
  let loaded=false,failed=false;
  if(window.GameFile&&typeof GameFile.load==='function'){
   await action(async()=>{
    status('Reading the file opened on another page…');
    let rec;
    try{rec=await GameFile.load();}catch(e){failed=true;throw e;}
    if(!rec||source||openSeq!==seq){if(!source)status(prev);return;}
    await openShared(rec);
    loaded=true;
   });
  }
  if(loaded||source||openSeq!==seq)return;
  if(!source&&!failed&&openSeq===seq)status(prev);
 })();
 // The game opened in step 01 (downloads-page.js). One the page opened by itself never replaces an open file.
 const queue=fn=>ready=ready.then(()=>running).then(fn);
 window.AssetStudio={
  openGame:(rec,{auto=false}={})=>queue(()=>auto&&source?undefined:action(()=>openShared(rec,''))),
  closeGame:from=>queue(()=>gameFrom!==from?undefined:action(async()=>{openSeq++;if(savedBar)await savedBar.close();clearSource();})),
 };
 if(window.GameFile&&typeof GameFile.follow==='function')GameFile.follow({current:()=>fileId,apply:rec=>action(()=>openShared(rec))});
})();
