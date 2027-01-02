/* New CE tooling. Local BUST2.BIN reader using Blob.slice; no network or storage. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;else root.LocalBust2=api;
})(globalThis,function(){
'use strict';
const MAX_ENTRIES=65536,COMPRESSED=0x80000000,LZB1_MAGIC=0x31425A4C,LZB2_MAGIC=0x32425A4C,LZB_HEADER=12;
function isBlobLike(v){
 if(typeof Blob==='function'&&v instanceof Blob)return true;
 return !!v&&typeof v==='object'&&!(v instanceof ArrayBuffer)&&!ArrayBuffer.isView(v)&&typeof v.size==='number'&&typeof v.slice==='function';
}
async function readSlice(blob,start,end){
 const ab=await blob.slice(start,end).arrayBuffer();
 return new Uint8Array(ab);
}
function checkHeader(head,totalSize){
 if(totalSize===0)throw Error('The selected file is empty.');
 if(totalSize<8||head.length<8)throw Error('This file is too short to be a BUST2.BIN archive.');
 const m=String.fromCharCode(head[0],head[1],head[2],head[3]);
 if(m!=='DF2_')throw Error('This file is not a BUST2.BIN archive.');
 const n=new DataView(head.buffer,head.byteOffset,8).getUint32(4,true);
 if(!n||n>MAX_ENTRIES)throw Error('This file is not a valid BUST2.BIN archive (invalid directory entry count).');
 const headerSize=8+8*n;
 if(headerSize>totalSize)throw Error('This BUST2.BIN archive is truncated: the file ends before its directory finishes.');
 return headerSize;
}
function parseDirectory(header,totalSize){
 const v=new DataView(header.buffer,header.byteOffset,header.byteLength);
 const n=v.getUint32(4,true),headerSize=8+8*n,entries=[];
 for(let i=0;i<n;i++){
  const offset=v.getUint32(8+i*8,true),rawSize=v.getUint32(12+i*8,true);
  if(offset===0&&rawSize===0){
   entries.push({index:i,offset:0,size:0,compressed:false,empty:true});
   continue;
  }
  const compressed=(rawSize&COMPRESSED)!==0;
  const size=(rawSize&0x7fffffff)>>>0;
  const empty=!compressed&&size===0;
  if(compressed){
   if(offset<headerSize||offset>=totalSize)throw Error('Archive entry '+i+' is outside its data range.');
  }else if(offset<headerSize||offset+size>totalSize){
   throw Error('Archive entry '+i+' is outside its data range.');
  }
  entries.push({index:i,offset,size,compressed,empty});
 }
 return entries;
}
function decodeLzb1(stored,paddedSize,decodedSize,index,raw,stream,end){
 const outBuf=new Uint8Array(paddedSize);
 if(raw)outBuf.set(stored.subarray(LZB_HEADER,end),0);
 let i=end+stream,out=paddedSize;
 while(i>end){
  i--;
  let ctl=stored[i];
  for(let bit=0;bit<8;bit++){
   if(i<=end)break;
   if((ctl&1)===0){
    if(out<=raw)throw Error('Entry '+index+' has corrupt LZB data (literal writes past raw prefix).');
    i--;out--;outBuf[out]=stored[i];
   }else{
    if(i-2<end)throw Error('Entry '+index+' has corrupt LZB data (truncated match token).');
    const a=stored[i-1],b=stored[i-2];i-=2;
    let ln=(a&15)+3;
    const dist=(((a&0xf0)<<4)|b)+1;
    if((a&15)===15){
     if(i<=end)throw Error('Entry '+index+' has corrupt LZB data (truncated extended match length).');
     i--;ln=18+stored[i];
    }
    if(out-ln<raw)throw Error('Entry '+index+' has corrupt LZB data (match writes past raw prefix).');
    if(out-1+dist>=paddedSize)throw Error('Entry '+index+' has corrupt LZB data (match distance out of bounds).');
    for(let k=0;k<ln;k++){out--;outBuf[out]=outBuf[out+dist];}
   }
   ctl>>>=1;
  }
 }
 if(out!==raw)throw Error('Entry '+index+' has corrupt LZB data (decoded length mismatch).');
 return decodedSize===paddedSize?outBuf:outBuf.slice(0,decodedSize);
}
function decodeLzb2(stored,paddedSize,decodedSize,index,raw,stream,end){
 const total=end+stream;
 const buf=new Uint8Array(Math.max(paddedSize,total));
 buf.set(stored.subarray(0,total),0);
 if(raw)buf.set(stored.subarray(LZB_HEADER,end),0);
 let i=total,bits=0,out=paddedSize,off=1,nxt=0;
 function bit(){
  if(bits<2){
   if(i<=end)throw Error('Entry '+index+' has corrupt LZB2 data (truncated bit stream).');
   bits=buf[--i]|0x100;
  }
  const b=bits&1;
  bits>>>=1;
  return b;
 }
 function gamma(max){
  let v=1;
  while(!bit()){
   v=v*2+bit();
   if(v>max)throw Error('Entry '+index+' has corrupt LZB2 data (gamma value out of range).');
  }
  return v;
 }
 for(;;){
  if(nxt===0){
   const n=gamma(paddedSize);
   if(i-n<end)throw Error('Entry '+index+' has corrupt LZB2 data (truncated literal run).');
   if(out-n<raw)throw Error('Entry '+index+' has corrupt LZB2 data (literal writes past raw prefix).');
   buf.copyWithin(out-n,i-n,i);
   i-=n;
   out-=n;
  }else{
   let n;
   if(nxt===1){
    n=gamma(paddedSize);
   }else{
    const hi=gamma(paddedSize>0?((paddedSize-1)>>>8)+1:0);
    if(i<=end)throw Error('Entry '+index+' has corrupt LZB2 data (truncated match offset).');
    off=(hi-1)*256+buf[--i]+1;
    n=gamma(paddedSize)+1;
   }
   if(out-n<raw)throw Error('Entry '+index+' has corrupt LZB2 data (match writes past raw prefix).');
   if(out-1+off>=paddedSize)throw Error('Entry '+index+' has corrupt LZB2 data (match offset out of bounds).');
   for(let k=0;k<n;k++){out--;buf[out]=buf[out+off];}
  }
  if(out===raw)return decodedSize===buf.length?buf:buf.slice(0,decodedSize);
  nxt=bit()?2:(nxt===0?1:0);
 }
}
function decodeLzb(stored,paddedSize,decodedSize,index){
 if(stored.length<LZB_HEADER)throw Error('Entry '+index+' has a truncated LZB header.');
 const v=new DataView(stored.buffer,stored.byteOffset,stored.byteLength);
 const magic=v.getUint32(0,true);
 if(magic!==LZB1_MAGIC&&magic!==LZB2_MAGIC)throw Error('Entry '+index+' is not a valid LZB row (bad magic).');
 const raw=v.getUint32(4,true),stream=v.getUint32(8,true),end=LZB_HEADER+raw;
 if(raw>paddedSize)throw Error('Entry '+index+' has corrupt LZB data (raw prefix exceeds decoded size).');
 if(end+stream>stored.length)throw Error('Entry '+index+' has a truncated LZB stream.');
 return magic===LZB2_MAGIC?decodeLzb2(stored,paddedSize,decodedSize,index,raw,stream,end):decodeLzb1(stored,paddedSize,decodedSize,index,raw,stream,end);
}
async function open(source){
 let bytes=null,blob=null,size=0;
 if(source instanceof Uint8Array){bytes=source;size=source.byteLength;}
 else if(source instanceof ArrayBuffer){bytes=new Uint8Array(source);size=bytes.byteLength;}
 else if(isBlobLike(source)){blob=source;size=source.size;}
 else throw Error('Expected a Blob, File, ArrayBuffer, or Uint8Array.');
 if(!Number.isSafeInteger(size)||size<0)throw Error('Invalid file size.');
 if(size===0)throw Error('The selected file is empty.');
 if(size<8)throw Error('This file is too short to be a BUST2.BIN archive.');
 let header;
 if(blob){
  const head=await readSlice(blob,0,8);
  const headerSize=checkHeader(head,size);
  header=new Uint8Array(headerSize);
  header.set(head,0);
  const table=await readSlice(blob,8,headerSize);
  if(table.length!==headerSize-8)throw Error('This BUST2.BIN archive is truncated: the file ends before its directory finishes.');
  header.set(table,8);
 }else{
  const headerSize=checkHeader(bytes.subarray(0,8),size);
  header=bytes.subarray(0,headerSize);
 }
 const entries=parseDirectory(header,size);
 const compressed=entries.some(e=>e.compressed);
 async function read(index){
  if(!Number.isInteger(index)||index<0||index>=entries.length)throw Error('Entry index '+index+' is out of range (0\u2013'+(entries.length-1)+').');
  const entry=entries[index];
  if(entry.empty)return new Uint8Array(0);
  if(entry.compressed){
   const paddedSize=Math.ceil(entry.size/16)*16;
   const span=Math.ceil(entry.size/2048)*2048;
   const end=Math.min(size,entry.offset+span);
   if(blob){
    const stored=await readSlice(blob,entry.offset,end);
    if(stored.length!==end-entry.offset)throw Error('This BUST2.BIN archive is truncated while reading entry '+index+'.');
    return decodeLzb(stored,paddedSize,entry.size,index);
   }
   return decodeLzb(bytes.subarray(entry.offset,end),paddedSize,entry.size,index);
  }
  if(blob){
   const out=await readSlice(blob,entry.offset,entry.offset+entry.size);
   if(out.length!==entry.size)throw Error('This BUST2.BIN archive is truncated while reading entry '+index+'.');
   return out;
  }
  return bytes.slice(entry.offset,entry.offset+entry.size);
 }
 return {size,entries,compressed,read};
}
async function expand(archive){
 if(!archive||!Array.isArray(archive.entries)||typeof archive.read!=='function')throw Error('Expected an opened BUST2.BIN archive.');
 const entries=archive.entries,n=entries.length,headerSize=8+8*n;
 const align=x=>Math.ceil(x/2048)*2048;
 let total=align(headerSize);
 const offsets=new Array(n);
 for(let i=0;i<n;i++){
  const e=entries[i];
  if(e.empty||e.size===0){offsets[i]=0;continue;}
  offsets[i]=total;
  total+=align(e.size);
 }
 const out=new Uint8Array(total);
 out[0]=68;out[1]=70;out[2]=50;out[3]=95;
 const v=new DataView(out.buffer);
 v.setUint32(4,n,true);
 for(let i=0;i<n;i++){
  const e=entries[i];
  if(e.empty||e.size===0){
   v.setUint32(8+i*8,0,true);
   v.setUint32(12+i*8,0,true);
   continue;
  }
  const data=await archive.read(e.index);
  if(data.length!==e.size)throw Error('Archive entry '+e.index+' decoded to unexpected length.');
  v.setUint32(8+i*8,offsets[i],true);
  v.setUint32(12+i*8,e.size,true);
  out.set(data,offsets[i]);
 }
 return out;
}
return {open,expand};
});
