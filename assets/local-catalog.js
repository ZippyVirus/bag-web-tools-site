/* New CE tooling. Local Move Viewer catalog builder; no network, storage, or DOM. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;else root.LocalCatalog=api;
})(globalThis,function(){
'use strict';
// Addresses CE shares with the USA executable: the P1 overlay, the stage rows and the motion tables.
const USA={p1Base:0x801CC510,stageTable:0x80056958,stageRandom:0x80056974,clipSlots:0x80052b84,poseCount:0x80052b48,feverCount:0x80052b70,endingAddr:0x80056910};
const LAYOUTS=[
 {name:'ce',modelAddr:0x8005f408,overlayAddr:0x8005f210,ids:32,hitAddr:0x8005f088,vsNames:0x8005f0c0,nameIds:27,feverAddr:0x8005f130,feverIds:27,
   drawSize:0x80056b48,floorHeight:0x80052c7c,floorBytes:1,...USA},
 {name:'retail',modelAddr:0x80056850,overlayAddr:0x80056778,ids:18,hitAddr:0x800527d0,vsNames:0x800527f4,nameIds:19,feverAddr:0x80056704,feverIds:18,
   drawSize:0x80052c7c,floorHeight:0x80052c9c,floorBytes:2,...USA},
 // Bust A Move 2 (Japan), SLPM_862.19: the same tables, linked elsewhere; every archive row is the USA row - 34.
 // Only the Fever rows are the USA row + 2.
 {name:'jp',modelAddr:0x80055258,overlayAddr:0x80055180,ids:18,hitAddr:0x80051458,vsNames:0x8005147c,nameIds:19,feverAddr:0x8005510c,feverIds:18,
   drawSize:0x80051904,floorHeight:0x80051924,floorBytes:2,
  p1Base:0x801CC090,stageTable:0x80055360,stageRandom:0x8005537c,clipSlots:0x8005180c,poseCount:0x800517d0,feverCount:0x800517f8,endingAddr:0x80055318}
];
const ENDING_IDS=18,HIDDEN_ROSTER=[41];
// Rows with pictures of several dancers, a hidden one among them; left out only on a disc that has the hidden record.
const HIDDEN_SHARED_ROWS=[10,43,556];
const RETAIL_NAMES=['Heat','Strike','Comet','Tsutomu','Kelly','Shorty','Pander','Kitty-N','Hiro',
 'Bi-O','Capoeira','Robo-Z Gold','Columbo','Sushi Boy','Chichi & Sally',
 'Michael Doi','McLoad','Hustle Kong'];
const CE_PORTS=Object.freeze([
 {id:19,name:'Frida',rows:{tex1:34,tex2:36,model:37,alt_tex1:44,alt_tex2:45,alt_model:37}},
 {id:20,name:'Hamm',rows:{tex1:46,tex2:47,model:48,alt_tex1:134,alt_tex2:136,alt_model:138}},
 {id:21,name:'Pinky',rows:{tex1:124,tex2:126,model:128,alt_tex1:140,alt_tex2:142,alt_model:144}},
 {id:22,name:'Gas-O',rows:{tex1:196,tex2:198,model:200,alt_tex1:202,alt_tex2:204,alt_model:206}},
 {id:23,name:'Heat (BAG1)',rows:{tex1:214,tex2:216,model:220,alt_tex1:222,alt_tex2:224,alt_model:226}},
 {id:24,name:'Strike (BAG1)',rows:{tex1:161,tex2:162,model:500,alt_tex1:154,alt_tex2:158,alt_model:410}},
 {id:32,name:'Burger Dog',rows:{tex1:568,tex2:569,model:570,alt_tex1:571,alt_tex2:572,alt_model:573}},
 {id:33,name:'Kelly (BAG1)',rows:{tex1:584,tex2:585,model:586,alt_tex1:587,alt_tex2:588,alt_model:589}},
 {id:34,name:'Shorty (BAG1)',rows:{tex1:592,tex2:593,model:594,alt_tex1:595,alt_tex2:596,alt_model:597}},
 {id:35,name:'Hiro (BAG1)',rows:{tex1:600,tex2:601,model:602,alt_tex1:603,alt_tex2:604,alt_model:605}},
 {id:36,name:'Kitty-N (BAG1)',rows:{tex1:608,tex2:609,model:610,alt_tex1:611,alt_tex2:612,alt_model:613}},
 {id:37,name:'Capoeira (BAG1)',rows:{tex1:616,tex2:617,model:618,alt_tex1:619,alt_tex2:620,alt_model:621}},
 {id:38,name:'Robo-Z (BAG1)',rows:{tex1:624,tex2:625,model:626,alt_tex1:627,alt_tex2:628,alt_model:629}},
 {id:40,name:'Columbo (BAG1)',rows:{tex1:640,tex2:641,model:642,alt_tex1:643,alt_tex2:644,alt_model:645}}
]);
const COSTUME_LABELS=['Main costume','Second costume'];
const DISC_NOTE='Free sectors under the 71:00 data limit in this build; BUST2.BIN growth uses it (the disc copy is LZB-compressed, so raw growth overstates the disc cost).';
const TEX_RULE='P1 overlay rows: skip the TIM before DBI_; texture slot k = k-th remaining TIM';
const REQ_SRC='BAG2JP move tables (static, Japanese executable): game motion request -> clip slot';
const MOVES_SRC='BAG2JP move tables (static, Japanese executable); kept where frame counts match this bank';
const EXE_REQ_SRC='read from the opened executable: game motion request -> clip slot';
const EXE_MOVES_SRC="this dancer's motion tables in the opened executable";
// CE roster dancers: ids from 32, one record per archive row from 501. The game's directory entry is 4 bytes.
// In a match player 1's roster dancer has id 25.
const ROSTER_SLOT=25;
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
 throw Error('Unrecognised executable: character model tables did not match the CE, USA or Japanese layout.');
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
function clipSlot(exe,lay,request){
 return exeU8(exe,lay.clipSlots+request+(request<43?0:request<100?34:16));
}

function exeLabels(exe,lay){
 const seen=new Set();
 for(let r=1;r<43;r++){const v=clipSlot(exe,lay,r);if(v>0&&v<255)seen.add(v);}
 if(seen.size!==42)return null;
 const request_slot={};
 for(const m of moveRequests(2,5,203).concat([{request:204}])){
  const slot=clipSlot(exe,lay,m.request);
  if(slot>=0&&slot<255)request_slot[m.request]=slot;
 }
 return {request_slot,movesOf:cid=>moveRequests(exeU8(exe,lay.poseCount+cid),exeU8(exe,lay.feverCount+cid),exeU8(exe,lay.hitAddr+2*cid))};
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

// The game draws dancer `id` at a size (the viewer's is 128) and stands ids from 12 on lower by a fixed height, because their
// clips keep the body too high (Actor_BindData 80029088, Actor_InitControl 8002B40C). The height is added after the size
// (pose root 80012F84), so it is converted to the viewer's size here. CE stores heights as bytes in units of 4.
const VIEWER_SIZE=128,FIRST_LOWERED=12,PAIR_ID=14,PAIR_COMPANION={size:60,lower:48};
const signed=(v,bits)=>v<<32-bits>>32-bits;
function placement(exe,lay,id,rec){
 const size=rec?rec.drawSize:exeU8(exe,lay.drawSize+id),at=id-FIRST_LOWERED;
 if(!(size>0))return {ground:0};
 const height=rec?rec.floorHeight:at<0?0:lay.floorBytes===1?signed(exeU8(exe,lay.floorHeight+at),8)*4
  :signed(exeU16(exe,lay.floorHeight+2*at),16);
 const out={ground:height*VIEWER_SIZE/size};
 // The second dancer of Chichi & Sally has a size and a height of her own.
 if(id===PAIR_ID)out.companion={scale:VIEWER_SIZE*PAIR_COMPANION.size/size,ground:(height-PAIR_COMPANION.lower)*VIEWER_SIZE/size};
 return out;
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

function directoryOf(arc,directory){
 return directory||Array.from({length:arc.count},(_,i)=>({offset:u32(arc.data,8+8*i),size:u32(arc.data,12+8*i),compressed:false}));
}
function packedKey(e){
 if(!e||!e.size)return 0;
 return (((e.offset>>>11)|(((e.size+15)>>>4)<<16)|(e.compressed?0x80000000:0))>>>0);
}
function rowsByKey(dir){
 const map=new Map();
 dir.forEach((e,i)=>{
  const key=packedKey(e);
  if(!key)return;
  let list=map.get(key);
  if(!list){list=[];map.set(key,list);}
  list.push(i);
 });
 return map;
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
function parseRecord(arc,row){
 if(row<0||row>=arc.count)return null;
 const off=u32(arc.data,8+8*row),size=u32(arc.data,12+8*row);
 if(off+size>arc.data.byteLength||size<RECORD_HEADER+26)return null;
 const b=arc.data.subarray(off,off+size);
 const head=recordHeader(b),counts=head.counts,blocks=[];
 const sizeAt=LAYOUTS[0].drawSize+ROSTER_SLOT,heightAt=LAYOUTS[0].floorHeight+ROSTER_SLOT-FIRST_LOWERED;
 let p=head.size,name=null,drawSize=0,floorHeight=0;
 if(!counts[0]||!counts[1])return null;
 for(let s=0;s<2;s++)for(let k=0;k<counts[s];k++){
  if(p+6>b.byteLength||p+6+u16(b,p+4)>b.byteLength||b[p+3]!==0x80)return null;
  const data=b.subarray(p+6,p+6+u16(b,p+4)),to=u32(b,p),holds=a=>a>=to&&a<to+data.byteLength;
  if(holds(sizeAt))drawSize=data[sizeAt-to];
  if(holds(heightAt))floorHeight=signed(data[heightAt-to],8)*4;
  if(k===0){
   if(data.byteLength!==20)return null;
   blocks.push([0,4,8,12,16].map(o=>u32(data,o)));
  }else if(!name&&data.byteLength>=3&&data.byteLength<=12&&data[data.byteLength-1]===0)name=cleanName(data);
  p=p+6+data.byteLength+3&~3;
 }
 return {row,name,stageKey:u32(b,0),stageSize:head.size===68?sameSize(b,12+4*STAGE_SIZE_AT,4):null,blocks,drawSize,floorHeight};
}
function recordRows(rec,byKey){
 const rows=[];
 const keys=[rec.stageKey,...rec.blocks[0],...rec.blocks[1]];
 for(const k of keys){
  if(!k)continue;
  const l=byKey.get(k);
  if(l)for(const r of l)rows.push(r);
 }
 return rows;
}
// Rows belonging to roster dancers that are kept out of the public tools.
function hiddenRows(data,directory){
 const arc=openArchive(data);
 if(!arc.data||arc.count<=RECORD_FIRST_ROW)return [];
 const dir=directoryOf(arc,directory),byKey=rowsByKey(dir);
 const hiddenIds=new Set(HIDDEN_ROSTER),hide=new Set(),keep=new Set();
 for(let i=0;i<ROSTER_IDS;i++){
  const id=ROSTER_FIRST+i,rec=parseRecord(arc,RECORD_FIRST_ROW+i);
  if(!rec)continue;
  const rows=recordRows(rec,byKey);
  if(hiddenIds.has(id)){hide.add(rec.row);for(const r of rows)hide.add(r);}
  else for(const r of rows)keep.add(r);
 }
 const out=new Set(Array.from(hide).filter(r=>!keep.has(r)));
 if(out.size)for(const r of HIDDEN_SHARED_ROWS)out.add(r);
 return Array.from(out).sort((a,b)=>a-b);
}
// A CE roster record names its dancer's archive rows by their packed directory entries (sector, size / 16, bit 31 =
// compressed) as they are in the file it came from, so `directory` must be that file's own, not an expanded copy's.
function rosterDancers(arc,directory){
 const byKey=rowsByKey(directory),out=[];
 const first=key=>{const l=byKey.get(key);return l?l[0]:undefined;};
 // Two rows can be stored once; then the second costume's is the later one.
 const second=(key,main)=>{const l=byKey.get(key);return l?l[key===main&&l.length===2?1:0]:undefined;};
 for(let i=0;i<ROSTER_IDS;i++){
  const rec=parseRecord(arc,RECORD_FIRST_ROW+i);
  if(!rec)continue;
  const sides=rec.blocks.map(w=>({tex:first(w[0]),altTex:second(w[1],w[0]),model:first(w[2]),altModel:second(w[3],w[2]),fever:w[4]?first(w[4]):undefined}));
  if(sides.some(s=>s.tex===undefined||s.altTex===undefined||s.model===undefined||s.altModel===undefined))continue;
  out.push({id:ROSTER_FIRST+i,name:rec.name,sides,stage:rec.stageKey?first(rec.stageKey):undefined,stageSize:rec.stageSize,drawSize:rec.drawSize,floorHeight:rec.floorHeight});
 }
 return out;
}

function portStages(exe,chars){
 const names=new Map(chars.map(c=>[c.id,c.name]));
 const out=[{number:null,name:"Frida's stage",row:41,size:fridaStageSize(exe)}];
 let start=-1;
 for(let o=0x800;o+24<=exe.byteLength;o+=4){
  if(exe[o]===0x8E&&exe[o+1]===20&&exe[o+12]===0x8F&&exe[o+13]===21){start=o;break;}
 }
 if(start>=0){
  for(let i=0;i<16;i++){
   const o=start+12*i;
   if(o+12>exe.byteLength||exe[o]!==0x8E+i||exe[o+1]!==20+i)break;
   const id=exe[o+1],row=exe[o+2];
   out.push({number:null,name:(names.has(id)?names.get(id):'Dancer '+id)+"'s stage",row,size:listedStageSize(exe,o)});
  }
 }
 return out;
}

/* The size at which the game draws a stage of Community Edition, of 4096. The loader of every added stage writes 14 values
   into the game, and numbers 9 to 11 are the size (x, y, z): a dancer record holds them behind its first 12 bytes; an
   entry of the stage list points at them, or at the first value of 14 pairs of address and value; the loader of Frida's stage has the
   addresses, her values and the normal ones (size 1024) in three rows of 13. null when it is not there. */
const STAGE_SIZE_AT=9,NORMAL_STAGE_SIZE=1024;
function sameSize(b,at,step){
 if(at<0||at+2*step+4>b.byteLength)return null;
 const v=u32(b,at);
 return v>=256&&v<=16384&&u32(b,at+step)===v&&u32(b,at+2*step)===v?v:null;
}
function listedStageSize(exe,entry){
 const at=0x800+(u32(exe,entry+4)-0x80010000);
 if(at<0x800||at+112>exe.byteLength)return null;
 const pair=at+8*STAGE_SIZE_AT,address=u32(exe,pair-4);
 if(address>>>16===0x8005&&u32(exe,pair+4)===address+4&&u32(exe,pair+12)===address+8)return sameSize(exe,pair,8);
 return sameSize(exe,at+4*STAGE_SIZE_AT,4);
}
function fridaStageSize(exe){
 for(let o=0x800;o+116<=exe.byteLength;o+=4){
  const address=u32(exe,o);
  if(address>>>16!==0x8005||u32(exe,o+4)!==address+4||u32(exe,o+8)!==address+8)continue;
  if(sameSize(exe,o+104,4)===NORMAL_STAGE_SIZE){const v=sameSize(exe,o+52,4);if(v)return v;}
 }
 return null;
}

const EVENT_LIST_ADDR=0x8004F460,OVL_MIN=0x801DB1B8,OVL_MAX=0x80200000;
const EVENT_SLOTS=[['counts',0x80052E50],['effects',0x80052E80],['cues',0x80052EB0],['hold',0x80052EE0]];
function exeOff(addr){return 0x800+(addr-0x80010000);}
function inOvl(a){return a>=OVL_MIN&&a<OVL_MAX;}
function readExeValues(exe,ptr,stride){
 const off=exeOff(ptr);
 if(off<0x800||off+13*stride+4>exe.byteLength)return null;
 return Array.from({length:14},(_,i)=>u32(exe,off+i*stride));
}
function fridaEventPointers(exe){
 const out={};
 for(const [k,slot] of EVENT_SLOTS){
  const sOff=exeOff(slot);
  if(sOff<0x800||sOff+4>exe.byteLength)return null;
  const norm=u32(exe,sOff);
  for(let o=0x800;o+108<=exe.byteLength;o+=4){
   if(u32(exe,o)!==slot||u32(exe,o+104)!==norm)continue;
   const v=u32(exe,o+52);
   if(inOvl(v)){out[k]=v;break;}
  }
  if(out[k]===undefined)return null;
 }
 return out;
}
function stageEventTables(opts){
 const {bust2,exe,directory=null}=opts||{};
 const out={},bad=new Set();
 if(!(exe instanceof Uint8Array))return out;
 function put(row,p){
  if(!Number.isInteger(row)||row<=0||!p||bad.has(row))return;
  if(!inOvl(p.counts)||!inOvl(p.effects)||!inOvl(p.cues)||!inOvl(p.hold))return;
  const prev=out[row];
  if(prev){
   if(prev.counts!==p.counts||prev.effects!==p.effects||prev.cues!==p.cues||prev.hold!==p.hold){
    delete out[row];bad.add(row);
   }
   return;
  }
  out[row]=p;
 }
 const listOff=exeOff(EVENT_LIST_ADDR),entries=[];
 for(let n=0;n<8;n++){
  const o=listOff+12*n;
  if(o<0x800||o+12>exe.byteLength)break;
  const marker=exe[o],row=exe[o+2],ptr=u32(exe,o+4),stride=exe[o+8];
  if(marker<0x80||!row||(stride!==4&&stride!==8))break;
  const vOff=exeOff(ptr);
  if(vOff<(stride===8?0x804:0x800)||vOff+13*stride+4>exe.byteLength)break;
  entries.push({row,stride,vOff,vals:Array.from({length:14},(_,i)=>u32(exe,vOff+i*stride))});
 }
 let idx=null;
 for(const e of entries){
  if(e.stride!==8)continue;
  const found={};
  for(let i=0;i<14;i++){
   const a=u32(exe,e.vOff-4+i*8);
   for(const [k,slot] of EVENT_SLOTS)if(a===slot)found[k]=i;
  }
  if(EVENT_SLOTS.every(([k])=>found[k]!==undefined)){idx=found;break;}
 }
 const pick=vals=>({counts:vals[idx.counts],effects:vals[idx.effects],cues:vals[idx.cues],hold:vals[idx.hold]});
 if(idx){
  for(const e of entries)put(e.row,pick(e.vals));
  let arc=null;
  try{arc=bust2?openArchive(bust2):null;}catch(_){arc=null;}
  if(arc&&arc.data){
   const dir=directoryOf(arc,directory),byKey=rowsByKey(dir);
   for(let i=0;i<ROSTER_IDS;i++){
    const r=RECORD_FIRST_ROW+i;
    if(!parseRecord(arc,r))continue;
    const off=u32(arc.data,8+8*r),size=u32(arc.data,12+8*r);
    const b=arc.data.subarray(off,off+size),head=recordHeader(b);
    if(!head.hasStage)continue;
    const rows=byKey.get(u32(b,0));
    if(!rows||!rows.length)continue;
    let vals=null;
    if(head.size===68)vals=Array.from({length:14},(_,k)=>u32(b,12+4*k));
    else if(head.size===20){
     const ptr=u32(b,12),stride=u16(b,16);
     if(ptr&&(stride===4||stride===8))vals=readExeValues(exe,ptr,stride);
    }
    if(vals)put(rows[0],pick(vals));
   }
  }
 }
 put(41,fridaEventPointers(exe));
 return out;
}

function rowValid(arc,row){
 if(!Number.isInteger(row)||row<=0||row>=arc.count)return false;
 if(arc.data)return 12+8*row+4<=arc.data.byteLength&&u32(arc.data,12+8*row)>0;
 return !!arc.children(row);
}

function charPackages(arc,exe,lay,ch,rosterFever){
 const pkgs=[];
 const push=(label,row)=>{if(rowValid(arc,row))pkgs.push({label,row});};
 if(ch.id<lay.feverIds)push('Fever dances',exeU16(exe,lay.feverAddr+4*ch.id));
 else if(rosterFever.has(ch.id))push('Fever dances',rosterFever.get(ch.id));
 if(ch.origin==='retail'&&lay.endingAddr){
  push('Ending model, main costume',exeU16(exe,lay.endingAddr+2*ch.id));
  push('Ending model, second costume',exeU16(exe,lay.endingAddr+2*(ENDING_IDS+ch.id)));
 }
 return pkgs;
}

function stageList(arc,exe,lay,chars,extraStages,hiddenSet){
 const names=new Map();
 for(const c of chars)names.set(c.id,c.name);
 const out=[];
 function add(number,name,row,note,size){
  if(!Number.isInteger(row)||row<0||row>=arc.count||hiddenSet.has(row))return;
  const kids=arc.children(row);
  if(kids&&kids.length>0&&isDbi(kids[0])){
   const e={number,name,row,members:kids.length};
   if(note)e.note=note;
   if(size)e.size=size;
   out.push(e);
  }
 }
 for(let n=0;n<13;n++){
  const row=exeU16(exe,lay.stageTable+2*n);
  const name=n===12?'Ending TV studio':((names.has(n)?names.get(n):'Character '+n)+"'s stage");
  if(n===6){
   for(let k=0;k<3;k++){
    add(n,name+' (variant '+(k+1)+' of 3)',exeU16(exe,lay.stageRandom+2*k),'the game picks one at random');
   }
  }else{
   add(n,name,row,'');
  }
 }
 for(const s of extraStages||[]){
  if(s&&Number.isInteger(s.row)&&!out.some(o=>o.row===s.row)){
   add(s.number===undefined?null:s.number,s.name,s.row,'CE stage',s.size);
  }
 }
 return out;
}

function build(opts){
 const {bust2,exe,ports=[],stages=[],labels=null,portMaps={},directory=null}=opts||{};
 const arc=openArchive(bust2);
 checkExe(exe);
 const layout=detectLayout(arc,exe);
 const lay=LAYOUTS.find(l=>l.name===layout),p1Base=opts.p1Base||lay.p1Base;
 const dir=directoryOf(arc,directory);
 const hidden=layout==='ce'?hiddenRows(arc,dir):[];
 const hiddenSet=new Set(hidden);
 const modelRow=(c,s,cid)=>tableGet(exe,lay.modelAddr,lay.ids,c,s,cid);
 const overlayRow=(c,s,cid)=>tableGet(exe,lay.overlayAddr,lay.ids,c,s,cid);
 const chars=[],rosterStages=[],rosterFever=new Map();
 function add(cid,name,origin,costumes,rec){
  if(HIDDEN_ROSTER.includes(cid))return;
  const cs=costumes.filter(Boolean);
  for(const c of cs)Object.assign(c,placement(exe,lay,cid,rec));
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
   for(const d of rosterDancers(arc,dir)){
    if(HIDDEN_ROSTER.includes(d.id))continue;
    const name=portName(d.name,d.id);
    add(d.id,name,'ce-port',[['model','tex'],['altModel','altTex']].map(([m,t],c)=>buildCostume(arc,COSTUME_LABELS[c],c,
     d.sides.map(s=>s[m]),d.sides.map(s=>s[t]),name,portMaps,p1Base)),d);
    if(d.stage!==undefined)rosterStages.push({number:null,name:name+"'s stage"+(d.stage<OWN_ROWS?' (shared with another dancer)':''),row:d.stage,size:d.stageSize});
    if(d.sides[0].fever!==undefined)rosterFever.set(d.id,d.sides[0].fever);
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
  if(!chars.some(c=>c.id===19)){
   add(19,'Frida','ce-port',[0,1].map(i=>buildCostume(
    arc,'Costume '+String.fromCharCode(65+i),i,[modelRow(2+i,0,0),modelRow(2+i,1,0)],
    [overlayRow(2+i,0,0),overlayRow(2+i,1,0)],'Frida',portMaps,p1Base)));
  }
  if(!chars.some(c=>c.id===20)){
   add(20,'Hamm','ce-port',[0,1].map(c=>buildCostume(
    arc,COSTUME_LABELS[c],c,[modelRow(c,0,20),modelRow(c,1,20)],
    [overlayRow(c,0,20),overlayRow(c,1,20)],'Hamm',portMaps,p1Base)));
  }
  const usedOvl=new Set();
  for(const ch of chars)for(const cos of ch.costumes)for(const s of cos.sides)usedOvl.add(s.overlay_row);
  function addThird(id){
   const ch=chars.find(c=>c.id===id);
   if(!ch||!ch.costumes[1])return;
   for(let c=2;c<=3;c++){
    const mRows=[modelRow(c,0,id),modelRow(c,1,id)],oRows=[overlayRow(c,0,id),overlayRow(c,1,id)];
    if(mRows.concat(oRows).some(r=>r<0||r>=arc.count))continue;
    if(oRows.some(r=>usedOvl.has(r)))continue;
    const o0=overlayInfo(arc,oRows[0]),o1=overlayInfo(arc,oRows[1]);
    if(!o0||o0.dbi_child===null||!o1||o1.dbi_child===null)continue;
    const m0=modelInfo(arc,mRows[0]),m1=modelInfo(arc,mRows[1]);
    if(!m0||!m1||m0.nodes!==ch.costumes[1].nodes)continue;
    const label=id===19?'Costume C':'Third costume';
    const cos=buildCostume(arc,label,1,mRows,oRows,ch.origin==='retail'?null:ch.name,portMaps,p1Base);
    if(cos){Object.assign(cos,placement(exe,lay,id));ch.costumes.push(cos);for(const r of oRows)usedOvl.add(r);}
   }
  }
  for(let id=0;id<18;id++)addThird(id);
  addThird(19);
  if(!ports.length)extraStages.push(...portStages(exe,chars),...rosterStages);
 }
 chars.sort((a,b)=>a.id-b.id);
 for(const ch of chars)ch.packages=charPackages(arc,exe,lay,ch,rosterFever);
 const found=labels?null:exeLabels(exe,lay);
 if(found)attachExeLabels(arc,chars,found);else attachMoveLabels(arc,chars,labels);
 const stg=stageList(arc,exe,lay,chars,extraStages,hiddenSet);
 const missing=[];
 const unposed=chars.filter(c=>c.costumes.some(k=>!k.slot_map)).map(c=>c.name);
 if(unposed.length)missing.push('Shown in the rest pose, because the bone map could not be read: '+unposed.join(', ')+'.');
 if(!labels&&!found)missing.push('Move names could not be read from this executable, so clips are unlabelled.');
 if(layout==='ce'&&!ports.length)missing.push('Song titles cannot be read from the disc by name yet. The ROM Builder can still open any archive row by number.');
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
  hidden_rows:hidden,
  characters:chars
 };
}

return {findMaps,detectLayout,build,hiddenRows,placement,stageEventTables,CE_PORTS};
});
