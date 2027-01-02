/* New CE tooling. Lettering Studio colors from the user's own BUST2.BIN. The public copy of the page has neutral grey
   palettes (FONT.neutral_palettes, set by scripts/build_public.py); a copy with the game palettes needs none of this. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;else{root.LetteringPalette=api;api.start();}
})(globalThis,function(){
'use strict';
// The textures whose first palette line the presets use: archive row, member, and where the game puts the palette in
// video memory, which is checked so that a different file is refused instead of giving wrong colors.
const SOURCES={
 select:{row:51,member:4,x:960,y:175},
 options:{row:11,member:1,x:528,y:339}
};

function paletteOf(row,source){
 const v=new DataView(row.buffer,row.byteOffset,row.byteLength),fail=()=>{throw Error('The lettering textures are not where this tool expects them, so the colors were not changed. Open a USA or Community Edition game disc (.bin).');};
 if(row.byteLength<8||v.getUint32(0,true)!==0x5F534644||source.member>=v.getUint32(4,true)||row.byteLength<16+8*source.member)fail();
 const at=v.getUint32(8+8*source.member,true),size=v.getUint32(12+8*source.member,true);
 if(size<52||at+size>row.byteLength)fail();
 if(v.getUint32(at,true)!==16||v.getUint32(at+4,true)!==8)fail();
 if(v.getUint16(at+12,true)!==source.x||v.getUint16(at+14,true)!==source.y||v.getUint16(at+16,true)!==16)fail();
 return Array.from({length:16},(_,i)=>v.getUint16(at+20+2*i,true));
}

async function read(file,reader){
 const archive=await reader.open(file),out={};
 for(const [name,source] of Object.entries(SOURCES)){
  if(source.row>=archive.entries.length)throw Error('This archive is too small to be BUST2.BIN from the game.');
  out[name]=paletteOf(await archive.read(source.row),source);
 }
 return out;
}

function start(){
 if(typeof FONT==='undefined'||!FONT.neutral_palettes||!globalThis.LocalBust2)return;
 const help=document.getElementById('paletteHelp');
 if(!help)return;
 const box=document.createElement('div');
 box.innerHTML='<label for="ownPalette">Game colors</label><input id="ownPalette" type="file" accept=".bin,.cue,.iso,.img" multiple><p id="ownPaletteStatus" class="muted small" role="status">This site has no game colors, so the palettes are neutral greys. Open your game disc (.bin) to use the real ones. The file stays in this browser. Until then, a game texture saved with its palette will be grey in the game.</p>';
 help.insertAdjacentElement('afterend',box);
 const status=document.getElementById('ownPaletteStatus');
 let fileId=null,pickSeq=0;
 // A view-only disc (disc-access.js) keeps the colors as they are and nothing can be sent while it is open.
 function lockedBy(archive,exe){
  const DA=globalThis.DiscAccess;
  if(!DA)return '';
  const access=DA.use(DA.of({archive,exe}));
  const send=typeof document.querySelector==='function'?document.querySelector('.send-build'):null;
  if(send){send.disabled=!access.editable;send.title=access.reason;}
  return access.editable?'':access.reason+' The lettering colors stay as they were.';
 }
 async function applyRecord(rec){
  if(!rec||!rec.bytes)return;
  const seq=++pickSeq;
  const label=rec.from||rec.name||'BUST2.BIN';
  status.textContent='Reading '+label+'…';
  const locked=lockedBy(rec.bytes,rec.exe||null);
  if(locked){fileId=rec.id||null;status.textContent=locked;return;}
  try{
   const palettes=await read(rec.bytes,globalThis.LocalBust2);
   if(seq!==pickSeq)return;
   Object.assign(FONT.palettes,palettes);
   fileId=rec.id||null;
   status.textContent='Using the game colors from '+label+'.';
   globalThis.BAG2Studio.render();
  }catch(error){if(seq===pickSeq)status.textContent=error.message;}
 }
 async function loadFiles(files){
  if(!files||!files.length)return;
  const seq=++pickSeq;
  status.textContent='Reading '+files.map(f=>f.name).join(' and ')+'…';
  try{
   if(!globalThis.GameFile||typeof GameFile.readPicked!=='function')throw Error('The game disc reader did not load.');
   const picked=await GameFile.readPicked(files,msg=>{if(seq===pickSeq)status.textContent=msg;});
   if(seq!==pickSeq)return;
   const bytes=picked.archive.bytes,from=picked.disc?picked.disc.name:files[0].name,exe=picked.exe||null;
   const locked=lockedBy(bytes,exe);
   if(locked){status.textContent=locked;return;}
   const palettes=await read(bytes,globalThis.LocalBust2);
   if(seq!==pickSeq)return;
   Object.assign(FONT.palettes,palettes);
   status.textContent='Using the game colors from '+from+'.';
   globalThis.BAG2Studio.render();
   if(typeof GameFile.save==='function'){
    GameFile.save({name:'BUST2.BIN',from,bytes,exe,discSha:null}).then(id=>{if(seq===pickSeq)fileId=id||null;}).catch(()=>{});
   }
  }catch(error){if(seq===pickSeq)status.textContent=error.message;}
 }
 const ownPalette=document.getElementById('ownPalette');
 ownPalette.addEventListener('change',async e=>{
  const files=Array.from(e.target.files||[]);
  e.target.value='';
  if(!files.length)return;
  await loadFiles(files);
 });
 const gamesBar=globalThis.GameFilesBar&&typeof GameFilesBar.attach==='function'
  ?GameFilesBar.attach({
   input:ownPalette,
   container:document.getElementById('gameFilesBar'),
   load:files=>loadFiles(files),
   accepts:['bag2us','bag2ce'],
   onStatus:msg=>{status.textContent=msg;}
  })
  :null;
 if(globalThis.GameFile&&typeof GameFile.follow==='function'){
  GameFile.follow({current:()=>fileId,apply:rec=>applyRecord(rec)});
 }
 (async()=>{
  const seq=pickSeq;
  if(globalThis.GameFile&&typeof GameFile.load==='function'){
   try{
    const rec=await GameFile.load();
    if(pickSeq!==seq)return;
    if(rec){await applyRecord(rec);return;}
   }catch(e){}
   if(pickSeq!==seq)return;
  }
  if(gamesBar)await gamesBar.autoOpen();
 })();
}

return {SOURCES,paletteOf,read,start};
});
