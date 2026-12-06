/* Sync layer: WebSocket + REST client for the villa server. Exposes window.Sync. */
(() => {
"use strict";
const LS = { get(k){ try{ return localStorage.getItem(Env.ls(k)); }catch{ return null; } }, set(k,v){ try{ localStorage.setItem(Env.ls(k),v); }catch{} } };
const HEX=/^#[0-9a-f]{6}$/i;
const COLORS=["#2f6f62","#c4625a","#5d5aa8","#c28a5a","#4a8fb8","#8a6aa8","#6a9a3a","#d0803a","#b05a8a","#3a8a8a"];

/* profile: name + colour live in localStorage, no registration */
let profile=null;
try{ profile=JSON.parse(LS.get("villa.profile")||"null"); }catch{}
if(!profile||typeof profile!=="object") profile={};
if(!/^[A-Za-z0-9]{8,32}$/.test(profile.uid||"")) profile.uid=Math.random().toString(36).slice(2,10)+Date.now().toString(36);
if(!HEX.test(profile.color||"")) profile.color=COLORS[Math.floor(Math.random()*COLORS.length)];
profile.name=typeof profile.name==="string"?profile.name.slice(0,60):"";
const saveProfile=()=>LS.set("villa.profile",JSON.stringify(profile));
saveProfile();

/* edit key: ?k=... is stored and removed from the address bar */
let key=LS.get("villa.key")||"";
try{
  const u=new URL(location.href), k=u.searchParams.get("k");
  if(k){ key=k; LS.set("villa.key",k); u.searchParams.delete("k"); history.replaceState(null,"",u.pathname+(u.search||"")+u.hash); }
}catch{}

const handlers={};
const on=(n,f)=>{ (handlers[n]||(handlers[n]=[])).push(f); };
const emit=(n,...a)=>{ for(const f of handlers[n]||[]){ try{ f(...a); }catch(e){ console.error(e); } } };

let ws=null, retry=0, timer=null, started=false, wasOnline=false;
const S={ profile, canEdit:false, peerId:null, online:false, on, peerMap:new Map(), page:"villa" };   // page: "villa" or "catalog" (the page that opened the socket; set before connect())

function send(m){ if(ws&&ws.readyState===1&&S.online){ ws.send(JSON.stringify(m)); return true; } return false; }

/* The server echoes every item write back to its sender. While newer writes of ours are still on the way, an earlier echo carries an older
   document: applying it would roll the item (and the panel's next wheel step) back. So each own write counts as "in flight" and its echo is
   dropped unless it is the last one; the last echo is the document we hold. Reset whenever the state is re-read or the server refuses something. */
const inflight=new Map();
const sent=id=>inflight.set(id,(inflight.get(id)||0)+1);
function staleEcho(id,doc){
  const n=inflight.get(id); if(!n||!doc||doc.by!==profile.uid) return false;
  if(n>1){ inflight.set(id,n-1); return true; }
  inflight.delete(id); return false;
}

async function loadState(){
  inflight.clear();
  try{ const r=await fetch(Env.url("/api/state"),{cache:"no-store"}); if(!r.ok) throw new Error("http "+r.status); emit("state",await r.json()); }
  catch(e){ console.warn("state",e); }
}

function open(){
  clearTimeout(timer);
  ws=new WebSocket(Env.wsUrl());
  ws.onopen=()=>ws.send(JSON.stringify({t:"hello",name:profile.name,color:profile.color,uid:profile.uid,key:key||undefined,page:S.page==="catalog"?"catalog":undefined}));
  ws.onmessage=ev=>{
    let m; try{ m=JSON.parse(ev.data); }catch{ return; }
    switch(m.t){
      case "welcome":
        S.peerId=m.peerId; S.canEdit=!!m.canEdit; S.online=true; retry=0;
        emit("welcome",S); emit("status",true); if(S.page!=="catalog") loadState(); wasOnline=true; break;
      case "peers":
        S.peerMap=new Map(m.list.map(p=>{ const old=S.peerMap.get(p.peerId); return [p.peerId,Object.assign({},old,p)]; }));
        emit("peers",S.peers()); break;
      case "presence": { const p=S.peerMap.get(m.peerId); if(p) p.presence=m.d; break; }
      case "item.set": if(!staleEcho(m.id,m.doc)) emit(m.t,m); break;
      case "items.set": m.items=(m.items||[]).filter(e=>!(e&&staleEcho(e.id,e.doc))); if(m.items.length) emit(m.t,m); break;
      /* a preset was applied: the whole set of items is replaced; our own writes still in flight refer to items that are gone */
      case "items.replaced": inflight.clear(); emit(m.t,m); break;
      case "error": console.warn("server rejected",m.ref,m.code); emit("error",m); if(m.ref!=="handoff"&&S.page!=="catalog") loadState(); break;
      case "handoff.result": { const w=pending.get(m.ref); if(w){ pending.delete(m.ref); clearTimeout(w.t); w.res(m); } break; }
      default: emit(m.t,m);
    }
  };
  ws.onclose=()=>{
    inflight.clear(); const was=S.online; S.online=false; S.peerMap=new Map(); ws=null;
    if(was||!wasOnline) emit("status",false);
    emit("peers",[]);
    clearTimeout(timer); timer=setTimeout(open,Math.min(10000,500*2**retry++)+Math.random()*300);
  };
  ws.onerror=()=>{ try{ ws.close(); }catch{} };
}

S.connect=()=>{ if(started) return; started=true; open(); };
S.peers=()=>[...S.peerMap.values()].map(p=>({peer:p.peerId,uid:p.uid,name:p.name,color:p.color,presence:p.presence,edit:!!p.edit,page:p.page==="catalog"?"catalog":"villa",sameTab:p.peerId===S.peerId}));
/* "Передать": a colour / model / texture to another editor (by uid) - see server handoff(). Resolves with {delivered} (0 = nobody there), rejects with .code */
const pending=new Map();
S.handoff=(to,kind,payload)=>new Promise((res,rej)=>{
  const ref=Math.random().toString(36).slice(2,10);
  if(!send(Object.assign({t:"handoff",to,kind,ref},payload))){ const e=new Error("offline"); e.code="offline"; rej(e); return; }
  const t=setTimeout(()=>{ pending.delete(ref); const e=new Error("timeout"); e.code="timeout"; rej(e); },6000);
  pending.set(ref,{res,t,rej});
});
S.on("error",m=>{ if(m.ref!=="handoff") return; for(const[ref,w]of pending){ pending.delete(ref); clearTimeout(w.t); const e=new Error(m.code); e.code=m.code; w.rej(e); } });
S.setName=name=>{ profile.name=String(name).trim().slice(0,60); saveProfile(); send({t:"hello",name:profile.name,color:profile.color,uid:profile.uid}); };
S.presence=d=>send({t:"presence",d});
S.setPaint=(id,doc)=>send({t:"paint.set",id,doc});
S.resetPaint=id=>send({t:"paint.reset",id});
S.setPart=(id,doc)=>send({t:"part.set",id,doc});
S.resetPart=id=>send({t:"part.reset",id});
S.setSwatches=colors=>send({t:"swatches.set",colors});
S.commitItem=(id,doc)=>{ const ok=send({t:"item.set",id,doc}); if(ok) sent(id); return ok; };
S.removeItem=id=>send({t:"item.delete",id});
/* a group is sent in chunks of 40 (one websocket frame is limited); false if any chunk could not be sent */
S.commitItems=list=>{ let ok=true; for(let i=0;i<list.length;i+=40){ const part=list.slice(i,i+40), r=send({t:"items.set",items:part.map(([id,doc])=>({id,doc}))}); if(r) part.forEach(([id])=>sent(id)); ok=r&&ok; } return ok; };
S.removeItems=ids=>{ let ok=true; for(let i=0;i<ids.length;i+=100) ok=send({t:"items.delete",ids:ids.slice(i,i+100)})&&ok; return ok; };

async function api(method,url,body,extra){
  const r=await fetch(url,{method,body,headers:Object.assign({"x-edit-key":key,"x-uid":profile.uid,"x-name":encodeURIComponent(profile.name||"")},extra)});
  const j=await r.json().catch(()=>({}));
  if(!r.ok){ const e=new Error(j.error||("http "+r.status)); e.code=j.error||String(r.status); throw e; }
  return j;
}
/* XHR instead of fetch: only it reports upload progress. ctl (optional) gets .abort(); a 429 carries .retryAfter (seconds) */
const xhrPost=(url,fd,onProgress,ctl)=>new Promise((res,rej)=>{
  const x=new XMLHttpRequest(); x.open("POST",url); x.setRequestHeader("x-edit-key",key); x.setRequestHeader("x-uid",profile.uid); x.responseType="json";
  if(ctl) ctl.abort=()=>x.abort();
  x.upload.onprogress=e=>{ if(e.lengthComputable&&onProgress) onProgress(e.loaded/e.total,e.loaded,e.total); };
  x.onload=()=>{ const j=x.response||{}; if(x.status>=200&&x.status<300) res(j); else { const e=new Error(j.error||("http "+x.status)); e.code=j.error||String(x.status); e.status=x.status; e.retryAfter=+x.getResponseHeader("Retry-After")||0; rej(e); } };
  x.onerror=()=>{ const e=new Error("network"); e.code="network"; rej(e); };
  x.onabort=()=>{ const e=new Error("aborted"); e.code="aborted"; rej(e); };
  x.send(fd);
});
/* opts: {folder, replace (model id whose file is replaced), preview (the caller sends the thumbnail itself), ctl} */
S.upload=(file,name,onProgress,folder,opts)=>{
  const o=opts||{}, fd=new FormData(); fd.append("name",name); if(folder) fd.append("folder",folder); fd.append("file",file,o.fileName||file.name);
  const qs=[]; if(o.replace) qs.push("replace="+encodeURIComponent(o.replace)); if(o.preview) qs.push("preview=1");
  return xhrPost(Env.url("/api/models")+(qs.length?"?"+qs.join("&"):""),fd,onProgress,o.ctl);
};
S.uploadZip=(file,folder,dup,onProgress,ctl)=>{ const fd=new FormData(); fd.append("file",file,file.name); return xhrPost(Env.url("/api/models/zip")+"?dup="+encodeURIComponent(dup||"skip")+(folder?"&folder="+encodeURIComponent(folder):""),fd,onProgress,ctl); };
S.job=id=>api("GET",Env.url("/api/jobs/")+encodeURIComponent(id));
S.ensureFolders=(parent,path)=>api("POST",Env.url("/api/folders/ensure"),JSON.stringify({parent:parent||null,path}),{"content-type":"application/json"});
S.uploadThumb=(id,blob,mm)=>api("POST",Env.url("/api/models/")+encodeURIComponent(id)+"/thumb?w="+mm[0]+"&d="+mm[1]+"&h="+mm[2],blob,{"content-type":blob.type});
S.renameModel=(id,name)=>api("PATCH",Env.url("/api/models/")+encodeURIComponent(id),JSON.stringify({name}),{"content-type":"application/json"});
S.patchModel=(id,patch)=>api("PATCH",Env.url("/api/models/")+encodeURIComponent(id),JSON.stringify(patch),{"content-type":"application/json"});
/* the "Выбрано" mark of many models at once, and the archive with the pictures of the marked ones (open to everybody) */
S.pickModels=(ids,picked)=>api("POST",Env.url("/api/models/pick"),JSON.stringify({ids,picked}),{"content-type":"application/json"});
/* a zip from the server (open to everybody): {blob, name}. The pictures of the models of a preset ("current" = the scene as it is now) */
async function getZip(url,fallback){
  const r=await fetch(url,{cache:"no-store"});
  if(!r.ok){ const j=await r.json().catch(()=>({})); const e=new Error(j.error||("http "+r.status)); e.code=j.error||String(r.status); throw e; }
  const cd=r.headers.get("content-disposition")||"", star=/filename\*=UTF-8''([^;]+)/i.exec(cd), plain=/filename="([^"]+)"/i.exec(cd);
  return {blob:await r.blob(),name:star?decodeURIComponent(star[1]):plain?plain[1]:fallback};
}
S.pickedZip=()=>getZip(Env.url("/api/models/picked.zip"),"vybrannye-modeli.zip");   // deprecated: the interface offers S.modelsZip now
S.modelsZip=id=>getZip(Env.url("/api/presets/")+encodeURIComponent(id)+"/models.zip","modeli.zip");
S.key=()=>key;
S.recompress=id=>api("POST",Env.url("/api/models/")+encodeURIComponent(id)+"/recompress","{}",{"content-type":"application/json"});
S.moveModels=(ids,folder)=>api("POST",Env.url("/api/models/move"),JSON.stringify({ids,folder}),{"content-type":"application/json"});
S.addFolder=(name,parent)=>api("POST",Env.url("/api/folders"),JSON.stringify({name,parent:parent||null}),{"content-type":"application/json"});
S.patchFolder=(id,patch)=>api("PATCH",Env.url("/api/folders/")+encodeURIComponent(id),JSON.stringify(patch),{"content-type":"application/json"});
S.removeFolder=(id,mode)=>api("DELETE",Env.url("/api/folders/")+encodeURIComponent(id)+"?mode="+(mode==="models"?"models":"move"));
S.removeModel=id=>api("DELETE",Env.url("/api/models/")+encodeURIComponent(id));
S.uploadTexture=fd=>api("POST",Env.url("/api/textures"),fd);
S.patchTexture=(id,patch)=>api("PATCH",Env.url("/api/textures/")+encodeURIComponent(id),JSON.stringify(patch),{"content-type":"application/json"});
S.removeTexture=id=>api("DELETE",Env.url("/api/textures/")+encodeURIComponent(id));

/* the catalog page: models and folders only, and whether our key is the editor's ({models, folders, edit}); no websocket involved */
S.catalog=async()=>{ const r=await fetch(Env.url("/api/catalog"),{cache:"no-store",headers:{"x-edit-key":key}}); if(!r.ok) throw new Error("http "+r.status); return r.json(); };
S.houseInfo=async()=>{ const r=await fetch(Env.url("/api/house"),{cache:"no-store",headers:{"x-edit-key":key}}); if(!r.ok) throw new Error("http "+r.status); return r.json(); };
S.restoreHouse=name=>api("POST",Env.url("/api/house/restore"),JSON.stringify({name}),{"content-type":"application/json"});
S.uploadHouse=(file,onProgress)=>{ const fd=new FormData(); fd.append("file",file,file.name); return xhrPost(Env.url("/api/house"),fd,onProgress); };

/* furniture presets: the list is open to everybody, everything else is the editor's; the server takes the snapshot of the scene itself */
const J={"content-type":"application/json"}, pu=id=>Env.url("/api/presets")+(id?"/"+encodeURIComponent(id):"");
S.presets=async()=>{ const r=await fetch(pu(),{cache:"no-store"}); if(!r.ok) throw new Error("http "+r.status); return r.json(); };
S.savePreset=name=>api("POST",pu(),JSON.stringify({name}),J);
S.renamePreset=(id,name)=>api("PATCH",pu(id),JSON.stringify({name}),J);
S.overwritePreset=id=>api("PATCH",pu(id),JSON.stringify({overwrite:true}),J);
S.deletePreset=id=>api("DELETE",pu(id));
S.applyPreset=id=>api("POST",pu(id)+"/apply","{}",J);

/* training environment only */
S.resetSandbox=library=>api("POST",Env.url("/api/sandbox/reset"),JSON.stringify({library:!!library}),{"content-type":"application/json"});
S.pullHouse=()=>api("POST",Env.url("/api/sandbox/pull-house"),"{}",{"content-type":"application/json"});

window.Sync=S;
})();
