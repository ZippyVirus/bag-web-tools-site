'use strict';
(()=>{
 const P=window.BustPackage,$=id=>document.getElementById(id);let stack=[],source=null,sourceHash=null,openedPackage=null,expandedArchive=false,page=0,busy=false;
 const EXPANDED_MSG='This file came from a disc\'s compressed copy, so it is for viewing and extracting only. Open an uncompressed BUST2.BIN to export.';
 const RECORD_MSG='This roster record stores addresses that fit only the disc it came from, so it is for viewing only. Open an uncompressed BUST2.BIN to export it.';
 // Why the selection may not leave the page, or '' when it may.
 const blockedReason=()=>!expandedArchive?'':stack.length===1?EXPANDED_MSG:P.isRosterRecord(stack[1].data)?RECORD_MSG:'';
 const labels={package:'Complete native package',model:'3D model & skeleton',animation:'Skeletal animation',camera:'Camera / path data',commands:'Commands / move data',stage:'Stage package',texture:'Texture / palette',sound:'Sound bank',code:'Executable code',data:'Other native data'};
 for(const kind of P.kinds){const opt=document.createElement('option');opt.value=kind;opt.textContent=labels[kind];$('kind').append(opt);}
 const current=()=>stack.at(-1);
 const fmt=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(2)+' MiB';
 function status(s,error=false){$('status').textContent=s;$('status').classList.toggle('error',error);}
 function download(bytes,name,type='application/octet-stream'){const url=URL.createObjectURL(new Blob([bytes],{type})),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}
 function button(label,fn){const b=document.createElement('button');b.textContent=label;b.onclick=fn;return b;}
 function controls(){const c=current(),yes=!!c&&!busy,blocked=blockedReason();$('package').disabled=$('extract').disabled=!yes||!!blocked;$('package').title=$('extract').title=blocked;$('back').disabled=busy||stack.length<=1;$('decode').disabled=!yes||!P.identify(c.data).compression;$('package').textContent='Download '+P.extensions[$('game').value]+' package';$('sourceFile').disabled=busy;}
 async function action(fn){if(busy)return;busy=true;controls();try{await fn();}catch(e){status(e.message,true);}finally{busy=false;controls();}}
 function render(){
  const c=current();if(!c){controls();return;}const info=P.identify(c.data);$('kind').value=c.kind||info.kind;$('sourceSummary').replaceChildren();
  const title=document.createElement('strong');title.textContent=source.name;$('sourceSummary').append(title,document.createTextNode(c.path+' · '+fmt(c.data.length)),document.createElement('br'),document.createTextNode(info.label));
  if(openedPackage){$('sourceSummary').append(document.createElement('br'),document.createTextNode('Opened package: payload checksum verified.'));}
  let entries=null;try{entries=P.directory(c.data);}catch(e){status('Archive inspection: '+e.message,true);}
  $('archive').replaceChildren();if(entries){const pages=Math.ceil(entries.length/30);page=Math.min(page,pages-1);const head=document.createElement('p');head.className='small';head.textContent=entries.length+' entries · select a row to inspect or package it.';$('archive').append(head);
   for(const e of entries.slice(page*30,page*30+30)){const unused=e.size===0,label=unused?'Unused':P.identify(e.data).label,b=button('',unused?null:()=>{if(stack.length>=16){status('Maximum archive depth reached.',true);return;}stack.push({data:e.data,path:(c.path==='/'?'':c.path)+'/'+e.index,transforms:[...c.transforms],kind:null});page=0;$('name').value=P.safeName(source.name.replace(/\.[^.]+$/,''))+'_entry'+e.index;render();status(blockedReason()||'Selected '+current().path);});
    b.disabled=unused;b.setAttribute('aria-label',(unused?'Entry ':'Inspect entry ')+e.index+': '+label);for(const [text,cls] of [[String(e.index),''],[label,'entry-type'],[fmt(e.size),'entry-size']]){const span=document.createElement('span');span.textContent=text;span.className=cls;b.append(span);}$('archive').append(b);}
   if(pages>1){const pager=document.createElement('div');pager.className='archive-pages';const prev=button('← Previous',()=>{page--;render();}),next=button('Next →',()=>{page++;render();});prev.disabled=page===0;next.disabled=page>=pages-1;pager.append(prev,document.createTextNode((page+1)+' / '+pages),next);$('archive').append(pager);}
  }controls();
 }
 $('sourceFile').onchange=()=>action(async()=>{
  const file=$('sourceFile').files[0];if(!file)return;if(file.size>P.MAX)throw Error('Choose a file no larger than 256 MiB.');
  const raw=new Uint8Array(await file.arrayBuffer());let pkg=null,data=raw,expanded=false;
  if(P.isPackage(raw))pkg=await P.unpack(raw);
  else if(P.isCompressedArchive(raw)){if(!window.LocalBust2)throw Error('The compressed BUST2.BIN reader did not load.');status('Expanding compressed '+file.name+'…');const archive=await window.LocalBust2.open(raw);if(archive.compressed){data=await window.LocalBust2.expand(archive);expanded=true;}}
  const hash=await P.sha256(raw);source=file;sourceHash=hash;openedPackage=pkg;expandedArchive=expanded;page=0;
  if(pkg&&P.isMod&&P.isMod(pkg.manifest)){const m=pkg.manifest;openedPackage=null;$('game').value=m.game;$('name').value=m.name;
   $('dependencies').value=m.changes.map(c=>c.label+' -> '+(c.kind==='song'?'song track '+c.track:c.targets.map(t=>'/'+t.row+(t.member!=null?'/'+t.member:'')).join(', '))).join('\n');
   stack=[{data:pkg.payload,path:'/',transforms:[],kind:'package'}];render();
   status('Mod file opened: '+m.changes.length+' change(s), every checksum verified. The list shows each change and its target; apply it in the Mod Builder.');return;}
  if(pkg){const m=pkg.manifest;$('game').value=m.game;$('name').value=m.name;$('dependencies').value=m.dependencies.join('\n');stack=[{data:pkg.payload,path:m.source.path,transforms:m.source.transforms||[],kind:m.kind}];}
  else{if(/\.bust$/i.test(file.name))$('game').value='bag1';if(/\.bust3$/i.test(file.name)||P.identify(data).label.startsWith('DS2001'))$('game').value='ds2001';if(/BUST2\.BIN$/i.test(file.name)||expanded)$('game').value='bag2';$('name').value=P.safeName(file.name.replace(/\.[^.]+$/,''));$('dependencies').value='';stack=[{data,path:'/',transforms:[],kind:null}];}
  render();status(pkg?'Package opened. Native payload integrity verified.':expanded?EXPANDED_MSG:'Source ready. Select an archive entry or package the complete file.');
 });
 $('back').onclick=()=>{stack.pop();page=0;render();status('Selected '+current().path);};
 $('decode').onclick=()=>action(async()=>{const c=current(),info=P.identify(c.data),data=P.decompress(c.data);if(stack.length>=16)throw Error('Maximum archive depth reached.');stack.push({data,path:c.path+'/decoded',transforms:[...c.transforms,{at:c.path,method:info.compression}],kind:null});page=0;render();status('Decompressed for inspection. The original source is unchanged.');});
 $('game').onchange=controls;
 $('package').onclick=()=>action(async()=>{if(blockedReason())throw Error(blockedReason());const c=current(),deps=$('dependencies').value.split('\n').map(x=>x.trim()).filter(Boolean);const m=openedPackage?.manifest;
  const packed=await P.pack(c.data,{game:$('game').value,kind:$('kind').value,name:$('name').value.trim(),filename:m?.source.filename||source.name,path:c.path,archiveHash:m?.source.archive_sha256||sourceHash,transforms:c.transforms,dependencies:deps});
  download(packed.bytes,packed.filename);status('Saved '+packed.filename+' · '+fmt(c.data.length)+' native bytes · SHA-256 recorded.');});
 // Hand the selected data to the BUST2.BIN builder (build-queue.js): same package as "Download", queued instead.
 if(window.BuildQueue){
  BuildQueue.banner('This tool opens game archives and wraps any piece as a .bust2 package. Send a package to the BUST2.BIN builder to put it back into BUST2.BIN with the other tools\' changes.');
  const send=BuildQueue.button($('package'),'Send to the BUST2.BIN builder',async()=>{if(blockedReason())throw Error(blockedReason());const c=current();if(!c)throw Error('Choose a file first.');if($('game').value!=='bag2')throw Error('Only Bust a Groove 2 packages go into BUST2.BIN.');
   const deps=$('dependencies').value.split('\n').map(x=>x.trim()).filter(Boolean),m=openedPackage?.manifest;
   const packed=await P.pack(c.data,{game:'bag2',kind:$('kind').value,name:$('name').value.trim(),filename:m?.source.filename||source.name,path:c.path,archiveHash:m?.source.archive_sha256||sourceHash,transforms:c.transforms,dependencies:deps});
   return {tool:'Asset Studio',kind:'package',label:'Asset Studio: '+packed.filename,bytes:packed.bytes,data:{path:c.path}};},(msg,err)=>status(msg,err));
  const sync=()=>{if(send)send.disabled=$('package').disabled;};new MutationObserver(sync).observe($('package'),{attributes:true,attributeFilter:['disabled']});sync();
 }
 $('extract').onclick=()=>{if(blockedReason()){status(blockedReason(),true);return;}const c=current(),m=openedPackage?.manifest;const filename=stack.length===1?(m?.source.path==='/'?m.source.filename:openedPackage?P.safeName(m.name)+'.native.bin':source.name):P.safeName($('name').value)+'.native.bin';download(c.data,filename);status('Extracted '+filename+'. Bytes match the selected payload.');};
 controls();
})();
