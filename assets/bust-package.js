/* New CE tooling. Lossless native-asset wrappers; no game runtime code. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.BustPackage=api;})(globalThis,function(){
'use strict';
const MAGIC=new Uint8Array([66,85,83,84,80,75,71,0]);
const VERSION=1,HEADER=24,MAX=256*1024*1024,MAX_MANIFEST=256*1024;
const extensions={bag1:'.bust',bag2:'.bust2',ds2001:'.bust3'};
const kinds=['package','model','animation','camera','commands','stage','texture','sound','code','data'];
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
function bytes(v){if(v instanceof Uint8Array)return v;if(v instanceof ArrayBuffer)return new Uint8Array(v);throw Error('Expected binary data.');}
function magic(b){return String.fromCharCode(...b.subarray(0,4));}
function u32(b,o){if(o<0||o+4>b.length)throw Error('Truncated data.');return new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(o,true);}
function isPackage(input){const b=bytes(input);return b.length>=8&&MAGIC.every((x,i)=>b[i]===x);}
async function sha256(input){const digest=await globalThis.crypto.subtle.digest('SHA-256',bytes(input));return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');}
function validateManifest(m){
 if(!m||m.schema!=='bust-asset/v1'||!extensions[m.game]||!kinds.includes(m.kind))throw Error('Unsupported package schema, game, or asset type.');
 if(typeof m.name!=='string'||!m.name.trim()||m.name.length>200)throw Error('Give the asset a name of 1–200 characters.');
 if(!m.payload||!Number.isSafeInteger(m.payload.bytes)||m.payload.bytes<0||m.payload.bytes>MAX||!/^[a-f0-9]{64}$/.test(m.payload.sha256))throw Error('Invalid payload description.');
 if(!m.source||typeof m.source.filename!=='string'||m.source.filename.length>2000||typeof m.source.path!=='string'||m.source.path.length>4000)throw Error('Missing or invalid source provenance.');
 if(m.representation==='converted'){const c=m.conversion;if(!c||typeof c.to!=='string'||!c.to||typeof c.tool!=='string'||!c.tool)throw Error('A converted package must say what it was converted to and by which tool.');}
 else if(m.representation!=='native')throw Error('Unsupported payload representation.');
 if(m.source.archive_sha256!==null&&!/^[a-f0-9]{64}$/.test(m.source.archive_sha256))throw Error('Invalid source checksum.');
 if(!Array.isArray(m.source.transforms)||m.source.transforms.length>16||m.source.transforms.some(t=>!t||typeof t.at!=='string'||t.at.length>4000||!['bpe','lzss'].includes(t.method)))throw Error('Invalid source transform history.');
 if(!Array.isArray(m.dependencies)||m.dependencies.length>256||m.dependencies.some(x=>typeof x!=='string'||x.length>500))throw Error('Invalid dependency references.');
}
async function pack(input,meta){
 const payload=bytes(input);if(payload.length>MAX)throw Error('The size limit is 256 MiB.');
 const manifest={schema:'bust-asset/v1',game:meta.game,kind:meta.kind,name:meta.name,
  source:{filename:meta.filename||'asset.bin',path:meta.path||'/',archive_sha256:meta.archiveHash||null,transforms:meta.transforms||[]},
  dependencies:meta.dependencies||[],payload:{bytes:payload.length,sha256:await sha256(payload)},
  representation:meta.conversion?'converted':'native',compatibility:'Requires a target-game importer; wrapping does not convert game formats.'};
 if(meta.conversion)manifest.conversion=meta.conversion;
 validateManifest(manifest);const json=enc.encode(JSON.stringify(manifest));if(json.length>MAX_MANIFEST)throw Error('Metadata is too large.');
 const out=new Uint8Array(HEADER+json.length+payload.length),v=new DataView(out.buffer);out.set(MAGIC);v.setUint16(8,VERSION,true);v.setUint16(10,0,true);v.setUint32(12,json.length,true);v.setUint32(16,payload.length,true);v.setUint32(20,0,true);out.set(json,HEADER);out.set(payload,HEADER+json.length);
 return {bytes:out,manifest,filename:safeName(meta.name)+'.'+meta.kind+extensions[meta.game]};
}
/* Mod files (schema bust-mod/v1, kind "mod"): the same container holding a set of changes. The payload is
   every change's native bytes back to back (4-byte aligned); manifest.changes[] records each change's
   target, offset, size and SHA-256 inside the payload. Archive changes name archive rows/members;
   song changes name a track and carry audio; any extra fields (labels, viewer move edits) are kept. */
const MOD_SCHEMA='bust-mod/v1',CHANGE_KINDS=['archive','song'];
function validateMod(m,payloadLength){
 if(!m||m.schema!==MOD_SCHEMA||!extensions[m.game]||m.kind!=='mod')throw Error('Unsupported mod schema or game.');
 if(typeof m.name!=='string'||!m.name.trim()||m.name.length>200)throw Error('Give the mod a name of 1–200 characters.');
 if(!m.payload||!Number.isSafeInteger(m.payload.bytes)||m.payload.bytes!==payloadLength||!/^[a-f0-9]{64}$/.test(m.payload.sha256))throw Error('Invalid mod payload description.');
 if(!Array.isArray(m.changes)||m.changes.length>4096)throw Error('Invalid change list.');
 for(const c of m.changes){
  if(!c||!CHANGE_KINDS.includes(c.kind)||typeof c.label!=='string'||!Number.isSafeInteger(c.offset)||!Number.isSafeInteger(c.size)||c.offset<0||c.size<0||c.offset+c.size>payloadLength||!/^[a-f0-9]{64}$/.test(c.sha256))throw Error('Invalid change record'+(c&&c.label?': '+c.label:'')+'.');
  if(c.kind==='archive'&&(!Array.isArray(c.targets)||!c.targets.length||c.targets.some(t=>!Number.isSafeInteger(t.row)||t.row<0||!(t.member===null||Number.isSafeInteger(t.member)))))throw Error('Invalid archive targets: '+c.label+'.');
  if(c.kind==='song'&&!Number.isSafeInteger(c.track))throw Error('Invalid song track: '+c.label+'.');
 }
}
async function packMod(changes,meta){
 // changes: [{ kind:'archive', label, bytes, targets:[{row,member}], ...extra } | { kind:'song', label, bytes, track, format, ...extra }]
 let size=0;const placed=changes.map(c=>{const b=bytes(c.bytes);size=(size+3)&~3;const at=size;size+=b.length;return [c,b,at];});
 if(size>MAX)throw Error('The size limit is 256 MiB.');
 const payload=new Uint8Array(size),records=[];
 for(const [c,b,at] of placed){payload.set(b,at);const {bytes:_,...rest}=c;records.push({...rest,offset:at,size:b.length,sha256:await sha256(b)});}
 const manifest={schema:MOD_SCHEMA,game:meta.game||'bag2',kind:'mod',name:meta.name||'Untitled mod',created:meta.created||new Date().toISOString(),
  tool:meta.tool||'',base:meta.base||null,result:meta.result||null,changes:records,extra:meta.extra||{},
  payload:{bytes:payload.length,sha256:await sha256(payload)},representation:'native',
  compatibility:'A set of native replacements for one game archive; applied by the BAG2 CE Mod Builder or the CE build.'};
 validateMod(manifest,payload.length);const json=enc.encode(JSON.stringify(manifest));if(json.length>MAX_MANIFEST)throw Error('Mod metadata is too large.');
 const out=new Uint8Array(HEADER+json.length+payload.length),v=new DataView(out.buffer);out.set(MAGIC);v.setUint16(8,VERSION,true);v.setUint32(12,json.length,true);v.setUint32(16,payload.length,true);out.set(json,HEADER);out.set(payload,HEADER+json.length);
 return {bytes:out,manifest,filename:safeName(manifest.name)+'.mod'+extensions[manifest.game]};
}
function modChanges(result){return result.manifest.changes.map(c=>({...c,bytes:result.payload.subarray(c.offset,c.offset+c.size)}));}
async function unpack(input){
 const b=bytes(input);if(b.length<HEADER||!isPackage(b))throw Error('This is not a BUST asset package.');const v=new DataView(b.buffer,b.byteOffset,b.length);
 if(v.getUint16(8,true)!==VERSION)throw Error('Unsupported package version.');
 if(v.getUint16(10,true)!==0||v.getUint32(20,true)!==0)throw Error('Unsupported package flags.');
 const j=v.getUint32(12,true),p=v.getUint32(16,true);if(j>MAX_MANIFEST||p>MAX||HEADER+j+p!==b.length)throw Error('Package sizes do not match the file.');
 let manifest;try{manifest=JSON.parse(dec.decode(b.subarray(HEADER,HEADER+j)));}catch{throw Error('Invalid package metadata.');}
 if(manifest&&manifest.schema===MOD_SCHEMA)validateMod(manifest,p);else validateManifest(manifest);
 if(manifest.payload.bytes!==p)throw Error('Payload length does not match metadata.');const payload=b.subarray(HEADER+j);
 if(await sha256(payload)!==manifest.payload.sha256)throw Error('Payload checksum failed. The asset is damaged or changed.');
 if(manifest.schema===MOD_SCHEMA)for(const c of manifest.changes)if(await sha256(payload.subarray(c.offset,c.offset+c.size))!==c.sha256)throw Error('Change "'+c.label+'" failed its checksum.');
 return {manifest,payload};
}
function safeName(s){return String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'').slice(0,120)||'asset';}
// A CE disc stores BUST2.BIN with compressed rows: bit 31 of a row's size.
function isCompressedArchive(input){
 const b=bytes(input);if(b.length<8||magic(b)!=='DF2_')return false;
 const n=u32(b,4);if(!n||n>65536||8+8*n>b.length)return false;
 for(let i=0;i<n;i++)if(u32(b,12+8*i)>=0x80000000)return true;
 return false;
}
// A CE roster record: a header (20 bytes with the block counts for the two sides at 8 and 10, or since Build 74
// 68 bytes with the counts at 6 and 8), then blocks of
// {u32 RAM address, u16 length, data}, each padded to 4 bytes. It stores archive row addresses, so a record from a
// disc's compressed copy fits only that disc. It has no magic number: every block has to parse, up to the padding.
function isRosterRecord(input){
 const b=bytes(input);return recordFits(b,20,8,10)||recordFits(b,68,6,8);
}
function recordFits(b,header,first,second){
 if(b.length<header+8)return false;
 const u16=o=>b[o]|b[o+1]<<8,n=u16(first)+u16(second);if(!n)return false;let p=header;
 for(let i=0;i<n;i++){
  if(p+6>b.length)return false;const dest=u32(b,p),end=p+6+u16(p+4);
  if(dest<0x80010000||dest>=0x80200000||end>b.length)return false;p=end+3&~3;
 }
 return b.subarray(p).every(x=>x===0);
}
function directory(input){
 const b=bytes(input),m=magic(b);if(!['DF2_','DFS_','DFS\0'].includes(m))return null;
 const n=u32(b,4);if(!n||n>65536||8+8*n>b.length)throw Error('Invalid archive directory.');const entries=[];
 for(let i=0;i<n;i++){const offset=u32(b,8+i*8),size=u32(b,12+i*8);if(offset===0&&size===0){entries.push({index:i,offset:0,size:0,data:new Uint8Array(0)});continue;}if(offset<8+8*n||offset+size>b.length)throw Error('Archive entry '+i+' is outside its data range.');entries.push({index:i,offset,size,data:b.subarray(offset,offset+size)});}
 return entries;
}
function identify(input){
 const b=bytes(input),m=magic(b);if(isPackage(b))return {label:'BUST asset package',kind:'package'};
 if(['DF2_','DFS_','DFS\0'].includes(m))return {label:m==='DF2_'?'BAG2 archive':m==='DFS\0'?'DS2001 DFS archive':'BAG1 / BAG2 DFS archive',kind:'package'};
 if(m==='BPE_')return {label:'BPE compressed package',kind:'package',compression:'bpe'};
 if(m==='DFS\x01')return {label:'DS2001 compressed DFS',kind:'package',compression:'lzss'};
 if(m==='DBI_')return {label:'MIPS code overlay',kind:'code'};
 if(m==='SEDT'||m==='pBAV'||m==='VAGp')return {label:'Sound bank / sample data',kind:'sound'};
 if(b.length>=8&&u32(b,0)===16&&[0,1,2,3,8,9].includes(u32(b,4)))return {label:'TIM texture / palette',kind:'texture'};
 if(['MDL\0','MDL '].includes(m))return {label:'DS2001 model (signature)',kind:'model'};
 if(m.startsWith('ANM'))return {label:'DS2001 animation (signature)',kind:'animation'};
 if(m==='CMSP')return {label:'DS2001 camera paths',kind:'camera'};
 if(b.length>=20){const n=u32(b,0);if(n>0&&n<=1000&&4+16*n<=b.length&&u32(b,4)===0xffffffff)return {label:'Possible PS1 model · verify source',kind:'model'};}
 return {label:'Native data · choose its asset type',kind:'data'};
}
function decompress(input){const b=bytes(input),m=magic(b);if(m==='BPE_')return bpe(b);if(m==='DFS\x01')return lzss(b);throw Error('No supported compression header.');}
function bpe(b){
 if(b.length<8)throw Error('Truncated BPE header.');const total=new DataView(b.buffer,b.byteOffset,b.length).getUint32(4,false);if(total<8||total>b.length)throw Error('Invalid BPE size.');
 let p=8,len=0,out=new Uint8Array(65536),fuel=0;
 const read=()=>{if(p>=total)throw Error('Truncated BPE stream.');return b[p++];};
 const emit=x=>{if(len>=MAX)throw Error('Decompressed data exceeds 256 MiB.');if(len===out.length){const grown=new Uint8Array(Math.min(MAX,out.length*2));grown.set(out);out=grown;}out[len++]=x;};
 while(p<total){const left=Uint8Array.from({length:256},(_,i)=>i),right=new Uint8Array(256);let c=0;
  while(c<256){let count=read();if(count>127){c+=count-127;count=0;}if(c>256)throw Error('Invalid BPE dictionary.');if(c===256)break;
   for(let i=0;i<=count;i++){if(c>=256)throw Error('Invalid BPE dictionary.');left[c]=read();if(c!==left[c])right[c]=read();c++;}}
  const size=read()*256+read(),end=p+size;if(end>total)throw Error('Invalid BPE block size.');const stack=[];
  while(p<end||stack.length){if(++fuel>MAX*4)throw Error('BPE stream is cyclic or exceeds limits.');const x=stack.length?stack.pop():b[p++];if(x===left[x])emit(x);else{if(stack.length>65536)throw Error('BPE dictionary cycle.');stack.push(right[x],left[x]);}}
 }
 return out.slice(0,len);
}
function lzss(b){
 const size=u32(b,4),packed=u32(b,8);if(size>MAX||packed<12||packed>b.length)throw Error('Invalid compressed DFS sizes.');let p=12,o=0,r=0xfee;const ring=new Uint8Array(4096),out=new Uint8Array(size);
 const read=()=>{if(p>=packed)throw Error('Truncated LZSS data.');return b[p++];};
 const emit=x=>{if(o>=size)throw Error('LZSS output exceeds declared size.');out[o++]=x;ring[r]=x;r=(r+1)&4095;};
 while(o<size){const flags=read();for(let bit=0;bit<8&&o<size;bit++){if(flags&(1<<bit))emit(read());else{const lo=read(),hi=read(),at=lo|((hi&240)<<4),n=(hi&15)+3;for(let k=0;k<n;k++)emit(ring[(at+k)&4095]);}}}
 return out;
}
return {VERSION,MAX,HEADER,extensions,kinds,pack,unpack,isPackage,sha256,safeName,directory,isCompressedArchive,isRosterRecord,identify,decompress,MOD_SCHEMA,packMod,modChanges,isMod:m=>!!m&&m.schema===MOD_SCHEMA};
});
