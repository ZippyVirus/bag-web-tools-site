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
 const v=new DataView(row.buffer,row.byteOffset,row.byteLength),fail=()=>{throw Error('The lettering textures are not where this tool expects them, so the colors were not changed. Open BUST2.BIN from the USA version or a CE build.');};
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
 box.innerHTML='<label for="ownPalette">Game colors</label><input id="ownPalette" type="file" accept=".bin,.BIN"><p id="ownPaletteStatus" class="muted small" role="status">This site has no game colors, so the palettes are neutral greys. Open BUST2.BIN from your own disc to use the real ones. The file stays in this browser. Until then, a game texture saved with its palette will be grey in the game.</p>';
 help.insertAdjacentElement('afterend',box);
 const status=document.getElementById('ownPaletteStatus');
 document.getElementById('ownPalette').addEventListener('change',async e=>{
  const file=e.target.files[0];
  if(!file)return;
  status.textContent='Reading '+file.name+'…';
  try{
   Object.assign(FONT.palettes,await read(file,globalThis.LocalBust2));
   status.textContent='Using the game colors from '+file.name+'.';
   globalThis.BAG2Studio.render();
  }catch(error){status.textContent=error.message;}
 });
}

return {SOURCES,paletteOf,read,start};
});
