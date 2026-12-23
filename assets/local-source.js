/* New CE tooling. Local disc-file source helpers; no DOM or storage. */
(function(root,factory){
 const api=factory(typeof module==='object'&&module.exports?require('./local-catalog.js'):null);
 if(typeof module==='object'&&module.exports)module.exports=api;else root.LocalSource=api;
})(globalThis,function(nodeCatalog){
'use strict';

function hasMagic(b,s){
 if(!(b instanceof Uint8Array)||b.byteLength<s.length)return false;
 for(let i=0;i<s.length;i++)if(b[i]!==s.charCodeAt(i))return false;
 return true;
}

async function fetchJson(url,fetchFn=globalThis.fetch){
 const resp=await fetchFn(url);
 if(!resp||!resp.ok)return null;
 if(typeof resp.text==='function'){
  const text=await resp.text();
  try{return JSON.parse(text);}catch(e){return null;}
 }
 if(typeof resp.json==='function'){
  try{return await resp.json();}catch(e){return null;}
 }
 return null;
}

function classify(items){
 let archive=null,exe=null;
 for(const item of items||[]){
  const name=item&&item.name?item.name:'unnamed file';
  const bytes=item&&item.bytes;
  if(hasMagic(bytes,'DF2_')){
   if(archive)throw Error('Two BUST2.BIN archives were selected ('+archive.name+' and '+name+'). Pick one BUST2.BIN and one SLUS_011.59.');
   archive=item;
  }else if(hasMagic(bytes,'PS-X EXE')){
   if(exe)throw Error('Two PS1 executables were selected ('+exe.name+' and '+name+'). Pick one BUST2.BIN and one SLUS_011.59.');
   exe=item;
  }else{
   throw Error(name+' is neither a BUST2.BIN archive (DF2_) nor a PS1 executable (PS-X EXE).');
  }
 }
 return {archive,exe};
}

function chooseCatalog(opts){
 const {bytes,sha,exe,hosted,directory}=opts||{};
 if(hosted&&hosted.build&&sha!=null&&hosted.build.bust2_bin_sha256===sha){
  return {catalog:hosted,origin:'hosted'};
 }
 if(exe){
  const lib=nodeCatalog||globalThis.LocalCatalog;
  if(!lib)throw Error('LocalCatalog is not loaded.');
  return {catalog:lib.build({bust2:bytes,exe,directory}),origin:'disc'};
 }
 if(hosted){
  return {catalog:hosted,origin:'hosted-mismatch'};
 }
 return {catalog:null,origin:'need-exe'};
}

return {fetchJson,classify,chooseCatalog};
});
