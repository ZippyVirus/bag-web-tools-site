/* Community Edition BUST2.BIN writer. Pure functions, no DOM, no dependencies. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;else root.CeArchiveSave=api;
})(globalThis,function(){
'use strict';

// Constants from tools/archive_dir.py (candidate-20261228b)
const RAM_ROWS=568;
const SLOT_START=0x8005FC98;
const SLOT_SIZE=0xFB0;
const DIR_START=SLOT_START+SLOT_SIZE-RAM_ROWS*4; // 0x80060368
const DIR_END=SLOT_START+SLOT_SIZE;              // 0x80060C48
const HEADER_ROOM=0x1000+((31832+2047)&~2047);   // 0x9000
const FILE_ROWS=Math.floor((HEADER_ROOM-8)/8);   // 4607
const COMPRESSED=0x80000000;
const MAX_ROW=0x7FFF0;
const MAX_SECTORS=0xFFFF;
const SECTOR=2048;

// PS-X EXE layout (0x800-byte header, loaded at 0x80010000)
const EXE_HEADER=0x800;
const EXE_LOAD=0x80010000;

// LZB1 / LZB2 header layout (local-bust2.js / lzb.h)
const LZB1_MAGIC=0x31425A4C;
const LZB2_MAGIC=0x32425A4C;
const LZB_HEADER=12;

// Constants from tools/roster.py and tools/third_costumes.py
const RECORD_FIRST_ROW=501;
const RECORD_ROWS=56;
const ROSTER_THIRD_FIRST=524; // 524 to 526: third costumes of added characters since Build 79 (ROSTER_THIRD_ROWS); empty before
// 527: custom costume slots (tools/variant_slots.py, since Build 78); empty before
const SLOT_WINDOW_LAST=535; // 528 to 535: filled in by the game while it runs
const THIRD_FIRST=536; // 536 and 537: VS screen pictures since Build 70 (VS_PORTRAIT_ROWS); empty before
const THIRD_LAST=548;
const FG_FIRST=549;
const FG_LAST=556;
const RECORD_HEADER_SIZE=20; // the shorter of the two headers, see recordHeader

// Constants from tools/xa_track_map.py BLOCKS['C'] and tools/song_charts.py chart_entry_words
const CHART_FOR_START=0x80048F50;
const CHART_FOR_END=0x80048FC0;
const MIPS_LUI_T5=0x3C0D;
const MIPS_ADDIU_T5=0x25AD;

function isLentRow(row){
 return (row>=ROSTER_THIRD_FIRST&&row<=SLOT_WINDOW_LAST)||(row>=THIRD_FIRST&&row<=THIRD_LAST)||(row>=FG_FIRST&&row<=FG_LAST);
}

function alignUp(value,align){
 return Math.ceil(value/align)*align;
}

function exeOffset(addr){
 return EXE_HEADER+(addr-EXE_LOAD);
}

function size16(size){
 return (size+15)>>>4;
}

function makeError(code,message,extra){
 const err=new Error(message);
 err.code=code;
 if(extra)Object.assign(err,extra);
 return err;
}

function bytesEqual(a,b){
 if(a.byteLength!==b.byteLength)return false;
 for(let i=0;i<a.byteLength;i++)if(a[i]!==b[i])return false;
 return true;
}

function hex32(v){
 return '0x'+(v>>>0).toString(16).toUpperCase().padStart(8,'0');
}

function ramEntry(offset,rawSize){
 const flag=(rawSize>>>31)&1;
 const plain=(rawSize&0x7FFFFFFF)>>>0;
 const sector=Math.floor(offset/SECTOR);
 if(offset<0||offset%SECTOR!==0||sector>MAX_SECTORS||plain>MAX_ROW){
  throw makeError('CE_LIMIT','Archive row at offset '+hex32(offset)+' (size '+plain+' bytes) does not fit the RAM directory format.');
 }
 return ((sector&0xFFFF)|(((size16(plain)|(flag<<15))&0xFFFF)<<16))>>>0;
}

function readDirectory(archive){
 if(!(archive instanceof Uint8Array)){
  throw makeError('CE_INPUT','Expected archive to be a Uint8Array.');
 }
 if(archive.byteLength<8){
  throw makeError('CE_LAYOUT','The archive file is too short to be a BUST2.BIN file.');
 }
 const magic=String.fromCharCode(archive[0],archive[1],archive[2],archive[3]);
 if(magic!=='DF2_'){
  throw makeError('CE_LAYOUT','This file is not a BUST2.BIN archive.');
 }
 const dv=new DataView(archive.buffer,archive.byteOffset,archive.byteLength);
 const count=dv.getUint32(4,true);
 if(!count||count>FILE_ROWS){
  throw makeError('CE_LIMIT','This BUST2.BIN archive has '+count+' rows, which is outside the allowed range (1\u2013'+FILE_ROWS+').');
 }
 const headerBytes=8+count*8;
 if(headerBytes>archive.byteLength){
  throw makeError('CE_LAYOUT','This BUST2.BIN archive is cut off before its directory finishes.');
 }
 const rows=new Array(count);
 for(let i=0;i<count;i++){
  const offset=dv.getUint32(8+i*8,true);
  const rawSize=dv.getUint32(12+i*8,true);
  if(rawSize===0){
   rows[i]={index:i,offset:0,rawSize:0,size:0,compressed:false,empty:true};
   continue;
  }
  const compressed=(rawSize&COMPRESSED)!==0;
  const size=(rawSize&0x7FFFFFFF)>>>0;
  if(offset<headerBytes||offset>=archive.byteLength){
   throw makeError('CE_LAYOUT','Row '+i+' points outside the BUST2.BIN file (offset '+hex32(offset)+').');
  }
  if(offset%SECTOR!==0){
   throw makeError('CE_LIMIT','Row '+i+' starts at offset '+hex32(offset)+', which is not aligned to a 2048-byte sector.');
  }
  if(size>MAX_ROW){
   throw makeError('CE_LIMIT','Row '+i+' is '+size+' bytes, above the '+MAX_ROW+'-byte limit.');
  }
  rows[i]={index:i,offset,rawSize,size,compressed,empty:false};
 }
 return rows;
}

function getStoredLength(archive,row){
 if(row.empty)return 0;
 if(!row.compressed){
  if(row.offset+row.size>archive.byteLength){
   throw makeError('CE_LAYOUT','Row '+row.index+' extends past the end of the BUST2.BIN file.');
  }
  return row.size;
 }
 if(row.offset+LZB_HEADER>archive.byteLength){
  throw makeError('CE_LAYOUT','Row '+row.index+' has a truncated compression header.');
 }
 const dv=new DataView(archive.buffer,archive.byteOffset,archive.byteLength);
 const magic=dv.getUint32(row.offset,true);
 if(magic!==LZB1_MAGIC&&magic!==LZB2_MAGIC){
  throw makeError('CE_LAYOUT','Row '+row.index+' is marked compressed but does not start with an LZB header.');
 }
 const raw=dv.getUint32(row.offset+4,true);
 const stream=dv.getUint32(row.offset+8,true);
 const storedLen=LZB_HEADER+raw+stream;
 if(row.offset+storedLen>archive.byteLength){
  throw makeError('CE_LAYOUT','Row '+row.index+' has compressed data that extends past the end of the BUST2.BIN file.');
 }
 return storedLen;
}

function buildEntryIndex(rows){
 const byEntry=new Map();
 for(let i=0;i<rows.length;i++){
  const r=rows[i];
  if(r.empty)continue;
  const entry=ramEntry(r.offset,r.rawSize);
  let list=byEntry.get(entry);
  if(!list){
   list=[];
   byEntry.set(entry,list);
  }
  list.push(i);
 }
 return byEntry;
}

function scanChartPairs(exe){
 const endNeeded=exeOffset(CHART_FOR_END);
 if(exe.byteLength<endNeeded){
  return {pairs:[],error:'The executable is too short to contain the chart lookup code.'};
 }
 const ev=new DataView(exe.buffer,exe.byteOffset,exe.byteLength);
 const pairs=[];
 for(let a=CHART_FOR_START;a<CHART_FOR_END-4;a+=4){
  const atHi=exeOffset(a);
  const w0=ev.getUint32(atHi,true);
  if((w0>>>16)===MIPS_LUI_T5){
   const limit=Math.min(a+16,CHART_FOR_END-3);
   for(let b=a+4;b<limit;b+=4){
    const atLo=exeOffset(b);
    const w1=ev.getUint32(atLo,true);
    if((w1>>>16)===MIPS_ADDIU_T5){
     const hi=w0&0xFFFF;
     const lo=w1&0xFFFF;
     const signedLo=(lo^0x8000)-0x8000;
     const entry=(((hi*0x10000)+signedLo)>>>0);
     pairs.push({atHi,atLo,addrHi:a,addrLo:b,entry});
     break;
    }
   }
  }
 }
 if(pairs.length!==2&&pairs.length!==3){
  return {pairs,error:'Expected 2 or 3 chart row entries in the executable, but found '+pairs.length+'.'};
 }
 return {pairs,error:null};
}

function chartPairName(index,count){
 if(count===3)return index===0?'A':(index===1?'C':'B');
 return index===0?'A':'B';
}

// Build 74 made the record header longer (68 bytes, block counts at 6 and 8; before: 20 bytes, counts at 8 and 10).
// Nothing in the record says which it is: it is the long one when every block parses from there.
function recordHeader(b){
 const at=o=>b[o]|b[o+1]<<8,counts=[at(6),at(8)];
 let p=68,ok=b.byteLength>=68&&counts[0]>0&&counts[1]>0;
 for(let i=counts[0]+counts[1];ok&&i>0;i--){
  ok=p+6<=b.byteLength&&b[p+3]===0x80&&p+6+at(p+4)<=b.byteLength;
  p=p+6+at(p+4)+3&~3;
 }
 return ok?{size:68,hasStage:b[5],counts}:{size:20,hasStage:b[7],counts:[at(8),at(10)]};
}

function inspectLayout(archive,rows,exe){
 const issues=[];
 const rosterCopies=[];
 const byEntry=buildEntryIndex(rows);

 // 1. Check RAM directory in the executable (rows 0..RAM_ROWS-1)
 const dirEndOff=exeOffset(DIR_END);
 if(exe.byteLength<dirEndOff){
  issues.push('The executable is too short to contain the RAM directory.');
 }else{
  const ev=new DataView(exe.buffer,exe.byteOffset,exe.byteLength);
  const limit=Math.min(RAM_ROWS,rows.length);
  for(let i=0;i<limit;i++){
   const got=ev.getUint32(exeOffset(DIR_START+i*4),true);
   const expected=rows[i].empty?0:ramEntry(rows[i].offset,rows[i].rawSize);
   if(got!==expected){
    issues.push('RAM directory entry for row '+i+' is '+hex32(got)+', expected '+hex32(expected)+'.');
   }
  }
  for(let i=limit;i<RAM_ROWS;i++){
   const got=ev.getUint32(exeOffset(DIR_START+i*4),true);
   if(got!==0){
    issues.push('RAM directory entry for unused row '+i+' is '+hex32(got)+', expected 0x00000000.');
   }
  }
 }

 // 2. Check roster records (RECORD_FIRST_ROW .. RECORD_FIRST_ROW + RECORD_ROWS - 1, skipping LENT_ROWS)
 const recEnd=RECORD_FIRST_ROW+RECORD_ROWS;
 for(let r=RECORD_FIRST_ROW;r<recEnd;r++){
  if(r>=rows.length||rows[r].empty||isLentRow(r))continue;
  const row=rows[r];
  if(row.compressed){
   issues.push('Roster record row '+r+' is compressed, which is not supported for moving rows.');
   continue;
  }
  if(row.offset+row.size>archive.byteLength||row.size<RECORD_HEADER_SIZE){
   issues.push('Roster record row '+r+' is truncated.');
   continue;
  }
  const rv=new DataView(archive.buffer,archive.byteOffset+row.offset,row.size);
  const stage=rv.getUint32(0,true);
  const head=recordHeader(archive.subarray(row.offset,row.offset+row.size));
  const hasStage=head.hasStage;
  const [n0,n1]=head.counts;
  if(hasStage&&stage!==0){
   rosterCopies.push({kind:'roster_stage',recordRow:r,offsetInRecord:0,entry:stage});
   if(!byEntry.has(stage)){
    issues.push('Roster record row '+r+' stage entry '+hex32(stage)+' does not match any row in BUST2.BIN.');
   }
  }
  let p=head.size;
  let bad=false;
  for(let side=0;side<2&&!bad;side++){
   const blockCount=side===0?n0:n1;
   for(let j=0;j<blockCount;j++){
    if(p+6>row.size){
     issues.push('Roster record row '+r+' ends inside a block header.');
     bad=true;
     break;
    }
    const dest=rv.getUint32(p,true);
    const len=rv.getUint16(p+4,true);
    if(p+6+len>row.size){
     issues.push('Roster record row '+r+' ends inside a block payload.');
     bad=true;
     break;
    }
    if(dest>=DIR_START&&dest<DIR_END){
     if(dest%4!==0||len%4!==0||dest+len>DIR_END){
      issues.push('Roster record row '+r+' has an unaligned directory block at '+hex32(dest)+' (length '+len+').');
      bad=true;
      break;
     }
     // The five-word block is main texture, second texture, main model, second model, Fever dance.
     const word=k=>rv.getUint32(k,true);
     for(let k=p+6;k<p+6+len;k+=4){
      const entry=word(k),field=(k-p-6)/4;
      const costume=len===20&&field<4&&word(k)===word(field&1?k-4:k+4)?field&1:null;
      rosterCopies.push({kind:'roster_block',recordRow:r,side,offsetInRecord:k,entry,costume});
      if(!byEntry.has(entry)){
       issues.push('Roster record row '+r+' directory entry '+hex32(entry)+' does not match any row in BUST2.BIN.');
      }
     }
    }
    p+=(6+len+3)&~3;
   }
  }
 }

 // 3. Check chart instruction pairs in the executable
 const chartScan=scanChartPairs(exe);
 if(chartScan.error){
  issues.push(chartScan.error);
 }else{
  for(let i=0;i<chartScan.pairs.length;i++){
   const pair=chartScan.pairs[i];
   if(!byEntry.has(pair.entry)){
    issues.push('Chart row entry '+chartPairName(i,chartScan.pairs.length)+' ('+hex32(pair.entry)+') does not match any row in BUST2.BIN.');
   }
  }
 }

 return {issues,byEntry,rosterCopies,chartPairs:chartScan.pairs};
}

function checkLayout(opts){
 if(!opts||!(opts.archive instanceof Uint8Array)||!(opts.exe instanceof Uint8Array)){
  throw makeError('CE_INPUT','Expected { archive, exe } as Uint8Array values.');
 }
 const rows=readDirectory(opts.archive);
 const info=inspectLayout(opts.archive,rows,opts.exe);
 return {ok:info.issues.length===0,issues:info.issues,rows,rosterCopies:info.rosterCopies,chartPairs:info.chartPairs};
}

function chartRows(opts){
 if(!opts||!(opts.archive instanceof Uint8Array)||!(opts.exe instanceof Uint8Array)){
  throw makeError('CE_INPUT','Expected { archive, exe } as Uint8Array values.');
 }
 const rows=readDirectory(opts.archive);
 const byEntry=buildEntryIndex(rows);
 const chartScan=scanChartPairs(opts.exe);
 if(chartScan.error){
  throw makeError('CE_LAYOUT',chartScan.error);
 }
 const found=[];
 const names=[];
 for(let i=0;i<chartScan.pairs.length;i++){
  const pair=chartScan.pairs[i];
  const name=chartPairName(i,chartScan.pairs.length);
  const matches=byEntry.get(pair.entry);
  if(!matches||matches.length!==1){
   const reason=!matches?'does not match any row in BUST2.BIN.':'matches multiple rows ('+matches.join(', ')+') in BUST2.BIN.';
   throw makeError('CE_LAYOUT','Chart row entry '+name+' ('+hex32(pair.entry)+') '+reason);
  }
  found.push(matches[0]);
  names.push(name);
 }
 for(let i=0;i<found.length;i++){
  for(let j=i+1;j<found.length;j++){
   if(found[i]===found[j]){
    throw makeError('CE_LAYOUT','Chart rows '+names[i]+' and '+names[j]+' point to the same row ('+found[i]+').');
   }
  }
 }
 return [found[0],found[found.length-1]];
}

function computeNextUsedOffset(rows,offset,totalLength){
 let next=totalLength;
 for(let i=0;i<rows.length;i++){
  const r=rows[i];
  if(r.empty)continue;
  if(r.offset>offset&&r.offset<next)next=r.offset;
 }
 return next;
}

function findOverlappingUnchangedRows(rowIndex,offset,spanEnd,changedSet,rows,storedSpans){
 const hits=[];
 for(let i=0;i<rows.length;i++){
  if(i===rowIndex||changedSet.has(i))continue;
  const u=rows[i];
  if(u.empty)continue;
  const uEnd=u.offset+storedSpans[i];
  if(offset<uEnd&&u.offset<spanEnd){
   hits.push(i);
  }
 }
 return hits;
}

async function build(opts){
 if(!opts||!(opts.archive instanceof Uint8Array)||!(opts.exe instanceof Uint8Array)){
  throw makeError('CE_INPUT','Expected archive and exe to be Uint8Array values.');
 }
 if(!(opts.changes instanceof Map)){
  throw makeError('CE_INPUT','Expected changes to be a Map from row number to Uint8Array.');
 }
 if(typeof opts.encodeRow!=='function'){
  throw makeError('CE_INPUT','Expected encodeRow to be an async function.');
 }
 const archive=opts.archive;
 const exe=opts.exe;
 const changes=opts.changes;
 const encodeRow=opts.encodeRow;
 const allowMove=Boolean(opts.allowMove);

 const rows=readDirectory(archive);
 const storedLengths=rows.map(r=>getStoredLength(archive,r));
 const storedSpans=storedLengths.map(len=>alignUp(len,SECTOR));

 // Validate changes before doing work
 for(const [row,data] of changes.entries()){
  if(!Number.isInteger(row)||row<0||row>=rows.length){
   throw makeError('CE_INPUT','Changed row '+row+' is outside the archive directory (0\u2013'+(rows.length-1)+').');
  }
  if(!(data instanceof Uint8Array)){
   throw makeError('CE_INPUT','Changed row '+row+' must provide a Uint8Array.');
  }
  if(data.byteLength>MAX_ROW){
   throw makeError('CE_LIMIT','Changed row '+row+' is '+data.byteLength+' bytes, above the '+MAX_ROW+'-byte limit.');
  }
  // Records hold the addresses of other rows, which this module patches in place; the game needs them uncompressed.
  if(row>=RECORD_FIRST_ROW&&row<RECORD_FIRST_ROW+RECORD_ROWS&&!isLentRow(row)&&!rows[row].empty){
   throw makeError('CE_RECORD','Row '+row+' is the list of files that belongs to an added character, so it cannot be replaced.',{row});
  }
 }

 // Check all existing copies before making any changes (Level 2 refuses if mismatched; Level 1 still works).
 const layout=inspectLayout(archive,rows,exe);

 // Group rows by their starting offset for shared-extent analysis
 const rowsByOffset=new Map();
 for(let i=0;i<rows.length;i++){
  const r=rows[i];
  if(r.empty)continue;
  let list=rowsByOffset.get(r.offset);
  if(!list){
   list=[];
   rowsByOffset.set(r.offset,list);
  }
  list.push(i);
 }

 const changedRows=Array.from(changes.keys()).sort((a,b)=>a-b);
 const changedSet=new Set(changedRows);

 // Count rows that will actually invoke encodeRow so callers can report accurate packing progress
 let encodeTotal=0;
 const willCache=new Set();
 for(const row of changedRows){
  const oldRow=rows[row];
  const newBytes=changes.get(row);
  if(newBytes.byteLength===0)continue;
  const siblingList=!oldRow.empty?(rowsByOffset.get(oldRow.offset)||[]):[];
  let reused=false;
  for(const sib of siblingList){
   if(sib!==row&&changedSet.has(sib)&&willCache.has(sib)&&bytesEqual(changes.get(sib),newBytes)){
    reused=true;
    break;
   }
  }
  if(!reused&&!(!oldRow.empty&&!oldRow.compressed&&size16(newBytes.byteLength)===size16(oldRow.size))){
   encodeTotal++;
  }
  willCache.add(row);
 }

 // Encode each changed row (reuse result for changed rows sharing an offset with identical bytes)
 const encodedCache=new Map();
 const plans=new Map();
 for(const row of changedRows){
  const oldRow=rows[row];
  const newBytes=changes.get(row);
  if(newBytes.byteLength===0){
   plans.set(row,{row,oldRow,newBytes,newStored:new Uint8Array(0),newCompressed:false,noop:oldRow.empty});
   continue;
  }
  let encoded;
  if(encodedCache.has(row)){
   encoded=encodedCache.get(row);
  }else{
   const siblingList=!oldRow.empty?(rowsByOffset.get(oldRow.offset)||[]):[];
   let reused=false;
   for(const sib of siblingList){
    if(sib!==row&&changedSet.has(sib)&&encodedCache.has(sib)&&bytesEqual(changes.get(sib),newBytes)){
     encoded=encodedCache.get(sib);
     reused=true;
     break;
    }
   }
   // An uncompressed row of unchanged size always fits its own place as it is. Compressing it would force a move.
   if(!reused&&!oldRow.empty&&!oldRow.compressed&&size16(newBytes.byteLength)===size16(oldRow.size)){
    encoded=null;
   }else if(!reused){
    const rawResult=await encodeRow(newBytes.slice(),row,encodeTotal);
    if(rawResult!==null&&rawResult!==undefined){
     if(!(rawResult instanceof Uint8Array)){
      throw makeError('CE_INPUT','encodeRow must return a Uint8Array or null (row '+row+').');
     }
     encoded=rawResult;
    }else{
     encoded=null;
    }
   }
   encodedCache.set(row,encoded);
  }
  const newCompressed=encoded!==null;
  const newStored=newCompressed?encoded:newBytes;
  plans.set(row,{row,oldRow,newBytes,newStored,newCompressed,noop:false});
 }

 // Decide Level 1 (in place) vs Level 2 (move) for every changed row
 const inPlaceRows=[];
 const moveRows=[];
 let firstRefusal=null;
 function recordRefusal(row,storedBytes,roomBytes,reason){
  if(!firstRefusal){
   firstRefusal={row,storedBytes,roomBytes,reason};
  }
 }

 for(const row of changedRows){
  const plan=plans.get(row);
  if(plan.noop)continue;
  const {oldRow,newBytes,newStored,newCompressed}=plan;

  if(oldRow.empty){
   moveRows.push(plan);
   recordRefusal(row,newStored.byteLength,0,'Row '+row+' is currently empty and cannot be saved in place.');
   continue;
  }

  const nextUsed=computeNextUsedOffset(rows,oldRow.offset,archive.byteLength);
  const roomBytes=nextUsed-oldRow.offset;
  const oldSpan=storedSpans[row];

  if(newBytes.byteLength===0){
   moveRows.push(plan);
   recordRefusal(row,0,roomBytes,'Row '+row+' changed to empty and cannot be saved in place.');
   continue;
  }

  const sameSize16=size16(newBytes.byteLength)===size16(oldRow.size);
  const sameFlag=newCompressed===oldRow.compressed;
  const fitsRoom=newStored.byteLength<=roomBytes;

  // Check overlap with any unchanged row's stored extent (both old stored span and potential new write span)
  const checkSpan=Math.max(oldSpan,alignUp(newStored.byteLength,SECTOR));
  const unchangedHits=findOverlappingUnchangedRows(row,oldRow.offset,oldRow.offset+checkSpan,changedSet,rows,storedSpans);

  // Check other changed rows sharing this exact offset
  const sameOffsetRows=rowsByOffset.get(oldRow.offset)||[];
  const diffChangedSibs=sameOffsetRows.filter(sib=>sib!==row&&changedSet.has(sib)&&!bytesEqual(changes.get(sib),newBytes));

  if(unchangedHits.length>0){
   moveRows.push(plan);
   recordRefusal(row,newStored.byteLength,roomBytes,'Row '+row+' shares space with unchanged row '+unchangedHits.join(', ')+' and cannot be saved in place.');
   continue;
  }
  if(diffChangedSibs.length>0){
   moveRows.push(plan);
   recordRefusal(row,newStored.byteLength,roomBytes,'Row '+row+' shares space with changed row '+diffChangedSibs.join(', ')+' whose new contents are different.');
   continue;
  }
  if(!sameFlag){
   moveRows.push(plan);
   const msg=oldRow.compressed
    ?'Row '+row+' is compressed on disc, but the new data no longer compresses smaller, so it cannot stay in place.'
    :'Row '+row+' is uncompressed on disc, but the new data now compresses smaller, so it cannot stay in place.';
   recordRefusal(row,newStored.byteLength,roomBytes,msg);
   continue;
  }
  if(!sameSize16){
   moveRows.push(plan);
   recordRefusal(row,newStored.byteLength,roomBytes,'Row '+row+' changed size ('+oldRow.size+' bytes to '+newBytes.byteLength+' bytes, different 16-byte unit count), so it cannot stay in place.');
   continue;
  }
  if(!fitsRoom){
   moveRows.push(plan);
   recordRefusal(row,newStored.byteLength,roomBytes,'Row '+row+' does not fit in its current space ('+newStored.byteLength+' bytes needed, '+roomBytes+' bytes available).');
   continue;
  }

  plan.roomBytes=roomBytes;
  plan.oldSpan=oldSpan;
  inPlaceRows.push(plan);
 }

 if(moveRows.length>0){
  if(!allowMove){
   const r=firstRefusal;
   throw makeError('ROW_TOO_BIG',r.reason,{row:r.row,storedBytes:r.storedBytes,roomBytes:r.roomBytes});
  }
  if(layout.issues.length>0){
   throw makeError(
    'CE_LAYOUT',
    'Cannot move rows because this disc\u2019s row tables do not match BUST2.BIN: '+layout.issues[0],
    {issues:layout.issues.slice()}
   );
  }
 }

 // Clone rows metadata for the output archive
 const outRows=rows.map(r=>({index:r.index,offset:r.offset,rawSize:r.rawSize,size:r.size,compressed:r.compressed,empty:r.empty}));

 // Group non-empty moved rows that share an old offset and identical new contents
 const emptiedPlans=[];
 const moveGroups=[];
 const groupsByOldOffset=new Map();
 for(const plan of moveRows){
  const {row,oldRow,newBytes,newStored,newCompressed}=plan;
  if(newBytes.byteLength===0){
   emptiedPlans.push(plan);
   continue;
  }
  let group=null;
  if(!oldRow.empty){
   const list=groupsByOldOffset.get(oldRow.offset);
   if(list){
    for(const item of list){
     if(bytesEqual(item.newBytes,newBytes)){
      group=item;
      break;
     }
    }
   }
  }
  if(group){
   group.plans.push(plan);
  }else{
   const sectors=alignUp(newStored.byteLength,SECTOR)/SECTOR;
   group={
    plans:[plan],
    firstRow:row,
    oldOffset:oldRow.empty?null:oldRow.offset,
    newBytes,
    newStored,
    newCompressed,
    sectors,
    destOffset:null,
    how:null,
    roomBytes:0
   };
   moveGroups.push(group);
   if(!oldRow.empty){
    let list=groupsByOldOffset.get(oldRow.offset);
    if(!list){
     list=[];
     groupsByOldOffset.set(oldRow.offset,list);
    }
    list.push(group);
   }
  }
 }

 // (a) Place at own old offset when room, unchanged rows, and shared siblings allow
 const ownGroups=[];
 const relocateGroups=[];
 for(const g of moveGroups){
  let canOwn=false;
  let roomBytes=0;
  if(g.oldOffset!==null){
   const nextUsed=computeNextUsedOffset(rows,g.oldOffset,archive.byteLength);
   roomBytes=nextUsed-g.oldOffset;
   const neededBytes=g.sectors*SECTOR;
   const sameOffsetRows=rowsByOffset.get(g.oldOffset)||[];
   const diffChangedSibs=sameOffsetRows.filter(sib=>changedSet.has(sib)&&!bytesEqual(changes.get(sib),g.newBytes));
   const unchangedHits=findOverlappingUnchangedRows(-1,g.oldOffset,g.oldOffset+neededBytes,changedSet,rows,storedSpans);
   if(g.newStored.byteLength<=roomBytes&&diffChangedSibs.length===0&&unchangedHits.length===0){
    canOwn=true;
   }
  }
  if(canOwn){
   g.destOffset=g.oldOffset;
   g.how='own';
   g.roomBytes=roomBytes;
   ownGroups.push(g);
  }else{
   relocateGroups.push(g);
  }
 }

 // Collect sectors freed by rows that moved away and not still used by any remaining row
 const candidateFreed=new Set();
 function markCandidateFreed(plan){
  if(plan.oldRow.empty)return;
  const startSec=plan.oldRow.offset/SECTOR;
  const countSec=storedSpans[plan.row]/SECTOR;
  for(let s=startSec;s<startSec+countSec;s++)candidateFreed.add(s);
 }
 for(const plan of emptiedPlans)markCandidateFreed(plan);
 for(const g of relocateGroups){
  for(const plan of g.plans)markCandidateFreed(plan);
 }

 const stillUsed=new Set();
 function markUsed(offset,spanBytes){
  const startSec=offset/SECTOR;
  const countSec=spanBytes/SECTOR;
  for(let s=startSec;s<startSec+countSec;s++)stillUsed.add(s);
 }
 for(let i=0;i<rows.length;i++){
  if(changedSet.has(i)||rows[i].empty)continue;
  markUsed(rows[i].offset,storedSpans[i]);
 }
 for(const plan of inPlaceRows){
  markUsed(plan.oldRow.offset,Math.max(storedSpans[plan.row],alignUp(plan.newStored.byteLength,SECTOR)));
 }
 for(const g of ownGroups){
  let oldMaxSpan=0;
  for(const plan of g.plans){
   if(storedSpans[plan.row]>oldMaxSpan)oldMaxSpan=storedSpans[plan.row];
  }
  g.oldMaxSpan=oldMaxSpan;
  markUsed(g.oldOffset,Math.max(oldMaxSpan,g.sectors*SECTOR));
 }

 const freedSectors=Array.from(candidateFreed).filter(s=>!stillUsed.has(s)).sort((a,b)=>a-b);
 const freeSpans=[];
 for(const s of freedSectors){
  const prev=freeSpans[freeSpans.length-1];
  if(prev&&prev.start+prev.count===s)prev.count++;
  else freeSpans.push({start:s,count:1});
 }

 // (b) First-fit lowest offset in freed sectors (biggest first, ties by row number), else (c) append
 relocateGroups.sort((a,b)=>(b.sectors-a.sectors)||(a.firstRow-b.firstRow));
 let appendPos=alignUp(archive.byteLength,SECTOR);
 let appendedEnd=archive.byteLength;
 for(const g of relocateGroups){
  let placed=false;
  for(let i=0;i<freeSpans.length;i++){
   if(freeSpans[i].count>=g.sectors){
    g.destOffset=freeSpans[i].start*SECTOR;
    g.how='reused';
    freeSpans[i].start+=g.sectors;
    freeSpans[i].count-=g.sectors;
    if(freeSpans[i].count===0)freeSpans.splice(i,1);
    placed=true;
    break;
   }
  }
  if(!placed){
   g.destOffset=appendPos;
   g.how='appended';
   appendPos+=g.sectors*SECTOR;
   appendedEnd=appendPos;
  }
 }

 const groupByRow=new Map();
 for(const g of ownGroups){
  for(const plan of g.plans)groupByRow.set(plan.row,g);
 }
 for(const g of relocateGroups){
  for(const plan of g.plans)groupByRow.set(plan.row,g);
 }

 const movedReport=[];
 for(const plan of moveRows){
  const {row,oldRow,newBytes,newCompressed}=plan;
  if(newBytes.byteLength===0){
   outRows[row]={index:row,offset:0,rawSize:0,size:0,compressed:false,empty:true};
   movedReport.push({row,from:oldRow.offset,to:0,sectors:0});
   continue;
  }
  const g=groupByRow.get(row);
  const rawSize=(newBytes.byteLength|(newCompressed?COMPRESSED:0))>>>0;
  outRows[row]={index:row,offset:g.destOffset,rawSize,size:newBytes.byteLength,compressed:newCompressed,empty:false};
  movedReport.push({row,from:oldRow.offset,to:g.destOffset,sectors:g.sectors,how:g.how});
 }

 // Apply Level 1 metadata updates
 for(const plan of inPlaceRows){
  const {row,oldRow,newBytes}=plan;
  const rawSize=(newBytes.byteLength|(oldRow.compressed?COMPRESSED:0))>>>0;
  outRows[row]={index:row,offset:oldRow.offset,rawSize,size:newBytes.byteLength,compressed:oldRow.compressed,empty:false};
 }

 // Ensure every row's whole decoded sector span lies inside the output file
 let endNeeded=0;
 for(let i=0;i<outRows.length;i++){
  const r=outRows[i];
  if(r.empty)continue;
  const spanEnd=r.offset+alignUp(r.size,SECTOR);
  if(spanEnd>endNeeded)endNeeded=spanEnd;
 }
 const finalLength=Math.max(archive.byteLength,appendedEnd,endNeeded);
 const finalSectors=Math.ceil(finalLength/SECTOR);
 if(finalSectors>MAX_SECTORS){
  throw makeError('CE_LIMIT','The updated BUST2.BIN would be '+finalSectors+' sectors, above the '+MAX_SECTORS+'-sector limit.');
 }
 for(let i=0;i<outRows.length;i++){
  const r=outRows[i];
  if(r.empty)continue;
  // Verify every non-empty row fits the RAM directory format
  ramEntry(r.offset,r.rawSize);
 }

 // Build remap from old 4-byte RAM entry -> list of rows and their new entries (for Level 2)
 const remapRows=new Map(); // oldEntry -> [{row, newEntry}]
 if(moveRows.length>0){
  for(let i=0;i<rows.length;i++){
   const oldRow=rows[i];
   if(oldRow.empty)continue;
   const oldEntry=ramEntry(oldRow.offset,oldRow.rawSize);
   const newRow=outRows[i];
   const newEntry=newRow.empty?0:ramEntry(newRow.offset,newRow.rawSize);
   let list=remapRows.get(oldEntry);
   if(!list){
    list=[];
    remapRows.set(oldEntry,list);
   }
   list.push({row:i,newEntry});
  }
 }

 // Two rows can be stored once. When a record names that data for both costumes, the main one is the first row and the
 // second costume the later one, as the game's build numbers them.
 function resolveRemap(oldEntry,copyLabel,costume=null){
  const list=remapRows.get(oldEntry);
  if(!list||list.length===0){
   throw makeError('CE_LAYOUT',copyLabel+' entry '+hex32(oldEntry)+' does not match any row in BUST2.BIN.');
  }
  const pick=list.length===2&&costume!==null?[list[costume]]:list;
  const first=pick[0].newEntry;
  for(let i=1;i<pick.length;i++){
   if(pick[i].newEntry!==first){
    const names=list.map(x=>x.row).join(', ');
    throw makeError(
     'AMBIGUOUS_SHARED_ENTRY',
     'Cannot update '+copyLabel+' entry '+hex32(oldEntry)+' because rows '+names+' shared the same old entry and now point to different places.'
    );
   }
  }
  if(first===0){
   const names=list.map(x=>x.row).join(', ');
   throw makeError('CE_LAYOUT',copyLabel+' entry '+hex32(oldEntry)+' refers to row '+names+', which cannot become empty.');
  }
  return first;
 }

 // Validate all roster and chart remaps BEFORE building output copies
 const rosterPatches=[];
 const chartPatches=[];
 if(moveRows.length>0){
  for(const copy of layout.rosterCopies){
   const newEntry=resolveRemap(copy.entry,'roster record row '+copy.recordRow+(copy.kind==='roster_stage'?' stage':''),copy.costume);
   if(newEntry!==copy.entry){
    rosterPatches.push({recordRow:copy.recordRow,offsetInRecord:copy.offsetInRecord,newEntry});
   }
  }
  for(let i=0;i<layout.chartPairs.length;i++){
   const pair=layout.chartPairs[i];
   const newEntry=resolveRemap(pair.entry,'chart row '+chartPairName(i,layout.chartPairs.length));
   if(newEntry!==pair.entry){
    chartPatches.push({pair,newEntry});
   }
  }
 }

 // Produce output archive and executable (never modify inputs)
 const outArchive=new Uint8Array(finalLength);
 outArchive.set(archive,0);
 const outAdv=new DataView(outArchive.buffer,outArchive.byteOffset,outArchive.byteLength);

 // Apply Level 1 writes (deduplicate by offset for shared changed rows with identical contents)
 const writtenInPlaceOffsets=new Set();
 for(const plan of inPlaceRows){
  const {row,oldRow,newStored}=plan;
  if(!writtenInPlaceOffsets.has(oldRow.offset)){
   writtenInPlaceOffsets.add(oldRow.offset);
   outArchive.set(newStored,oldRow.offset);
   // Zero the rest of the old stored sectors only up to old stored length rounded up to 2048
   // (or the newly written sector boundary when newStored grows into free space before next row).
   const clearEnd=Math.min(
    outArchive.byteLength,
    oldRow.offset+plan.roomBytes,
    oldRow.offset+Math.max(plan.oldSpan,alignUp(newStored.byteLength,SECTOR))
   );
   if(clearEnd>oldRow.offset+newStored.byteLength){
    outArchive.fill(0,oldRow.offset+newStored.byteLength,clearEnd);
   }
  }
  outAdv.setUint32(12+row*8,outRows[row].rawSize,true);
 }

 // Clear freed sectors to 0 before writing reused rows into them
 for(const s of freedSectors){
  const start=s*SECTOR;
  const end=Math.min(outArchive.byteLength,start+SECTOR);
  if(end>start)outArchive.fill(0,start,end);
 }

 // Apply Level 2 writes (own offset, reused freed sectors, or appended) and directory updates
 for(const g of ownGroups){
  outArchive.set(g.newStored,g.destOffset);
  const clearEnd=Math.min(
   outArchive.byteLength,
   g.destOffset+g.roomBytes,
   g.destOffset+Math.max(g.oldMaxSpan,g.sectors*SECTOR)
  );
  if(clearEnd>g.destOffset+g.newStored.byteLength){
   outArchive.fill(0,g.destOffset+g.newStored.byteLength,clearEnd);
  }
 }
 for(const g of relocateGroups){
  outArchive.set(g.newStored,g.destOffset);
 }
 for(const plan of moveRows){
  const r=outRows[plan.row];
  outAdv.setUint32(8+plan.row*8,r.offset,true);
  outAdv.setUint32(12+plan.row*8,r.rawSize,true);
 }

 // Patch roster record entries inside output archive
 for(const patch of rosterPatches){
  const recOffset=outRows[patch.recordRow].offset;
  outAdv.setUint32(recOffset+patch.offsetInRecord,patch.newEntry,true);
 }

 // Produce output executable and patch RAM directory + chart pairs when moving
 const outExe=exe.slice();
 let exeChanged=false;
 if(moveRows.length>0){
  const outEv=new DataView(outExe.buffer,outExe.byteOffset,outExe.byteLength);
  for(const plan of moveRows){
   const row=plan.row;
   if(row<RAM_ROWS){
    const oldEntry=rows[row].empty?0:ramEntry(rows[row].offset,rows[row].rawSize);
    const newEntry=outRows[row].empty?0:ramEntry(outRows[row].offset,outRows[row].rawSize);
    if(newEntry!==oldEntry){
     outEv.setUint32(exeOffset(DIR_START+row*4),newEntry,true);
     exeChanged=true;
    }
   }
  }
  for(const patch of chartPatches){
   const {pair,newEntry}=patch;
   const hi=((newEntry+0x8000)>>>16)&0xFFFF;
   const lo=newEntry&0xFFFF;
   const w0=outEv.getUint32(pair.atHi,true);
   const w1=outEv.getUint32(pair.atLo,true);
   outEv.setUint32(pair.atHi,((w0&0xFFFF0000)|hi)>>>0,true);
   outEv.setUint32(pair.atLo,((w1&0xFFFF0000)|lo)>>>0,true);
   exeChanged=true;
  }
 }

 const growthSectors=Math.ceil(outArchive.byteLength/SECTOR)-Math.ceil(archive.byteLength/SECTOR);
 return {
  archive:outArchive,
  exe:outExe,
  exeChanged,
  report:{
   inPlace:inPlaceRows.map(p=>p.row),
   moved:movedReport,
   growthSectors
  }
 };
}

return {build,checkLayout,chartRows,ramEntry};
});
