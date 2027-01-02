/* New CE tooling. LZB2 in-place encoder and verifier; byte-identical to reference/lzb_host.c. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;else root.LzbEncode=api;
})(globalThis,function(){
'use strict';
const HASH=1<<16,HASH_MASK=HASH-1,WIN=65536,CHAIN=24,MAXLEN=65535;
const LZB_MAGIC=0x32425A4C,LZB_HEADER=12,SECTOR=2048;
const INF=1e15;

function gam(n){
 return ((31-Math.clz32(n))<<1)+1;
}

function encode(bytes){
 if(!(bytes instanceof Uint8Array))throw new TypeError('Expected a Uint8Array.');
 const n=bytes.length;
 if(n<=SECTOR)return null;

 const r=new Uint8Array(n);
 for(let i=0;i<n;i++)r[i]=bytes[n-1-i];

 const head=new Int32Array(HASH);
 head.fill(-1);
 const prevp=new Int32Array(n+1);

 const nodeCost=new Float64Array(n+1);
 nodeCost.fill(INF);
 const nodeLen=new Int32Array(n+1);
 const nodeOff=new Int32Array(n+1);
 const nodeKind=new Int8Array(n+1);
 const nodeLastOff=new Int32Array(n+1);
 const nodeLitRun=new Int32Array(n+1);

 nodeCost[0]=0;
 nodeLen[0]=0;
 nodeOff[0]=0;
 nodeKind[0]=-1;
 nodeLastOff[0]=1;
 nodeLitRun[0]=0;

 function tryMatch(i,l,base,lmin,off,kind,lastoff){
  const cCost=nodeCost[i];
  for(let L=lmin;L<=l;L=(L<32?L+1:(L*2>l&&L!==l?l:L*2))){
   const mc=base+gam(kind===2?L-1:L);
   const idx=i+L;
   const cand=cCost+mc;
   if(cand<nodeCost[idx]){
    nodeCost[idx]=cand;
    nodeLen[idx]=L;
    nodeOff[idx]=off;
    nodeKind[idx]=kind;
    nodeLastOff[idx]=lastoff;
    nodeLitRun[idx]=0;
   }
   if(L===l)break;
  }
 }

 for(let i=0;i<n;i++){
  const cCost=nodeCost[i];
  const cKind=nodeKind[i];
  const cLastOff=nodeLastOff[i];
  const run=cKind===0?nodeLitRun[i]:0;
  const lc=8+(run===0?(cKind===-1?0:1)+gam(1):gam(run+1)-gam(run));
  if(cCost+lc<nodeCost[i+1]){
   nodeCost[i+1]=cCost+lc;
   nodeLen[i+1]=1;
   nodeOff[i+1]=0;
   nodeKind[i+1]=0;
   nodeLastOff[i+1]=cLastOff;
   nodeLitRun[i+1]=run+1;
  }
  const max=n-i<MAXLEN?n-i:MAXLEN;
  if(cKind===0&&i>=cLastOff){
   const sBase=i-cLastOff;
   let l=0;
   while(l<max&&r[sBase+l]===r[i+l])l++;
   if(l>=1)tryMatch(i,l,1,1,cLastOff,1,cLastOff);
  }
  if(i+3<=n){
   const h=((r[i]<<11)^(r[i+1]<<5)^r[i+2])&HASH_MASK;
   let tries=CHAIN;
   for(let p=head[h];p>=0&&i-p<=WIN&&tries-->0;p=prevp[p]){
    if(r[p]===r[i]&&r[p+1]===r[i+1]){
     let l=2;
     while(l<max&&r[p+l]===r[i+l])l++;
     const off=i-p;
     tryMatch(i,l,9+gam(((off-1)>>>8)+1),2,off,2,off);
    }
   }
   prevp[i]=head[h];
   head[h]=i;
  }
 }

 // Back-track the cheapest path into token ends, then emit in decoder order.
 const ends=new Int32Array(n+1);
 let nt=0;
 for(let i=n;i>0;i-=nodeLen[i])ends[nt++]=i;

 const T=new Uint8Array(n*2+64);
 let tl=0,cpos=0,cbits=8;
 function putbit(b){
  if(cbits===8){cpos=tl;T[tl++]=0;cbits=0;}
  if(b)T[cpos]|=1<<cbits;
  cbits++;
 }
 function putgamma(v){
  const k=31-Math.clz32(v);
  for(let i=k-1;i>=0;i--){putbit(0);putbit((v>>>i)&1);}
  putbit(1);
 }

 const tokNAfter=new Int32Array(nt+1);
 const tokLAfter=new Int32Array(nt+1);
 const tokKind=new Int8Array(nt+1);
 let ntok=0,pos=0,k=nt-1;
 while(k>=0){
  const e=ends[k];
  const ndKind=nodeKind[e];
  if(ndKind===0){
   let last=k;
   while(last>=0&&nodeKind[ends[last]]===0)last--;
   const runend=ends[last+1];
   if(ntok)putbit(0);
   putgamma(runend-pos);
   for(let q=pos;q<runend;q++)T[tl++]=r[q];
   pos=runend;
   k=last;
   tokNAfter[ntok]=pos;
   tokLAfter[ntok]=tl;
   tokKind[ntok]=0;
   ntok++;
  }else if(ndKind===1){
   putbit(0);
   putgamma(nodeLen[e]);
   pos=ends[k--];
   tokNAfter[ntok]=pos;
   tokLAfter[ntok]=tl;
   tokKind[ntok]=1;
   ntok++;
  }else{
   putbit(1);
   const off=nodeOff[e];
   putgamma(((off-1)>>>8)+1);
   T[tl++]=(off-1)&0xFF;
   putgamma(nodeLen[e]-1);
   pos=ends[k--];
   tokNAfter[ntok]=pos;
   tokLAfter[ntok]=tl;
   tokKind[ntok]=2;
   ntok++;
  }
 }

 // In-place cut search: pick the cut storing the fewest bytes.
 let bestT=-1,best=n,j=-1;
 let runmin=INF;
 const pmin=new Float64Array(ntok+1);
 for(let i=0;i<ntok;i++){
  const v=tokLAfter[i]-tokNAfter[i];
  if(v<runmin)runmin=v;
  pmin[i]=runmin;
 }
 for(let i=0;i<ntok;i++){
  const na=tokNAfter[i],la=tokLAfter[i];
  const limit=na-LZB_HEADER;
  const need=LZB_HEADER+la-na;
  let have=INF;
  while(j+1<ntok&&tokNAfter[j+1]<=limit)j++;
  if(j>=0)have=pmin[j];
  if(j+1<=i&&limit>(j>=0?tokNAfter[j]:0)){
   const sKind=tokKind[j+1],sLa=tokLAfter[j+1],sNa=tokNAfter[j+1];
   const v=sKind===0?sLa-sNa:sLa-limit;
   if(v<have)have=v;
  }
  if(have>=need){
   const stored=LZB_HEADER+(n-na)+la;
   if(stored<best){best=stored;bestT=i;}
  }
 }

 if(bestT<0||Math.floor((best+SECTOR-1)/SECTOR)>=Math.floor((n+SECTOR-1)/SECTOR)){
  return null;
 }

 const L=tokLAfter[bestT];
 const raw=n-tokNAfter[bestT];
 const out=new Uint8Array(LZB_HEADER+raw+L);
 const dv=new DataView(out.buffer);
 dv.setUint32(0,LZB_MAGIC,true);
 dv.setUint32(4,raw,true);
 dv.setUint32(8,L,true);
 if(raw>0)out.set(bytes.subarray(0,raw),LZB_HEADER);
 const base=LZB_HEADER+raw;
 for(let i=0;i<L;i++)out[base+i]=T[L-1-i];
 return out;
}

function verifyInPlace(stored,original){
 if(!(stored instanceof Uint8Array)||!(original instanceof Uint8Array))return false;
 const on=original.length;
 const sn=stored.length;
 if(on===0||sn<LZB_HEADER)return false;
 const cap=Math.ceil(on/SECTOR)*SECTOR;
 if(sn>cap)return false;

 const buf=new Uint8Array(cap);
 for(let i=0;i<cap;i++)buf[i]=(i*131+7)&255;
 buf.set(stored,0);

 // Port of Lzb_Decode from reference/lzb.h with bounds checks against malformed data.
 const magic=(buf[0]|(buf[1]<<8)|(buf[2]<<16)|(buf[3]<<24))>>>0;
 if(magic!==LZB_MAGIC)return false;
 const raw=(buf[4]|(buf[5]<<8)|(buf[6]<<16)|(buf[7]<<24))>>>0;
 const stream=(buf[8]|(buf[9]<<8)|(buf[10]<<16)|(buf[11]<<24))>>>0;
 if(raw>on)return false;
 const end=LZB_HEADER+raw;
 const streamEnd=end+stream;
 if(streamEnd>sn||streamEnd>cap)return false;

 for(let i=0;i<raw;i++)buf[i]=buf[LZB_HEADER+i];

 let sIn=streamEnd;
 let bits=0;
 let out=on;
 const stop=raw;
 let off=1;
 let match=0;
 const maxHi=((on-1)>>>8)+1;

 function readBit(){
  if(bits<2){
   if(sIn<=end)return -1;
   bits=buf[--sIn]|0x100;
  }
  const b=bits&1;
  bits>>>=1;
  return b;
 }
 function readGamma(maxVal){
  if(maxVal<1)return -1;
  let v=1;
  for(;;){
   const b=readBit();
   if(b<0)return -1;
   if(b)return v;
   const nb=readBit();
   if(nb<0)return -1;
   v=v*2+nb;
   if(v>maxVal)return -1;
  }
 }

 for(;;){
  if(match===0){
   const n=readGamma(out-stop);
   if(n<1||sIn-n<end)return false;
   for(let k=0;k<n;k++)buf[--out]=buf[--sIn];
   if(out===stop)break;
   const b=readBit();
   if(b<0)return false;
   match=b?2:1;
  }else{
   let n;
   if(match===1){
    n=readGamma(out-stop);
    if(n<1)return false;
   }else{
    const hi=readGamma(maxHi);
    if(hi<1||sIn<=end)return false;
    off=(hi-1)*256+buf[--sIn]+1;
    const g=readGamma(out-stop-1);
    if(g<1)return false;
    n=g+1;
   }
   if(out+off-1>=on)return false;
   let src=out+off;
   for(let k=0;k<n;k++)buf[--out]=buf[--src];
   if(out===stop)break;
   const b=readBit();
   if(b<0)return false;
   match=b?2:0;
  }
 }

 for(let i=0;i<on;i++){
  if(buf[i]!==original[i])return false;
 }
 return true;
}

function encodeRow(bytes){
 if(!(bytes instanceof Uint8Array))throw new TypeError('Expected a Uint8Array.');
 const n=bytes.length;
 if(n===0)return null;
 const paddedLen=Math.ceil(n/16)*16;
 const padded=new Uint8Array(paddedLen);
 padded.set(bytes,0);
 const stored=encode(padded);
 if(stored===null)return null;
 if(!verifyInPlace(stored,padded)){
  throw new Error('LZB2 in-place verification failed.');
 }
 return stored;
}

return {encode,encodeRow,verifyInPlace};
});
