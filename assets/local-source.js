/* New CE tooling. Local disc-file source helpers; no DOM or storage. */
(function(root,factory){
 const api=factory(typeof module==='object'&&module.exports?require('./local-catalog.js'):null);
 if(typeof module==='object'&&module.exports)module.exports=api;else root.LocalSource=api;
})(globalThis,function(nodeCatalog){
'use strict';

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

return {fetchJson,chooseCatalog};
});
