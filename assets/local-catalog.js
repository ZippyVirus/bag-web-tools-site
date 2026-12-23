/* New CE tooling. Local Move Viewer catalog builder; no network, storage, or DOM. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;else root.LocalCatalog=api;
})(globalThis,function(){
'use strict';
const P1_BASE=0x801CC510,STAGE_TABLE=0x80056958,STAGE_RANDOM=0x80056974;
const LAYOUTS=[
 {name:'ce',modelAddr:0x8005f408,overlayAddr:0x8005f210,ids:32,hitAddr:0x8005f088,vsNames:0x8005f0c0,nameIds:27},
 {name:'retail',modelAddr:0x80056850,overlayAddr:0x80056778,ids:18,hitAddr:0x800527d0,vsNames:0x800527f4,nameIds:19}
];
const RETAIL_NAMES=['Heat','Strike','Comet','Tsutomu','Kelly','Shorty','Pander','Kitty-N','Hiro',
 'Bi-O','Capoeira','Robo-Z Gold','Columbo','Sushi Boy','Chichi & Sally',
 'Michael Doi','McLoad','Hustle Kong'];
const COSTUME_LABELS=['Main costume','Second costume'];
const DISC_NOTE='Free sectors under the 71:00 data limit in this build; BUST2.BIN growth uses it (the disc copy is LZB-compressed, so raw growth overstates the disc cost).';
const TEX_RULE='P1 overlay rows: skip the TIM before DBI_; texture slot k = k-th remaining TIM';
const REQ_SRC='BAG2JP move tables (static, Japanese executable): game motion request -> clip slot';
const MOVES_SRC='BAG2JP move tables (static, Japanese executable); kept where frame counts match this bank';
const EXE_REQ_SRC='read from the opened executable: game motion request -> clip slot';
const EXE_MOVES_SRC="this dancer's motion tables in the opened executable";
// Motion tables in the main executable; retail and CE keep them at the same addresses.
const CLIP_SLOTS=0x80052b84,POSE_COUNT=0x80052b48,FEVER_COUNT=0x80052b70;
// CE roster dancers: ids from 32, one record per archive row from 501. The game's directory entry is 4 bytes.
const ROSTER_FIRST=32,RECORD_FIRST_ROW=501,ROSTER_IDS=48,RECORD_HEADER=20;
// Rows from here on belong to one roster dancer each.
const OWN_ROWS=568;

function u32(b,o){return (b[o]|(b[o+1]<<8)|(b[o+2]<<16)|(b[o+3]<<24))>>>0;}
function i32(b,o){return b[o]|(b[o+1]<<8)|(b[o+2]<<16)|(b[o+3]<<24);}
function u16(b,o){return b[o]|(b[o+1]<<8);}
function hasMagic(b,o,s){
 if(o<0||o+s.length>b.byteLength)return false;
 for(let i=0;i<s.length;i++)if(b[o+i]!==s.charCodeAt(i))return false;
 return true;
}
function isTim(b){return b.byteLength>=8&&b[0]===0x10&&b[1]===0&&b[2]===0&&b[3]===0;}
function isDbi(b){return hasMagic(b,0,'DBI_');}

function openArchive(data){
 if(data&&typeof data.children==='function'&&Number.isInteger(data.count))return data;
 if(!(data instanceof Uint8Array))throw Error('Expected BUST2.BIN as a Uint8Array.');
 if(data.byteLength<8||!hasMagic(data,0,'DF2_'))throw Error('BUST2.BIN does not start with DF2_.');
 const count=u32(data,4);
 if(8+8*count>data.byteLength)throw Error('BUST2.BIN directory is truncated.');
 function children(row){
  if(!Number.isInteger(row)||row<0||row>=count)return null;
  const off=u32(data,8+8*row),size=u32(data,12+8*row);
  if(size<8||off+size>data.byteLength||!hasMagic(data,off,'DFS_'))return null;
  const n=u32(data,off+4);
  if(8+8*n>size)return null;
  const kids=new Array(n);
  for(let i=0;i<n;i++){
   const co=u32(data,off+8+8*i),cs=u32(data,off+12+8*i);
   if(co+cs>size)return null;
   kids[i]=data.subarray(off+co,off+co+cs);
  }
  return kids;
 }
 return {data,count,children};
}

function checkExe(exe){
 if(!(exe instanceof Uint8Array))throw Error('Expected executable as a Uint8Array.');
 if(exe.byteLength<8||!hasMagic(exe,0,'PS-X EXE'))throw Error('Executable does not start with PS-X EXE.');
}

function exeU16(exe,addr){
 const off=0x800+(addr-0x80010000);
 if(off<0||off+2>exe.byteLength)return -1;
 return u16(exe,off);
}

function tableGet(exe,addr,ids,costume,side,cid){
 return exeU16(exe,addr+2*((costume*2+side)*ids+cid));
}

function wordAt(W,idx){
 const k=idx<0?idx+W.length:idx;
 if(k<0||k>=W.length){const e=Error('Overlay jump outside code');e.code='OUTSIDE';throw e;}
 return W[k];
}

function emulate(W,start,variant,startOffWord){
 const regs=new Array(32);
 regs[0]=['c',0];regs[4]=['b',0];
 const mem=new Map();
 let pc=start,steps=0,pending=null;
 while(steps<4000){
  steps++;
  const w=wordAt(W,pc),op=w>>>26,rs=(w>>>21)&31,rt=(w>>>16)&31,rd=(w>>>11)&31;
  const imm=w&0xFFFF,simm=imm&0x8000?imm-0x10000:imm;
  const nxt=pc+1;
  let target=null;
  if(w===0x03E00008){
   target='ret';
  }else if(op===0&&((w&0x3F)===0x25||(w&0x3F)===0x21)&&rt===0&&regs[rs]){
   regs[rd]=regs[rs];
  }else if(op===9){
   const v=regs[rs];
   if(v)regs[rt]=v[0]==='b'?['b',v[1]+simm]:['c',(v[1]+simm)>>>0];
   else regs[rt]=undefined;
  }else if(op===13){
   const v=regs[rs];
   if(v&&v[0]==='c')regs[rt]=['c',(v[1]|imm)>>>0];
   else regs[rt]=undefined;
  }else if(op===0x24){
   const v=regs[rs];
   if(v&&v[0]==='b'&&v[1]+simm===6)regs[rt]=['c',variant];
   else regs[rt]=undefined;
  }else if(op===0x28){
   const v=regs[rs],d=regs[rt];
   if(v&&v[0]==='b'&&d&&d[0]==='c')mem.set(v[1]+simm,d[1]&0xFF);
  }else if(op===4||op===5){
   const a=regs[rs],b=regs[rt];
   if(a&&b&&a[0]==='c'&&b[0]==='c'){
    if((a[1]===b[1])===(op===4))target=pc+1+simm;
   }else{
    return null;
   }
  }else if(op===2){
   target=(w&0x3FFFFFF)-startOffWord;
  }else if(op===0x2B||op===0x23||op===3){
   if(op===0x23)regs[rt]=undefined;
  }
  if(pending!==null){
   if(pending==='ret')break;
   pc=pending;pending=null;continue;
  }
  if(target!==null)pending=target;
  pc=nxt;
 }
 return mem;
}

function findMaps(body,baseAddr){
 if(!(body instanceof Uint8Array))throw Error('Expected overlay body as a Uint8Array.');
 const n=body.byteLength>>>2;
 const W=new Uint32Array(n);
 const dv=new DataView(body.buffer,body.byteOffset,n*4);
 for(let k=0;k<n;k++)W[k]=dv.getUint32(k*4,true);
 const startOffWord=(baseAddr&0x0FFFFFFF)>>>2;
 let hit=-1;
 for(let k=0;k<n;k++){
  const w=W[k];
  if((w>>>26)===0x28&&((w>>>16)&31)===0&&(w&0xFFFF)===0x7CC){hit=k;break;}
 }
 if(hit<0)return null;
 let i=hit;
 while(i>0&&wordAt(W,i-2)!==0x03E00008)i--;
 const out=new Array(2);
 for(let v=0;v<2;v++){
  const mem=emulate(W,i,v,startOffWord);
  if(mem===null)return null;
  const arr=new Array(30);
  for(let k=0;k<30;k++)arr[k]=mem.has(0x7CC+k)?mem.get(0x7CC+k):0xFF;
  out[v]=arr;
 }
 return out;
}

// Runs a CE port's bone-map writer. Ports are compiled C that copies a table out of the overlay, so unlike
// emulate() this also follows loops and reads the overlay's own data. Values: ['c',number], ['b',offset from the
// character], ['s',offset from the stack pointer], or undefined when unknown. An unknown branch gives up.
function runPortWriter(body,W,start,variant,baseAddr){
 const regs=new Array(32),mem=new Map(),stack=new Map();
 regs[4]=['b',0];regs[29]=['s',0];
 const dv=new DataView(body.buffer,body.byteOffset,body.byteLength),first=baseAddr>>>2;
 const get=r=>r?regs[r]:['c',0];
 const set=(r,v)=>{if(r)regs[r]=v;};
 const con=n=>['c',n>>>0];
 const add=(a,b)=>!a||!b?undefined:a[0]==='c'&&b[0]==='c'?con(a[1]+b[1]):a[0]==='c'?[b[0],b[1]+(a[1]|0)]:b[0]==='c'?[a[0],a[1]+(b[1]|0)]:undefined;
 function load(at,size,signed){
  if(!at)return undefined;
  if(at[0]==='s')return size===4?stack.get(at[1]):undefined;
  if(at[0]==='b')return at[1]===6&&size===1?con(variant):size===1&&mem.has(at[1])?con(mem.get(at[1])):undefined;
  const o=at[1]-baseAddr;
  if(o<0||o+size>body.byteLength||o%size)return undefined;
  return con(size===1?(signed?dv.getInt8(o):dv.getUint8(o)):size===2?(signed?dv.getInt16(o,true):dv.getUint16(o,true)):dv.getUint32(o,true));
 }
 let pc=start,pending=null;
 for(let steps=0;steps<20000;steps++){
  if(pc<0||pc>=W.length)return null;
  const w=W[pc],op=w>>>26,rs=(w>>>21)&31,rt=(w>>>16)&31,rd=(w>>>11)&31,sh=(w>>>6)&31,fn=w&63;
  const imm=w&0xFFFF,simm=(imm<<16)>>16,a=get(rs),b=get(rt),both=a&&b&&a[0]==='c'&&b[0]==='c';
  let target=null,taken;
  if(op===0){
   if(fn===8){if(rs!==31)return null;target='ret';}
   else if(fn===9){target='call';}
   else if(fn===0x21)set(rd,add(a,b));
   else if(fn===0x23)set(rd,b&&b[0]==='c'?add(a,con(-b[1])):undefined);
   else if(fn===0x25)set(rd,rt===0?a:rs===0?b:both?con(a[1]|b[1]):undefined);
   else if(fn===0x24)set(rd,both?con(a[1]&b[1]):undefined);
   else if(fn===0x26)set(rd,both?con(a[1]^b[1]):undefined);
   else if(fn===0x2A)set(rd,both?con((a[1]|0)<(b[1]|0)?1:0):undefined);
   else if(fn===0x2B)set(rd,both?con(a[1]<b[1]?1:0):undefined);
   else if(fn===0||fn===2||fn===3)set(rd,b&&b[0]==='c'?con(fn===0?b[1]<<sh:fn===2?b[1]>>>sh:(b[1]|0)>>sh):undefined);
   else set(rd,undefined);
  }else if(op===1){
   if(rt>1||!a||a[0]!=='c')return null;
   taken=(a[1]|0)<0;if(rt===1)taken=!taken;
  }else if(op===2)target=(w&0x3FFFFFF)-(first&0x3FFFFFF);
  else if(op===3)target='call';
  else if(op===4||op===5){
   let same;
   if(a&&b&&a[0]===b[0])same=a[1]===b[1];
   else if(rs===rt)same=true;
   else return null;
   taken=same===(op===4);
  }else if(op===6||op===7){
   if(!a||a[0]!=='c')return null;
   taken=((a[1]|0)<=0)===(op===6);
  }else if(op===8||op===9)set(rt,add(a,con(simm)));
  else if(op===10)set(rt,a&&a[0]==='c'?con((a[1]|0)<simm?1:0):undefined);
  else if(op===11)set(rt,a&&a[0]==='c'?con(a[1]<(simm>>>0)?1:0):undefined);
  else if(op===12)set(rt,a&&a[0]==='c'?con(a[1]&imm):undefined);
  else if(op===13)set(rt,a&&a[0]==='c'?con(a[1]|imm):imm===0?a:undefined);
  else if(op===14)set(rt,a&&a[0]==='c'?con(a[1]^imm):undefined);
  else if(op===15)set(rt,con(imm<<16));
  else if(op===0x20||op===0x24)set(rt,load(add(a,con(simm)),1,op===0x20));
  else if(op===0x21||op===0x25)set(rt,load(add(a,con(simm)),2,op===0x21));
  else if(op===0x23)set(rt,load(add(a,con(simm)),4));
  else if(op===0x28){
   const at=add(a,con(simm));
   if(at&&at[0]==='b'){if(b&&b[0]==='c')mem.set(at[1],b[1]&0xFF);else mem.delete(at[1]);}
  }else if(op===0x2B){
   const at=add(a,con(simm));
   if(at&&at[0]==='s')stack.set(at[1],b);
  }else if(op!==0x29)set(rt,undefined);
  if(taken)target=pc+1+simm;
  if(pending!==null){
   if(pending==='ret')return mem;
   if(pending==='call'){
    for(const r of [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,24,25,31])regs[r]=undefined;
    pc++;
   }else pc=pending;
   pending=null;continue;
  }
  if(target!==null)pending=target;
  pc++;
 }
 return null;
}

// Tail calls and data hide where a compiled function begins, so every start shortly before a reference to the map is
// tried. The run that writes the most of the 30 entries is the whole writer; a later start would miss some.
function findPortMap(body,variant,baseAddr){
 const n=body.byteLength>>>2,W=new Uint32Array(n),dv=new DataView(body.buffer,body.byteOffset,n*4);
 for(let k=0;k<n;k++)W[k]=dv.getUint32(k*4,true);
 let best=null,bestCount=9;
 for(let k=0;k<n;k++){
  const op=W[k]>>>26;
  if((op!==0x28&&op!==9)||(W[k]&0xFFFF)!==0x7CC)continue;
  for(let start=k;start>=0&&k-start<200&&bestCount<30;start--){
   const mem=runPortWriter(body,W,start,variant,baseAddr);
   if(!mem)continue;
   let count=0;
   for(let i=0;i<30;i++)if(mem.has(0x7CC+i))count++;
   if(count>bestCount){bestCount=count;best=Array.from({length:30},(_,i)=>mem.has(0x7CC+i)?mem.get(0x7CC+i):0xFF);}
  }
 }
 return best;
}

function modelInfo(arc,row){
 const kids=arc.children(row);
 if(!kids||kids.length<2)return null;
 const m=kids[0];
 if(m.byteLength<8||i32(m,4)!==-1)return null;
 return {children:kids.length,model_child:0,motion_child:1,nodes:u32(m,0)};
}

function overlayInfo(arc,row){
 const kids=arc.children(row);
 if(!kids)return null;
 let dbi=null;
 const tims=[];
 for(let i=0;i<kids.length;i++){
  if(dbi===null&&isDbi(kids[i]))dbi=i;
  if(isTim(kids[i]))tims.push(i);
 }
 let skip=-1;
 if(dbi!==null){
  for(let i=0;i<tims.length;i++){if(tims[i]<dbi){skip=tims[i];break;}}
 }
 return {children:kids.length,dbi_child:dbi,tim_children:tims,
  texture_children:skip<0?tims:tims.filter(i=>i!==skip)};
}

function detectLayout(archive,exe){
 const arc=openArchive(archive);
 checkExe(exe);
 for(const lay of LAYOUTS){
  let ok=true;
  for(let cid=0;cid<18;cid++){
   const row=tableGet(exe,lay.modelAddr,lay.ids,0,0,cid);
   if(row<0||row>=arc.count||!modelInfo(arc,row)){ok=false;break;}
  }
  if(ok)return lay.name;
 }
 throw Error('Unrecognised executable: character model tables did not match CE or retail layout.');
}

function slotMap(arc,overlayRow,variant,baseAddr){
 const kids=arc.children(overlayRow);
 const dbi=kids?kids.find(isDbi):null;
 if(!dbi)return [null,'no DBI_ in the overlay row'];
 let maps;
 try{
  maps=findMaps(dbi.subarray(12),baseAddr);
 }catch(e){
  if(e&&e.code==='OUTSIDE')return [null,'the char+0x7CC writer jumps outside the overlay; pose unmapped'];
  throw e;
 }
 if(maps===null)return [null,'no char+0x7CC writer found in the overlay; pose unmapped'];
 return [maps[variant],'replayed from the overlay (local-catalog.js)'];
}

function portSlotMap(arc,name,variant,modelRow,overlayRow,portMaps,baseAddr){
 if(!name)return [null,null];
 const given=!!portMaps&&Object.prototype.hasOwnProperty.call(portMaps,name);
 let smap;
 if(given)smap=portMaps[name]&&portMaps[name][variant];
 else{
  const dbi=(arc.children(overlayRow)||[]).find(isDbi);
  smap=dbi&&findPortMap(dbi.subarray(12),variant,baseAddr);
 }
 if(!Array.isArray(smap))return [null,null];
 const used=new Set();
 for(let i=0;i<smap.length;i++)if(smap[i]!==0xFF)used.add(smap[i]);
 const kids=arc.children(modelRow);
 if(!kids||kids.length<2)return [null,null];
 const bank=kids[1];
 let o=0;
 while(o+4<=bank.byteLength){
  const size=u32(bank,o);
  if(!size)break;
  const end=Math.min(bank.byteLength,o+4+size);
  const body=bank.subarray(o+4,end);
  if(body.byteLength>8){
   const present=new Set();
   const tEnd=Math.min(body.byteLength,8+body[7]);
   for(let k=8;k<tEnd;k++)present.add(body[k]);
   for(const tr of used){
    if(!present.has(tr))return [null,'port map '+name+'/'+variant+' names tracks missing from clip at '+o+'; pose unmapped'];
   }
  }
  o+=4+size;
 }
 return [smap.slice(),given?'CE port: port map for '+name+' costume '+variant+'; every mapped track present in the bank'
  :'replayed from the port overlay (local-catalog.js); every mapped track present in the bank'];
}

function buildCostume(arc,label,variant,modelRows,overlayRows,name,portMaps,baseAddr){
 const m=modelInfo(arc,modelRows[0]);
 if(!m)return null;
 const sides=[];
 for(let s=0;s<2;s++){
  const info=overlayInfo(arc,overlayRows[s]);
  sides.push({side:'P'+(s+1),model_row:modelRows[s],overlay_row:overlayRows[s],
   textures:info?info.texture_children:null});
 }
 let [smap,status]=slotMap(arc,overlayRows[0],variant,baseAddr);
 if(smap===null&&name){
  const [psmap,pstatus]=portSlotMap(arc,name,variant,modelRows[0],overlayRows[0],portMaps,baseAddr);
  if(pstatus){smap=psmap;status=pstatus;}
 }
 return {label,variant,nodes:m.nodes,sides,slot_map:smap,slot_map_source:status};
}

function clipFrames(bank){
 const out=[];
 let o=0;
 while(o+4<=bank.byteLength){
  const size=u32(bank,o);
  if(!size)break;
  const end=Math.min(bank.byteLength,o+4+size);
  const body=bank.subarray(o+4,end);
  out.push(body.byteLength>=8?u16(body,4):0);
  o+=4+size;
 }
 return out;
}

function attachMoveLabels(arc,chars,labels){
 if(!labels||!Array.isArray(labels.characters))return;
 const src=new Map();
 for(const c of labels.characters)src.set(c.id,c);
 for(const ch of chars){
  const jp=src.get(ch.id);
  if(!jp||ch.origin!=='retail')continue;
  for(let ci=0;ci<ch.costumes.length;ci++){
   const cos=ch.costumes[ci];
   const kids=arc.children(cos.sides[0].model_row);
   const frames=kids&&kids.length>=2?clipFrames(kids[1]):[];
   const key=ci===0?'frames_a':'frames_b';
   cos.moves=[];
   for(const m of jp.moves||[]){
    if(m.slot>=0&&m.slot<frames.length&&frames[m.slot]===m[key]){
     cos.moves.push({slot:m.slot,role:m.role,label:m.label,request:m.request});
    }
   }
   cos.moves_source=MOVES_SRC;
  }
 }
}

// What each motion request is for. These are this site's own descriptions of the request numbers; which clip a request
// plays, and how many poses and Fever clips a dancer has, is read from the opened executable.
function moveRequests(poses,fevers,hit){
 const out=[],add=(role,request,label)=>out.push({role,label,request});
 const run=(role,first,count,label)=>{for(let i=0;i<count;i++)add(role,first+i,label+(i+1));};
 add('Start',106,'WAIT');add('Start',103,'INDIVIDUAL1');add('Start',104,'INDIVIDUAL2');add('Start',0,'NEUTRAL');
 const starts=[1,5,11,17,23,31,37,41,43];
 for(let l=0;l<8;l++)run('Grid',starts[l],finish(l)-starts[l],'L'+l+' bar ');
 for(let l=0;l<8;l++)add('Finish/Groovin',finish(l),'FINISH L'+l);
 function finish(l){return l===7?42:starts[l+1]-1;}
 run('Pose',101,poses,'POSE');
 for(let i=0;i<3;i++)add('Solo 4',50+i,'code '+(50+i)+' (1 bars)');
 for(let i=0;i<6;i++)add('Solo 8',60+i,'code '+(53+2*i)+' (2 bars)');
 for(let i=0;i<4;i++)add('Solo 16',70+i,'code '+(65+4*i)+' (4 bars)');
 run('Miss',124,5,'MISS');add('Miss',129,'MISS special');
 const fight='Attack/Dodge/Guard/Reflect';
 add(fight,110,'ATTACK');add(fight,170,'DODGE');add(fight,171,'GUARD');add(fight,172,'REFLECT');
 add('Tired',123,'TIRED');
 run('Down',200,3,'DOWN');if(hit>=200&&hit<=204)add('Down',hit,'hit reaction');
 run('Fever',160,fevers,'FEVER');
 run('Duet end',180,6,'DUET');
 for(let i=0;i<6;i++)add('Duet end',190+i,'DUET'+(i+1)+' alt');
 add('Duet end',186,'special');
 run('Win/Lose',140,4,'WIN');run('Win/Lose',150,3,'LOSE');
 return out;
}

function exeU8(exe,addr){
 const off=0x800+(addr-0x80010000);
 return off<0||off>=exe.byteLength?-1:exe[off];
}

// Clip slot of a motion request. The table has three runs: dance steps, solos, and the rest from request 100.
function clipSlot(exe,request){
 return exeU8(exe,CLIP_SLOTS+request+(request<43?0:request<100?34:16));
}

function exeLabels(exe,lay){
 const seen=new Set();
 for(let r=1;r<43;r++){const v=clipSlot(exe,r);if(v>0&&v<255)seen.add(v);}
 if(seen.size!==42)return null;
 const request_slot={};
 for(const m of moveRequests(2,5,203).concat([{request:204}])){
  const slot=clipSlot(exe,m.request);
  if(slot>=0&&slot<255)request_slot[m.request]=slot;
 }
 return {request_slot,movesOf:cid=>moveRequests(exeU8(exe,POSE_COUNT+cid),exeU8(exe,FEVER_COUNT+cid),exeU8(exe,lay.hitAddr+2*cid))};
}

function attachExeLabels(arc,chars,labels){
 for(const ch of chars){
  if(ch.origin!=='retail')continue;
  for(const cos of ch.costumes){
   const kids=arc.children(cos.sides[0].model_row),frames=kids&&kids.length>=2?clipFrames(kids[1]):[];
   cos.moves=[];
   for(const m of labels.movesOf(ch.id)){
    const slot=labels.request_slot[m.request];
    if(slot<frames.length&&frames[slot]>0)cos.moves.push({slot,role:m.role,label:m.label,request:m.request});
   }
   cos.moves_source=EXE_MOVES_SRC;
  }
 }
}

function cleanName(bytes){
 let end=0;
 while(end<bytes.byteLength&&end<16&&bytes[end])end++;
 if(end<2||end===bytes.byteLength||end===16)return null;
 const text=String.fromCharCode(...bytes.subarray(0,end));
 if(!/^[A-Za-z][A-Za-z0-9 .&'()-]*$/.test(text))return null;
 return text.toLowerCase().replace(/(^|[^a-z'])([a-z])/g,(m,a,b)=>a+b.toUpperCase());
}

function vsName(exe,lay,id){
 if(id>=lay.nameIds)return null;
 const off=0x800+(lay.vsNames+4*id-0x80010000);
 if(off+4>exe.byteLength)return null;
 const at=0x800+(u32(exe,off)-0x80010000);
 return at<0x800||at>=exe.byteLength?null:cleanName(exe.subarray(at,at+16));
}

// A CE roster record names its dancer's archive rows by their packed directory entries (sector, size / 16, bit 31 =
// compressed) as they are in the file it came from, so `directory` must be that file's own, not an expanded copy's.
function rosterDancers(arc,directory){
 const rowOf=new Map(),out=[];
 directory.forEach((e,i)=>{
  if(!e.size)return;
  const key=(((e.offset>>>11)|(((e.size+15)>>>4)<<16)|(e.compressed?0x80000000:0))>>>0);
  if(!rowOf.has(key))rowOf.set(key,i);
 });
 for(let i=0;i<ROSTER_IDS;i++){
  const row=RECORD_FIRST_ROW+i;
  if(row>=arc.count)break;
  const off=u32(arc.data,8+8*row),b=arc.data.subarray(off,off+u32(arc.data,12+8*row));
  if(b.byteLength<RECORD_HEADER+26)continue;
  const counts=[u16(b,8),u16(b,10)],sides=[];
  let p=RECORD_HEADER,name=null,bad=!counts[0]||!counts[1];
  for(let s=0;s<2&&!bad;s++)for(let k=0;k<counts[s];k++){
   if(p+6>b.byteLength||p+6+u16(b,p+4)>b.byteLength||b[p+3]!==0x80){bad=true;break;}
   const data=b.subarray(p+6,p+6+u16(b,p+4));
   if(k===0){
    if(data.byteLength!==20){bad=true;break;}
    const [tex,altTex,model,altModel]=[0,4,8,12].map(o=>rowOf.get(u32(data,o)));
    sides.push({tex,altTex,model,altModel});
   }else if(!name&&data.byteLength>=3&&data.byteLength<=12&&data[data.byteLength-1]===0)name=cleanName(data);
   p=p+6+data.byteLength+3&~3;
  }
  if(bad||sides.some(s=>Object.values(s).some(v=>v===undefined)))continue;
  out.push({id:ROSTER_FIRST+i,name,sides,stage:u32(b,0)?rowOf.get(u32(b,0)):undefined});
 }
 return out;
}

function stageList(arc,exe,chars,extraStages){
 const names=new Map();
 for(const c of chars)names.set(c.id,c.name);
 const out=[];
 function add(number,name,row,note){
  if(!Number.isInteger(row)||row<0||row>=arc.count)return;
  const kids=arc.children(row);
  if(kids&&kids.length>0&&isDbi(kids[0])){
   const e={number,name,row,members:kids.length};
   if(note)e.note=note;
   out.push(e);
  }
 }
 for(let n=0;n<13;n++){
  const row=exeU16(exe,STAGE_TABLE+2*n);
  const name=n===12?'Ending TV studio':((names.has(n)?names.get(n):'Character '+n)+"'s stage");
  if(n===6){
   for(let k=0;k<3;k++){
    add(n,name+' (variant '+(k+1)+' of 3)',exeU16(exe,STAGE_RANDOM+2*k),'the game picks one at random');
   }
  }else{
   add(n,name,row,'');
  }
 }
 for(const s of extraStages||[]){
  if(s&&Number.isInteger(s.row)&&!out.some(o=>o.row===s.row)){
   add(s.number===undefined?null:s.number,s.name,s.row,'CE stage');
  }
 }
 return out;
}

function build(opts){
 const {bust2,exe,ports=[],stages=[],labels=null,portMaps={},p1Base=P1_BASE,directory=null}=opts||{};
 const arc=openArchive(bust2);
 checkExe(exe);
 const layout=detectLayout(arc,exe);
 const lay=LAYOUTS.find(l=>l.name===layout);
 const modelRow=(c,s,cid)=>tableGet(exe,lay.modelAddr,lay.ids,c,s,cid);
 const overlayRow=(c,s,cid)=>tableGet(exe,lay.overlayAddr,lay.ids,c,s,cid);
 const chars=[];
 function add(cid,name,origin,costumes){
  const cs=costumes.filter(Boolean);
  if(cs.length)chars.push({id:cid,name,origin,costumes:cs});
 }
 for(let cid=0;cid<18;cid++){
  add(cid,RETAIL_NAMES[cid],'retail',[0,1].map(c=>buildCostume(
   arc,COSTUME_LABELS[c],c,[modelRow(c,0,cid),modelRow(c,1,cid)],
   [overlayRow(c,0,cid),overlayRow(c,1,cid)],null,portMaps,p1Base)));
 }
 const extraStages=stages.slice(),portName=(name,id)=>!name?'Dancer '+id:RETAIL_NAMES.includes(name)?name+' (BAG1)':name;
 if(layout==='ce'){
  if(!ports.length){
   for(let id=21;id<25;id++){
    const name=portName(vsName(exe,lay,id),id);
    add(id,name,'ce-port',[0,1].map(c=>buildCostume(arc,COSTUME_LABELS[c],c,[modelRow(c,0,id),modelRow(c,1,id)],
     [overlayRow(c,0,id),overlayRow(c,1,id)],name,portMaps,p1Base)));
   }
   const dir=directory||Array.from({length:arc.count},(_,i)=>({offset:u32(arc.data,8+8*i),size:u32(arc.data,12+8*i),compressed:false}));
   for(const d of rosterDancers(arc,dir)){
    const name=portName(d.name,d.id);
    add(d.id,name,'ce-port',[['model','tex'],['altModel','altTex']].map(([m,t],c)=>buildCostume(arc,COSTUME_LABELS[c],c,
     d.sides.map(s=>s[m]),d.sides.map(s=>s[t]),name,portMaps,p1Base)));
    if(d.stage!==undefined)extraStages.push({number:null,name:name+"'s stage"+(d.stage<OWN_ROWS?' (shared with another dancer)':''),row:d.stage});
   }
  }
  if(!ports.some(p=>p&&p.id===19))add(19,'Frida','ce-port',[0,1].map(i=>buildCostume(
   arc,'Costume '+String.fromCharCode(65+i),i,[modelRow(2+i,0,0),modelRow(2+i,1,0)],
   [overlayRow(2+i,0,0),overlayRow(2+i,1,0)],'Frida',portMaps,p1Base)));
  for(const p of ports){
   const r=p&&p.rows?p.rows:{};
   add(p.id,p.name,'ce-port',[
    buildCostume(arc,COSTUME_LABELS[0],0,[r.model,r.model],[r.tex1,r.tex2],p.name,portMaps,p1Base),
    buildCostume(arc,COSTUME_LABELS[1],1,[r.alt_model,r.alt_model],[r.alt_tex1,r.alt_tex2],p.name,portMaps,p1Base)
   ]);
  }
  if(!chars.some(c=>c.id===20)){
   add(20,'Hamm','ce-port',[0,1].map(c=>buildCostume(
    arc,COSTUME_LABELS[c],c,[modelRow(c,0,20),modelRow(c,1,20)],
    [overlayRow(c,0,20),overlayRow(c,1,20)],'Hamm',portMaps,p1Base)));
  }
 }
 chars.sort((a,b)=>a.id-b.id);
 const found=labels?null:exeLabels(exe,lay);
 if(found)attachExeLabels(arc,chars,found);else attachMoveLabels(arc,chars,labels);
 const stg=stageList(arc,exe,chars,extraStages);
 const missing=[];
 const unposed=chars.filter(c=>c.costumes.some(k=>!k.slot_map)).map(c=>c.name);
 if(unposed.length)missing.push('Shown in the rest pose, because the bone map could not be read: '+unposed.join(', ')+'.');
 if(!labels&&!found)missing.push('Move names could not be read from this executable, so clips are unlabelled.');
 if(layout==='ce'&&!ports.length)missing.push('Song titles, and the stages of Frida, Hamm, Pinky, Gas-O, Heat (BAG1) and Strike (BAG1), cannot be read from the disc by name yet. The BUST2.BIN builder can still open any archive row by number.');
 return {
  stages:stg,
  songs:[],
  disc:{data_headroom_sectors:null,note:DISC_NOTE},
  schema:'bag2ce-move-viewer-catalog/v1',
  generated_by:'local-catalog.js',
  build:{bust2_bin_bytes:bust2.byteLength,archive_rows:arc.count,layout},
  texture_rule:TEX_RULE,
  request_slot:found?found.request_slot:labels&&labels.request_slot?labels.request_slot:{},
  request_slot_source:found?EXE_REQ_SRC:REQ_SRC,
  missing,
  characters:chars
 };
}

return {findMaps,detectLayout,build};
});
