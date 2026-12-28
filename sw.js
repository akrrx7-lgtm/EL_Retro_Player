// EL Retro Player 1.4.2. Cache only the encrypted build, never decrypted
// application resources, passwords, session credentials, ROMs or game saves.
'use strict';
const releaseVersion='1.4.2';
const scope=self.registration.scope;
const id='EL.Retro.Offline.1';
const legacy=id+'@'+scope;
const shellHash="dcf91ec089fd77b3f7a60dd0f0557898e85ef83e7cd4ba79ef3a4cda6d76c9c0";
const coreHashes=["762d7c8474baa671d8eeb98097ceea8c7a61908a8ca98664e154f9eed90f37b4", "120bb139a63d66df1ef769c40073270788af3a6dc2d748122fce4df4cee7940a", "1bb8d9a467fea2998f0961ef6134cb93b8d1b4a3418cd1cbd548c26b56c7cfc9", "ae7fe96a83c4f4226ac8049a86dfaa63932782e81ccc0c976b59d3543546ea14", "8f2c52fb236c7ba7f29e4c7384d779fb38b3eeb7b3198d55a2e1e82c129a72eb"];
const prefix=legacy+'|sealed:';
const bucket=prefix+shellHash;
const path=p=>new URL(p,scope).href;
const shell=['index.html','manifest.webmanifest','el-retro-180.png','el-retro-192.png','el-retro-512.png'].map(path);
const names=['fceumm','snes9x','gambatte','mgba','genesis_plus_gx'];
const files=names.map(n=>path(n+'.elc'));
let active=true, queue=Promise.resolve();
// Different cores load independently. Administrative operations form a barrier
// so that deleting/refreshing an engine waits for writes already in progress.
const inflight=new Map();
function run(f,key){
 if(key){
  const job=(inflight.get(key)||queue).then(f);
  const still=job.catch(()=>{});
  inflight.set(key,still);
  still.then(()=>{if(inflight.get(key)===still)inflight.delete(key)});
  return job
 }
 const job=Promise.all([queue,...inflight.values()]).then(f);
 inflight.clear();
 queue=job.catch(()=>{});
 return job;
}
async function verified(url,r){
 if(!r||r.status!==200||r.redirected)return false;
 const test=r.clone(), i=files.indexOf(url);
 if(i>=0||url===shell[0]){
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',await test.arrayBuffer()));
  return Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')===(i>=0?coreHashes[i]:shellHash);
 }
 if(url===shell[1])return (await test.json()).name==='EL Retro Player';
 const png=new Uint8Array(await test.arrayBuffer());
 return png.length>24&&[137,80,78,71,13,10,26,10].every((b,i)=>png[i]===b);
}
async function stored(cache,url){
 try{
  const r=await cache.match(url);
  if(r&&await verified(url,r))return r;
 }catch{}
 return null;
}
async function fetchLocal(url){
 // Use the canonical directory URL on both Pages hosts. Never cache login
 // redirects, error pages or a shell from a different deployment.
 const target=url===shell[0]?scope:url;
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),url===shell[0]?8000:30000);
 try{
  const r=await fetch(target,{cache:'no-store',mode:'same-origin',credentials:'same-origin',redirect:'error',signal:abort.signal});
  if(r.url!==target||!await verified(url,r))throw Error('invalid');
  return r;
 }finally{clearTimeout(timer)}
}
async function cacheShell(){
 const payloads=await Promise.all(shell.map(fetchLocal));
 if(!active)return;
 const cache=await caches.open(bucket);
 await Promise.all(shell.slice(1).map((key,i)=>cache.put(key,payloads[i+1])));
 if(active)await cache.put(shell[0],payloads[0]);
}
async function prior(){
 return (await caches.keys()).filter(k=>k===legacy||(
   k!==bucket&&k.startsWith(prefix)&&/^[0-9a-f]{64}$/.test(k.slice(prefix.length))
 ));
}
async function stage(){
 // The new build uses a separate bucket. Leave the previous installation
 // alone until its replacement has a complete verified shell.
 await cacheShell();
 const cache=await caches.open(bucket);
 const want=new Set(),required=new Set();
 for(const old of await prior()){
  const prev=await caches.open(old);
  const urls=new Set((await prev.keys()).map(r=>r.url));
  for(let i=0;i<names.length;i++){
   const url=files[i];
   if(!urls.has(old===legacy?path('cores/'+names[i]+'.js'):url))continue;
   want.add(url);
   if(old===legacy)continue; // Never read old executable cores into this build.
   required.add(url);
   const matching=await stored(prev,url);
   if(matching)await cache.put(url,matching);
  }
 }
 // On encrypted-to-encrypted upgrades, keep the last known-good set if
 // a replacement engine is unavailable. The initial move from plaintext
 // prioritizes discarding the old files; missing engines load on demand.
 for(const url of want){
  if(await stored(cache,url))continue;
  try{await cache.put(url,await fetchLocal(url))}catch(err){if(required.has(url))throw err}
 }
}
async function install(){
 const existing=await caches.has(bucket);
 try{await stage()}catch(err){
  if(!existing)await caches.delete(bucket);
  throw err
 }
 await self.skipWaiting();
}
self.addEventListener('install',e=>e.waitUntil(install()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
 await self.clients.claim();
 for(const old of await prior())await caches.delete(old);
})()));
async function serve(key){
 if(!active)return fetch(key);
 let c;
 try{
  c=await caches.open(bucket);
  const hit=await stored(c,key);
  if(hit)return hit;
 }catch{}
 try{
  const r=await fetchLocal(key);
  if(active&&c)try{await c.put(key,r.clone())}catch{}
  return r;
 }catch{return Response.error()}
}
self.addEventListener('fetch',event=>{
 const req=event.request,url=req.url;
 if(!active||req.method!=='GET'||req.headers.has('range'))return;
 if(url===scope||url===shell[0]){
  if(req.mode==='navigate')event.respondWith(serve(shell[0]));
  return;
 }
 if(!files.includes(url)&&!shell.slice(1).includes(url))return;
 if(req.referrer&&req.referrer!=='about:client'){
  const link=new URL(req.referrer);
  link.search='';link.hash='';
  if(link.href!==scope&&link.href!==shell[0])return;
 }
 event.respondWith(run(()=>serve(url),url));
});
async function command(op,name){
 if(op==='sealed:disable'){
  active=false;
  try{await caches.delete(bucket);return true}catch(err){active=true;throw err}
 }
 if(op==='sealed:shell')active=true;
 if(!active)throw Error('disabled');
 const c=await caches.open(bucket);
 if(op==='sealed:shellStatus'){
  for(const url of shell)if(!await stored(c,url))return {shell:false};
  return {shell:true}
 }
 if(op==='list'){
  const saved=[];
  let complete=true;
  for(const k of shell)if(!await stored(c,k))complete=false;
  for(let i=0;i<files.length;i++)if(await stored(c,files[i]))saved.push(names[i]);
  return {version:releaseVersion,shell:complete,saved};
 }
 if(op==='sealed:shell'){await cacheShell();return true}
 const url=files[names.indexOf(name)];
 if(!url)throw Error('invalid');
 if(op==='sealed:hasCore')return !!await c.match(url);
 if(op==='sealed:forget')return c.delete(url);
 if(op==='sealed:save'||op==='sealed:refresh'){
  if(op==='sealed:save'&&await stored(c,url))return true;
  const r=await fetchLocal(url);
  await c.put(url,r);
  return true;
 }
 throw Error('invalid');
}
self.addEventListener('message',event=>{
 const message=event.data,port=event.ports[0];
 if(!port||!message||message.id!==id||!event.source||event.source.type!=='window')return;
 const source=new URL(event.source.url);
 source.search='';source.hash='';
 if(source.href!==scope&&source.href!==shell[0])return;
 const check=message.op==='sealed:shellStatus'||message.op==='sealed:hasCore';
 event.waitUntil((check?command(message.op,message.name):run(()=>command(message.op,message.name))).then(
    value=>port.postMessage({value}),
    err=>port.postMessage({error:err.name==='QuotaExceededError'?'capacity':err.message})
 ));
});
