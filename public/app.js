"use strict";
(() => {
const $ = id => document.getElementById(id);
const isTouch = matchMedia("(pointer: coarse)").matches;

/* ---------------- palette ---------------- */
const PALETTE = ["#f4f1ea","#e9e4d8","#d9d2c3","#bfb6a5","#8e8576","#5a544b","#2b2926","#0d0d0d",
                 "#dfe6ea","#b9c7d3","#8193b8","#7d86c7","#5d5aa8","#2f3d63","#9fb9a6","#5f7f6a",
                 "#2f4f3e","#d9b99b","#c28a5a","#a0522d","#7b3f2a","#e0a3a0","#c4625a","#d9c27a"];

/* ---------------- furniture library (metres) ---------------- */
function mat(hex, rough=0.7, metal=0){ const m=new THREE.MeshStandardMaterial({roughness:rough,metalness:metal}); m.color.setStyle(hex).convertSRGBToLinear(); return m; }
function bx(g,w,h,d,x,y,z,m,tint){ const me=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m); me.position.set(x,y,z); me.castShadow=me.receiveShadow=true; if(tint) me.userData.tint=true; g.add(me); return me; }
function cy(g,r,h,x,y,z,m,tint,seg=24){ const me=new THREE.Mesh(new THREE.CylinderGeometry(r,r,h,seg),m); me.position.set(x,y,z); me.castShadow=me.receiveShadow=true; if(tint) me.userData.tint=true; g.add(me); return me; }
/* procedural furniture lives in builtin.js and is loaded only when a scene has such an item (see loadBuiltin) */
let LIB=null, libLoading=null;
function loadBuiltin(){
  if(LIB) return Promise.resolve(LIB);
  if(!libLoading) libLoading=new Promise((res,rej)=>{
    const sc=document.createElement("script"); sc.src=Env.url("/builtin.js");
    sc.onload=()=>{ LIB=window.BuiltinFurniture({mat,bx,cy}); res(LIB); };
    sc.onerror=()=>{ libLoading=null; rej(new Error("builtin.js")); };
    document.head.append(sc);
  });
  return libLoading;
}

/* ---------------- three setup ---------------- */
const stage=$("stage");
const renderer=new THREE.WebGLRenderer({antialias:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,2));
renderer.outputEncoding=THREE.sRGBEncoding;
renderer.shadowMap.enabled=true; renderer.shadowMap.type=THREE.PCFSoftShadowMap;
stage.appendChild(renderer.domElement); renderer.domElement.tabIndex=0;
Tex.init(renderer,isTouch);
const scene=new THREE.Scene();
scene.background=new THREE.Color("#bcd6e8").convertSRGBToLinear();
scene.fog=new THREE.Fog(scene.background, 60, 220);
const camera=new THREE.PerspectiveCamera(60,1,0.05,600);
scene.add(new THREE.HemisphereLight(0xeaf4ff,0x6b5a45,0.75));
const sun=new THREE.DirectionalLight(0xfff1dc,1.6);
sun.position.set(-14,22,16); sun.castShadow=true; sun.shadow.mapSize.set(2048,2048);
Object.assign(sun.shadow.camera,{left:-18,right:18,top:18,bottom:-18,near:1,far:70}); sun.shadow.bias=-0.0006;
sun.target.position.set(4.6,0,-1); scene.add(sun,sun.target);
for(const x of [2.3,7.0]){ const l=new THREE.PointLight(0xfff0dd,0.55,8); l.position.set(x,2.0,-3.3); scene.add(l); }

let videoBusy=false;   // the video window renders by itself (video.js): the normal loop stands still
function resize(){ if(videoBusy) return; const w=innerWidth,h=innerHeight-(Env.sandbox?26:0); renderer.setSize(w,h); camera.aspect=w/h; camera.updateProjectionMatrix(); }
addEventListener("resize",resize); resize();

/* ---------------- state ---------------- */
const PASS=new Set(["Стекло","Стекло — матовая полоса","Двери","Растения","Навес — стекло","Бассейн — вода","Море"]);
/* The house model may be the whole hotel with the villa standing in it (scripts/build-hotel.js, README "Модель отеля"). Everything of the hotel that shares a name
   with the villa is renamed there with this prefix, so a repaint of the villa (keyed by material / piece name) never reaches it. For what the viewer decides by name
   (glass can be walked through, grass is a floor) "Отель — Стекло" is still a glass, and so is a Blender copy "Стекло.001". */
const HOTEL_PREFIX="Отель — ";
const matKey=n=>typeof n!=="string"?"":(n.startsWith(HOTEL_PREFIX)?n.slice(HOTEL_PREFIX.length):n).replace(/\.\d+$/,"");
const isPassName=n=>PASS.has(matKey(n));
const isLawn=n=>matKey(n)==="Газон";
/* the villa's plot (its fence and the sea strip are outside it) in the villa's own coordinates, which the hotel model is built in: levels.js treats what stands wholly on it as one building group */
const VILLA_PLOT={x0:-1.2,x1:10.6,z0:-10.1,z1:10.2};
const inVillaPlot=bb=>bb.min.x>=VILLA_PLOT.x0&&bb.max.x<=VILLA_PLOT.x1&&bb.min.z>=VILLA_PLOT.z0&&bb.max.z<=VILLA_PLOT.z1;   // wholly inside: a ground plane that merely passes under the villa is not the villa
const materials=new Map();   // name -> {mat, orig, o:{r,m}}
const meshes=[];             // every mesh of the house
const solids=[], floorsAll=[];
let levelModel=null, houseIsHotel=false;         // levels.js: the buildings of the house, their floors and roofs; levelMeshes: [mesh, {b, l}] of every mesh that belongs to one
let house=null;
const itemsRoot=new THREE.Group(); scene.add(itemsRoot);
const items=new Map();       // id -> {doc, obj}
const models=new Map();      // id -> doc
const modelCache=new Map();  // id -> Promise<Group>
const paint=new Map();       // keyOf(name) -> doc
const parts=new Map();       // partDocId(key) -> doc
const texItems=new Set();    // item holders whose textured materials follow the item (triplanar frame is the item's own)
const houseTex=new Map();    // look signature -> textured copy of a house material, shared by every mesh with that look
let libVer=0;                // bumped when the texture library changes: panels that list it re-render
let variantView=null;   // {id, name, real: Map(id -> doc)}: a variant shown on this screen only (video window); the real scene waits in `real`
let mode="orbit", viewMode="roofs", savedView="roofs", selected=null, placing=null, canWrite=false;
let xf=null;                 // Xform (xform.js): modal G / R / S, gizmo, item panel
const selIds=new Set();      // ids of the selected items (selected.id is the main one)
const folders=new Map();     // id -> {name,parent,order}
let tabSwitch=false;         // the Tab focus switch is changing the mode itself
let myId=null, myColor="#2f6f62";
let libTab="up";
let scope="all";             // what a paint action covers: all | group | piece | face
let faces=null;              // flat faces of the house on screen (faces.js)
const HEXRE=/^#[0-9a-f]{6}$/i;

function hash(s){ let h=5381; for(const c of s) h=((h*33)^c.codePointAt(0))>>>0; return h.toString(16); }
function keyOf(name){ return "m"+hash(name); }
function partDocId(key){ return "p"+hash(key); }
function groupOf(o){ return o.name.replace(/_\d+$/,"")||o.name; }
function hexOf(c){ return "#"+c.clone().convertLinearToSRGB().getHexString(); }
function setHex(c,hex){ c.setStyle(hex).convertSRGBToLinear(); }
/* act: {text, fn} - a button in the toast (it stays longer: "Вернуть прежний" after a handover) */
function toast(msg,act){
  const t=$("toast"); t.textContent=msg;
  if(act){ const b=document.createElement("button"); b.type="button"; b.className="toast-act"; b.textContent=act.text; b.onclick=()=>{ t.hidden=true; clearTimeout(toast.t); act.fn(); }; t.append(" ",b); }
  t.hidden=false; clearTimeout(toast.t); toast.t=setTimeout(()=>t.hidden=true,act?9000:2600);
}
function banner(msg){ const b=$("banner"); b.textContent=msg||""; b.hidden=!msg; }
function rid(){ return Math.random().toString(36).slice(2,10)+Date.now().toString(36).slice(-4); }

/* finishes: roughness / metalness; non-matte ones get a soft studio environment to reflect */
const FIN={matte:[0.95,0],satin:[0.55,0.05],gloss:[0.12,0.05],metal:[0.3,0.9]};
let envCache=null;
function envTex(){
  if(envCache) return envCache;
  const s=new THREE.Scene(), g=new THREE.SphereGeometry(50,32,16), p=g.attributes.position, cols=[];
  const L=h=>new THREE.Color(h).convertSRGBToLinear(), hor=L("#d8d4ca"), sky=L("#86aee0"), gnd=L("#4a4036"), c=new THREE.Color();
  for(let i=0;i<p.count;i++){ const y=p.getY(i)/50; c.copy(hor).lerp(y>0?sky:gnd,Math.abs(y)); cols.push(c.r,c.g,c.b); }
  g.setAttribute("color",new THREE.Float32BufferAttribute(cols,3));
  s.add(new THREE.Mesh(g,new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.BackSide})));
  const win=new THREE.Mesh(new THREE.PlaneGeometry(26,16),new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.DoubleSide}));
  win.position.set(-22,16,28); win.lookAt(0,0,0); s.add(win);
  const pm=new THREE.PMREMGenerator(renderer); envCache=pm.fromScene(s,0.02).texture; pm.dispose();
  return envCache;
}
function applyFinish(m,finish,o){
  const f=FIN[finish], had=!!m.envMap;
  if(f){ m.roughness=f[0]; m.metalness=f[1]; m.envMap=finish==="matte"?null:envTex(); m.envMapIntensity=finish==="metal"?1.3:0.7; }
  else { m.roughness=o.r; m.metalness=o.m; m.envMap=null; }
  if(had!==!!m.envMap) m.needsUpdate=true;
}

/* ---------------- load house ---------------- */
/* loading and showing a library model (GLTFLoader + meshopt, unquantize, the file that is served) lives in modelview.js: the catalog page uses the same code */
const {loader,fetchBuf,unquantize,parseGltf,loadGltfProgress,normalizeModel,servedSize,loadFresh,fmtDims,fmtSize,mmOf,thumbSrc:modelThumbSrc,numText}=ModelView;
let houseV=null;             // version requested last (newest wins)
let houseShown=false;        // first model is on screen
let shownV=null;             // version of the model that is on screen
const loadGltf=url=>new Promise((res,rej)=>loader.load(url,res,undefined,rej));

/* the underground utilities layer (utilities.js): this screen only */
const utils=Utilities.create({
  THREE,scene,renderer,camera,loader,url:p=>Env.url(p),house:()=>house,items:itemsRoot,toast,
  onChange:on=>{ if(on) select(null); },
  topView:box=>showPlan(box),
});

/* walks a scene and builds everything that depends on the house: materials, collision / floor lists, roof parts */
function indexHouse(root){
  const idx={materials:new Map(),meshes:[],solids:[],floorsAll:[],levels:null,hotel:false};
  root.traverse(o=>{ if(o.isMesh&&o.material.name&&o.material.name.startsWith(HOTEL_PREFIX)) idx.hotel=true; });   // the hotel model: see HOTEL_PREFIX
  root.traverse(o=>{
    if(!o.isMesh) return;
    const m=o.material, name=m.name||"Без названия";
    if(!idx.materials.has(name)) idx.materials.set(name,{mat:m,orig:hexOf(m.color),o:{r:m.roughness,m:m.metalness}});
    if(m.transparent){ m.depthWrite=false; o.renderOrder=2; }
    const bb=new THREE.Box3().setFromObject(o), mine=!idx.hotel||inVillaPlot(bb);
    /* in the hotel model only the villa casts shadows: the sun's shadow box (±18 m round the villa) is tuned for it, and a neighbour's roof must not darken its rooms */
    o.castShadow=!m.transparent&&mine; o.receiveShadow=true;
    o.userData.matName=name; o.userData.baseMat=m; idx.meshes.push(o);
    if(!isPassName(name)) idx.solids.push(o);
    if(!["Стекло","Стекло — матовая полоса","Навес — стекло","Растения"].includes(matKey(name))) idx.floorsAll.push(o);
  });
  /* floors and roofs of every building (levels.js); a mesh that crosses a floor line is cut there, its pieces take its place in the lists */
  idx.levels=Levels.build(root,{THREE,hotel:idx.hotel,plot:VILLA_PLOT,matKey});
  const swap=(arr,orig,parts)=>{ const i=arr.indexOf(orig); if(i<0) return; arr.splice(i,1,...parts); };
  for(const {orig,parts} of idx.levels.pieces){ swap(idx.meshes,orig,parts); swap(idx.solids,orig,idx.solids.includes(orig)?parts:[]); swap(idx.floorsAll,orig,idx.floorsAll.includes(orig)?parts:[]); }
  return idx;
}
function disposeHouse(root){
  root.traverse(o=>{
    if(!o.isMesh) return;
    o.geometry&&o.geometry.dispose();
    for(const m of new Set([o.material,o.userData.baseMat,o.userData.ownMat])){
      if(!m) continue;
      for(const[k,v]of Object.entries(m)) if(k!=="envMap"&&!(k==="map"&&m.userData&&m.userData.texShared)&&v&&v.isTexture) v.dispose(); // envMap is the shared studio reflection; a texture map is shared via Tex
      m.dispose();
    }
  });
}
/* paint / parts docs stay in the database even if the new model has no such material or piece; they are just not applied */
function reportOrphans(){
  const names=new Set(materials.keys()), pieces=new Set(), groups=new Set();
  for(const o of meshes){ pieces.add(o.name); groups.add(groupOf(o)); }
  const lost=[];
  for(const d of paint.values()) if(!names.has(d.name)) lost.push(_t("материал «")+d.name+"»");
  for(const d of parts.values()){
    const k=String(d.key||""), n=k.slice(k.indexOf(":")+1);
    if(k.startsWith("piece:")?!pieces.has(n):k.startsWith("group:")?!groups.has(n):false) lost.push((k.startsWith("piece:")?_t("деталь «"):_t("группа «"))+n+"»");
    if(k.startsWith("face:")&&!faces.find(k)) lost.push(_t("поверхность «")+n+"»");
  }
  if(lost.length) console.warn("Перекраски без материала или детали в новой модели (в базе сохранены, не применяются): "+lost.length+"\n"+lost.join("\n"));
}
/* floor under the walker after the model changed: lift out of a new wall/slab to the nearest floor at the same x,z */
function rescueWalker(){
  if(mode!=="walk") return;
  const feet=walk.pos.y-EYE;
  ray.set(new THREE.Vector3(walk.pos.x,feet+6,walk.pos.z),new THREE.Vector3(0,-1,0)); ray.far=14;
  const hits=ray.intersectObjects(floorsAll,false).filter(h=>h.face&&h.face.normal.y>0.5);
  if(!hits.length) return;
  const best=hits.reduce((a,b)=>Math.abs(b.point.y-feet)<Math.abs(a.point.y-feet)?b:a);
  if(Math.abs(best.point.y-feet)>0.02) walk.pos.y=best.point.y+EYE;
}
/* the old villa-only model keeps its fog and zoom limit; the hotel is much bigger, and its main building (60-100 m from the villa) must not sit in the fog */
function applyHouseEnv(hotel){
  scene.fog.near=hotel?150:60; scene.fog.far=hotel?380:220;
  orbit.maxDistance=hotel?200:70;
}
function installHouse(gltf,v,isUpdate){
  const old=house, idx=indexHouse(gltf.scene); shownV=v;
  applyHouseEnv(idx.hotel); houseIsHotel=idx.hotel; utils.available(idx.hotel);
  /* the house never moves: its matrices are computed once, not on every frame for each of the thousands of nodes of a hotel (a phone feels it) */
  gltf.scene.updateMatrixWorld(true); gltf.scene.traverse(o=>{ o.matrixAutoUpdate=false; });
  house=gltf.scene; scene.add(house);
  materials.clear(); for(const[k,m]of idx.materials) materials.set(k,m);
  for(const [arr,src] of [[meshes,idx.meshes],[solids,idx.solids],[floorsAll,idx.floorsAll]]){ arr.length=0; arr.push(...src); }
  levelModel=idx.levels; levelModel.list=[...levelModel.levels];
  faces=Faces.create(THREE,meshes);
  if(old){ scene.remove(old); disposeHouse(old); }
  applyLevels(); applyAllPaint(); reportOrphans();
  if(selected?.kind==="mat"){
    const mesh=meshes.find(o=>o.name===selected.mesh?.name&&o.userData.matName===selected.name)||meshes.find(o=>o.userData.matName===selected.name);
    if(mesh){ selected.mesh=mesh; selected.tri=null; } else select(null);
  }
  renderCtx(true);
  rescueWalker();
  if(!houseShown){ houseShown=true; $("loading")?.remove(); setMode("orbit",true); }
  if(isUpdate) toast(_t("Модель дома обновлена"));
}
async function loadHouse(v,isUpdate){
  houseV=v;
  try{
    const gltf=await loadGltf(Env.url("/models/villa.glb")+(v?"?v="+v:""));
    if(houseV!==v){ disposeHouse(gltf.scene); return; } // a newer version was requested meanwhile
    installHouse(gltf,v,isUpdate);
  }catch(err){
    console.error(err);
    if(!houseShown) $("loading").textContent=_t("Не удалось загрузить модель. Обновите страницу.");
    else toast(_t("Не удалось загрузить новую модель дома. Обновите страницу."));
  }
}
function onHouseVersion(v,isUpdate){ if(canWrite&&!$("houseHist").hidden&&Number.isInteger(v)) setTimeout(renderHist,300); if(Number.isInteger(v)&&v!==houseV&&(houseV===null||v>houseV)) loadHouse(v,isUpdate); }
(async()=>{
  let v=null;
  try{ const r=await fetch(Env.url("/api/house"),{cache:"no-store"}); if(r.ok) v=(await r.json()).v; }catch{}
  if(houseV===null) loadHouse(Number.isInteger(v)?v:0,false);
})();

/* ---------------- controls ---------------- */
/* Orbit centre (mode "Обзор"). The centre of rotation always lies on the ground/floor under it: panning is horizontal (screenSpacePanning off - the default of r128 lifted the
   centre into the air, and the 2 m minimum distance then stopped the camera far from anything), and after a pan or a zoom the centre is put back on the surface below it.
   The wheel zooms towards the cursor (the point under it stays under it); close to the centre the camera keeps moving forward and takes the centre with it. A double click / double tap
   or the "Центр" button puts the centre on any visible point (a wall, an item) and it stays there until the view is panned. Our own wheel handler is registered BEFORE the
   OrbitControls one, so stopImmediatePropagation keeps theirs from zooming too; two-finger pinch is still theirs (min distance 0.5 m). */
const DMIN=0.5;
let centerManual=false, snapY=null, centerTween=null, centerArm=false, markUntil=0, orbitDragging=false;
const lastT=new THREE.Vector3();
renderer.domElement.addEventListener("wheel",e=>{
  if(mode!=="orbit"||!orbit.enabled||e.ctrlKey&&false) return;
  if(tool==="tex"&&e.shiftKey) return;                                  // the texture scale has the wheel (handler below)
  e.preventDefault(); e.stopImmediatePropagation();
  const dy=Math.max(-300,Math.min(300,(e.deltaMode===1?e.deltaY*33:e.deltaY)||0)); if(!dy) return;
  zoomBy(Math.exp(dy*0.0012),e);
},{passive:false});
const orbit=new THREE.OrbitControls(camera,renderer.domElement);
orbit.enableDamping=true; orbit.maxPolarAngle=Math.PI*0.495; orbit.minDistance=DMIN; orbit.maxDistance=70; orbit.screenSpacePanning=false; orbit.zoomSpeed=1.6;
orbit.target.set(4.65,0,0.5); camera.position.set(4.65,15,18); lastT.copy(orbit.target);
orbit.addEventListener("start",()=>{ orbitDragging=true; });
orbit.addEventListener("end",()=>{ orbitDragging=false; markUntil=performance.now()+900; });
/* a place that sets the target itself (a route point, Tab, the video, another person's view) tells us, so the centre is not "corrected" */
const flushOrbit=()=>{ const d=orbit.enableDamping; orbit.enableDamping=false; orbit.update(); orbit.enableDamping=d; };   // the pan/rotation inertia still in flight would move a target we have just set
orbit.jumped=()=>{ flushOrbit(); lastT.copy(orbit.target); centerManual=true; snapY=null; centerTween=null; };

const walk={yaw:0,pitch:0,pos:new THREE.Vector3(7.0,1.6,2.6),keys:{},vy:0,joy:{x:0,y:0}};
const EYE=1.6, STEP=0.45;
/* "Сквозь стены" (key N, button in the top bar, on by default): walls, fences and the gate do not stop the walker, the floor still does. Kept in this browser only,
   nothing is written to the database or sent to the others. With no floor within reach under the feet the walker keeps its height instead of dropping to 0. */
const GHOST_KEY="villa.ghost";
let ghost=true; try{ ghost=localStorage.getItem(GHOST_KEY)!=="0"; }catch{}
function setGhost(v){ ghost=!!v; try{ localStorage.setItem(GHOST_KEY,ghost?"1":"0"); }catch{} $("bGhost").setAttribute("aria-pressed",ghost); toast(ghost?_t("Сквозь стены: включено"):_t("Сквозь стены: выключено, стены держат")); }
const ray=new THREE.Raycaster();
function floorAt(x,feet,z){
  ray.set(new THREE.Vector3(x,feet+STEP+0.05,z),new THREE.Vector3(0,-1,0)); ray.far=STEP+3;
  const h=ray.intersectObjects(floorsAll,false)[0]; return h?h.point.y:null;
}
/* the floor / ground under (x,z): the highest visible upward surface of the walk's floor list (hidden floors do not count), else y = 0 */
function groundAt(x,z){
  ray.set(new THREE.Vector3(x,400,z),new THREE.Vector3(0,-1,0)); ray.far=800;
  const hs=ray.intersectObjects(floorsAll,false).filter(h=>h.face&&h.face.normal.y>0.5&&isVisible(h.object));
  return hs.length?hs[0].point.y:0;
}
const centerMark=new THREE.Mesh(new THREE.SphereGeometry(1,16,12),new THREE.MeshBasicMaterial({color:0xff7a1a,transparent:true,opacity:0.85,depthTest:false,depthWrite:false}));
centerMark.renderOrder=999; centerMark.visible=false; centerMark.userData.noPick=true; scene.add(centerMark);
/* zoom by factor f (<1 closer) towards the point under the cursor (or about a manually placed centre) */
function zoomBy(f,e){
  const cam=camera.position, T=orbit.target, d=cam.distanceTo(T);
  setNdc(e); ray.setFromCamera(ndc,camera); ray.far=400;
  let P;
  if(centerManual) P=T.clone();
  else { const h=pickAt(false); P=h?h.point.clone():(ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),-T.y),new THREE.Vector3())||cam.clone().addScaledVector(ray.ray.direction,d)); }
  const toP=P.clone().sub(cam);
  if(f<1&&d*f<DMIN+1e-3){                                               // at the centre: go on forward, the centre goes along
    const step=toP.clone().multiplyScalar(1-f); if(toP.length()<DMIN) step.set(0,0,0).addScaledVector(ray.ray.direction,d*(1-f));
    cam.add(step); T.add(step); centerManual=false;
  } else if(f>1&&d*f>orbit.maxDistance) { return; }
  else {
    const nc=P.clone().add(cam.clone().sub(P).multiplyScalar(f));
    if(centerManual) cam.copy(nc); else { const nt=P.clone().add(T.clone().sub(P).multiplyScalar(f)); cam.copy(nc); T.copy(nt); }
  }
  if(!centerManual) snapY=groundAt(T.x,T.z);
  markUntil=performance.now()+900; orbit.update();
}
/* put the centre on the point p (any visible surface) and turn the camera to it, the distance staying what it was */
function setCenter(p){
  flushOrbit();
  const cam=camera.position, T=orbit.target, d=Math.max(DMIN,cam.distanceTo(T));
  const dir=p.clone().sub(cam); if(dir.length()<1e-6) dir.set(0,-1,0.001); dir.normalize();
  const to={cam:p.clone().addScaledVector(dir,-d),t:p.clone()};
  centerTween={t0:performance.now(),dur:350,cam0:cam.clone(),t0v:T.clone(),to};
  centerManual=true; snapY=null; markUntil=performance.now()+1400;
}
function centerFrame(){
  const T=orbit.target, now=performance.now();
  if(centerTween){
    const k=Math.min(1,(now-centerTween.t0)/centerTween.dur), e=k*k*(3-2*k);
    camera.position.lerpVectors(centerTween.cam0,centerTween.to.cam,e); T.lerpVectors(centerTween.t0v,centerTween.to.t,e); if(k>=1) centerTween=null;
    orbit.update(); lastT.copy(T);
  } else {
    if(Math.abs(T.x-lastT.x)+Math.abs(T.z-lastT.z)>1e-5){ centerManual=false; snapY=groundAt(T.x,T.z); }
    if(snapY!==null){ const dy=snapY-T.y; if(Math.abs(dy)<0.004){ T.y=snapY; snapY=null; } else T.y+=dy*0.4; }
    lastT.copy(T);
  }
  const show=orbitDragging||now<markUntil||!!centerTween;
  centerMark.visible=show; if(show){ centerMark.position.copy(T); centerMark.scale.setScalar(Math.max(0.03,camera.position.distanceTo(T)*0.012)); }
}
function blocked(from,dir,dist){
  for(const hgt of [0.55,1.25]){
    ray.set(new THREE.Vector3(from.x,from.y-EYE+hgt,from.z),dir); ray.far=dist+0.28;
    if(ray.intersectObjects(solids,false).length) return true;
  }
  return false;
}
function setMode(m,initial){
  mode=m; $("mOrbit").setAttribute("aria-pressed",m==="orbit"); $("mWalk").setAttribute("aria-pressed",m==="walk");
  xf&&xf.modeChanged();
  orbit.enabled=(m==="orbit"); $("bCenter").hidden=m!=="orbit"; if(m!=="orbit") centerArm=false; $("bGhost").hidden=m!=="walk"; $("bGhost").setAttribute("aria-pressed",ghost);
  if(m==="walk"){
    if(!initial&&viewMode!=="all") savedView=viewMode; setView("all");
    $("cross").hidden=isTouch; $("joy").hidden=!isTouch;
  } else {
    if(document.pointerLockElement) document.exitPointerLock();
    $("cross").hidden=true; $("joy").hidden=true;
    if(!initial&&viewMode==="all"&&savedView!=="all") setView(savedView);
  }
  updateHint(); sendPresence(true);
}
let placedFromOrbit=false;
$("mOrbit").onclick=()=>setMode("orbit");
$("mWalk").onclick=()=>setMode("walk");
/* "Сверху": over the whole territory of the hotel model (over the villa in the old villa-only model), roofs off if everything was showing */
function showTop(){
  setMode("orbit"); if(viewMode==="all") setView("roofs",true);
  const bs=levelModel?levelModel.buildings:[];
  if(houseIsHotel&&bs.length){
    let x0=1e9,x1=-1e9,z0=1e9,z1=-1e9; for(const b of bs){ x0=Math.min(x0,b.box.x0); x1=Math.max(x1,b.box.x1); z0=Math.min(z0,b.box.z0); z1=Math.max(z1,b.box.z1); }
    const cx=(x0+x1)/2, cz=(z0+z1)/2, t=Math.tan(camera.fov*Math.PI/360), h=Math.min(orbit.maxDistance-5,1.08*Math.max((z1-z0)/2/t,(x1-x0)/2/t/Math.max(0.5,camera.aspect)));
    orbit.target.set(cx,0,cz); camera.position.set(cx,h,cz+0.01*h);
  } else { orbit.target.set(4.65,0,-0.5); camera.position.set(4.65,30,0.6); }
  orbit.update(); orbit.jumped(); centerManual=false;
}
$("bTop").onclick=showTop;
/* the plan of the utilities: the whole territory (buildings and pipes) in the frame, clear of the top bar and the hint; its long side along the long side of the screen */
function showPlan(pipes){
  showTop();
  const box=pipes?pipes.clone():new THREE.Box3();
  for(const b of (levelModel?levelModel.buildings:[])) box.expandByPoint(new THREE.Vector3(b.box.x0,0,b.box.z0)).expandByPoint(new THREE.Vector3(b.box.x1,0,b.box.z1));
  if(box.isEmpty()) return;
  const c=box.getCenter(new THREE.Vector3()), s=box.getSize(new THREE.Vector3()), side=(camera.aspect>1)===(s.z>s.x), v=new THREE.Vector3();
  c.y=0; let h=Math.max(s.x,s.z);
  for(let i=0;i<6;i++){
    camera.position.set(c.x+(side?0.01*h:0),h,c.z+(side?0:0.01*h)); camera.lookAt(c); camera.updateMatrixWorld();
    let far=0; for(const x of [box.min.x,box.max.x]) for(const z of [box.min.z,box.max.z]){ v.set(x,0,z).project(camera); far=Math.max(far,Math.abs(v.x)/0.94,Math.abs(v.y)/0.8); }
    h=Math.min(orbit.maxDistance-5,h*far);
  }
  camera.position.set(c.x+(side?0.01*h:0),h,c.z+(side?0:0.01*h)); orbit.target.copy(c);
  orbit.update(); orbit.jumped(); centerManual=false;
}
/* what the top view shows: all | roofs | f1 | f2 (levels.js decides per building). Kept in this browser; the walk shows everything and leaving it returns to the chosen view */
const VIEWS=["all","roofs","f1","f2"], VIEW_KEY="villa.view";
try{ const v=localStorage.getItem(Env.ls(VIEW_KEY)); if(VIEWS.includes(v)){ viewMode=v; savedView=v; } }catch{}
function setView(v,persist){
  if(!VIEWS.includes(v)) v="roofs";
  viewMode=v; $("selView").value=v; applyLevels();
  if(persist){ savedView=v; try{ localStorage.setItem(Env.ls(VIEW_KEY),v); }catch{} }
}
const setRoof=v=>setView(typeof v==="string"?v:(v?"all":"roofs"));   // video.js: a route point's roof flag (true = shown); it passes back what getRoof gave it, a view name
function levelItem(obj,d){ const p=obj.position, r=levelModel&&Levels.levelAt(levelModel,p.x,p.y,p.z); obj.visible=!(r&&Levels.hidden(r.b,r.l,viewMode)); }
function applyLevels(){
  if(!levelModel) return;
  for(const [o,lv] of levelModel.list) o.visible=!Levels.hidden(levelModel.buildings[lv.b],lv.l,viewMode);
  for(const h of items.values()) levelItem(h.obj);
}
$("selView").onchange=e=>setView(e.target.value,true);
$("selView").value=viewMode;
$("bGhost").onclick=()=>setGhost(!ghost);

addEventListener("keydown",e=>{
  if(e.target.closest&&e.target.closest("input,select,textarea")) return;
  if($("presetsDlg")) return;   // the variants window is open: its buttons are not the scene's shortcuts
  if(e.code==="KeyN"&&mode==="walk"&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.repeat){ setGhost(!ghost); return; }
  walk.keys[e.code]=true;
  if((e.ctrlKey||e.metaKey)&&e.code==="KeyZ"){ e.preventDefault(); doUndo(); return; }
  if(e.ctrlKey||e.metaKey||e.altKey||e.repeat) return;
  const c=e.code;
  if(c==="Escape"){ if(placing&&tool!=="add") cancelPlacing(); else if(tool) setTool(null); else select(null); return; }
  if(!canWrite) return;
  if(c==="KeyY"&&handIn){ takeHand(handIn); return; }
  if(c==="KeyQ") setTool("paint");
  else if(c==="KeyE") setTool("add");
  else if(c==="KeyG") grab();
  else if(c==="KeyT") setTool("tex");
  else if(c==="KeyR"){ if(tool==="tex"&&!placing) rotTexBrush(); else rotateTarget(e.shiftKey?-1:1); }
  else if(c==="KeyX"||c==="Delete"){ e.preventDefault(); deleteTarget(); }
  else if(c==="KeyC") pipette();
  else if(c==="KeyV") cycleScope();
  else if(c==="KeyZ") doUndo();
  else if(/^Digit[1-8]$/.test(c)){ brushIdx=+c.slice(5)-1; if(tool!=="paint") setTool("paint"); else renderTools(); }
  else if(c==="BracketLeft") cycle(-1);
  else if(c==="BracketRight") cycle(1);
});
addEventListener("keyup",e=>{ walk.keys[e.code]=false; });
addEventListener("blur",()=>{ walk.keys={}; });

/* pointer: look (walk), pick, drag items */
const ptr={down:null,drag:null,lookId:null,last:null};
const ndc=new THREE.Vector2();
function setNdc(e){ const r=renderer.domElement.getBoundingClientRect(); ndc.set(((e.clientX-r.left)/r.width)*2-1,-((e.clientY-r.top)/r.height)*2+1); }
function pickAt(useCenter){
  if(useCenter) ndc.set(0,0);
  ray.setFromCamera(ndc,camera); ray.far=200;
  const targets=[itemsRoot]; if(house) targets.push(house);
  const hits=ray.intersectObjects(targets,true).filter(h=>h.object.visible&&isVisible(h.object));
  return hits[0]||null;
}
function isVisible(o){ while(o){ if(!o.visible) return false; o=o.parent; } return true; }
function itemIdOf(o){ while(o){ if(o.userData.itemId) return o.userData.itemId; o=o.parent; } return null; }
function floorHitAt(nx,ny){   // the house floor under a screen point (ndc), or null
  ndc.set(nx,ny); ray.setFromCamera(ndc,camera); ray.far=200;
  const hits=ray.intersectObjects(house?[house]:[],true).filter(h=>isVisible(h.object)&&h.face&&h.face.normal.y>0.6&&!isPassName(h.object.userData.matName)||isLawn(h.object.userData.matName));
  return hits[0]?hits[0].point.clone():null;
}
function floorPoint(useCenter){
  if(useCenter) ndc.set(0,0);
  ray.setFromCamera(ndc,camera); ray.far=200;
  const hits=ray.intersectObjects(house?[house]:[],true).filter(h=>isVisible(h.object)&&h.face&&h.face.normal.y>0.6&&!isPassName(h.object.userData.matName)||isLawn(h.object.userData.matName));
  if(hits[0]) return hits[0].point;
  const p=new THREE.Vector3(); return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),0),p)?p:null;
}
renderer.domElement.addEventListener("pointerdown",e=>{
  renderer.domElement.focus();
  if(xf&&xf.gizmoPointer(e)) return;                 // a gizmo handle is under the pointer: the gizmo owns this press
  setNdc(e); ptr.down={x:e.clientX,y:e.clientY,t:performance.now(),id:e.pointerId};
  if(placing) return;
  if(mode==="orbit" && canWrite && !tool && !centerArm && !utils.on() && !(e.pointerType==="touch"&&!e.isPrimary)){
    const h=pickAt(false); const iid=h&&itemIdOf(h.object);
    if(iid){
      if(e.shiftKey&&e.pointerType==="mouse"){ ptr.down=null; toggleSelect(iid); return; }
      if(selIds.size>1&&selIds.has(iid)&&xf&&xf.beginDrag(e)){ ptr.down=null; return; }   // drag the whole group
      orbit.enabled=false; ptr.drag={id:iid,start:items.get(iid).obj.position.clone(),prev:items.get(iid).doc,moved:false}; select({kind:"item",id:iid});
    }
  }
  if(mode==="walk" && (e.pointerType!=="mouse")) { ptr.lookId=e.pointerId; ptr.last={x:e.clientX,y:e.clientY}; }
},true);
renderer.domElement.addEventListener("pointermove",e=>{
  setNdc(e);
  if(utils.on()){ if(document.pointerLockElement===renderer.domElement) utils.hover(innerWidth/2,renderer.domElement.getBoundingClientRect().top+renderer.domElement.clientHeight/2); else if(!e.buttons) utils.hover(e.clientX,e.clientY); }
  if(placing && !(mode==="walk"&&document.pointerLockElement)) movePlacing(false);
  if(ptr.drag){
    const p=floorPoint(false); if(p){ const it=items.get(ptr.drag.id); if(it){ it.obj.position.set(p.x,p.y,p.z); ptr.drag.moved=true; sendPresence(true); } }
  }
  if(mode==="walk"){
    if(document.pointerLockElement===renderer.domElement){ if(!(xf&&xf.dragging())) look(e.movementX,e.movementY); if(placing) movePlacing(true); }   // a held gizmo handle takes the mouse movement instead
    else if(ptr.lookId===e.pointerId && ptr.last){ look((e.clientX-ptr.last.x)*1.4,(e.clientY-ptr.last.y)*1.4); ptr.last={x:e.clientX,y:e.clientY}; }
  }
});
renderer.domElement.addEventListener("pointerup",e=>{
  const d=ptr.down; ptr.down=null; if(ptr.lookId===e.pointerId){ ptr.lookId=null; ptr.last=null; }
  if(ptr.drag){ const dr=ptr.drag; ptr.drag=null; orbit.enabled=(mode==="orbit");
    if(dr.moved){ const it=items.get(dr.id); if(it){ pushUndo({t:"item",id:dr.id,prev:dr.prev}); commitItem(dr.id,{x:r2(it.obj.position.x),y:r2(it.obj.position.y),z:r2(it.obj.position.z)}); } sendPresence(true); }
    return; }
  if(!d) return;
  const moved=Math.hypot(e.clientX-d.x,e.clientY-d.y)>6||performance.now()-d.t>500;
  const locked=document.pointerLockElement===renderer.domElement;
  if(placing){ if(!moved||locked){ setNdc(e); movePlacing(locked); dropPlacing(); } return; }
  if(moved) return;
  if(mode==="walk" && !isTouch && !locked){ renderer.domElement.requestPointerLock?.(); return; }
  if(mode==="orbit"&&centerArm){ setCenterArm(false); setNdc(e); const h=pickAt(false); if(h) setCenter(h.point); return; }
  if(mode==="orbit"&&e.pointerType==="touch"&&!tool){                      // a double tap puts the centre (a touch screen sends no dblclick here)
    const now=performance.now(), lt=ptr.lastTap; ptr.lastTap={t:now,x:e.clientX,y:e.clientY};
    if(lt&&now-lt.t<350&&Math.hypot(e.clientX-lt.x,e.clientY-lt.y)<30){ ptr.lastTap=null; setNdc(e); const h=pickAt(false); if(h) setCenter(h.point); return; }
  }
  if(tool){ if(!locked) setNdc(e); useTool(); return; }
  if(utils.on()){   // the layer is for looking: a click asks about a pipe and selects nothing
    const r=renderer.domElement.getBoundingClientRect(); utils.click(locked?r.left+r.width/2:e.clientX,locked?r.top+r.height/2:e.clientY); return;
  }
  setNdc(e); clickSelect(locked);
});
/* a double click (mouse) puts the orbit centre on the visible point under it; the single clicks before it have already selected / dragged as usual */
renderer.domElement.addEventListener("dblclick",e=>{
  if(mode!=="orbit"||placing||tool||(xf&&(xf.dragging()||xf.busy()))||e.pointerType==="touch") return;
  setNdc(e); const h=pickAt(false); if(h) setCenter(h.point);
});
function setCenterArm(v){ centerArm=!!v; const b=$("bCenter"); b.setAttribute("aria-pressed",centerArm); if(centerArm) toast(_t("Нажмите на сцену: туда встанет центр вращения")); updateHint(); }
$("bCenter").onclick=()=>setCenterArm(!centerArm);
/* a plain click (orbit) or the crosshair (walk, pointer locked) picks an item or a surface */
function clickSelect(locked){
  const h=pickAt(locked);
  if(!h){ select(null); return; }
  const iid=itemIdOf(h.object);
  if(iid) select({kind:"item",id:iid});
  else if(h.object.userData.matName) select({kind:"mat",name:h.object.userData.matName,mesh:h.object,tri:h.faceIndex});
  if(locked && selected) document.exitPointerLock();
}
document.addEventListener("pointerlockchange",()=>{ updateHint(); });
/* capture phase: Shift+wheel with the texture brush must not also zoom the orbit camera (OrbitControls listens on the same element) */
renderer.domElement.addEventListener("wheel",e=>{
  const dy=e.deltaY||e.deltaX;
  if(tool==="tex"&&e.shiftKey){ e.preventDefault(); e.stopImmediatePropagation(); scaleTex(dy<0?1.1:1/1.1); return; }
  if(mode==="walk"&&(tool==="paint"||tool==="add"||tool==="tex")){ e.preventDefault(); cycle(dy>0?1:-1); }
},{passive:false,capture:true});
function look(dx,dy){ walk.yaw-=dx*0.0025; walk.pitch=Math.max(-1.45,Math.min(1.45,walk.pitch-dy*0.0025)); }
const r2=v=>Math.round(v*1000)/1000;

/* touch joystick */
(()=>{ const j=$("joy"),k=j.querySelector("i"); let id=null;
  j.addEventListener("pointerdown",e=>{id=e.pointerId;j.setPointerCapture(id);mv(e);});
  j.addEventListener("pointermove",e=>{if(e.pointerId===id)mv(e);});
  const end=e=>{if(e.pointerId!==id)return;id=null;walk.joy={x:0,y:0};k.style.transform="";};
  j.addEventListener("pointerup",end);j.addEventListener("pointercancel",end);
  function mv(e){const r=j.getBoundingClientRect();let x=(e.clientX-r.left-55)/45,y=(e.clientY-r.top-55)/45;const l=Math.hypot(x,y);if(l>1){x/=l;y/=l;}
    walk.joy={x,y};k.style.transform=`translate(${x*35}px,${y*35}px)`;}
})();

/* ---------------- loop ---------------- */
const clock=new THREE.Clock();
function tick(){
  const dt=Math.min(clock.getDelta(),0.05);
  if(videoBusy){ requestAnimationFrame(tick); return; }
  if(mode==="walk"){
    const held=xf&&xf.dragging(), k=held?{}:walk.keys, jx=held?0:walk.joy.x, jy=held?0:walk.joy.y;   // while a gizmo handle is held the player stands still (the item would float along with the camera)
    let f=(k.KeyW||k.ArrowUp?1:0)-(k.KeyS||k.ArrowDown?1:0)-jy, s=(k.KeyD||k.ArrowRight?1:0)-(k.KeyA||k.ArrowLeft?1:0)+jx;
    const len=Math.hypot(f,s);
    if(len>0.05){
      f/=Math.max(1,len); s/=Math.max(1,len);
      const sp=(k.ShiftLeft||k.ShiftRight?3.2:1.5)*dt;
      const fw=new THREE.Vector3(-Math.sin(walk.yaw),0,-Math.cos(walk.yaw)), rt=new THREE.Vector3(Math.cos(walk.yaw),0,-Math.sin(walk.yaw));
      const mv=fw.multiplyScalar(f*sp).add(rt.multiplyScalar(s*sp));
      for(const axis of ["x","z"]){ const v=new THREE.Vector3(); v[axis]=mv[axis]; const d=Math.abs(v[axis]); if(d<1e-6) continue;
        if(ghost||!blocked(walk.pos,v.clone().normalize(),d)) walk.pos[axis]+=v[axis]; }
    }
    const fl=floorAt(walk.pos.x,walk.pos.y-EYE,walk.pos.z);
    const target=fl===null?(ghost?walk.pos.y:EYE):fl+EYE; walk.pos.y+= (target-walk.pos.y)*Math.min(1,dt*12);
    camera.position.copy(walk.pos);
    camera.rotation.set(walk.pitch,walk.yaw,0,"YXZ");
    if(placing && (isTouch||document.pointerLockElement)) movePlacing(true);
    if(len>0.05) sendPresence();
  } else {
    orbit.update(); centerFrame();
  }
  if(mode!=="orbit") centerMark.visible=false;
  if(mode==="orbit" && orbitMoved()) sendPresence();
  renderPeers();
  xf&&xf.frame();
  for(const h of texItems) for(const m of h.texMats) Tex.setSpace(m,h.obj);
  renderer.render(scene,camera);
  requestAnimationFrame(tick);
}
let lastOrbit="";
function orbitMoved(){ const s=orbit.target.toArray().map(v=>v.toFixed(1)).join(",")+camera.position.toArray().map(v=>v.toFixed(1)).join(","); if(s!==lastOrbit){lastOrbit=s;return true;} return false; }
requestAnimationFrame(tick);

/* ---------------- hints ---------------- */
function updateHint(){
  const h=$("hint"); h.textContent="";
  const add=(t,kbd)=>{ if(kbd){const k=document.createElement("kbd");k.textContent=kbd;h.append(k," ");} h.append(t+"   "); };
  if(placing){ add(isTouch?_t("Наведите центр экрана и нажмите «Поставить»"):_t("Кликните, куда поставить"),""); add(_t("отмена"),"Esc"); return; }
  if(mode==="walk"){
    if(isTouch){ add(_t("Джойстик — идти, проведите пальцем — осмотреться, тап — выбрать стену или предмет")); return; }
    if(document.pointerLockElement){ add(_t("идти"),"WASD"); add(_t("бегом"),"Shift"); add(tool?_t("применить — клик"):_t("клик — выбрать")); if(!tool&&canWrite&&selected?.kind==="item") add(_t("гизмо: прицел на ручку, клик и мышь")); add(_t("освободить мышь"),"Esc"); }
    else { add(_t("Кликните по сцене, чтобы начать прогулку")); if(canWrite&&selected?.kind==="item"&&!tool) add(_t("ручки гизмо можно тянуть мышью")); }
  } else {
    if(centerArm){ add(_t("Нажмите на сцену — туда встанет центр вращения")); return; }
    add(isTouch?_t("Палец — вращать, два пальца — приблизить, двойной тап (или «Центр») — центр вращения. Тап по стене или предмету — выбрать"):_t("Мышь: вращать, колесо — приблизить (к курсору), правая кнопка — сдвинуть, двойной клик — центр вращения. Клик по стене или предмету — выбрать. Предмет можно тащить мышью"));
    if(canWrite&&!isTouch){ add(_t("двигать · вращать · масштаб"),"G R S"); add(_t("все клавиши"),"?"); }
  }
}

/* ---------------- selection panel ---------------- */
function select(s){
  selected=s; selIds.clear(); if(s?.kind==="item") selIds.add(s.id);
  renderCtx(); highlight(); sendPresence(true); updateHint();
}
/* several items at once (Shift+click, box, Ctrl+A); the last one is the main one */
function selectItems(list,primary){
  list=list.filter(id=>items.has(id));
  if(!list.length){ select(null); return; }
  selected={kind:"item",id:primary&&list.includes(primary)?primary:list[list.length-1]}; selIds.clear(); list.forEach(i=>selIds.add(i));
  renderCtx(); highlight(); sendPresence(true); updateHint();
}
function toggleSelect(id){
  if(selected?.kind!=="item"){ selectItems([id]); return; }
  if(selIds.has(id)){ const rest=[...selIds].filter(i=>i!==id); selectItems(rest,rest.includes(selected.id)?selected.id:null); }
  else selectItems([...selIds,id],id);
}
let hlBoxes=[];
function highlight(){
  for(const b of hlBoxes) scene.remove(b);
  hlBoxes=[];
  if(selected?.kind!=="item") return;
  const list=[...selIds].filter(i=>items.has(i));
  if(list.length>30){      // one box around a big selection instead of hundreds
    const bb=new THREE.Box3(), h=new THREE.Box3Helper(bb,0x2f9e86);
    h.update=()=>{ bb.makeEmpty(); for(const id of list){ const it=items.get(id); if(it) bb.expandByObject(it.obj); } };
    h.update(); scene.add(h); hlBoxes.push(h);
  } else for(const id of list){ const b=new THREE.BoxHelper(items.get(id).obj,id===selected.id?0x2f9e86:0x7bd2c2); scene.add(b); hlBoxes.push(b); }
}
function refreshHl(){ for(const b of hlBoxes) if(b.update) b.update(); }
function el(tag,attrs={},...kids){ const e=document.createElement(tag); for(const[k,v]of Object.entries(attrs)){ if(v===null||v===undefined) continue; if(k==="on") for(const[ev,fn]of Object.entries(v)) e.addEventListener(ev,fn); else if(k==="text") e.textContent=v; else e.setAttribute(k,v);} e.append(...kids.filter(Boolean)); return e; }

/* paint targets: a whole material, one wall (group of meshes), a single mesh or one flat face of it (tri: the triangle that was hit) */
const SCOPES=[["all",_t("Все такие")],["group",_t("Эта стена")],["piece",_t("Этот кусок")],["face",_t("Эта поверхность")]];
const faceKeyAt=(mesh,tri)=>(mesh&&faces?faces.keyAt(mesh,tri):null);
function targetFor(sc,mesh,name,tri){
  if(sc==="face"&&mesh){ const key=faceKeyAt(mesh,tri); if(key) return {scope:"face",key,label:_t("поверхность «")+mesh.name.replace(/_/g," ")+"»",name,mesh,tri}; sc="piece"; }   // no face known: never widen to the whole material
  if(sc==="group"&&mesh) return {scope:"group",key:"group:"+groupOf(mesh),label:groupOf(mesh).replace(/_/g," "),name,mesh};
  if(sc==="piece"&&mesh) return {scope:"piece",key:"piece:"+mesh.name,label:mesh.name.replace(/_/g," "),name,mesh};
  return {scope:"all",name,label:name,mesh};
}
const targetDoc=t=>t.scope==="all"?paint.get(keyOf(t.name)):parts.get(partDocId(t.key));
const snap=t=>{ const d=targetDoc(t); return d?{color:d.color,finish:d.finish||null,tex:d.tex||null}:null; };
function sendOk(ok){ if(!ok) toast(_t("Нет связи: изменение не сохранится.")); }
let fromPicker=false;
function partsByKey(){ const m=new Map(); for(const d of parts.values()) m.set(d.key,d); return m; }
/* what a mesh looks like right now: a piece / wall override replaces the whole-material look, otherwise the material's own */
function lookOf(mesh,tri){
  const name=mesh.userData.matName, mi=materials.get(name), all=paint.get(keyOf(name)), by=partsByKey(), fk=faceKeyAt(mesh,tri), part=(fk&&by.get(fk))||by.get("piece:"+mesh.name)||by.get("group:"+groupOf(mesh)), d=part||all;
  return {color:d?.color||mi?.orig||"#ffffff",finish:(part?(part.finish||all?.finish):all?.finish)||null,tex:d?.tex||null};
}

/* ---------------- texture picking UI (shared by surfaces and furniture) ---------------- */
let ctxTab="color";          // "color" | "tex": the tab of the surface / furniture panel
let texQuery="";
const sameSrc=(a,b)=>!!a&&!!b&&(a.id?a.id===b.id:(!b.id&&a.builtin===b.builtin));
const srcOf=t=>t.id?{id:t.id}:{builtin:t.builtin};
const clampMm=v=>Math.min(20000,Math.max(5,Math.round(v)));
function texList(){
  return [...Tex.builtinKeys.map(k=>({builtin:k})),...[...Tex.library.entries()].sort((a,b)=>(b[1].at||0)-(a[1].at||0)).map(([id])=>({id}))];
}
function texCard(src,{pressed,onClick,onInfo,onHand}){
  const s=Tex.defaultSize(src), tt=el("span",{class:"tt"}), u=Tex.thumbOf(src); if(u) tt.style.backgroundImage="url("+u+")";
  const b=el("button",{class:"tcard","aria-pressed":String(!!pressed),title:Tex.nameOf(src)},tt,el("span",{class:"cn",text:Tex.nameOf(src)}),el("span",{class:"mono cd",text:s[0]+"×"+s[1]+_t(" мм")}));
  b.dataset.k=Tex.srcKey(src); b.addEventListener("click",onClick);
  const root=el("div",{class:"card"},b);
  if(onInfo) root.append(el("button",{class:"card-i ghost",text:"i",title:_t("О текстуре"),"aria-label":_t("О текстуре"),on:{click:onInfo}}));
  if(onHand) root.append(el("div",{class:"ho-row"},Handoff.button(onHand)));
  return root;
}
/* o: {what, get() -> tex|null, finish() -> finish|null, apply(texOrNull, final, finish?, undoKey?)}.
   `final` = a finished gesture (saved and undoable), otherwise a live preview that is neither sent nor undoable */
function texTab(o){
  const box=el("div",{class:"textab"}), q=el("input",{type:"search",placeholder:_t("Поиск текстуры"),"aria-label":_t("Поиск текстуры"),autocomplete:"off"}); q.value=texQuery;
  const grid=el("div",{class:"tgrid"}), params=el("div",{class:"tparams"});
  const fillGrid=()=>{ grid.textContent=""; const f=q.value.trim().toLowerCase(); let n=0;
    for(const s of texList()){ if(f&&!Tex.nameOf(s).toLowerCase().includes(f)) continue; n++;
      grid.append(texCard(s,{pressed:sameSrc(o.get(),s),onClick:()=>{ const c=o.get(); o.apply(Object.assign(srcOf(s),{rot:c?.rot||0,offMm:c?.offMm||[0,0],tint:c?.tint||null}),true); setBrushFrom(o.get()); },onInfo:()=>openTexInfo(s)})); }
    if(!n) grid.append(el("div",{class:"meta empty",text:_t("Ничего не найдено.")})); };
  q.oninput=()=>{ texQuery=q.value; fillGrid(); };
  let shown=null;
  const stamp=()=>JSON.stringify(o.get())+"|"+o.finish();
  const fillParams=()=>{
    const c=o.get(); shown=stamp(); params.textContent="";
    if(!c||!Tex.exists(c)){ params.append(el("div",{class:"meta",text:_t("Выберите текстуру: она зальёт ")+o.what+"."})); return; }
    const go=(patch,key)=>{ const cur=o.get(); if(cur) o.apply(Object.assign({},cur,patch),true,undefined,key); };
    const s=Tex.sizeOf(c), num=(v,label,on,extra)=>{ const i=el("input",Object.assign({type:"number",value:String(v),"aria-label":label},extra||{})); i.onchange=()=>{ const x=parseFloat(i.value); if(Number.isFinite(x)) on(x); else i.value=String(v); }; return i; };
    const wI=num(s[0],_t("Ширина фрагмента, мм"),x=>go({sizeMm:[clampMm(x),s[1]]},"size"),{min:"5",max:"20000",step:"10"});
    const hI=num(s[1],_t("Высота фрагмента, мм"),x=>go({sizeMm:[s[0],clampMm(x)]},"size"),{min:"5",max:"20000",step:"10"});
    params.append(el("span",{class:"label",text:_t("Размер фрагмента, мм")}),el("div",{class:"row"},wI,el("span",{class:"meta",text:"×"}),hI,
      c.sizeMm?el("button",{class:"ghost",text:_t("Как в библиотеке"),on:{click:()=>{ const n=Object.assign({},o.get()); delete n.sizeMm; o.apply(n,true); }}}):null));
    const rot=c.rot||0, off=c.offMm||[0,0];
    params.append(el("span",{class:"label",text:_t("Поворот")}),el("div",{class:"row"},
      el("button",{text:"⟲ 90°",on:{click:()=>go({rot:(rot+270)%360})}}),el("span",{class:"mono",text:rot+"°"}),el("button",{text:"⟳ 90°",on:{click:()=>go({rot:(rot+90)%360})}})));
    const shift=(ax,label)=>el("div",{class:"row"},el("span",{class:"meta",text:label}),
      el("button",{class:"step",text:"−10","aria-label":label+_t(": минус 10 мм"),on:{click:()=>go({offMm:ax?[off[0],off[1]-10]:[off[0]-10,off[1]]},"off"+ax)}}),
      num(off[ax],_t("Сдвиг ")+label+_t(", мм"),x=>go({offMm:ax?[off[0],Math.round(x)]:[Math.round(x),off[1]]},"off"+ax),{step:"10"}),
      el("button",{class:"step",text:"+10","aria-label":label+_t(": плюс 10 мм"),on:{click:()=>go({offMm:ax?[off[0],off[1]+10]:[off[0]+10,off[1]]},"off"+ax)}}));
    params.append(el("span",{class:"label",text:_t("Сдвиг, мм (шаг 10)")}),shift(0,"X"),shift(1,"Y"));
    params.append(el("span",{class:"label",text:_t("Тон (умножается на текстуру) и фактура")}));
    const pk=Picker.create({color:c.tint||"#ffffff",finish:o.finish(),showFinish:true,
      onInput:hex=>{ fromPicker=true; const cur=o.get(); if(cur) o.apply(Object.assign({},cur,{tint:hex}),false); fromPicker=false; },
      onChange:({color,finish})=>{ fromPicker=true; const cur=o.get(); if(cur) o.apply(Object.assign({},cur,{tint:color}),true,finish); fromPicker=false; shown=stamp(); }});
    params.append(pk.el,el("div",{class:"row"},el("button",{class:"ghost",text:_t("Без оттенка"),on:{click:()=>go({tint:null})}}),el("button",{class:"danger",text:_t("Убрать текстуру"),on:{click:()=>o.apply(null,true)}})));
  };
  fillGrid(); fillParams();
  box.append(q,grid,params);
  if(canWrite) box.append(el("button",{text:_t("＋ Новая текстура по фото…"),on:{click:newTexture}}));
  return {el:box,sync(){ const k=o.get()?Tex.srcKey(o.get()):""; grid.querySelectorAll(".tcard").forEach(b=>b.setAttribute("aria-pressed",String(!!k&&k===b.dataset.k))); if(!fromPicker&&shown!==stamp()) fillParams(); }};
}

let ctxS=null;
function renderCtx(soft){
  const c=$("ctx");
  if(!selected){ c.hidden=true; c.textContent=""; ctxS=null; return; }
  if(selected.kind==="mat"){
    const m=materials.get(selected.name); if(!m){ c.hidden=true; return; }
    const sig=["mat",selected.name,scope,selected.mesh?.uuid,scope==="face"?faceKeyAt(selected.mesh,selected.tri):"",canWrite,ctxTab,libVer].join("|");
    if(soft&&ctxS&&ctxS.sig===sig){ ctxS.update(); c.hidden=false; return; }
    c.hidden=false; c.textContent="";
    const t=targetFor(scope,selected.mesh,selected.name,selected.tri);
    c.append(el("span",{class:"label",text:_t("Поверхность")}), el("h2",{text:_t(selected.name)}));
    const meta=el("div",{class:"meta mono"}); c.append(meta);
    const curOf=()=>{ const d=targetDoc(t); if(d) return {color:d.color,finish:d.finish||null,changed:true,tex:d.tex||null};
      if(t.scope==="all") return {color:m.orig,finish:null,changed:false,tex:null};
      const lk=lookOf(selected.mesh,t.tri); return {color:lk.color,finish:null,changed:false,tex:lk.tex}; };
    const upd=()=>{ const cur=curOf(), tx=cur.tex&&Tex.exists(cur.tex); meta.textContent=(t.scope==="all"?"":t.label+" · ")+(tx?_t("Текстура «")+Tex.nameOf(cur.tex)+"»":_t("Цвет ")+cur.color.toUpperCase())+(cur.changed?_t("  · изменён"):_t("  · как в модели")); return cur; };
    const cur=upd(); let pk=null, tt=null;
    if(canWrite){
      const seg=el("div",{class:"seg scope",role:"group","aria-label":_t("Что красим (V)")});
      for(const[v,l]of SCOPES){ const b=el("button",{text:l,title:l+" (V)","aria-pressed":String(scope===v)}); b.disabled=v==="face"?!faceKeyAt(selected.mesh,selected.tri):!selected.mesh&&v!=="all"; b.onclick=()=>{ scope=v; renderTools(); renderCtx(); }; seg.append(b); }
      c.append(seg);
      c.append(el("div",{class:"seg",role:"group","aria-label":_t("Цвет или текстура")},
        ...[["color",_t("Цвет")],["tex",_t("Текстура")]].map(([k,l])=>el("button",{text:l,"aria-pressed":String(ctxTab===k),on:{click:()=>{ ctxTab=k; renderCtx(); }}}))));
      let before=snap(t);
      if(ctxTab==="color"){
        pk=Picker.create({color:cur.color,finish:cur.finish,showFinish:true,
          onInput:hex=>{ fromPicker=true; setTarget(t,hex,curOf().finish,false); fromPicker=false; },
          onChange:({color,finish})=>{ fromPicker=true; pushUndo({t:"target",tgt:t,prev:before}); setTarget(t,color,finish,true); before=snap(t); fromPicker=false; }});
        c.append(pk.el);
      } else {
        tt=texTab({what:_t("эту поверхность"),get:()=>curOf().tex,finish:()=>curOf().finish,
          apply(next,final,fin,key){ if(final) pushUndo({t:"target",tgt:t,prev:before},key&&(t.scope+(t.key||t.name)+key)); setTex(t,next,final,fin); if(final) before=snap(t); }});
        c.append(tt.el);
      }
      c.append(el("button",{class:"ghost",text:_t("Как было"),on:{click:()=>{ pushUndo({t:"target",tgt:t,prev:snap(t)}); resetTarget(t,true); before=null; }}}));
    } else {
      c.append(el("div",{class:"meta",text:_t("Режим просмотра: менять цвета и текстуры может только редактор.")}));
    }
    c.append(el("button",{class:"ghost",text:_t("Закрыть"),on:{click:()=>select(null)}}));
    ctxS={sig,update(){ const k=upd(); if(pk&&!fromPicker) pk.set(k.color,k.finish); tt&&tt.sync(); }};
  } else if(selIds.size>1){
    const list=[...selIds].filter(i=>items.has(i)), sig=["multi",list.join(","),canWrite].join("|");
    if(soft&&ctxS&&ctxS.sig===sig){ c.hidden=false; return; }
    c.hidden=false; c.textContent="";
    c.append(el("span",{class:"label",text:_t("Выбрано")}), el("h2",{text:_t("Предметов: ")+list.length}));
    if(canWrite&&xf){
      c.append(xf.gizmoControls(), xf.groupPanel().el,
        el("div",{class:"row"}, el("button",{text:_t("Копия"),on:{click:()=>xf.duplicateSelection()}}), el("button",{class:"danger",text:_t("Удалить"),on:{click:()=>xf.deleteSelection()}})));
    } else c.append(el("div",{class:"meta",text:_t("Режим просмотра: менять предметы может только редактор.")}));
    c.append(el("button",{class:"ghost",text:_t("Снять выделение"),title:"Alt+A",on:{click:()=>select(null)}}));
    ctxS={sig,update(){}};
  } else {
    const it=items.get(selected.id); if(!it){ c.hidden=true; return; }
    const d=it.doc, def=d.type==="builtin"?(LIB&&LIB[d.key]):null, mdl=d.type==="model"?models.get(d.model):null;
    const sig=["item",selected.id,d.type,d.key||d.model,canWrite,ctxTab,libVer].join("|");
    const size=()=>{ const bb=new THREE.Box3().setFromObject(it.obj), sz=new THREE.Vector3(); bb.getSize(sz); return sz; };
    if(soft&&ctxS&&ctxS.sig===sig){ ctxS.update(); c.hidden=false; return; }
    c.hidden=false; c.textContent="";
    const title=def?def.name:(mdl?.name||_t("3D-модель"));
    c.append(el("span",{class:"label",text:_t("Предмет")}), el("h2",{text:title}));
    const sizeMeta=el("div",{class:"meta mono"}); c.append(sizeMeta);
    const showSize=()=>{ const sz=size(), tx=items.get(selected.id)?.doc.tex; sizeMeta.textContent=`${Math.round(sz.x*1000)} × ${Math.round(sz.z*1000)} × ${Math.round(sz.y*1000)}${_t(" мм")}`+(tx&&Tex.exists(tx)?_t(" · текстура «")+Tex.nameOf(tx)+"»":""); };
    showSize(); let pk=null, tt=null, xp=null;
    if(canWrite){
      c.append(el("div",{class:"row"},
        el("button",{text:"⟲ 90°",title:_t("Повернуть (Shift+R)"),on:{click:()=>rotateItem(selected.id,-Math.PI/2)}}),
        el("button",{text:"⟳ 90°",title:_t("Повернуть (R)"),on:{click:()=>rotateItem(selected.id,Math.PI/2)}}),
        el("button",{text:"⟳ 15°",on:{click:()=>rotateItem(selected.id,Math.PI/12)}}),
        el("button",{text:_t("Переместить"),on:{click:()=>startPlacing({moveId:selected.id})}})));
      const id=selected.id; let before=d;
      if(xf){ xp=xf.panel(id); c.append(el("span",{class:"label",text:_t("Трансформация (G · R · S)")}), xf.gizmoControls(), xp.el); }
      const itemTex=()=>texTab({what:def?_t("этот предмет"):_t("эту модель (у неё должна быть развёртка UV)"),get:()=>items.get(id)?.doc.tex||null,finish:()=>items.get(id)?.doc.finish||null,
        apply(next,final,fin,key){ const cd=items.get(id); if(!cd) return;
          if(final){ pushUndo({t:"item",id,prev:before},key&&(id+key)); commitItem(id,Object.assign({tex:next},fin!==undefined?{finish:fin}:{})); before=items.get(id)?.doc; }
          else syncItem(id,Object.assign({},cd.doc,{tex:next})); }});
      if(def){
        c.append(el("div",{class:"seg",role:"group","aria-label":_t("Цвет или текстура")},
          ...[["color",_t("Цвет")],["tex",_t("Текстура")]].map(([k,l])=>el("button",{text:l,"aria-pressed":String(ctxTab===k),on:{click:()=>{ ctxTab=k; renderCtx(); }}}))));
        if(ctxTab==="color"){
          c.append(el("span",{class:"label",text:_t("Цвет обивки / отделки")}));
          pk=Picker.create({color:d.color||def.color,finish:d.finish||null,showFinish:true,
            onInput:hex=>{ const cur=items.get(id); if(cur){ fromPicker=true; syncItem(id,Object.assign({},cur.doc,{color:hex,tex:null})); fromPicker=false; } },
            onChange:({color,finish})=>{ fromPicker=true; pushUndo({t:"item",id,prev:before}); commitItem(id,{color,finish,tex:null}); before=items.get(id)?.doc; fromPicker=false; }});
          c.append(pk.el);
        } else { tt=itemTex(); c.append(tt.el); }
      } else {
        c.append(el("span",{class:"label",text:_t("Текстура модели")})); tt=itemTex(); c.append(tt.el);
      }
      c.append(el("div",{class:"row"},
        el("button",{text:_t("Копия"),on:{click:()=>duplicateItem(selected.id)}}),
        el("button",{class:"danger",text:_t("Удалить"),title:"X",on:{click:()=>xf?xf.deleteSelection():removeItem(selected.id)}})));
    }
    c.append(el("button",{class:"ghost",text:_t("Закрыть"),on:{click:()=>select(null)}}));
    ctxS={sig,update(){ showSize(); xp&&xp.update(); const cur=items.get(selected?.id)?.doc; if(pk&&cur&&!fromPicker) pk.set(cur.color||def.color,cur.finish||null); tt&&tt.sync(); }};
  }
}

/* ---------------- paint ---------------- */
function dropOwn(o){ const own=o.userData.ownMat; if(own){ own.dispose(); o.userData.ownMat=null; } }
/* one mesh: a piece / wall override replaces the whole-material look entirely (a part without a texture is a flat colour, whatever the material has) */
function applyMeshLook(o,byKey,used){
  const base=o.userData.baseMat, mi=materials.get(o.userData.matName), all=paint.get(keyOf(o.userData.matName));
  const part=byKey.get("piece:"+o.name)||byKey.get("group:"+groupOf(o)), d=part||all;
  const finish=(part?(part.finish||all?.finish):all?.finish)||null;
  if(d&&d.tex&&Tex.exists(d.tex)){
    /* textured copies are shared by every mesh with the same look: one material per (model material, texture, size, rotation, shift, tint, finish) */
    const key=base.uuid+"#"+Tex.sig(d.tex,d.tex.tint||null)+"#"+(finish||"");
    let m=houseTex.get(key); if(!m){ m=Tex.makeMat(base,d.tex); applyFinish(m,finish,mi.o); houseTex.set(key,m); }
    used.add(key); dropOwn(o); o.material=m; return;
  }
  if(!part){ dropOwn(o); if(o.material!==base) o.material=base; return; }
  let own=o.userData.ownMat; if(!own||o.material!==own){ dropOwn(o); own=o.userData.ownMat=base.clone(); o.material=own; }
  setHex(own.color,part.color);
  applyFinish(own,finish,mi.o);
}
/* a painted face lies over its mesh as a thin skin (faces.js) and wins over the piece / wall / material look under it */
function dropSkins(o){ for(const s of o.userData.skins||[]){ o.remove(s); s.geometry.dispose(); if(!s.userData.shared) s.material.dispose(); } o.userData.skins=null; }
function applyFaceLooks(used){
  for(const o of meshes) dropSkins(o);
  for(const d of parts.values()){
    if(!faces||!String(d.key).startsWith("face:")) continue;
    for(const[o,tris]of faces.find(d.key)||[]){
      const base=o.userData.baseMat, mi=materials.get(o.userData.matName), s=Faces.skin(THREE,o,tris), finish=d.finish||paint.get(keyOf(o.userData.matName))?.finish||null;
      const over=m=>{ m.polygonOffset=true; m.polygonOffsetFactor=-1; m.polygonOffsetUnits=-4; return m; };
      if(d.tex&&Tex.exists(d.tex)){
        const key="face#"+base.uuid+"#"+Tex.sig(d.tex,d.tex.tint||null)+"#"+(finish||"");
        let m=houseTex.get(key); if(!m){ m=over(Tex.makeMat(base,d.tex)); applyFinish(m,finish,mi.o); houseTex.set(key,m); }
        used.add(key); s.material=m; s.userData.shared=true;
      } else { const m=over(base.clone()); setHex(m.color,d.color); applyFinish(m,finish,mi.o); s.material=m; }
      o.add(s); (o.userData.skins||(o.userData.skins=[])).push(s);
    }
  }
}
function applyAllPaint(){
  for(const[name,m]of materials){ const d=paint.get(keyOf(name)); setHex(m.mat.color,d?.color||m.orig); applyFinish(m.mat,d?.finish||null,m.o); }
  const byKey=partsByKey(), used=new Set();
  for(const o of meshes) applyMeshLook(o,byKey,used);
  applyFaceLooks(used);
  for(const[k,m]of houseTex) if(!used.has(k)){ Tex.disposeMat(m); houseTex.delete(k); }   // looks nobody wears any more: free the material and, with the last user, the picture
}
/* the stored look of a target. tex is {id|builtin, sizeMm?, rot, offMm, tint} or null; colour stays as it was when the texture is taken off */
function putTarget(t,color,finish,tex,send){
  const doc={color,finish,by:myId,at:Date.now()}; if(tex) doc.tex=tex;
  if(t.scope==="all"){ doc.name=t.name; paint.set(keyOf(t.name),doc); if(send) sendOk(Sync.setPaint(keyOf(t.name),{name:t.name,color,finish,tex:tex||undefined})); }
  else { doc.key=t.key; parts.set(partDocId(t.key),doc); if(send) sendOk(Sync.setPart(partDocId(t.key),{key:t.key,color,finish,tex:tex||undefined})); }
  applyAllPaint(); renderCtx(true);
}
/* a plain colour replaces whatever texture was there */
function setTarget(t,hex,finish,send,tex){ const old=targetDoc(t); putTarget(t,hex,finish===undefined?(old?.finish??null):finish,tex||null,send); }
function setTex(t,tex,send,finish){
  const old=targetDoc(t); if(!tex&&!old) return;
  const base=old?.color||(t.scope==="all"?materials.get(t.name)?.orig:lookOf(t.mesh,t.tri).color);
  putTarget(t,base,finish===undefined?(old?.finish??null):finish,tex||null,send);
}
function resetTarget(t,send){
  if(t.scope==="all"){ paint.delete(keyOf(t.name)); if(send) sendOk(Sync.resetPaint(keyOf(t.name))); }
  else { parts.delete(partDocId(t.key)); if(send) sendOk(Sync.resetPart(partDocId(t.key))); }
  applyAllPaint(); renderCtx(true);
}

/* ---------------- items ---------------- */
function buildItem(doc){
  if(doc.type==="builtin"){
    return loadBuiltin().then(()=>{
      const def=LIB[doc.key]; if(!def) return null;
      const t=mat(doc.color||def.color,0.8); applyFinish(t,doc.finish||null,{r:0.8,m:0}); return def.build(t);
    });
  }
  return loadModel(doc.model).then(tpl=>tpl?tpl.clone(true):null);
}
const NUM=v=>typeof v==="number"&&Number.isFinite(v);
/* position x,y,z (m), rotation rx,ry,rz (rad, order YXZ), scale sx,sy,sz. Items saved before transforms have r (= ry) and s (uniform scale) only */
function normDoc(d){
  const o=Object.assign({},d), u=NUM(d.s)?d.s:1;
  if(!NUM(o.rx)) o.rx=0; if(!NUM(o.ry)) o.ry=NUM(d.r)?d.r:0; if(!NUM(o.rz)) o.rz=0;
  if(!NUM(o.sx)) o.sx=u; if(!NUM(o.sy)) o.sy=u; if(!NUM(o.sz)) o.sz=u;
  return o;
}
function applyObjXf(obj,d,skipPos){
  if(!skipPos){ obj.position.set(d.x||0,d.y||0,d.z||0); levelItem(obj); }
  obj.rotation.set(d.rx||0,d.ry||0,d.rz||0,"YXZ"); obj.scale.set(d.sx||1,d.sy||1,d.sz||1);
}
const localBusy=id=>(ptr.drag&&ptr.drag.id===id)||(placing&&placing.moveId===id)||(xf&&xf.touching(id));
function syncItem(id,doc){
  doc=normDoc(doc);
  let it=items.get(id);
  const needRebuild=!it||it.doc.type!==doc.type||it.doc.key!==doc.key||it.doc.model!==doc.model||(doc.type==="builtin"&&(it.doc.color!==doc.color||it.doc.finish!==doc.finish));
  if(needRebuild){
    const token=Symbol(); const holder=it||{doc,obj:new THREE.Group(),token}; holder.token=token; holder.doc=doc; holder.obj.rotation.order="YXZ";
    if(!it){ holder.obj.userData.itemId=id; itemsRoot.add(holder.obj); items.set(id,holder); updateLibExtras(); }
    if(doc.type!=="builtin"&&doc.model&&!modelReady.has(doc.model)&&models.has(doc.model)){ holder.obj.clear(); holder.obj.add(modelPlaceholder(doc.model)); }
    Promise.resolve(buildItem(doc)).then(g=>{
      if(holder.token!==token||!g) return;
      holder.obj.clear(); g.traverse(o=>{ if(o.isMesh){ o.castShadow=o.receiveShadow=true; } }); holder.obj.add(g);
      applyItemTex(holder);
      if(selected?.kind==="item"&&selected.id===id){ highlight(); renderCtx(true); }
    }).catch(()=>{});
    it=holder;
  }
  it.doc=doc;
  if(!needRebuild&&JSON.stringify(doc.tex||null)!==it.texSig) applyItemTex(it);
  if(!(xf&&xf.touching(id))) applyObjXf(it.obj,doc,(ptr.drag&&ptr.drag.id===id)||(placing&&placing.moveId===id));
  if(selIds.has(id)) highlight();
}
function dropItem(id){
  const it=items.get(id); if(!it) return; clearItemTex(it); itemsRoot.remove(it.obj); items.delete(id); updateLibExtras();
  if(selIds.has(id)){
    selIds.delete(id);
    if(selected?.kind==="item"&&selected.id===id){ const rest=[...selIds]; if(rest.length) selectItems(rest); else select(null); } else { highlight(); renderCtx(); }
  }
}
function removeMany(list){ selIds.clear(); select(null); list.forEach(dropItem); sendOk(Sync.removeItems(list)); }
function commitItem(id,patch){
  const it=items.get(id); if(!it) return;
  const doc=Object.assign({},it.doc,patch,{at:Date.now(),by:myId});
  if("r" in patch&&!("ry" in patch)) doc.ry=patch.r;
  if("s" in patch&&!("sx" in patch)) doc.sx=doc.sy=doc.sz=patch.s;
  doc.r=doc.ry; doc.s=Math.abs(doc.sy);
  syncItem(id,doc); if(selected?.id===id) renderCtx(true);
  sendOk(Sync.commitItem(id,doc));
}
function rotateItem(id,da){ const it=items.get(id); if(it) commitItem(id,{ry:r2(((it.doc.ry||0)+da)%(Math.PI*2))}); }
function removeItem(id){ dropItem(id); sendOk(Sync.removeItem(id)); }
function duplicateItem(id){ if(selIds.size>1&&selIds.has(id)&&xf){ xf.duplicateSelection(); return; } const it=items.get(id); if(!it) return; const nid=rid(); const d=Object.assign({},it.doc,{x:r2((it.doc.x||0)+0.4),z:r2((it.doc.z||0)+0.4)}); commitNew(nid,d); select({kind:"item",id:nid}); }
function commitNew(id,doc){ doc=normDoc(Object.assign({},doc,{by:myId,at:Date.now()})); doc.r=doc.ry; doc.s=Math.abs(doc.sy); syncItem(id,doc); sendOk(Sync.commitItem(id,doc)); }

/* placing */
function startPlacing(p){
  if(!canWrite) return;
  cancelPlacing(true);
  if(p.moveId){ const it=items.get(p.moveId); if(!it) return; pushUndo({t:"item",id:p.moveId,prev:it.doc}); placing={moveId:p.moveId,obj:it.obj}; }
  else {
    const g=new THREE.Group(); scene.add(g); placing={doc:p.doc,obj:g,temp:true};
    Promise.resolve(buildItem(p.doc)).then(x=>{ if(placing&&placing.obj===g&&x){ x.traverse(o=>{ if(o.isMesh){ o.material=o.material.clone(); o.material.transparent=true; o.material.opacity=0.65; } }); g.add(x); } });
  }
  if(mode==="walk" && !isTouch && !document.pointerLockElement) renderer.domElement.requestPointerLock?.();
  movePlacing(mode==="walk"&&(isTouch||!!document.pointerLockElement)); updateHint(); renderPlaceBar(); renderTools();
}
function movePlacing(center){
  if(!placing?.obj) return;
  const p=floorPoint(center||(mode==="walk"&&(isTouch||document.pointerLockElement)));
  if(p){ placing.obj.position.copy(p); placing.obj.position.y+=placing.lift||0; placing.last=p.clone(); }
}
/* PageUp / PageDown while an item is in the hands: the same spot, a little higher or lower */
function liftPlacing(){ if(placing?.obj&&placing.last){ placing.obj.position.copy(placing.last); placing.obj.position.y+=placing.lift||0; } }
function dropPlacing(){
  if(!placing) return; const p=placing.last||placing.obj.position;
  const lift=placing.lift||0;
  if(placing.moveId){ const id=placing.moveId, it=items.get(id), rr=it?r2(it.obj.rotation.y):0; placing=null; commitItem(id,{x:r2(p.x),y:r2(p.y+lift),z:r2(p.z),r:rr}); renderTools(); }
  else { const doc=Object.assign({},placing.doc,{x:r2(p.x),y:r2(p.y+lift),z:r2(p.z),r:placing.doc.r||0,s:placing.doc.s||1}); scene.remove(placing.obj); placing=null; const id=rid(); commitNew(id,doc); pushUndo({t:"item",id,prev:null});
    if(tool==="add"){ lastAddRot=doc.r; setTimeout(startAdd,30); } else select({kind:"item",id}); }
  placedFromOrbit=true; updateHint(); renderPlaceBar();
}
function cancelPlacing(silent){
  if(!placing) return;
  if(placing.temp) scene.remove(placing.obj);
  else { const it=items.get(placing.moveId); if(it) applyObjXf(it.obj,it.doc); }
  placing=null; if(!silent){ updateHint(); renderPlaceBar(); }
}
function renderPlaceBar(){
  let b=$("placeBar");
  if(!placing||!isTouch){ b?.remove(); return; }
  if(!b){ b=el("div",{id:"placeBar",class:"panel",style:"left:50%;transform:translateX(-50%);bottom:calc(64px + env(safe-area-inset-bottom,0px));padding:8px;display:flex;gap:6px"}); document.body.append(b); }
  b.textContent="";
  b.append(el("button",{class:"primary",text:_t("Поставить"),on:{click:()=>dropPlacing()}}),
           el("button",{text:"⟳ 90°",on:{click:()=>{ if(placing.temp){placing.doc.r=((placing.doc.r||0)+Math.PI/2);placing.obj.rotation.y=placing.doc.r;} else rotateItem(placing.moveId,Math.PI/2); }}}),
           el("button",{class:"ghost",text:_t("Отмена"),on:{click:()=>cancelPlacing()}}));
}

/* ---------------- library ---------------- */
const lsGet=k=>{ try{ return localStorage.getItem(Env.ls(k)); }catch{ return null; } };
const lsSet=(k,v)=>{ try{ localStorage.setItem(Env.ls(k),v); }catch{} };
let libQuery="", libSort="new", upq=null;   // upq: the upload queue (upq.js), created further down
const cards=new Map();                   // "up:id" -> {patch()}
const thumbJobs={q:[],running:false,seen:new Set(),failed:new Set()};

const libOpen=()=>!$("lib").classList.contains("collapsed");
const triText=n=>n>=1e6?(n/1e6).toFixed(1).replace(".",",")+_t(" млн треугольников"):n>=1000?Math.round(n/1000)+_t(" тыс. треугольников"):n+_t(" треугольников");
const mbText=n=>(n/1048576).toFixed(n>=10485760?0:1).replace(".",",")+_t(" МБ");
let compState={total:0,done:0};
const compressing=m=>compState.total>0&&!m.compressedAt&&!m.compressError;
function compressText(m){
  if(m.liteFile&&m.compressedAt) return _t("Было ")+mbText(m.sizeOrig)+" / "+triText(m.trisOrig)+_t(" → стало ")+mbText(m.sizeLite)+" / "+triText(m.trisLite)+(m.useOrig?_t(". Сейчас отдаётся оригинал."):".");
  if(m.compressError) return _t("Сжать не получилось, отдаётся оригинал (")+mbText(m.sizeOrig||m.sizeBytes||0)+_t("). Можно нажать «Пережать заново».");
  return _t("Ещё не сжата: ждёт своей очереди (")+mbText(m.sizeOrig||m.sizeBytes||0)+").";
}
/* library footer: the compression progress and, for the editor, the button that removes the old built-in furniture from the scene */
let extrasRaf=0;
const builtinIds=()=>[...items.entries()].filter(([,h])=>h.doc.type==="builtin").map(([id])=>id);
function updateLibExtras(){
  if(extrasRaf) return; extrasRaf=requestAnimationFrame(()=>{ extrasRaf=0;
    const box=$("libStatus"); if(!box) return; box.textContent="";
    if(canWrite&&compState.total>0) box.append(el("div",{class:"meta",id:"compProg",text:_t("Сжимаю модели: ")+Math.min(compState.done+1,compState.total)+_t(" из ")+compState.total}));
    const n=canWrite?builtinIds().length:0;
    if(n) box.append(el("button",{class:"ghost",id:"bDelBuiltin",text:_t("Удалить базовые предметы из сцены (")+n+_t(" шт.)"),on:{click:askDeleteBuiltin}}));
    box.hidden=!box.firstChild;
  });
}
function askDeleteBuiltin(){
  const ids=builtinIds(); if(!ids.length) return;
  modal(_t("Удалить базовые предметы?"),[el("div",{text:_t("Из сцены будут убраны базовые предметы (диваны, кровати, столы и другая встроенная мебель): ")+ids.length+_t(" шт. Загруженные модели не затрагиваются. Это один шаг — Ctrl+Z вернёт всё обратно.")})],
    [{label:_t("Отмена"),cls:"ghost"},{label:_t("Удалить (")+ids.length+")",cls:"danger",run:()=>{
      const list=builtinIds(); if(!list.length) return;
      pushUndo({t:"multi",ops:list.map(id=>({id,prev:items.get(id).doc}))});
      removeMany(list); toast(_t("Удалено базовых предметов: ")+list.length+_t(". Ctrl+Z — вернуть."));
    }}]);
}

async function makeModelThumb(id){
  const m=models.get(id); if(!m) return;
  const wrap=await loadFresh(m);
  try{
    const {blob,size}=await Thumbs.renderThumb(wrap);
    const r=await Sync.uploadThumb(id,blob,mmOf(size));
    if(r?.doc&&models.has(id)){ models.set(id,r.doc); cards.get("up:"+id)?.patch(); }
  } finally{ Thumbs.disposeObject(wrap); }
}
/* the editor fills in missing thumbnails of already uploaded models, strictly one after another */
async function pumpModels(){
  if(thumbJobs.running) return; thumbJobs.running=true;
  try{
    while(thumbJobs.q.length&&canWrite){
      const id=thumbJobs.q.shift(); if(!models.has(id)) continue;
      try{ await makeModelThumb(id); }catch(e){ thumbJobs.failed.add(id); console.warn("thumb",id,e); cards.get("up:"+id)?.patch(); }
    }
  } finally{ thumbJobs.running=false; }
}
/* a model uploaded through the queue gets its thumbnail from the uploader (for up to 10 minutes): others, and the uploader's own tab while its queue runs, wait */
const thumbWaits=m=>!!m.thumbBy&&Math.abs(Date.now()-(m.thumbPendingAt||0))<600000&&(m.thumbBy!==myId||(upq&&upq.busy()));
function queueThumbs(){
  if(!libOpen()) return;
  if(libTab==="up"&&canWrite){ for(const[id,m]of models) if(!m.thumb&&!thumbJobs.seen.has(id)&&!thumbWaits(m)){ thumbJobs.seen.add(id); thumbJobs.q.push(id); } pumpModels(); }
}
function cubeIcon(){
  const s=document.createElementNS("http://www.w3.org/2000/svg","svg"); s.setAttribute("viewBox","0 0 24 24"); s.setAttribute("width","30"); s.setAttribute("height","30");
  s.setAttribute("fill","none"); s.setAttribute("stroke","currentColor"); s.setAttribute("stroke-width","1.4"); s.setAttribute("stroke-linejoin","round"); s.setAttribute("aria-hidden","true");
  const p=document.createElementNS("http://www.w3.org/2000/svg","path"); p.setAttribute("d","M12 2.5 21 7.5v9L12 21.5 3 16.5v-9zM3 7.5l9 5 9-5M12 12.5v9"); s.append(p); return s;
}

/* live hover preview: ONE card spins at a time, drawn by the shared thumbnail renderer into a 2D canvas */
let hover=null;
function stopSpin(){
  if(!hover) return; const h=hover; hover=null; clearTimeout(h.timer); h.dead=true;
  h.spin?.stop(); h.cv?.remove(); if(h.obj) Thumbs.disposeObject(h.obj);
  h.box.classList.remove("spinning");
}
async function startSpin(box,make){
  stopSpin(); const h=hover={box,dead:false};
  try{
    const obj=await make(); if(h.dead){ if(obj) Thumbs.disposeObject(obj); return; }
    h.obj=obj; const cv=document.createElement("canvas"); cv.width=cv.height=Thumbs.SIZE; cv.className="spin"; box.append(cv); h.cv=cv;
    h.spin=Thumbs.spin(obj,cv); box.classList.add("spinning");
  }catch(e){ console.warn("spin",e); }
}
function bindSpin(root,box,make){
  let t=0;
  root.addEventListener("pointerenter",e=>{ if(e.pointerType==="mouse"){ clearTimeout(t); t=setTimeout(()=>startSpin(box,make),180); } });
  root.addEventListener("pointerleave",e=>{ clearTimeout(t); if(e.pointerType==="mouse") stopSpin(); });
  root.addEventListener("pointerdown",e=>{ if(e.pointerType==="touch"&&!e.target.closest(".card-pick")){ clearTimeout(t); t=setTimeout(()=>{ root.dataset.long="1"; startSpin(box,make); },450); } });
  for(const ev of ["pointerup","pointercancel"]) root.addEventListener(ev,e=>{ if(e.pointerType==="touch"){ clearTimeout(t); stopSpin(); setTimeout(()=>{ delete root.dataset.long; },400); } });
  root.addEventListener("contextmenu",e=>{ if(isTouch) e.preventDefault(); });
  root.addEventListener("click",e=>{ if(root.dataset.long){ e.stopPropagation(); e.preventDefault(); } },true);
}

function placeholder(failed){
  return el("div",{class:"ph"},cubeIcon(),el("span",{text:failed?_t("Нет превью"):_t("Готовлю превью…")}));
}
/* one grid card. src() -> url | null, failed() -> bool, dims() -> [w,d,h] | null */
function makeCard({id,kind,name,dims,extra,path,num,src,failed,onPlace,onInfo,onSelect,selected:isSel,build,picked,onPick,onHand}){
  const thumb=el("div",{class:"thumb"});
  const numEl=num?el("span",{class:"cnum mono",title:_t("Номер модели в папке")}):null; if(numEl) thumb.append(numEl);   // bottom-left of the picture: the mark (top-left) and the "i" (top-right) stay free
  const main=el("button",{class:"card-main",title:_t("Поставить в сцену")},thumb,el("b",{class:"cn"}),el("span",{class:"mono cd"}),extra?el("span",{class:"mono ce"}):null,path?el("span",{class:"cp"}):null);
  const info=el("button",{class:"card-i ghost",text:"i",title:_t("Предпросмотр"),"aria-label":_t("Предпросмотр")});
  const root=el("div",{class:"card"},main,info);
  if(onHand) root.append(el("div",{class:"ho-row"},Handoff.button(onHand)));   // "Передать" under the card: the model goes into the other editor's hands
  /* the "Выбрано" mark: a checkbox for the editor (a button, so that the scene's hotkeys keep working after a click), a badge for a viewer */
  let mark=null;
  if(picked){
    if(canWrite){
      mark=el("button",{class:"card-pick",role:"checkbox",title:_t("Выбрано"),"aria-label":_t("Выбрано")},el("span",{text:"✓","aria-hidden":"true"}));
      mark.onclick=async e=>{ e.stopPropagation(); if(mark.dataset.busy) return; mark.dataset.busy="1"; await onPick(!picked()); delete mark.dataset.busy; };
    } else mark=el("span",{class:"card-ok",role:"img",title:_t("Выбрано"),"aria-label":_t("Выбрано"),text:"✓"});
    root.append(mark);
  }
  const patch=()=>{
    if(mark){ const on=picked(); root.classList.toggle("picked",on); if(canWrite) mark.setAttribute("aria-checked",String(on)); else mark.hidden=!on; }
    if(numEl){ const t=num(); numEl.textContent=t; numEl.hidden=!t; }
    const s=src(); main.querySelector(".cn").textContent=name();
    main.querySelector(".cd").textContent=fmtDims(dims());
    if(extra) main.querySelector(".ce").textContent=extra();
    if(path){ const pp=path(); const cp=main.querySelector(".cp"); cp.textContent=pp; cp.title=pp; }
    const cur=thumb.firstChild;
    if(s){
      if(cur&&cur.tagName==="IMG"&&cur.dataset.s===s) return;
      thumb.querySelectorAll("img,.ph").forEach(n=>n.remove());
      const im=el("img",{alt:"",width:Thumbs.SIZE,height:Thumbs.SIZE,loading:"lazy",decoding:"async",draggable:"false"}); im.dataset.s=s; im.src=s;
      im.onerror=()=>{ if(im.dataset.s!==s||!im.isConnected) return; im.remove(); thumb.prepend(placeholder(true)); if(kind==="up"&&canWrite&&!thumbJobs.failed.has(id)){ thumbJobs.seen.add(id); thumbJobs.q.push(id); pumpModels(); } };
      thumb.prepend(im);
    } else { thumb.querySelectorAll("img").forEach(n=>n.remove()); const f=failed(); const p=thumb.querySelector(".ph"); if(!p||p.dataset.f!==String(f)){ p?.remove(); const n=placeholder(f); n.dataset.f=String(f); thumb.prepend(n); } }
  };
  main.title=canWrite?_t("Поставить в сцену")+(onSelect?_t(" (Shift+клик — выделить)"):""):_t("Предпросмотр");
  main.onclick=e=>{ if(onSelect&&canWrite&&e.shiftKey){ e.preventDefault(); onSelect(); return; } (canWrite?onPlace:onInfo)(); }; info.onclick=onInfo;
  if(isSel) root.classList.add("sel");
  bindSpin(root,thumb,build);
  if(kind==="up"&&canWrite&&!isTouch) bindModelDrag(root,id);
  cards.set(kind+":"+id,{patch}); patch();
  return root;
}


/* ---------------- folders of the uploaded models ---------------- */
let libFolder=null;                      // folder being looked at (null = all models, the root)
const libSel=new Set();                  // models selected with Shift+click, moved together
const MAX_FOLDER_DEPTH=3;
const folderOf=m=>folders.has(m.folder)?m.folder:null;
const folderDepth=id=>{ let n=0; for(let f=id;f&&folders.has(f)&&n<10;f=folders.get(f).parent) n++; return n; };
const folderKids=id=>[...folders.entries()].filter(([,f])=>(f.parent||null)===id).sort((a,b)=>libSort==="name"?String(a[1].name).localeCompare(String(b[1].name),"ru"):((a[1].order||0)-(b[1].order||0))||String(a[1].name).localeCompare(String(b[1].name),"ru")).map(([k])=>k);
const folderTree=id=>{ const out=[id]; for(let i=0;i<out.length;i++) out.push(...folderKids(out[i])); return out; };
const folderHeight=id=>1+Math.max(0,...folderKids(id).map(folderHeight));
const folderChain=id=>{ const c=[]; for(let f=id;f&&folders.has(f)&&c.length<10;f=folders.get(f).parent) c.unshift(f); return c; };
const folderPath=id=>folderChain(id).map(f=>folders.get(f).name).join(" › ");
const modelsIn=id=>[...models.entries()].filter(([,m])=>folderOf(m)===id).map(([k])=>k);
const treeModels=id=>{ const set=new Set(folderTree(id)); return [...models.entries()].filter(([,m])=>set.has(folderOf(m))).map(([k])=>k); };
const sceneUses=list=>{ const set=new Set(list); let n=0; for(const h of items.values()) if(h.doc.model&&set.has(h.doc.model)) n++; return n; };
const plural=(n,a,b,c)=>{ const m=n%100, k=n%10; return n+" "+(I18n.lang!=="ru"?(n===1?a:c):(m>10&&m<20)?c:k===1?a:(k>=2&&k<=4)?b:c); };
const modelsWord=n=>plural(n,_t("модель"),_t("модели"),_t("моделей"));
let libRaf=0;
const scheduleLib=()=>{ if(libRaf) return; libRaf=requestAnimationFrame(()=>{ libRaf=0; renderLib(); }); };
const FOLDER_ERR={forbidden:_t("Менять папки может только редактор."),too_deep:_t("Папки вкладываются не глубже трёх уровней."),cycle:_t("Нельзя переместить папку внутрь самой себя."),too_many_folders:_t("Слишком много папок."),in_use:_t("Модели используются в сцене."),network:_t("Нет связи с сервером.")};
const folderErr=e=>FOLDER_ERR[e&&e.code]||_t("Не получилось выполнить действие.");

/* in-page dialog: title, body nodes, buttons [{label,cls,run}] (run returns false to keep the dialog open); Esc / click outside = cancel */
function modal(title,body,buttons,{onCancel}={}){
  const prev=document.activeElement, msg=el("div",{class:"meta",role:"status"});
  const root=el("div",{class:"pv-back"});
  const done=()=>{ document.removeEventListener("keydown",key,true); root.remove(); try{ prev&&prev.focus(); }catch{} };
  const btns=el("div",{class:"bigwarn-btns"});
  const mk=b=>{ const x=el("button",{class:b.cls||"",text:b.label}); x.onclick=async()=>{ x.disabled=true; let r; try{ r=await b.run?.(msg); }catch(e){ msg.textContent=folderErr(e); r=false; } x.disabled=false; if(r!==false) done(); }; return x; };
  for(const b of buttons) btns.append(mk(b));
  root.append(el("div",{class:"panel pv-dlg",role:"dialog","aria-modal":"true"},el("h2",{text:title}),...body,msg,btns));
  const key=e=>{ if(e.key==="Escape"){ e.stopPropagation(); onCancel?.(); done(); } else if(e.key!=="Tab"&&!e.target.closest?.("input")) e.stopPropagation(); };
  root.addEventListener("pointerdown",e=>{ if(e.target===root){ onCancel?.(); done(); } });
  document.addEventListener("keydown",key,true); document.body.append(root);
  (root.querySelector("input")||btns.lastChild)?.focus?.();
  return {root,msg,close:done};
}
/* asks for a folder name; resolves to the trimmed name or null */
function askFolderName(title,initial){
  return new Promise(res=>{
    const inp=el("input",{type:"text",maxlength:"60","aria-label":_t("Название папки"),class:"pv-name",value:initial||""});
    const save=()=>{ const n=inp.value.trim().slice(0,60); if(!n) return false; res(n); };
    const d=modal(title,[inp],[{label:_t("Отмена"),cls:"ghost",run:()=>res(null)},{label:_t("Сохранить"),cls:"primary",run:save}],{onCancel:()=>res(null)});
    inp.onkeydown=e=>{ if(e.key==="Enter"){ e.preventDefault(); d.root.querySelector(".primary").click(); } };
    inp.select();
  });
}
/* folder chooser: resolves to a folder id, null (the root) or undefined (cancelled). `bad(id)` greys a folder out */
function pickFolder(title,bad){
  return new Promise(res=>{
    let d; const list=el("div",{class:"fp-list"}), choose=v=>{ res(v); d.close(); };
    const row=(id,label,depth)=>{ const dis=id!==null&&bad&&bad(id); const b=el("button",{class:"fp-row",text:label,"data-folder":id===null?"root":id,disabled:dis?"":null}); b.style.paddingLeft=(10+depth*16)+"px"; b.onclick=()=>choose(id); list.append(b); };
    row(null,_t("Все модели (корень)"),0);
    const walk=(parent,depth)=>{ for(const id of folderKids(parent)){ row(id,"📁 "+folders.get(id).name,depth); walk(id,depth+1); } };
    walk(null,1);
    d=modal(title,[list],[{label:_t("Отмена"),cls:"ghost",run:()=>res(undefined)}],{onCancel:()=>res(undefined)});
  });
}
async function moveModelsTo(ids,dest){
  ids=ids.filter(i=>models.has(i)&&folderOf(models.get(i))!==dest); if(!ids.length) return;
  try{ await Sync.moveModels(ids,dest); libSel.clear(); toast(_t("Перенесено: ")+modelsWord(ids.length)+" → "+(dest?folders.get(dest)?.name||_t("папку"):_t("Все модели"))); }
  catch(e){ toast(folderErr(e)); }
}
function folderMenu(anchor,list){
  document.querySelectorAll(".fmenu").forEach(m=>m.remove());
  const m=el("div",{class:"fmenu panel",role:"menu"}); const r=anchor.getBoundingClientRect();
  for(const [label,fn,cls] of list) m.append(el("button",{class:"ghost "+(cls||""),role:"menuitem",text:label,on:{click:()=>{ close(); fn(); }}}));
  document.body.append(m); m.style.left=Math.min(r.left,innerWidth-m.offsetWidth-8)+"px"; m.style.top=Math.min(r.bottom+4,innerHeight-m.offsetHeight-8)+"px";
  const close=()=>{ m.remove(); document.removeEventListener("pointerdown",out,true); document.removeEventListener("keydown",esc,true); };
  const out=e=>{ if(!m.contains(e.target)) close(); }, esc=e=>{ if(e.key==="Escape"){ e.stopPropagation(); close(); } };
  setTimeout(()=>{ document.addEventListener("pointerdown",out,true); document.addEventListener("keydown",esc,true); },0);
  m.querySelector("button")?.focus();
}
async function newFolder(parent){
  if(folderDepth(parent)>=MAX_FOLDER_DEPTH){ toast(_t("Папки вкладываются не глубже трёх уровней.")); return; }
  const n=await askFolderName(_t("Новая папка")+(parent?_t(" в «")+folders.get(parent).name+"»":""),""); if(!n) return;
  try{ const r=await Sync.addFolder(n,parent); if(r?.id&&r.doc) folders.set(r.id,r.doc); renderLib(); }catch(e){ toast(folderErr(e)); }
}
async function renameFolder(id){
  const f=folders.get(id); if(!f) return; const n=await askFolderName(_t("Переименовать папку"),f.name); if(!n||n===f.name) return;
  try{ const r=await Sync.patchFolder(id,{name:n}); if(r?.doc) folders.set(id,r.doc); renderLib(); }catch(e){ toast(folderErr(e)); }
}
async function moveFolder(id){
  const sub=new Set(folderTree(id)), h=folderHeight(id);
  const dest=await pickFolder(_t("Переместить «")+folders.get(id).name+_t("» в…"),t=>sub.has(t)||folderDepth(t)+h>MAX_FOLDER_DEPTH); if(dest===undefined) return;
  try{ await Sync.patchFolder(id,{parent:dest}); }catch(e){ toast(folderErr(e)); }
}
/* delete: models go to the parent folder, or are deleted together with the folder (only if none of them is in the scene) */
function deleteFolder(id){
  const f=folders.get(id); if(!f) return; const inside=treeModels(id), used=sceneUses(inside), subs=folderTree(id).length-1;
  const info=el("div",{},_t("Папка «")+f.name+"»: "+modelsWord(inside.length)+(subs?_t(", вложенных папок: ")+subs:"")+(inside.length?_t("; в сцене они используются в предметах: ")+used+".":"."));
  const del=used?null:{label:_t("Удалить вместе с моделями"),cls:"danger",run:async()=>{ try{ await Sync.removeFolder(id,"models"); }catch(e){ if(e.code==="in_use") return (msgBox.textContent=_t("Нельзя удалить: модели используются в сцене.")),false; throw e; } }};
  const body=[info]; if(used) body.push(el("div",{class:"meta",text:_t("«Удалить вместе с моделями» недоступно: эти модели стоят в сцене (")+used+_t("). Сначала уберите такие предметы или перенесите модели.")}));
  let msgBox=null;
  const d=modal(_t("Удалить папку?"),body,[{label:_t("Отмена"),cls:"ghost"},{label:_t("Переместить модели в родительскую папку"),cls:"primary",run:async()=>{ await Sync.removeFolder(id,"move"); }},...(del?[del]:[])]);
  msgBox=d.msg;
}
function renameInline(card,id){
  const nameEl=card.querySelector(".cn"), f=folders.get(id); if(!f||!canWrite) return;
  const inp=el("input",{type:"text",maxlength:"60","aria-label":_t("Название папки"),class:"f-rename",value:f.name}); let finished=false;
  const end=async save=>{ if(finished) return; finished=true; const n=inp.value.trim().slice(0,60); if(save&&n&&n!==f.name){ try{ const r=await Sync.patchFolder(id,{name:n}); if(r?.doc) folders.set(id,r.doc); }catch(e){ toast(folderErr(e)); } } renderLib(); };
  inp.onkeydown=e=>{ e.stopPropagation(); if(e.key==="Enter"){ e.preventDefault(); end(true); } else if(e.key==="Escape"){ end(false); } };
  inp.onblur=()=>end(true); inp.onclick=e=>e.stopPropagation(); inp.ondblclick=e=>e.stopPropagation();
  nameEl.replaceWith(inp); inp.focus(); inp.select();
}
const FOLDER_SVG='<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 8.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>';
function folderCard(id){
  const f=folders.get(id), n=treeModels(id).length;
  const ic=el("div",{class:"thumb fthumb"}); ic.innerHTML=FOLDER_SVG;
  const main=el("button",{class:"card-main",title:_t("Открыть папку")},ic,el("b",{class:"cn",text:f.name}),el("span",{class:"mono cd",text:modelsWord(n)}));
  const root=el("div",{class:"card fcard","data-folder":id,"data-drop":id},main);
  let openT=0;
  const open=()=>{ libFolder=id; libSel.clear(); libQuery=""; $("libSearch").value=""; renderLib(); };
  main.onclick=()=>{ clearTimeout(openT); if(canWrite) openT=setTimeout(open,240); else open(); };   // an editor may double-click the name to rename: the single click waits a moment
  if(canWrite){
    main.addEventListener("dblclick",e=>{ clearTimeout(openT); if(e.target.closest(".cn")){ e.preventDefault(); renameInline(root,id); } else open(); });
    const more=el("button",{class:"card-i ghost",text:"⋯",title:_t("Действия с папкой"),"aria-label":_t("Действия с папкой"),"aria-haspopup":"menu",style:"font:600 16px/20px system-ui"});
    more.onclick=e=>{ e.stopPropagation(); folderMenu(more,[[_t("Переименовать"),()=>renameInline(root,id)],[_t("Переместить в…"),()=>moveFolder(id)],[_t("Удалить…"),()=>deleteFolder(id),"danger"]]); };
    root.append(more);
  }
  return root;
}
/* pointer-driven drag of a model card (mouse; on a phone there is "Переместить в…" in the model window). Drop on a folder card or a breadcrumb. */
function bindModelDrag(card,id){
  card.addEventListener("pointerdown",e=>{
    if(e.pointerType!=="mouse"||e.button!==0||e.shiftKey||e.target.closest(".card-i,.card-pick")) return;
    const x0=e.clientX,y0=e.clientY; let ghost=null,over=null,ids=null;
    const clear=()=>{ over?.classList.remove("drop"); over=null; ghost?.remove(); ghost=null; document.body.classList.remove("dragging"); removeEventListener("pointermove",move,true); removeEventListener("pointerup",up,true); removeEventListener("keydown",key,true); };
    const move=ev=>{
      if(!ghost){ if(Math.hypot(ev.clientX-x0,ev.clientY-y0)<7) return;
        ids=libSel.has(id)?[...libSel]:[id]; stopSpin();
        ghost=el("div",{class:"drag-ghost",text:ids.length>1?modelsWord(ids.length):(models.get(id)?.name||_t("Модель"))}); document.body.append(ghost); document.body.classList.add("dragging"); }
      ghost.style.left=(ev.clientX+12)+"px"; ghost.style.top=(ev.clientY+12)+"px";
      const t=document.elementFromPoint(ev.clientX,ev.clientY)?.closest("[data-drop]")||null;
      if(t!==over){ over?.classList.remove("drop"); over=t; over?.classList.add("drop"); }
    };
    const up=()=>{
      const was=!!ghost, target=over; const list=ids; clear();
      if(!was) return;
      const stop=ev=>{ ev.stopPropagation(); ev.preventDefault(); }; addEventListener("click",stop,true); setTimeout(()=>removeEventListener("click",stop,true),60);   // the drag must not also "place" the model
      if(target) moveModelsTo(list,target.dataset.drop==="root"?null:target.dataset.drop);
    };
    const key=ev=>{ if(ev.key==="Escape"){ ev.stopPropagation(); clear(); } };
    addEventListener("pointermove",move,true); addEventListener("pointerup",up,true); addEventListener("keydown",key,true);
  });
}
function crumbBar(){
  const bar=el("div",{class:"crumbs"});
  if(libFolder) bar.append(el("button",{class:"ghost crumb-back",text:_t("← Назад"),title:_t("На уровень выше"),on:{click:()=>{ libFolder=folders.get(libFolder)?.parent||null; libSel.clear(); renderLib(); }}}));
  const nav=el("nav",{class:"crumb-nav","aria-label":_t("Путь")});
  const crumb=(id,label,last)=>{ const b=el("button",{class:"ghost crumb"+(last?" cur":""),text:label,"data-drop":id===null?"root":id,on:{click:()=>{ libFolder=id; libSel.clear(); renderLib(); }}}); if(last) b.setAttribute("aria-current","page"); nav.append(b); };
  const chain=folderChain(libFolder);
  crumb(null,_t("Все модели"),!chain.length);
  chain.forEach((fid,i)=>{ nav.append(el("span",{class:"sep",text:"›"})); crumb(fid,folders.get(fid).name,i===chain.length-1); });
  bar.append(nav);
  if(canWrite) bar.append(el("button",{id:"bNewFolder",text:_t("+ Папка"),title:folderDepth(libFolder)>=MAX_FOLDER_DEPTH?_t("Глубже трёх уровней нельзя"):_t("Новая папка здесь"),disabled:folderDepth(libFolder)>=MAX_FOLDER_DEPTH?"":null,on:{click:()=>newFolder(libFolder)}}));
  return bar;
}
/* the models selected with Shift+click ("выделено": the word "выбрано" belongs to the mark) */
function selBar(){
  for(const id of [...libSel]) if(!models.has(id)) libSel.delete(id);
  const n=libSel.size; if(!n||!canWrite) return null;
  const mark=v=>async()=>{ const ids=[...libSel]; if(!await pickMany(ids,v)) return; libSel.clear(); renderLib(); toast((v?_t("Отмечено выбранными: "):_t("Отметка снята: "))+modelsWord(ids.length)); };
  return el("div",{class:"selbar"},el("span",{text:_t("Выделено: ")+modelsWord(n)}),
    el("button",{text:_t("Переместить в…"),on:{click:async()=>{ const dest=await pickFolder(_t("Переместить в…")); if(dest!==undefined) moveModelsTo([...libSel],dest); }}}),
    el("button",{text:_t("Отметить выбранными"),on:{click:mark(true)}}),
    el("button",{text:_t("Снять отметку"),on:{click:mark(false)}}),
    el("button",{class:"ghost",text:_t("Снять выделение"),on:{click:()=>{ libSel.clear(); renderLib(); }}}));
}

/* ---------------- the "Выбрано" mark: one for everybody, stored on the server, no undo ---------------- */
let pickOnly=false;                      // the filter "Только выбранные": all folders, like the search
const pickUi={busy:false,err:""};        // the download button
const pickedIds=()=>[...models.entries()].filter(([,m])=>m.picked).map(([k])=>k);
const ofModels=n=>n+" "+(n%10===1&&n%100!==11?_t("модели"):_t("моделей"));
const PICK_ERR={forbidden:_t("Менять отметку может только редактор."),not_found:_t("Этой модели уже нет.")};
const pickErrText=e=>PICK_ERR[e&&e.code]||_t("Не удалось изменить отметку.");
/* changed rows of models, from the websocket or from the answer to our own request: [{id,doc}] */
function applyModels(list){
  let rerender=false;
  for(const{id,doc}of list){
    if(!validModel(doc)||!models.has(id)) continue;
    const old=models.get(id), marked=!!old.picked!==!!doc.picked; models.set(id,doc);
    if(old.file!==doc.file) reloadModelItems(id);
    if(marked) pickUi.err="";
    if(folderOf(doc)!==folderOf(old)||(marked&&pickOnly)||(libSort==="num"&&doc.num!==old.num)) rerender=true; else cards.get("up:"+id)?.patch();
  }
  if(rerender) scheduleLib();
  renderPickBar(); pv?.upd();
}
async function pickOne(id,value){
  try{ const r=await Sync.patchModel(id,{picked:value}); if(r?.doc) applyModels([{id,doc:r.doc}]); return true; }
  catch(e){ toast(pickErrText(e)); return false; }
}
async function pickMany(ids,value){
  ids=ids.filter(i=>models.has(i)); if(!ids.length) return false;
  try{ const r=await Sync.pickModels(ids,value); applyModels(r?.docs||[]); return true; }
  catch(e){ toast(pickErrText(e)); return false; }
}
function renderPickBar(){
  $("pickBar").hidden=libTab!=="up";
  const ids=pickedIds(), n=ids.length;
  $("pickCount").textContent=_t("Выбрано: ")+n;
  $("bPickOnly").setAttribute("aria-pressed",String(pickOnly));
  const clr=$("bPickClear"); clr.hidden=!canWrite; clr.disabled=!n;
  $("pickErr").textContent=pickUi.err; $("pickErr").hidden=!pickUi.err;
}
function askClearPicks(){
  const ids=pickedIds(); if(!canWrite||!ids.length) return;
  const d=modal(_t("Снять все отметки?"),[el("div",{text:_t("Отметка «Выбрано» будет снята у ")+ofModels(ids.length)+_t(" для всех участников.")}),el("div",{class:"meta",text:_t("Отменить это нельзя: Ctrl+Z отметки не возвращает.")})],
    [{label:_t("Отмена"),cls:"ghost"},{label:_t("Снять (")+ids.length+")",cls:"danger",run:async()=>{ const r=await Sync.pickModels(ids,false); applyModels(r?.docs||[]); }}]);
  d.root.querySelector(".bigwarn-btns button").focus();   // Enter must not confirm something that cannot be undone
}
$("bPickOnly").onclick=()=>{ pickOnly=!pickOnly; libSel.clear(); renderLib(); };
$("bPickClear").onclick=askClearPicks;
function renderLib(){
  const L=$("libList"), view=[libTab,libFolder,libQuery,pickOnly].join("|"), scroll=view===renderLib.view?L.scrollTop:0; renderLib.view=view;   // a redraw of the same view keeps its place
  stopSpin(); L.textContent=""; cards.clear(); renderPickBar();
  document.querySelectorAll(".fmenu").forEach(m=>m.remove());
  $("tUp").setAttribute("aria-pressed",libTab==="up"); $("tTex").setAttribute("aria-pressed",libTab==="tex");
  $("uploadRow").hidden=!canWrite; $("libSort").hidden=(libTab!=="up");
  $("bUpload").hidden=libTab!=="up"; $("upNote").hidden=libTab!=="up"; $("bNewTex").hidden=libTab!=="tex";
  const q=libQuery.trim().toLowerCase(), hit=n=>!q||String(n).toLowerCase().includes(q);
  if(libTab==="tex"){
    const list=texList().filter(s=>hit(Tex.nameOf(s)));
    for(const s of list) L.append(texCard(s,{pressed:tool==="tex"&&sameSrc(s,texBrush.src),
      onClick:()=>{ if(!canWrite){ openTexInfo(s); return; } texBrush={src:srcOf(s),sizeMm:null,rot:0,offMm:[0,0],tint:null}; saveTexBrush(); if(tool!=="tex") setTool("tex"); else renderTools(); renderLib(); },
      onInfo:()=>openTexInfo(s),
      onHand:()=>({kind:"tex",tex:sameSrc(s,texBrush.src)?brushTex():Object.assign(srcOf(s),{rot:0,offMm:[0,0],tint:null})})}));
    if(!list.length) L.append(el("div",{class:"meta empty",text:_t("Ничего не найдено.")}));
  } else {
    if(libFolder&&!folders.has(libFolder)) libFolder=null;
    const searching=!!q||pickOnly;
    let list=[...models.entries()].filter(([,m])=>ModelView.matches(m,q)&&(!pickOnly||m.picked)&&(searching||folderOf(m)===libFolder));   // "12", "#12", "№12" also find the model with that number
    const byNum=(a,b)=>(a[1].num??1e9)-(b[1].num??1e9)||(a[1].at||0)-(b[1].at||0);
    list.sort(libSort==="name"?(a,b)=>String(a[1].name).localeCompare(String(b[1].name),"ru"):libSort==="num"?(searching?(a,b)=>String(folderPath(folderOf(a[1]))).localeCompare(String(folderPath(folderOf(b[1]))),"ru")||byNum(a,b):byNum):(a,b)=>(b[1].at||0)-(a[1].at||0));
    if(!searching){
      L.append(crumbBar());
      for(const fid of folderKids(libFolder)) L.append(folderCard(fid));
    } else L.append(el("div",{class:"meta empty",text:pickOnly?_t("Только выбранные, по всем папкам."):_t("Поиск по всем папкам.")}));
    const sb=selBar(); if(sb) L.append(sb);
    if(!models.size&&!folders.size) L.append(el("div",{class:"meta empty",text:_t("Пока ничего не загружено. Сгенерируйте мебель по фото в нейросети, скачайте .glb и загрузите сюда.")}));
    else if(!list.length&&searching) L.append(el("div",{class:"meta empty",text:pickOnly&&!q?_t("Ничего не выбрано."):_t("Ничего не найдено.")}));
    else if(!list.length&&!folderKids(libFolder).length) L.append(el("div",{class:"meta empty",text:libFolder?_t("В этой папке пока пусто. Загрузите модель или перетащите сюда из другой папки."):_t("Пока ничего не загружено.")}));
    for(const[id]of list){
      L.append(makeCard({id,kind:"up",name:()=>models.get(id)?.name||_t("Модель"),dims:()=>models.get(id)?.dims||null,extra:()=>fmtSize(servedSize(models.get(id))),
        num:()=>numText(models.get(id)),
        path:searching?()=>{ const m=models.get(id); return (numText(m)?numText(m)+" · ":"")+(m&&folderOf(m)?folderPath(folderOf(m)):_t("Все модели")); }:null,
        selected:libSel.has(id),onSelect:()=>{ if(libSel.has(id)) libSel.delete(id); else libSel.add(id); renderLib(); },
        picked:()=>!!models.get(id)?.picked,onPick:v=>pickOne(id,v),
        src:()=>{ const m=models.get(id); return m?modelThumbSrc(m):null; },failed:()=>thumbJobs.failed.has(id),
        onPlace:()=>startPlacing({doc:{type:"model",model:id,r:0,s:1}}),onInfo:()=>openPreview({kind:"up",id}),onHand:()=>({kind:"model",model:id}),
        build:()=>{ const m=models.get(id); return m?loadFresh(m):null; }}));
    }
  }
  L.scrollTop=scroll;
  queueThumbs(); updateLibExtras();
}
$("tUp").onclick=()=>{libTab="up";renderLib();};
$("tTex").onclick=()=>{libTab="tex";renderLib();};
$("bNewTex").onclick=newTexture;
$("libSearch").oninput=e=>{ libQuery=e.target.value; renderLib(); };
$("libSort").onchange=e=>{ libSort=e.target.value; renderLib(); };
const toggleLib=()=>{ const c=$("lib").classList.toggle("collapsed"); $("bLib").setAttribute("aria-expanded",String(!c)); $("libClose").textContent=c?"+":"—"; if(c) stopSpin(); else renderLib(); };
$("libClose").onclick=toggleLib; $("bLib").onclick=toggleLib;
if(innerWidth<720) toggleLib();

/* ---------------- preview window ---------------- */
let pv=null;
function closePreview(){
  if(!pv) return; const p=pv; pv=null;
  p.mv.dispose(); p.root.remove();
  document.removeEventListener("keydown",p.onKey,true); p.opener?.focus?.();
}
async function openPreview(ref){
  closePreview(); stopSpin();
  const cur=()=>models.get(ref.id);
  if(!cur()) return;
  const title=()=>cur()?.name||_t("Модель");
  const dimsNow=()=>cur()?.dims||null;
  const numLine=el("div",{class:"meta mono pv-num"}), folderLine=el("div",{class:"meta pv-folder"}), sizeLine=el("div",{class:"meta mono pv-size"}), compLine=el("div",{class:"meta pv-comp"}), compRow=el("div",{class:"row pv-comprow",hidden:""});
  const h2=el("h2",{id:"pvTitle",text:title()}), dimsEl=el("div",{class:"meta mono"}), msg=el("div",{class:"meta",role:"status"});
  const view=el("div",{class:"pv-view"},el("div",{class:"pv-load",text:_t("Загружаю модель…")}));
  const actions=el("div",{class:"row pv-actions"}), confirmRow=el("div",{class:"row pv-confirm",hidden:""}), headRow=el("div",{class:"pv-head"},h2);
  const close=el("button",{class:"ghost",text:"✕","aria-label":_t("Закрыть"),on:{click:closePreview}}); headRow.append(close);
  const pickBox=el("input",{type:"checkbox",id:"pvPick"}), pickRow=el("label",{class:"pv-orig pv-pick"},pickBox,el("span",{text:_t("Выбрано")})), pickLine=el("div",{class:"meta pv-picked",text:_t("✓ Выбрано")});
  pickBox.onchange=async()=>{ pickBox.disabled=true; const ok=await pickOne(ref.id,pickBox.checked); pickBox.disabled=false; msg.textContent=ok?"":_t("Не удалось изменить отметку."); upd(); };
  const dlg=el("div",{class:"panel pv-dlg",role:"dialog","aria-modal":"true","aria-labelledby":"pvTitle"},headRow,view,
    el("div",{class:"meta",text:_t("Крутите мышью или пальцем, колесо или щипок — масштаб.")}),dimsEl,
    sizeLine,compLine,compRow,numLine,folderLine,pickRow,pickLine,actions,confirmRow,msg);
  const root=el("div",{id:"pv",class:"pv-back"},dlg); document.body.append(root);
  root.addEventListener("pointerdown",e=>{ if(e.target===root) closePreview(); });
  const useOrig=el("input",{type:"checkbox",id:"pvUseOrig"}), recomp=el("button",{id:"pvRecomp",text:_t("Пережать заново")});
  const compSync=()=>{ const m=cur(); if(!m||!canWrite){ compRow.hidden=true; return; } compRow.hidden=false; const has=!!m.liteFile; useOrig.disabled=!has; useOrig.checked=!!m.useOrig; useOrig.parentNode.style.opacity=has?"":".5"; recomp.disabled=compressing(m); };
  const upd=()=>{ if(!cur()){ closePreview(); toast(_t("Модель удалена.")); return; } h2.textContent=title(); dimsEl.textContent=fmtDims(dimsNow()); const fo=folderOf(cur()); folderLine.textContent=_t("Папка: ")+(fo?folderPath(fo):_t("Все модели")); numLine.textContent=numText(cur())?_t("Номер в папке: ")+numText(cur()):""; numLine.hidden=!numLine.textContent;
    sizeLine.textContent=_t("Скачивается: ")+fmtSize(servedSize(cur())); compLine.textContent=compressText(cur()); compSync();
    const on=!!cur().picked; pickRow.hidden=!canWrite; pickBox.checked=on; pickLine.hidden=canWrite||!on; };
  compRow.append(el("label",{class:"pv-orig",title:_t("Если после сжатия модель выглядит хуже, участники будут скачивать исходный файл")},useOrig,el("span",{text:_t("Отдавать оригинал вместо сжатой")})),recomp);
  useOrig.onchange=async()=>{ useOrig.disabled=true; try{ const r=await Sync.patchModel(ref.id,{useOrig:useOrig.checked}); if(r?.doc){ const oldFile=models.get(ref.id)?.file; models.set(ref.id,r.doc); if(oldFile!==r.doc.file) reloadModelItems(ref.id); } msg.textContent=useOrig.checked?_t("Теперь отдаётся оригинал."):_t("Теперь отдаётся сжатая модель."); }catch(e){ msg.textContent=_t("Не удалось переключить."); } upd(); };
  recomp.onclick=async()=>{ recomp.disabled=true; try{ await Sync.recompress(ref.id); msg.textContent=_t("Поставлена в очередь на сжатие."); }catch(e){ msg.textContent=e.code==="compression_off"?_t("Сжатие выключено на сервере."):_t("Не удалось поставить в очередь."); recomp.disabled=false; } };
  upd();

  const place=el("button",{class:"primary",text:_t("Поставить в сцену")});
  place.onclick=()=>{ closePreview(); startPlacing({doc:{type:"model",model:ref.id,r:0,s:1}}); };
  if(canWrite) actions.append(place);
  const refresh=el("button",{text:_t("Обновить превью")});
  refresh.onclick=async()=>{
    refresh.disabled=true; msg.textContent=_t("Перерисовываю…");
    try{
      thumbJobs.failed.delete(ref.id); await makeModelThumb(ref.id);
      msg.textContent=_t("Превью обновлено.");
    }catch(e){ console.warn(e); msg.textContent=_t("Не получилось обновить превью."); }
    refresh.disabled=false;
  };
  if(canWrite) actions.append(refresh);
  if(canWrite){
    const ren=el("button",{text:_t("Переименовать")}), del=el("button",{class:"danger",text:_t("Удалить")});
    ren.onclick=()=>{
      const inp=el("input",{type:"text",maxlength:"60","aria-label":_t("Новое название"),class:"pv-name"}); inp.value=cur().name||"";
      const ok=el("button",{class:"primary",text:_t("Сохранить")}), no=el("button",{class:"ghost",text:_t("Отмена")});
      const back=()=>{ confirmRow.hidden=true; confirmRow.textContent=""; actions.hidden=false; };
      const save=async()=>{ const n=inp.value.trim().slice(0,60); if(!n) return; ok.disabled=true;
        try{ const r=await Sync.renameModel(ref.id,n); if(r?.doc) models.set(ref.id,r.doc); cards.get("up:"+ref.id)?.patch(); upd(); back(); }catch(e){ msg.textContent=_t("Не удалось переименовать."); ok.disabled=false; } };
      ok.onclick=save; no.onclick=back; inp.onkeydown=e=>{ if(e.key==="Enter"){ e.preventDefault(); save(); } };
      actions.hidden=true; confirmRow.hidden=false; confirmRow.textContent=""; confirmRow.append(inp,ok,no); inp.focus(); inp.select();
    };
    del.onclick=()=>{
      const yes=el("button",{class:"danger primary-danger",text:_t("Да, удалить")}), no=el("button",{class:"ghost",text:_t("Отмена")});
      actions.hidden=true; confirmRow.hidden=false; confirmRow.textContent="";
      confirmRow.append(el("span",{class:"pv-ask",text:_t("Удалить «")+title()+_t("»? Такие предметы пропадут и из сцены.")}),yes,no); no.focus();
      no.onclick=()=>{ confirmRow.hidden=true; confirmRow.textContent=""; actions.hidden=false; };
      yes.onclick=async()=>{ yes.disabled=true; try{ await Sync.removeModel(ref.id); closePreview(); }catch(e){ msg.textContent=_t("Не удалось удалить модель."); yes.disabled=false; } };
    };
    const mv=el("button",{text:_t("Переместить в…"),on:{click:async()=>{ const dest=await pickFolder(_t("Переместить «")+title()+_t("» в…")); if(dest===undefined) return; try{ await Sync.moveModels([ref.id],dest); }catch(e){ msg.textContent=folderErr(e); } }}});
    actions.append(mv,ren,del);
  }

  /* the viewer itself (renderer, orbit, framing, loop) is shared with the catalog: modelview.js */
  const p=pv={root,mv:null,controls:null,opener:document.activeElement,upd};
  p.onKey=e=>{ if(e.key==="Escape"){ e.stopPropagation(); closePreview(); } else if(e.key!=="Tab"&&!e.target.closest?.("input")) e.stopPropagation(); }; // hotkeys of the scene stay silent while the window is open
  document.addEventListener("keydown",p.onKey,true);
  p.mv=ModelView.mount(view,()=>loadFresh(cur()),{onLoaded:mv=>{ dimsEl.textContent=fmtDims(dimsNow()||mmOf(mv.st.size)); }});
  p.controls=p.mv.controls; p.mv.canvas.setAttribute("aria-label",_t("3D-предпросмотр"));
  (canWrite?place:close).focus();
}

/* upload */
const BIG_WARN=30*1048576, MAX_UPLOAD=Env.maxModelMb*1048576;
/* in-page dialog (not confirm()): resolves true on "Загрузить" */
function bigWarn(text,okLabel){
  return new Promise(res=>{
    const prev=document.activeElement;
    const ok=el("button",{text:okLabel||_t("Загрузить"),on:{click:()=>done(true)}}), no=el("button",{class:"ghost",text:_t("Отмена"),on:{click:()=>done(false)}});
    const dlg=el("div",{class:"panel pv-dlg",role:"alertdialog","aria-modal":"true","aria-labelledby":"bwTitle"},el("h2",{id:"bwTitle",text:_t("Большая модель")}),el("div",{text:text}),el("div",{class:"bigwarn-btns"},no,ok));
    const root=el("div",{class:"pv-back",id:"bigWarn"},dlg); document.body.append(root);
    const key=e=>{ if(e.key==="Escape"){ e.stopPropagation(); done(false); } };
    function done(v){ document.removeEventListener("keydown",key,true); root.remove(); try{ prev&&prev.focus(); }catch{} res(v); }
    document.addEventListener("keydown",key,true); no.focus();
  });
}
const BIG_TEXT=_t("Модель большая — у участников со слабым интернетом и на телефонах она будет грузиться долго.");
const mbOf=n=>(n/1048576).toFixed(n>=10485760?0:1)+_t(" МБ");
/* progress with percent and speed for an upload; returns the callback for Sync.upload */
function upProgressCb(label,total){
  const t0=performance.now();
  return (fr,loaded)=>{ if(fr>=1){ houseProgress(_t("Сжимаю на сервере без потерь…")); return; } const sec=Math.max(.001,(performance.now()-t0)/1000), sp=loaded/sec; houseProgress(label+" "+Math.round(fr*100)+"% · "+mbOf(loaded)+_t(" из ")+mbOf(total)+" · "+(sp/1048576).toFixed(1)+_t(" МБ/с"),fr); };
}
/* bulk upload: files, folders and .zip go through the queue in upq.js; the panel and the drop zone live there and here */
upq=Upq.create({
  el,Sync,Thumbs,models,folders,loader,modal,
  maxDepth:MAX_FOLDER_DEPTH,folderDepth,folderOf,normalizeModel,loadFresh,mmOf,
  canWrite:()=>canWrite,toast,getFolder:()=>libFolder,renderLib:()=>renderLib(),
  focusUploads:()=>{ libTab="up"; if(!libOpen()) toggleLib(); else renderLib(); },
  setModel:(id,doc)=>{ models.set(id,doc); },
  patchCard:id=>cards.get("up:"+id)?.patch(),
  thumbFailed:id=>{ thumbJobs.failed.add(id); thumbJobs.seen.add(id); cards.get("up:"+id)?.patch(); },
});
$("bUpload").onclick=()=>upq.pickFiles();
$("bUploadDir").onclick=()=>upq.pickFolder();
/* drop files or a whole folder anywhere on the window; the zone only lights up for files from outside */
{
  const zone=$("upDrop"); let depth=0;
  const hasFiles=e=>e.dataTransfer&&[...(e.dataTransfer.types||[])].includes("Files");
  addEventListener("dragenter",e=>{ if(!hasFiles(e)) return; e.preventDefault(); depth++; if(canWrite) zone.hidden=false; });
  addEventListener("dragover",e=>{ if(!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect=canWrite?"copy":"none"; });
  addEventListener("dragleave",e=>{ if(!hasFiles(e)) return; depth=Math.max(0,depth-1); if(!depth) zone.hidden=true; });
  addEventListener("drop",e=>{ if(!hasFiles(e)) return; e.preventDefault(); depth=0; zone.hidden=true; if(!canWrite){ toast(_t("Загружать модели может только редактор.")); return; } upq.addDataTransfer(e.dataTransfer); });
  addEventListener("blur",()=>{ depth=0; zone.hidden=true; });
}
/* download progress of big models, shown to everyone who has such a model in the scene */
const dlProg=new Map();      // id -> {name, frac}
function showDl(){
  const b=$("modelDl"); if(!dlProg.size){ b.hidden=true; return; }
  const list=[...dlProg.values()], f=list.reduce((a,x)=>a+x.frac,0)/list.length;
  b.hidden=false; $("modelDlTxt").textContent=_t("Загружается модель «")+list[0].name+"»"+(list.length>1?_t(" и ещё ")+(list.length-1):"")+"… "+Math.round(f*100)+"%"; $("modelDlBar").value=Math.round(f*100);
}
const BIG_DL=5*1048576;      // below this a model arrives too fast to be worth a progress panel
const modelReady=new Set();  // ids whose model is loaded: no placeholder for them
function loadModel(id){
  if(modelCache.has(id)) return modelCache.get(id);
  const m=models.get(id); if(!m) return Promise.resolve(null);
  const big=servedSize(m)>=BIG_DL;
  const p=loadGltfProgress(Env.url("/uploads/")+m.file,big?(fr=>{ dlProg.set(id,{name:m.name||_t("Модель"),frac:fr}); showDl(); }):null,servedSize(m)).then(g=>{
      const wrap=normalizeModel(g.scene);
      wrap.traverse(o=>{ if(o.isMesh){ o.castShadow=o.receiveShadow=true; } });
      modelReady.add(id);
      return wrap;
    }).catch(e=>{ console.warn(e); const g=new THREE.Group(); bx(g,.5,.5,.5,0,.25,0,mat("#c9c3b6")); modelReady.add(id); return g; })
    .finally(()=>{ dlProg.delete(id); showDl(); });
  modelCache.set(id,p); return p;
}
/* grey bounding box of the model's real size while it is still downloading */
function modelPlaceholder(id){
  const d=models.get(id)?.dims, g=new THREE.Group();
  const w=d?d[0]/1000:.6, dd=d?d[1]/1000:.6, h=d?d[2]/1000:.6;
  const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,dd),new THREE.MeshStandardMaterial({color:0x9a9a9a,transparent:true,opacity:.55,roughness:1}));
  m.position.y=h/2; g.add(m); return g;
}

/* ---------------- textures: furniture, brush, library window ---------------- */
/* furniture: a textured copy of the item's tint material (builtin: triplanar in the item's own frame) or a map with repeat / rotation (uploaded model with UV) */
function clearItemTex(h){
  if(h.texMats){ for(const m of h.texMats) (m.userData.mapClone?Tex.disposeMapMat:Tex.disposeMat)(m); h.texMats=null; }
  h.obj.traverse(o=>{ if(o.isMesh&&o.userData.origMat){ o.material=o.userData.origMat; o.userData.origMat=null; } });
  texItems.delete(h);
}
function applyItemTex(h){
  clearItemTex(h);
  const d=h.doc, tex=d.tex&&Tex.exists(d.tex)?d.tex:null; h.texSig=JSON.stringify(d.tex||null);
  if(!tex) return;
  const mats=new Map(), made=[];
  if(d.type==="builtin"){
    h.obj.traverse(o=>{
      if(!o.isMesh||!o.userData.tint||Array.isArray(o.material)) return;
      const orig=o.material; let m=mats.get(orig);
      if(!m){ m=Tex.makeMat(orig,tex); applyFinish(m,d.finish||null,{r:0.8,m:0}); mats.set(orig,m); made.push(m); }
      o.userData.origMat=orig; o.material=m;
    });
    if(made.length) texItems.add(h);
  } else {
    const bb=new THREE.Box3().setFromObject(h.obj), sz=new THREE.Vector3(); bb.getSize(sz);
    h.obj.traverse(o=>{
      if(!o.isMesh||Array.isArray(o.material)) return;
      const m=Tex.makeMapMat(o.material,tex,[Math.max(sz.x,sz.z),sz.y]); applyFinish(m,d.finish||null,{r:o.material.roughness,m:o.material.metalness});
      o.userData.origMat=o.material; o.material=m; made.push(m);
    });
  }
  h.texMats=made;
}
function refreshItemTex(){ for(const h of items.values()) if(h.doc.tex) applyItemTex(h); }

/* ---------------- texture brush (tool T) ---------------- */
const DEF_BRUSH=()=>({src:{builtin:"tile600"},sizeMm:null,rot:0,offMm:[0,0],tint:null});
let texBrush=DEF_BRUSH();
try{ const sv=JSON.parse(localStorage.getItem(Env.ls("villa.texbrush"))||"null");
  if(sv&&sv.src&&(sv.src.id||Tex.builtins[sv.src.builtin])) texBrush={src:sv.src.id?{id:String(sv.src.id)}:{builtin:sv.src.builtin},sizeMm:Array.isArray(sv.sizeMm)?sv.sizeMm:null,rot:[0,90,180,270].includes(sv.rot)?sv.rot:0,offMm:Array.isArray(sv.offMm)?sv.offMm:[0,0],tint:HEXRE.test(sv.tint||"")?sv.tint:null}; }catch{}
const saveTexBrush=()=>{ try{ localStorage.setItem(Env.ls("villa.texbrush"),JSON.stringify(texBrush)); }catch{} };
function brushTex(){ const o=Object.assign({},texBrush.src,{rot:texBrush.rot,offMm:texBrush.offMm.slice(),tint:texBrush.tint}); if(texBrush.sizeMm) o.sizeMm=texBrush.sizeMm.slice(); return o; }
function setBrushFrom(tx){ if(!tx||!Tex.exists(tx)) return; texBrush={src:srcOf(tx),sizeMm:tx.sizeMm?tx.sizeMm.slice():null,rot:tx.rot||0,offMm:(tx.offMm||[0,0]).slice(),tint:tx.tint||null}; saveTexBrush(); if(tool==="tex") renderTools(); }
function ensureBrush(){ if(!Tex.exists(texBrush.src)){ texBrush=DEF_BRUSH(); saveTexBrush(); } }
function cycleTex(d){ ensureBrush(); const L=texList(); let i=L.findIndex(s=>sameSrc(s,texBrush.src)); i=((i<0?0:i)+d+L.length)%L.length; texBrush.src=srcOf(L[i]); texBrush.sizeMm=null; saveTexBrush(); renderTools(); renderLib(); }
function scaleTex(f){ ensureBrush(); const s=texBrush.sizeMm||Tex.defaultSize(texBrush.src); texBrush.sizeMm=[clampMm(s[0]*f),clampMm(s[1]*f)]; saveTexBrush(); renderTools(); }
function rotTexBrush(){ texBrush.rot=(texBrush.rot+90)%360; saveTexBrush(); renderTools(); }

/* ---------------- new texture (photo) ---------------- */
async function newTexture(){
  if(!canWrite) return;
  if(document.pointerLockElement) document.exitPointerLock();
  const r=await TexDlg.open(); if(!r||!validTex(r.doc)) return;
  Tex.library.set(r.id,r.doc); libVer++;
  texBrush={src:{id:r.id},sizeMm:null,rot:0,offMm:[0,0],tint:null}; saveTexBrush();
  libTab="tex"; renderLib(); renderCtx(); renderTools();
  toast(_t("Текстура «")+r.doc.name+_t("» добавлена и выбрана для кисти T."));
}

/* ---------------- texture window: tiled preview, size, rename / delete (editor, uploaded ones only) ---------------- */
let ti=null;
function closeTexInfo(){ if(!ti) return; const p=ti; ti=null; document.removeEventListener("keydown",p.onKey,true); p.root.remove(); p.opener?.focus?.(); }
function openTexInfo(src){
  closeTexInfo();
  const up=!!src.id, cur=()=>up?Tex.library.get(src.id):Tex.builtins[src.builtin]; if(!cur()) return;
  const h2=el("h2",{id:"tiTitle"}), info=el("div",{class:"meta mono"}), msg=el("div",{class:"meta",role:"status"}), tile=el("div",{class:"ti-tile"});
  const actions=el("div",{class:"row"}), confirmRow=el("div",{class:"row pv-confirm",hidden:""});
  const dlg=el("div",{class:"panel pv-dlg",role:"dialog","aria-modal":"true","aria-labelledby":"tiTitle"},
    el("div",{class:"pv-head"},h2,el("button",{class:"ghost",text:"✕","aria-label":_t("Закрыть"),on:{click:closeTexInfo}})),tile,
    el("div",{class:"meta",text:_t("Так выглядит текстура, повторённая 3×3. Размер фрагмента — реальный размер одной картинки на поверхности.")}),info,actions,confirmRow,msg);
  const root=el("div",{class:"pv-back",id:"texInfo"},dlg); document.body.append(root);
  const p=ti={root,opener:document.activeElement,upd,onKey:e=>{ if(e.key==="Escape"){ e.stopPropagation(); closeTexInfo(); } else if(e.key!=="Tab"&&!e.target.closest?.("input")) e.stopPropagation(); }};
  document.addEventListener("keydown",p.onKey,true);
  root.addEventListener("pointerdown",e=>{ if(e.target===root) closeTexInfo(); });
  function upd(){
    const d=cur(); if(!d){ closeTexInfo(); toast(_t("Текстура удалена.")); return; }
    h2.textContent=d.name; const s=d.sizeMm;
    info.textContent=s[0]+" × "+s[1]+_t(" мм")+(up?(d.seamless?_t(" · бесшовная"):"")+(d.by?"":""):_t(" · встроенная"));
    const u=up?Env.url("/uploads/textures/")+d.file1024:Tex.builtinThumb(src.builtin);
    tile.style.backgroundImage="url("+u+")"; tile.style.backgroundSize=(100/3)+"% "+(up?(100/3*s[1]/s[0]):100/3)+"%";
  }
  upd();
  const useBtn=el("button",{class:"primary",text:_t("Выбрать для кисти T"),on:{click:()=>{ texBrush={src:srcOf(src),sizeMm:null,rot:0,offMm:[0,0],tint:null}; saveTexBrush(); closeTexInfo(); if(tool!=="tex") setTool("tex"); else renderTools(); renderLib(); }}});
  if(canWrite) actions.append(useBtn);
  if(canWrite&&up){
    const ren=el("button",{text:_t("Название и размер")}), del=el("button",{class:"danger",text:_t("Удалить")});
    const back=()=>{ confirmRow.hidden=true; confirmRow.textContent=""; actions.hidden=false; };
    ren.onclick=()=>{
      const d=cur(), n=el("input",{type:"text",maxlength:"60","aria-label":_t("Название"),class:"pv-name",value:d.name});
      const w=el("input",{type:"number",min:"5",max:"20000",value:String(d.sizeMm[0]),"aria-label":_t("Ширина, мм"),class:"td-num"}), h=el("input",{type:"number",min:"5",max:"20000",value:String(d.sizeMm[1]),"aria-label":_t("Высота, мм"),class:"td-num"});
      const ok=el("button",{class:"primary",text:_t("Сохранить")}), no=el("button",{class:"ghost",text:_t("Отмена"),on:{click:back}});
      const save=async()=>{ const name=n.value.trim().slice(0,60), W=Math.round(+w.value), H=Math.round(+h.value);
        if(!name||!(W>=5&&W<=20000&&H>=5&&H<=20000)){ msg.textContent=_t("Проверьте название и размер (5–20000 мм)."); return; }
        ok.disabled=true;
        try{ const r=await Sync.patchTexture(src.id,{name,sizeMm:[W,H]}); if(r?.doc&&validTex(r.doc)) Tex.library.set(src.id,r.doc); libVer++; upd(); back(); msg.textContent=""; renderLib(); }
        catch(e){ msg.textContent=e.code==="forbidden"?_t("Менять текстуры может только редактор."):_t("Не удалось сохранить."); ok.disabled=false; } };
      ok.onclick=save; n.onkeydown=e=>{ if(e.key==="Enter"){ e.preventDefault(); save(); } };
      actions.hidden=true; confirmRow.hidden=false; confirmRow.textContent=""; confirmRow.append(n,w,el("span",{class:"meta",text:"×"}),h,el("span",{class:"meta",text:_t("мм")}),ok,no); n.focus(); n.select();
    };
    del.onclick=()=>{
      const yes=el("button",{class:"danger primary-danger",text:_t("Да, удалить")}), no=el("button",{class:"ghost",text:_t("Отмена"),on:{click:back}});
      actions.hidden=true; confirmRow.hidden=false; confirmRow.textContent="";
      confirmRow.append(el("span",{class:"pv-ask",text:_t("Удалить «")+cur().name+_t("»? Она пропадёт со всех поверхностей и предметов, где использована.")}),yes,no); no.focus();
      yes.onclick=async()=>{ yes.disabled=true; try{ await Sync.removeTexture(src.id); closeTexInfo(); }catch(e){ msg.textContent=e.code==="forbidden"?_t("Удалять текстуры может только редактор."):_t("Не удалось удалить."); yes.disabled=false; } };
    };
    actions.append(ren,del);
  }
  (canWrite?useBtn:dlg.querySelector("button")).focus();
}

/* ---------------- hotkey tools ---------------- */
let tool=null, brushIdx=0, addIdx=0, lastAddRot=0;
const brush=["#f4f1ea","#d9d2c3","#8193b8","#5d5aa8","#9fb9a6","#2f4f3e","#c28a5a","#2b2926"];
let brushFinish=null, brushPickOpen=false, brushPicker=null;
try{ const sv=JSON.parse(localStorage.getItem(Env.ls("villa.brush"))||"null"); if(sv&&Array.isArray(sv.c)) sv.c.slice(0,8).forEach((c,i)=>{ if(HEXRE.test(c)) brush[i]=c; }); if(sv&&["matte","satin","gloss","metal"].includes(sv.f)) brushFinish=sv.f; }catch{}
const saveBrush=()=>{ try{ localStorage.setItem(Env.ls("villa.brush"),JSON.stringify({c:brush,f:brushFinish})); }catch{} };
function cycleScope(){ const i=SCOPES.findIndex(x=>x[0]===scope); scope=SCOPES[(i+1)%SCOPES.length][0]; renderTools(); renderCtx(); toast(_t("Красим: ")+SCOPES.find(x=>x[0]===scope)[1].toLowerCase()); }
const undo=[];
let undoKey=null, undoAt=0;
/* key: a burst of the same kind of change (clicking "+10 mm" five times) is one undo step */
function pushUndo(u,key){ const now=performance.now(); if(key&&undoKey===key&&undo.length&&now-undoAt<1500){ undoAt=now; return; } undo.push(u); if(undo.length>60) undo.shift(); undoKey=key||null; undoAt=now; }
function addList(){
  return [...[...models.entries()].sort((a,b)=>(b[1].at||0)-(a[1].at||0)).map(([id,m])=>({doc:{type:"model",model:id},name:m.name||_t("Модель")}))];
}
function setTool(t){
  if(t&&!canWrite){ toast(_t("Только просмотр: менять сцену нельзя.")); return; }
  if(tool===t) t=null;
  if(placing) cancelPlacing(true);
  tool=t; select(null);
  if(t==="add") startAdd();
  renderTools(); updateHint(); renderPlaceBar();
}
function startAdd(){
  if(tool!=="add") return; const L=addList(); if(!L.length) return;
  addIdx=((addIdx%L.length)+L.length)%L.length;
  startPlacing({doc:Object.assign({r:lastAddRot,s:1},L[addIdx].doc)});
  const g=placing&&placing.obj; if(g) g.rotation.y=lastAddRot;
}
function cycle(d){
  if(tool==="paint"){ brushIdx=(brushIdx+d+brush.length)%brush.length; renderTools(); }
  else if(tool==="add"){ addIdx+=d; if(placing) cancelPlacing(true); startAdd(); renderTools(); }
  else if(tool==="tex") cycleTex(d);
}
function aimHit(){ return pickAt(document.pointerLockElement===renderer.domElement); }
function useTool(){
  const h=aimHit();
  if(tool==="paint"){
    if(!h) return; const iid=itemIdOf(h.object), hex=brush[brushIdx];
    if(iid){ const it=items.get(iid); if(it?.doc.type==="builtin"){ pushUndo({t:"item",id:iid,prev:it.doc}); commitItem(iid,brushFinish?{color:hex,finish:brushFinish}:{color:hex}); } else toast(_t("Загруженную модель перекрасить нельзя.")); }
    else if(h.object.userData.matName){ const n=h.object.userData.matName, t=targetFor(scope,h.object,n,h.faceIndex); pushUndo({t:"target",tgt:t,prev:snap(t)}); setTarget(t,hex,brushFinish||undefined,true); P_addRecent(hex); toast(t.label+" → "+hex.toUpperCase()); }
  } else if(tool==="tex"){
    if(!h) return; ensureBrush(); const tx=brushTex(), iid=itemIdOf(h.object);
    if(iid){ const it=items.get(iid); if(!it) return; pushUndo({t:"item",id:iid,prev:it.doc}); commitItem(iid,{tex:tx}); toast("«"+Tex.nameOf(tx)+_t("» наложена на предмет")); }
    else if(h.object.userData.matName){ const t=targetFor(scope,h.object,h.object.userData.matName,h.faceIndex); pushUndo({t:"target",tgt:t,prev:snap(t)}); setTex(t,tx,true); toast(t.label+" ← «"+Tex.nameOf(tx)+"»"); }
  } else if(tool==="move"){
    if(placing) return; const iid=h&&itemIdOf(h.object);
    if(iid) startPlacing({moveId:iid}); else toast(_t("Наведите прицел на предмет."));
  }
}
function grab(){
  if(placing&&placing.moveId){ dropPlacing(); return; }
  const h=aimHit(), iid=h&&itemIdOf(h.object);
  if(iid){ if(tool!=="move"){ tool="move"; renderTools(); } startPlacing({moveId:iid}); }
  else setTool("move");
}
function rotateTarget(dir){
  const da=dir*Math.PI/2;
  if(placing){ if(placing.temp){ placing.doc.r=((placing.doc.r||0)+da); lastAddRot=placing.doc.r; placing.obj.rotation.y=placing.doc.r; } else { const it=items.get(placing.moveId); if(it){ it.obj.rotation.y+=da; placing.rot=(placing.rot||0)+da; } } return; }
  const h=aimHit(), iid=(h&&itemIdOf(h.object))||(selected?.kind==="item"&&selected.id);
  if(iid){ pushUndo({t:"item",id:iid,prev:items.get(iid).doc}); rotateItem(iid,da); }
}
function deleteTarget(){
  const h=aimHit(), iid=(h&&itemIdOf(h.object))||(selected?.kind==="item"&&selected.id);
  if(!iid){ toast(_t("Наведите прицел на предмет.")); return; }
  pushUndo({t:"item",id:iid,prev:items.get(iid).doc}); removeItem(iid); toast(_t("Удалено. Ctrl+Z — вернуть."));
}
const P_addRecent=hex=>Picker.addRecent(hex);
function pipette(){
  const h=aimHit(); if(!h) return; const iid=itemIdOf(h.object); let hex=null, fin=null, tx=null;
  if(iid){ const d=items.get(iid)?.doc; tx=d?.tex||null; if(d?.type==="builtin"){ hex=d.color||LIB?.[d.key]?.color; fin=d.finish||null; } }
  else if(h.object.userData.matName){ const lk=lookOf(h.object,h.faceIndex); tx=lk.tex; hex=lk.color; fin=lk.finish; }
  if(tx&&Tex.exists(tx)){ setBrushFrom(tx); if(tool!=="tex") setTool("tex"); else renderTools(); toast(_t("Текстура взята: «")+Tex.nameOf(tx)+"»"); return; }
  if(!hex) return; brush[brushIdx]=hex; brushFinish=fin; saveBrush(); if(tool!=="paint") setTool("paint"); else renderTools(); toast(_t("Цвет взят: ")+hex.toUpperCase());
}
function doUndo(){
  if(variantView){ toast(_t("В просмотре варианта ничего не меняется.")); return; }
  const u=undo.pop(); if(!u){ toast(_t("Нечего отменять.")); return; }
  if(u.t==="target"){ if(u.prev) setTarget(u.tgt,u.prev.color,u.prev.finish,true,u.prev.tex); else resetTarget(u.tgt,true); }
  else if(u.t==="multi"){
    const put=[], gone=[];
    for(const o of u.ops){ if(o.prev){ const d=Object.assign({},o.prev); syncItem(o.id,d); put.push([o.id,d]); } else if(items.has(o.id)){ gone.push(o.id); } }
    if(gone.length){ for(const g of gone) selIds.delete(g); const keep=[...selIds]; gone.forEach(dropItem); if(!put.length) { if(keep.length) selectItems(keep); else select(null); } sendOk(Sync.removeItems(gone)); }
    if(put.length){ sendOk(Sync.commitItems(put)); selectItems(put.map(x=>x[0])); }
  }
  else if(u.prev){ const d=Object.assign({},u.prev); syncItem(u.id,d); sendOk(Sync.commitItem(u.id,d)); }
  else removeItem(u.id);
  toast(_t("Отменено."));
}
function syncBrushUI(){
  document.querySelectorAll("#tools .bsw").forEach((b,i)=>{ b.style.background=brush[i]; b.title=brush[i]; });
  const cur=document.querySelector("#tools .cur"); if(cur) cur.style.background=brush[brushIdx];
}
function renderBrushPick(){
  const box=$("brushPick"); const show=canWrite&&tool==="paint"&&brushPickOpen; box.hidden=!show; if(!show) return;
  if(!brushPicker){
    brushPicker=Picker.create({color:brush[brushIdx],finish:brushFinish,showFinish:true,
      onInput:hex=>{ brush[brushIdx]=hex; syncBrushUI(); },
      onChange:({color,finish})=>{ brush[brushIdx]=color; brushFinish=finish; saveBrush(); syncBrushUI(); renderToolsMeta(); }});
    box.append(brushPicker.el);
  }
  brushPicker.set(brush[brushIdx],brushFinish);
}
function renderToolsMeta(){
  const m=document.getElementById("brushMeta"); if(!m) return;
  const fl=Picker.FINISHES.find(f=>f[0]===brushFinish)[1];
  m.textContent=_t("Красим: ")+SCOPES.find(x=>x[0]===scope)[1].toLowerCase()+_t(" · фактура: ")+(brushFinish?fl.toLowerCase():_t("не менять"))+_t(". Клик по стене, полу или предмету — залить. 1–8 или колесо — сменить цвет, V — область.");
}
function renderTools(){
  const T=$("tools"); T.textContent=""; T.hidden=!canWrite;
  if(!canWrite){ $("brushPick").hidden=true; return; }
  const bar=el("div",{class:"bar"});
  const tb=(key,label,on,act)=>{ const b=el("button",{"aria-pressed":String(!!on),title:label+" ("+key+")"},el("kbd",{text:key}),el("span",{class:"nm",text:label})); b.onclick=act; return b; };
  const cur=el("span",{class:"cur"}); cur.style.background=brush[brushIdx];
  const pb=tb("Q",_t("Заливка"),tool==="paint",()=>setTool("paint")); pb.append(cur);
  ensureBrush(); const tbtn=tb("T",_t("Текстура"),tool==="tex",()=>setTool("tex")), tp=el("span",{class:"tprev"}), tu=Tex.thumbOf(texBrush.src); if(tu) tp.style.backgroundImage="url("+tu+")"; tbtn.append(tp);
  bar.append(pb, tbtn, tb("E",_t("Добавить"),tool==="add",()=>setTool("add")), tb("G",_t("Переместить"),tool==="move",()=>grab()),
    tb("R",_t("Повернуть"),false,()=>rotateTarget(1)), tb("X",_t("Удалить"),false,()=>deleteTarget()),
    tb("C",_t("Пипетка"),false,()=>pipette()), tb("V",SCOPES.find(x=>x[0]===scope)[1],false,()=>cycleScope()), tb("Z",_t("Отменить"),false,()=>doUndo()));
  T.append(bar);
  if(tool==="paint"){
    const row=el("div",{class:"brush"});
    brush.forEach((c,i)=>{ const b=el("button",{class:"bsw","aria-pressed":String(i===brushIdx),"aria-label":_t("Цвет ")+(i+1)+" "+c,title:c}); b.style.background=c; b.append(el("span",{text:String(i+1)})); b.onclick=()=>{brushIdx=i;renderTools();}; row.append(b); });
    row.append(el("button",{text:_t("Цвет…"),"aria-pressed":String(brushPickOpen),title:_t("Палитра для выбранного слота"),on:{click:()=>{ brushPickOpen=!brushPickOpen; renderTools(); }}}),
      Handoff.button(()=>({kind:"color",color:brush[brushIdx],finish:brushFinish}),{text:_t("Передать"),cls:"inline"}));
    T.append(row);
    T.append(el("div",{class:"meta",id:"brushMeta"})); renderToolsMeta();
  } else if(tool==="tex"){
    const sz=texBrush.sizeMm||Tex.defaultSize(texBrush.src), big=el("span",{class:"tprev"}), bu=Tex.thumbOf(texBrush.src); if(bu) big.style.backgroundImage="url("+bu+")";
    T.append(el("div",{class:"trow"},
      el("button",{text:"‹",title:_t("Предыдущая ( [ или колесо )"),on:{click:()=>cycleTex(-1)}}), big,
      el("b",{text:Tex.nameOf(texBrush.src),style:"min-width:130px;text-align:center"}),
      el("button",{text:"›",title:_t("Следующая ( ] или колесо )"),on:{click:()=>cycleTex(1)}}),
      el("span",{class:"mono meta",text:sz[0]+"×"+sz[1]+_t(" мм · ")+texBrush.rot+"°"}),
      el("button",{text:"−",title:_t("Мельче (Shift+колесо)"),"aria-label":_t("Масштаб меньше"),on:{click:()=>scaleTex(1/1.1)}}),
      el("button",{text:"+",title:_t("Крупнее (Shift+колесо)"),"aria-label":_t("Масштаб больше"),on:{click:()=>scaleTex(1.1)}}),
      el("button",{text:"⟳ 90°",title:_t("Повернуть текстуру (R)"),on:{click:rotTexBrush}}),
      Handoff.button(()=>{ ensureBrush(); return {kind:"tex",tex:brushTex()}; },{text:_t("Передать"),cls:"inline"})));
    T.append(el("div",{class:"meta",text:_t("Красим: ")+SCOPES.find(x=>x[0]===scope)[1].toLowerCase()+_t(". Клик по стене, полу или предмету — наложить. [ ] или колесо (в прогулке) — сменить, Shift+колесо — масштаб, R — повернуть, V — область, C — взять с поверхности.")}));
  } else if(tool==="add"){
    const L=addList(); const cur=L[((addIdx%L.length)+L.length)%L.length];
    T.append(el("div",{class:"brush"},
      el("button",{text:"‹",title:_t("Предыдущий ( [ или колесо )"),on:{click:()=>cycle(-1)}}),
      el("b",{text:cur?cur.name:"—",style:"min-width:160px;text-align:center"}),
      el("button",{text:"›",title:_t("Следующий ( ] или колесо )"),on:{click:()=>cycle(1)}})));
    T.append(el("div",{class:"meta",text:_t("Клик — поставить, можно ставить подряд. Колесо — другой предмет, R — повернуть, Esc — выйти.")}));
  } else if(tool==="move"){
    T.append(el("div",{class:"meta",text:placing?_t("Предмет у вас в руках: клик или G — поставить, R — повернуть."):_t("Наведите прицел на предмет и кликните или нажмите G.")}));
  }
  renderBrushPick();
}

/* ---------------- handing over: what arrives ("Передать", see handoff.js and the server's handoff()) ---------------- */
/* A colour / model / texture another editor sent. Free hands: it is taken at once (a colour becomes the current brush colour and tool Q is on, a texture the brush T,
   a model is in the hands like after "Поставить"). Busy hands (an existing item being dragged or moved, G/R/S or a gizmo, a window open, a new model still unplaced
   when a colour or texture arrives): nothing is interrupted, a bar offers "Взять" (key Y); only the newest offer is kept. Nothing is stored anywhere. */
Handoff.say=toast; $("hoLine").append(Handoff.mountSelect());
let handIn=null;
const HAND_FIN={matte:_t("матовый"),satin:_t("сатин"),gloss:_t("глянец"),metal:_t("металл")};
function handBusy(h){
  if(ptr.drag||(placing&&placing.moveId)||(xf&&xf.busy())) return true;
  if(document.querySelector('[role="dialog"],[role="alertdialog"],#presetsDlg')||!$("welcome").hidden) return true;
  return !!(placing&&placing.temp&&h.kind!=="model");
}
function handText(h){
  const who=(h.from&&h.from.name)||_t("Кто-то");
  if(h.kind==="color") return who+_t(" передал цвет ")+h.color.toUpperCase()+(h.finish?" · "+HAND_FIN[h.finish]:"");
  if(h.kind==="model") return who+_t(" передал мебель «")+(models.get(h.model)?.name||_t("Модель"))+"»";
  return who+_t(" передал текстуру «")+Tex.nameOf(h.tex)+"»";
}
function handBar(h){
  let b=$("handBar"); if(!h){ b?.remove(); handIn=null; return; }
  if(!b){ b=el("div",{id:"handBar",class:"panel",role:"status"}); document.body.append(b); }
  b.textContent="";
  const who=(h.from&&h.from.name)||_t("Кто-то"), sw=el("span",{class:"hsw"});
  if(h.kind==="color") sw.style.background=h.color; else sw.hidden=true;
  b.append(sw,el("span",{class:"htx",text:who+_t(" передал: ")+(h.kind==="color"?h.color.toUpperCase()+(h.finish?" · "+HAND_FIN[h.finish]:""):h.kind==="model"?"«"+(models.get(h.model)?.name||_t("Модель"))+"»":"«"+Tex.nameOf(h.tex)+"»")}),
    el("button",{class:"primary",text:_t("Взять"),title:_t("Взять (Y)"),on:{click:()=>takeHand(h)}}),el("button",{class:"ghost",text:"✕","aria-label":_t("Отклонить"),on:{click:()=>handBar(null)}}));
}
function takeHand(h){
  if(!canWrite||variantView) return;
  handBar(null);
  if(h.kind==="color"){
    const prev={i:brushIdx,c:brush[brushIdx],f:brushFinish,t:tool};
    brush[brushIdx]=h.color; brushFinish=h.finish||null; saveBrush(); P_addRecent(h.color);
    if(tool!=="paint") setTool("paint"); else renderTools();
    toast(handText(h),{text:_t("Вернуть прежний"),fn:()=>{ brushIdx=prev.i; brush[prev.i]=prev.c; brushFinish=prev.f; saveBrush(); if(prev.t!=="paint"){ if(prev.t) { tool=null; setTool(prev.t); } else setTool(null); } else renderTools(); }});
  } else if(h.kind==="tex"){
    if(!Tex.exists(h.tex)){ toast(_t("Такой текстуры у вас нет в библиотеке.")); return; }
    const prev={b:JSON.parse(JSON.stringify(texBrush)),t:tool};
    setBrushFrom(h.tex); if(tool!=="tex") setTool("tex"); else renderTools();
    toast(handText(h),{text:_t("Вернуть прежний"),fn:()=>{ texBrush=prev.b; saveTexBrush(); if(prev.t!=="tex"){ if(prev.t){ tool=null; setTool(prev.t); } else setTool(null); } else renderTools(); renderLib(); }});
  } else {
    if(!models.has(h.model)){ toast(_t("Этой модели нет в вашей библиотеке.")); return; }
    startPlacing({doc:{type:"model",model:h.model,r:0,s:1}});
    toast(handText(h)+_t(" — поставьте её кликом"));
  }
}
function onHandoff(h){
  if(!canWrite||variantView||!h||typeof h.kind!=="string") return;
  if(h.kind==="color"){ if(!HEXRE.test(h.color||"")||(h.finish!=null&&!HAND_FIN[h.finish])) return; }
  else if(h.kind==="model"){ if(typeof h.model!=="string") return; }
  else if(h.kind==="tex"){ if(!h.tex||typeof h.tex!=="object") return; }
  else return;
  if(handBusy(h)){ handIn=h; handBar(h); toast(handText(h)); return; }
  takeHand(h);
}

/* ---------------- people (presence over websocket) ---------------- */
const peerViews=new Map(); // peer -> {group, tag}
let lastSent=0;
let presTimer=0;
function sendPresence(force){
  const now=performance.now();
  if(!force&&now-lastSent<120){ if(!presTimer) presTimer=setTimeout(()=>{ presTimer=0; sendPresence(true); },125-(now-lastSent)); return; }   // the last state of a burst still goes out
  lastSent=now;
  const pr={mode};
  if(mode==="walk"){ pr.p=walk.pos.toArray().map(r2); pr.yaw=r2(walk.yaw); }
  else { pr.t=orbit.target.toArray().map(r2); }
  pr.sel=selected?(selected.kind==="item"?"item:"+selected.id:"mat:"+keyOf(selected.name)):null;
  const drag=ptr.drag?items.get(ptr.drag.id):(placing&&placing.moveId?items.get(placing.moveId):null);
  pr.drag=drag?{id:ptr.drag?.id||placing.moveId,p:drag.obj.position.toArray().map(r2)}:null;
  pr.xf=xf?xf.live():null;
  Sync.presence(pr);
}
function avatar(color){
  const g=new THREE.Group(); const m=new THREE.MeshStandardMaterial({roughness:.6}); m.color.setStyle(color).convertSRGBToLinear();
  const body=new THREE.Mesh(new THREE.CylinderGeometry(.2,.24,1.2,16),m); body.position.y=.6; g.add(body);
  const head=new THREE.Mesh(new THREE.SphereGeometry(.17,16,12),m); head.position.y=1.42; g.add(head);
  const nose=new THREE.Mesh(new THREE.BoxGeometry(.08,.06,.14),new THREE.MeshStandardMaterial({color:0xffffff})); nose.position.set(0,1.45,-.16); g.add(nose);
  const ring=new THREE.Mesh(new THREE.RingGeometry(.35,.45,32),new THREE.MeshBasicMaterial({color:m.color,side:THREE.DoubleSide,transparent:true,opacity:.8}));
  ring.rotation.x=-Math.PI/2; ring.position.y=.02; g.add(ring); g.userData.ring=ring; g.userData.body=[body,head,nose];
  return g;
}
let liveIds=new Set();       // items currently driven by somebody else's live gesture
function renderPeers(){
  const peers=Sync.peers(); const seen=new Set(), liveNow=new Set();
  for(const p of peers){
    if(p.sameTab||p.page==="catalog") continue; const pr=p.presence||{}; seen.add(p.peer);   // somebody in /catalog has no avatar in the scene
    let v=peerViews.get(p.peer);
    const color=HEXRE.test(p.color||"")?p.color:"#888888";
    if(!v||v.color!==color){ if(v){scene.remove(v.group);v.tag.remove();} v={group:avatar(color),tag:el("div",{class:"tag"}),color}; v.tag.style.background=color; document.body.append(v.tag); scene.add(v.group); peerViews.set(p.peer,v); }
    const walking=pr.mode==="walk"&&Array.isArray(pr.p), at=walking?pr.p:(Array.isArray(pr.t)?pr.t:null);
    if(!at){ v.group.visible=false; v.tag.hidden=true; continue; }
    v.group.visible=true; v.group.position.set(+at[0]||0,walking?(+at[1]||1.6)-EYE:(+at[1]||0),+at[2]||0); v.group.rotation.y=+pr.yaw||0;
    v.group.userData.body.forEach(b=>b.visible=walking);
    v.tag.textContent=(p.name||_t("Гость"))+(walking?"":_t(" · смотрит сюда"));
    const wp=v.group.position.clone(); wp.y+=walking?1.85:0.4; wp.project(camera);
    const vis=wp.z<1&&Math.abs(wp.x)<1.2&&Math.abs(wp.y)<1.2;
    v.tag.hidden=!vis; if(vis){ v.tag.style.left=((wp.x+1)/2*innerWidth)+"px"; v.tag.style.top=((1-wp.y)/2*renderer.domElement.clientHeight)+"px"; }
    if(!variantView&&pr.drag&&typeof pr.drag.id==="string"&&Array.isArray(pr.drag.p)){ const it=items.get(pr.drag.id); if(it&&!localBusy(pr.drag.id)){ it.obj.position.set(+pr.drag.p[0]||0,+pr.drag.p[1]||0,+pr.drag.p[2]||0); liveNow.add(pr.drag.id); } }
    if(!variantView&&Array.isArray(pr.xf)) for(const e of pr.xf){
      const it=e&&items.get(e.id); if(!it||localBusy(e.id)||!Array.isArray(e.p)||!Array.isArray(e.r)||!Array.isArray(e.s)) continue;
      it.obj.position.set(+e.p[0]||0,+e.p[1]||0,+e.p[2]||0); it.obj.rotation.set(+e.r[0]||0,+e.r[1]||0,+e.r[2]||0,"YXZ"); it.obj.scale.set(+e.s[0]||1,+e.s[1]||1,+e.s[2]||1); liveNow.add(e.id);
    }
  }
  for(const id of liveIds) if(!liveNow.has(id)){ const it=items.get(id); if(it&&!localBusy(id)) applyObjXf(it.obj,it.doc); }   // the other side cancelled or finished: back to the saved state
  liveIds=liveNow;
  if(selIds.size&&hlBoxes.length&&liveNow.size) refreshHl();
  for(const[k,v]of peerViews) if(!seen.has(k)){ scene.remove(v.group); v.tag.remove(); peerViews.delete(k); }
}
function renderPeople(){
  const box=$("people"); const peers=Sync.peers();
  box.textContent=""; box.hidden=!peers.length; if(!peers.length) return;
  box.append(el("span",{class:"label",text:_t("Здесь ")+peers.length}));
  const order=[...peers].sort((a,b)=>(b.sameTab?1:0)-(a.sameTab?1:0));
  for(const p of order){
    const inCat=p.page==="catalog";
    const chip=el("button",{class:"chip"+(p.sameTab?" me":""),title:p.sameTab?_t("Это вы. Нажмите, чтобы сменить имя"):inCat?_t("Сейчас в каталоге моделей"):_t("Перейти к участнику")});
    const d=el("span",{class:"dot"}); d.style.background=HEXRE.test(p.color||"")?p.color:"#888"; chip.append(d);
    chip.append(document.createTextNode(p.sameTab?(p.name||_t("Вы"))+_t(" (вы)"):(p.name||_t("Гость"))+(inCat?_t(" · в каталоге"):"")));
    chip.onclick=p.sameTab?renameMe:inCat?()=>toast((p.name||_t("Гость"))+_t(" сейчас в каталоге моделей.")):()=>goTo(p);
    box.append(chip);
  }
}
function goTo(p){
  const pr=p.presence||{};
  if(pr.mode==="walk"&&Array.isArray(pr.p)){
    setMode("walk"); walk.yaw=+pr.yaw||0; walk.pos.set((+pr.p[0]||0)+Math.sin(walk.yaw)*1.2,(+pr.p[1]||1.6),(+pr.p[2]||0)+Math.cos(walk.yaw)*1.2);
  } else if(Array.isArray(pr.t)){ setMode("orbit"); const d=camera.position.clone().sub(orbit.target); orbit.target.set(+pr.t[0]||0,+pr.t[1]||0,+pr.t[2]||0); camera.position.copy(orbit.target).add(d); orbit.jumped(); }
}

/* ---------------- name prompt ---------------- */
function askName(title,initial,cancelable){
  return new Promise(res=>{
    const w=$("welcome"), f=$("welcomeForm"), inp=$("nameIn");
    $("welcomeTitle").textContent=title; inp.value=initial||""; $("nameCancel").hidden=!cancelable; w.hidden=false; setTimeout(()=>inp.focus(),0);
    if(document.pointerLockElement) document.exitPointerLock();
    const done=v=>{ w.hidden=true; f.onsubmit=null; $("nameCancel").onclick=null; inp.onkeydown=null; res(v); };
    f.onsubmit=e=>{ e.preventDefault(); const v=inp.value.trim().slice(0,60); if(v) done(v); };
    $("nameCancel").onclick=()=>done(null);
    inp.onkeydown=e=>{ if(e.key==="Escape"&&cancelable) done(null); };
  });
}
async function renameMe(){ const n=await askName(_t("Изменить имя"),Sync.profile.name,true); if(n) Sync.setName(n); }

/* ---------------- sync wiring ---------------- */
function validPaint(v){ return v&&typeof v.name==="string"&&HEXRE.test(v.color||""); }
function validItem(v){ return v&&(v.type==="builtin"||v.type==="model"); }
function validTex(v){ return v&&typeof v.file==="string"&&/^[a-f0-9]{16}\.webp$/.test(v.file)&&typeof v.thumb==="string"&&Array.isArray(v.sizeMm)&&v.sizeMm.length===2; }
function validFolder(v){ return v&&typeof v.name==="string"&&(v.parent===null||typeof v.parent==="string"); }
/* the file of a model was replaced: every item of it in the scene is built again from the new file */
function reloadModelItems(id){
  modelCache.delete(id); modelReady.delete(id);
  for(const[iid,h]of [...items]) if(h.doc.model===id){ const d=h.doc; dropItem(iid); syncItem(iid,d); }
}
function validModel(v){ return v&&typeof v.file==="string"&&/^[a-f0-9]{16}(\.orig)?\.glb$/.test(v.file); }
function applyState(s){
  Tex.library.clear(); for(const[k,v]of Object.entries(s.textures||{})) if(validTex(v)) Tex.library.set(k,v); libVer++;
  if(s.house) onHouseVersion(s.house.v,houseShown);
  paint.clear(); for(const[k,v]of Object.entries(s.paint||{})) if(validPaint(v)) paint.set(k,v);
  parts.clear(); for(const[k,v]of Object.entries(s.parts||{})) if(HEXRE.test(v?.color||"")&&typeof v.key==="string") parts.set(k,v);
  compState=s.compress||{total:0,done:0};
  models.clear(); modelCache.clear(); modelReady.clear(); for(const[k,v]of Object.entries(s.models||{})) if(validModel(v)) models.set(k,v);
  folders.clear(); for(const[k,v]of Object.entries(s.folders||{})) if(validFolder(v)) folders.set(k,v);
  if(libFolder&&!folders.has(libFolder)) libFolder=null;
  if(variantView){ variantView.real=new Map(Object.entries(s.items||{}).filter(([,v])=>validItem(v)).map(([k,v])=>[k,normDoc(v)])); }
  else {
  const ids=new Set(Object.keys(s.items||{}));
  for(const id of [...items.keys()]) if(!ids.has(id)) dropItem(id);
  for(const[id,v]of Object.entries(s.items||{})) if(validItem(v)) syncItem(id,v);
  }
  Picker.setProject(s.swatches?.colors||[],canWrite);
  applyAllPaint(); renderCtx(true); renderLib(); renderTools(); pv?.upd();
}
/* ---------------- house model update (editor) ---------------- */
const HOUSE_ERR={forbidden:_t("Менять модель дома может только редактор."),get too_large(){ return _t("Файл больше ")+Env.maxModelMb+_t(" МБ. Уменьшите модель (например, в Blender) и попробуйте снова."); },
  not_glb:_t("Это не подходящий файл: нужен целый .glb (glTF 2.0)."),network:_t("Нет связи с сервером. Проверьте интернет и повторите."),not_found:_t("Эта версия больше недоступна."),no_source:_t("Основная модель дома недоступна на сервере."),upload_failed:_t("Не удалось загрузить файл. Попробуйте ещё раз.")};
const houseErr=e=>HOUSE_ERR[e&&e.code]||_t("Не удалось обновить модель дома (")+((e&&e.message)||_t("ошибка"))+").";
function houseProgress(txt,frac){ const b=$("houseUp"); b.hidden=!txt; if(!txt) return; $("houseUpTxt").textContent=txt; const p=$("houseUpBar"); p.hidden=frac==null; if(frac!=null) p.value=Math.round(frac*100); }
$("bHouse").onclick=()=>{ if(canWrite) $("houseIn").click(); };
$("houseIn").onchange=async e=>{
  const f=e.target.files[0]; e.target.value=""; if(!f) return;
  if(!/\.glb$/i.test(f.name)){ toast(_t("Нужен файл в формате .glb")); return; }
  if(f.size>Env.maxModelMb*1048576){ toast(HOUSE_ERR.too_large); return; }
  if(f.size>30*1048576){ if(!await bigWarn(BIG_TEXT+_t(" Модель дома будет заменена для всех участников; предыдущая версия сохранится в истории. Размер файла: ")+mbOf(f.size)+".")) return; }
  else if(!confirm(_t("Заменить модель дома для всех участников? Предыдущая версия сохранится в истории."))) return;
  $("bHouse").disabled=true;
  try{
    houseProgress(_t("Проверяю файл…"));
    const head=new Uint8Array(await f.slice(0,12).arrayBuffer());
    if(String.fromCharCode(...head.slice(0,4))!=="glTF") throw Object.assign(new Error("not_glb"),{code:"not_glb"});
    if(f.size<=BIG_WARN){ const gl=await new Promise((res,rej)=>f.arrayBuffer().then(buf=>loader.parse(buf,"",res,rej),rej)); disposeHouse(gl.scene); } // must parse, otherwise nobody gets it (big files: the server checks the header and size)
    houseProgress(_t("Загружаю на сервер… 0%"),0);
    const hr=await Sync.uploadHouse(f,upProgressCb(_t("Загружаю на сервер…"),f.size));
    houseProgress("");
    if(hr&&hr.compressed) toast(_t("Модель дома обновлена: было ")+mbText(hr.sizeOrig)+_t(" → стало ")+mbText(hr.sizeLite)+_t(". Оригинал сохранён."));
    if(!$("houseHist").hidden) renderHist();
  }catch(err){ houseProgress(""); toast(houseErr(err)); console.warn(err); }
  finally{ $("bHouse").disabled=false; }
};
/* training environment: take the main environment's current house model (read only there) / reset everything */
if(Env.sandbox){
$("bPull").onclick=async()=>{
  if(!canWrite) return;
  if(!await sandboxDialog({title:_t("Модель дома из основной"),text:_t("Текущая модель дома будет заменена копией из основной среды для всех участников тренировки. Предыдущая версия сохранится в истории. В основной среде ничего не меняется."),ok:_t("Взять модель")})) return;
  $("bPull").disabled=true;
  try{ await Sync.pullHouse(); toast(_t("Модель дома обновлена из основной среды.")); if(!$("houseHist").hidden) renderHist(); }
  catch(err){ toast(houseErr(err)); }
  finally{ $("bPull").disabled=false; }
};
$("bReset").onclick=async()=>{
  if(!canWrite) return;
  const r=await sandboxDialog({title:_t("Сбросить всё"),text:_t("Будут удалены все покраски, детали, текстуры на поверхностях и мебель в сцене — у всех участников. Модель дома останется."),ok:_t("Сбросить"),danger:true,
    check:_t("и библиотеку тоже (загруженные модели, текстуры и папки)")});
  if(!r) return;
  $("bReset").disabled=true;
  try{ await Sync.resetSandbox(r.checked); }catch(err){ toast(_t("Не удалось сбросить: ")+houseErr(err)); $("bReset").disabled=false; }
};
}
function sandboxDialog({title,text,ok,danger,check}){
  return new Promise(res=>{
    const prev=document.activeElement;
    const cb=check?el("input",{type:"checkbox",id:"sbCheck"}):null;
    const okB=el("button",{class:danger?"danger":"",text:ok,on:{click:()=>done({checked:!!(cb&&cb.checked)})}}), noB=el("button",{class:"ghost",text:_t("Отмена"),on:{click:()=>done(null)}});
    const dlg=el("div",{class:"panel pv-dlg",role:"alertdialog","aria-modal":"true","aria-labelledby":"sbTitle"},el("h2",{id:"sbTitle",text:title}),el("div",{text}),
      ...(cb?[el("label",{class:"sb-check"},cb,el("span",{text:check}))]:[]),el("div",{class:"bigwarn-btns"},noB,okB));
    const back=el("div",{class:"pv-back",id:"sandboxDlg"},dlg); document.body.append(back);
    const key=e=>{ if(e.key==="Escape"){ e.stopPropagation(); done(null); } };
    function done(v){ document.removeEventListener("keydown",key,true); back.remove(); try{ prev&&prev.focus(); }catch{} res(v); }
    document.addEventListener("keydown",key,true); noB.focus();
  });
}
/* ---------------- furniture variants (presets): the whole set of items saved under a name ---------------- */
const PRESET_ERR={forbidden:_t("Менять варианты может только редактор."),name_taken:_t("Вариант с таким именем уже есть."),too_many_presets:_t("Можно хранить не больше 50 вариантов: удалите ненужный."),
  invalid:_t("Имя: от 1 до 60 символов."),not_found:_t("Этого варианта уже нет (его удалили)."),auto_preset:_t("Автосохранение не переименовывают и не перезаписывают."),network:_t("Нет связи с сервером. Повторите.")};
const presetErr=e=>PRESET_ERR[e&&e.code]||_t("Не получилось (")+((e&&e.message)||_t("ошибка"))+").";
const presetDoneText=(name,applied,skipped)=>_t("Применён «")+name+"»: "+plural(applied,_t("предмет"),_t("предмета"),_t("предметов"))+(skipped?", "+skipped+_t(" пропущено — их моделей больше нет в библиотеке"):"");
/* every open tab: the items are replaced where they stand (camera, mode, walk position, tool stay); what refers to the old items is dropped */
function onItemsReplaced(m){
  if(variantView){   // somebody applied a variant: it waits for the moment this screen leaves the variant view
    variantView.real=new Map(Object.entries(m.items&&typeof m.items==="object"?m.items:{}).filter(([,v])=>validItem(v)).map(([k,v])=>[k,normDoc(v)]));
    undo.length=0; undoKey=null; const p=m.preset||{}; if(p.by!==myId) toast(presetDoneText(p.name||"",p.applied|0,p.skipped|0)+_t(" (после выхода из просмотра варианта)")); presetsChanged(); return;
  }
  if(xf) xf.cancel();
  if(placing) cancelPlacing();
  if(ptr.drag){ ptr.drag=null; orbit.enabled=(mode==="orbit"); }
  ptr.down=null;
  undo.length=0; undoKey=null;   // Ctrl+Z would point at items that are no longer there
  select(null);
  const next=m.items&&typeof m.items==="object"?m.items:{};
  for(const id of [...items.keys()]) if(!(id in next)) dropItem(id);
  for(const[id,v]of Object.entries(next)) if(validItem(v)) syncItem(id,v);
  renderCtx(true); renderLib(); renderTools(); updateHint();
  const p=m.preset||{};
  if(p.by!==myId) toast(presetDoneText(p.name||"",p.applied|0,p.skipped|0));   // the one who pressed Apply gets the same text from the server's answer
  presetsChanged();
}
let presetData={presets:[],current:null}, presetReload=0;
function presetsChanged(){
  if(!$("presetsDlg")) return;
  clearTimeout(presetReload); presetReload=setTimeout(()=>refreshPresets(),120);
}
async function refreshPresets(){
  try{ const d=await Sync.presets(); presetData=d; }catch(e){ console.warn("presets",e); }
  if($("presetsDlg")) renderPresets();
}
let presetUi={saving:false,saveErr:"",rename:null,errs:{},busy:false,autoOpen:false,zip:null};
function closePresets(){ const d=$("presetsDlg"); if(!d) return; document.removeEventListener("keydown",presetKey); const prev=d._prev; d.remove(); try{ prev&&prev.focus(); }catch{} }
function presetKey(e){
  if(e.key!=="Escape"||$("sandboxDlg")) return;
  if(e.target.closest&&e.target.closest("input")){ if(presetUi.saving||presetUi.rename){ presetUi.saving=false; presetUi.rename=null; renderPresets(); } return; }
  closePresets();
}
function openPresets(){
  if($("presetsDlg")) return;
  presetUi={saving:false,saveErr:"",rename:null,errs:{},busy:false,autoOpen:false,zip:null};
  const back=el("div",{class:"pv-back",id:"presetsDlg"},el("div",{class:"panel pv-dlg presets-dlg",role:"dialog","aria-modal":"true","aria-labelledby":"presetsTitle"}));
  back._prev=document.activeElement; back.addEventListener("pointerdown",e=>{ if(e.target===back) closePresets(); });
  document.body.append(back); document.addEventListener("keydown",presetKey);
  renderPresets(); refreshPresets();
}
function presetMeta(p){
  const who=p.byName||"", when=fmtDate(p.at);
  return plural(p.count,_t("предмет"),_t("предмета"),_t("предметов"))+" · "+(who?who+", ":"")+when;
}
async function presetAct(id,fn,after){
  if(presetUi.busy) return; presetUi.busy=true; presetUi.errs[id]=""; renderPresets();
  try{ const r=await fn(); presetUi.busy=false; if(after) after(r); }
  catch(e){ presetUi.busy=false; presetUi.errs[id]=presetErr(e); }
  await refreshPresets();
}
function renderPresets(){
  const dlg=document.querySelector("#presetsDlg .presets-dlg"); if(!dlg) return;
  const keepFocus=document.activeElement&&document.activeElement.dataset&&document.activeElement.dataset.f, keepVal=document.activeElement&&document.activeElement.tagName==="INPUT"?document.activeElement.value:null;
  dlg.textContent="";
  const edit=canWrite, cur=presetData.current, manual=presetData.presets.filter(p=>!p.auto), autos=presetData.presets.filter(p=>p.auto);
  dlg.append(el("div",{class:"pr-head"},el("h2",{id:"presetsTitle",text:_t("Варианты расстановки")}),el("button",{class:"ghost",text:_t("Закрыть"),"aria-label":_t("Закрыть"),on:{click:closePresets}})));
  dlg.append(el("div",{class:"meta",text:_t("В вариант входит вся мебель; покраска дома, цвета и модели не меняются. Варианты общие для всех.")+(edit?"":_t(" Менять их может только редактор."))}));
  dlg.append(el("div",{class:"pr-save"},el("button",{class:"ghost",text:presetUi.zip==="current"?_t("Готовлю архив…"):_t("Скачать картинки моделей текущей расстановки"),disabled:presetUi.zip?"":null,on:{click:()=>downloadModelsZip("current","current")}})));
  if(presetUi.errs.current) dlg.append(el("div",{class:"pr-err",role:"alert",text:presetUi.errs.current}));
  if(edit){
    if(presetUi.saving){
      const inp=el("input",{type:"text",maxlength:"60",placeholder:_t("Название, например «Без шкафа в спальне»"),"aria-label":_t("Название варианта"),"data-f":"save"});
      const go=()=>{ const name=inp.value.trim(); if(!name){ presetUi.saveErr=PRESET_ERR.invalid; renderPresets(); return; }
        presetUi.busy=true; presetUi.saveErr=""; renderPresets();
        Sync.savePreset(name).then(()=>{ presetUi.busy=false; presetUi.saving=false; toast(_t("Сохранено: «")+name+"»"); refreshPresets(); },e=>{ presetUi.busy=false; presetUi.saveErr=presetErr(e); presetUi.saveVal=name; renderPresets(); }); };
      inp.addEventListener("keydown",e=>{ if(e.key==="Enter"){ e.preventDefault(); go(); } });
      inp.value=presetUi.saveVal||"";
      dlg.append(el("div",{class:"pr-save"},inp,el("button",{text:_t("Сохранить"),on:{click:go}}),el("button",{class:"ghost",text:_t("Отмена"),on:{click:()=>{ presetUi.saving=false; presetUi.saveErr=""; presetUi.saveVal=""; renderPresets(); }}})));
      if(presetUi.busy) dlg.querySelectorAll(".pr-save button,.pr-save input").forEach(b=>b.disabled=true);
    } else dlg.append(el("div",{class:"pr-save"},el("button",{text:_t("Сохранить текущую как…"),"data-f":"savebtn",on:{click:()=>{ presetUi.saving=true; presetUi.saveVal=""; renderPresets(); }}})));
    if(presetUi.saveErr) dlg.append(el("div",{class:"pr-err",role:"alert",text:presetUi.saveErr}));
  }
  const row=p=>{
    const isCur=cur&&cur.id===p.id, r=el("div",{class:"pr-row"+(isCur?" cur":"")});
    const top=el("div",{class:"pr-top"});
    if(presetUi.rename===p.id){
      const inp=el("input",{type:"text",maxlength:"60","aria-label":_t("Новое название"),"data-f":"ren"}); inp.value=presetUi.renameVal!=null?presetUi.renameVal:p.name;
      const go=()=>{ const name=inp.value.trim(); if(!name){ presetUi.errs[p.id]=PRESET_ERR.invalid; renderPresets(); return; }
        presetAct(p.id,()=>Sync.renamePreset(p.id,name),()=>{ presetUi.rename=null; presetUi.renameVal=null; }).then(()=>{ if(presetUi.errs[p.id]){ presetUi.renameVal=name; renderPresets(); } }); };
      inp.addEventListener("keydown",e=>{ if(e.key==="Enter"){ e.preventDefault(); go(); } });
      top.append(inp,el("button",{text:_t("Сохранить"),on:{click:go}}),el("button",{class:"ghost",text:_t("Отмена"),on:{click:()=>{ presetUi.rename=null; presetUi.renameVal=null; renderPresets(); }}}));
    } else {
      top.append(el("span",{class:"pr-name",text:p.name}));
      if(isCur) top.append(el("span",{class:"pr-badge"+(cur.modified?" mod":""),text:cur.modified?_t("применён, изменено после применения"):_t("применён")}));
    }
    r.append(top,el("div",{class:"meta",text:presetMeta(p)}));
    if(edit&&presetUi.rename!==p.id){
      const b=[el("button",{text:_t("Применить"),on:{click:()=>doApply(p)}})];
      if(!p.auto) b.push(el("button",{class:"ghost",text:_t("Перезаписать"),on:{click:()=>doOverwrite(p)}}),el("button",{class:"ghost",text:_t("Переименовать"),on:{click:()=>{ presetUi.rename=p.id; presetUi.renameVal=null; renderPresets(); }}}));
      b.push(el("button",{class:"ghost danger",text:_t("Удалить"),on:{click:()=>doDelete(p)}}));
      r.append(el("div",{class:"pr-btns"},...b));
    }
    if(presetUi.rename!==p.id) r.append(el("div",{class:"pr-btns"},
      el("button",{class:"ghost",text:presetUi.zip===p.id?_t("Готовлю архив…"):_t("Скачать картинки моделей"),disabled:presetUi.zip?"":null,on:{click:()=>downloadModelsZip(p.id,p.id)}}),
      Sync.canEdit?el("button",{class:"ghost",text:_t("Видео"),title:_t("Пролёт камеры по этому варианту"),on:{click:()=>{ closePresets(); vid.open({presetId:p.id}); }}}):null));
    if(presetUi.errs[p.id]) r.append(el("div",{class:"pr-err",role:"alert",text:presetUi.errs[p.id]}));
    return r;
  };
  const list=el("div",{class:"pr-list"});
  if(!manual.length) list.append(el("div",{class:"meta",text:_t("Пока нет сохранённых вариантов.")+(edit?_t(" Расставьте мебель и нажмите «Сохранить текущую как…»."):"")}));
  manual.forEach(p=>list.append(row(p)));
  dlg.append(list);
  if(autos.length){
    const det=el("details",{class:"pr-auto"},el("summary",{text:_t("Автосохранения (")+autos.length+")"}),el("div",{class:"meta",text:_t("Перед каждым применением текущая расстановка сохраняется сюда; хранятся последние 5.")}));
    if(presetUi.autoOpen) det.open=true;
    det.addEventListener("toggle",()=>{ presetUi.autoOpen=det.open; });
    autos.forEach(p=>det.append(row(p))); dlg.append(det);
  }
  if(keepFocus){ const t=dlg.querySelector('[data-f="'+keepFocus+'"]'); if(t){ if(keepVal!=null&&t.tagName==="INPUT") t.value=keepVal; t.focus(); } }
  else if(presetUi.saving||presetUi.rename) { const t=dlg.querySelector("input"); if(t) t.focus(); }
}
async function doApply(p){
  const n=items.size;
  if(!await sandboxDialog({title:_t("Применить «")+p.name+"»?",text:_t("Вся мебель на вилле будет заменена вариантом «")+p.name+"» ("+plural(p.count,_t("предмет"),_t("предмета"),_t("предметов"))+_t(") — у всех участников сразу.")+
    _t(" Текущая расстановка (")+plural(n,_t("предмет"),_t("предмета"),_t("предметов"))+_t(") сначала сохранится в «Автосохранения», оттуда её можно вернуть. Ctrl+Z применение не отменит: очередь отмены у всех будет очищена."),ok:_t("Применить")})) return;
  presetAct(p.id,()=>Sync.applyPreset(p.id),r=>toast(presetDoneText(r.name||p.name,r.applied|0,r.skipped|0)));
}
async function doOverwrite(p){
  if(!await sandboxDialog({title:_t("Перезаписать «")+p.name+"»?",text:_t("Вариант «")+p.name+"» ("+plural(p.count,_t("предмет"),_t("предмета"),_t("предметов"))+_t(") будет заменён текущей расстановкой (")+plural(items.size,_t("предмет"),_t("предмета"),_t("предметов"))+_t("). Прежнее содержимое варианта вернуть нельзя."),ok:_t("Перезаписать"),danger:true})) return;
  presetAct(p.id,()=>Sync.overwritePreset(p.id),()=>toast(_t("Перезаписан: «")+p.name+"»"));
}
async function doDelete(p){
  if(!await sandboxDialog({title:_t("Удалить «")+p.name+"»?",text:_t("Вариант «")+p.name+_t("» будет удалён для всех. Расстановка на вилле не изменится."),ok:_t("Удалить"),danger:true})) return;
  presetAct(p.id,()=>Sync.deletePreset(p.id),()=>toast(_t("Удалён: «")+p.name+"»"));
}
$("bPresets").onclick=openPresets;
/* ---------------- variant view: a variant shown on this screen only (the video window) ---------------- */
let vid=null;   // video.js
function enterVariant(d){
  if(variantView) exitVariant();
  select(null); if(xf) xf.cancel(); if(placing) cancelPlacing(); if(tool) setTool(null);
  const real=new Map(); for(const[id,h]of items) real.set(id,h.doc);
  variantView={id:d.id,name:d.name,real};
  canWrite=false; applyRole();   // every edit path asks canWrite: nothing of the scene can be changed meanwhile
  for(const id of [...items.keys()]) dropItem(id);
  let skipped=0;
  for(const[id,v]of Object.entries(d.items||{})){ if(v&&v.type==="model"&&!models.has(v.model)){ skipped++; continue; } if(validItem(v)) syncItem(id,v); }
  $("variantName").textContent=d.name; $("variantBar").hidden=false; document.body.classList.add("variant-view");
  return {applied:items.size,skipped};
}
function exitVariant(){
  if(!variantView) return;
  const real=variantView.real; variantView=null;   // what others changed meanwhile was collected here
  select(null); for(const id of [...items.keys()]) dropItem(id);
  for(const[id,v]of real) syncItem(id,v);
  canWrite=Sync.canEdit; applyRole();
  $("variantBar").hidden=true; document.body.classList.remove("variant-view");
}
$("variantExit").onclick=()=>{ if(vid&&vid.isOpen()) vid.close(); if(variantView&&!(vid&&vid.isOpen())) exitVariant(); };
$("bVideo").onclick=()=>{ if(vid) vid.open(); };
async function downloadModelsZip(id,key){
  if(presetUi.zip) return; presetUi.zip=key; presetUi.errs[key]=""; renderPresets();
  try{
    const{blob,name}=await Sync.modelsZip(id), url=URL.createObjectURL(blob), a=el("a",{href:url,download:name,hidden:""});
    document.body.append(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),60000);
  }catch(e){ console.warn(e); presetUi.errs[key]=e.code==="nothing_in_preset"?_t("В этой расстановке нет моделей из библиотеки."):e.code==="too_large"?_t("Архив слишком большой для скачивания."):e.code==="not_found"?PRESET_ERR.not_found:_t("Не удалось скачать, попробуйте ещё раз"); }
  presetUi.zip=null; if($("presetsDlg")) renderPresets();
}
function fmtDate(t){ return new Date(t).toLocaleString(I18n.locale,{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"}); }
async function renderHist(){
  const box=$("houseHist"); box.hidden=false; $("bHist").setAttribute("aria-expanded","true");
  box.textContent=""; box.append(el("span",{class:"label",text:_t("История версий модели дома")}),el("span",{class:"meta",text:_t("Загружаю…")}));
  let info; try{ info=await Sync.houseInfo(); }catch(e){ box.textContent=""; box.append(el("span",{class:"meta",text:_t("Не удалось получить историю.")}),el("button",{class:"ghost",text:_t("Закрыть"),on:{click:closeHist}})); return; }
  box.textContent=""; box.append(el("span",{class:"label",text:_t("История версий модели дома")}),
    el("div",{class:"meta mono",text:_t("Сейчас: версия ")+info.v+", "+fmtDate(info.at)}));
  const h=info.history||[];
  if(!h.length) box.append(el("span",{class:"meta",text:_t("Пока нет прошлых версий.")}));
  for(const x of h){
    box.append(el("div",{class:"hrow"},el("span",{class:"mono",text:fmtDate(x.at)+" · "+(x.size/1048576).toFixed(1)+_t(" МБ")}),
      el("button",{text:_t("Вернуть"),on:{click:async ev=>{
        if(!confirm(_t("Вернуть версию от ")+fmtDate(x.at)+_t("? Текущая сохранится в истории."))) return;
        ev.target.disabled=true;
        try{ await Sync.restoreHouse(x.name); renderHist(); }catch(err){ toast(houseErr(err)); ev.target.disabled=false; }
      }}})));
  }
  box.append(el("button",{class:"ghost",text:_t("Закрыть"),on:{click:closeHist}}));
}
function closeHist(){ $("houseHist").hidden=true; $("bHist").setAttribute("aria-expanded","false"); }
$("bHist").onclick=()=>{ if(!canWrite) return; if($("houseHist").hidden) renderHist(); else closeHist(); };

function applyRole(){
  $("bVideo").hidden=!Sync.canEdit; $("bHouse").hidden=!canWrite; $("bHist").hidden=!canWrite; if(Env.sandbox){ $("bPull").hidden=!canWrite; $("bReset").hidden=!canWrite; } if(!canWrite) closeHist();
  $("viewBadge").hidden=canWrite;
  Picker.setProject(Picker.project,canWrite);
  renderLib(); renderTools(); renderCtx();
}
function boot(){
  myId=Sync.profile.uid; myColor=Sync.profile.color;
  Picker.onProject=colors=>{ Picker.setProject(colors); sendOk(Sync.setSwatches(colors)); };
  applyRole();
  Sync.on("welcome",()=>{ canWrite=Sync.canEdit&&!variantView; applyRole(); });
  Sync.on("state",applyState);
  Sync.on("status",ok=>banner(ok?"":_t("Нет связи с сервером. Переподключаюсь…")));
  Sync.on("error",m=>{ toast(m.code==="forbidden"?_t("Режим просмотра: менять сцену нельзя."):_t("Сервер не принял изменение.")); });
  Sync.on("peers",()=>renderPeople());
  Sync.on("paint.set",m=>{ if(validPaint(m.doc)){ paint.set(m.id,m.doc); applyAllPaint(); renderCtx(true); } });
  Sync.on("paint.reset",m=>{ paint.delete(m.id); applyAllPaint(); renderCtx(true); });
  Sync.on("part.set",m=>{ if(HEXRE.test(m.doc?.color||"")&&typeof m.doc.key==="string"){ parts.set(m.id,m.doc); applyAllPaint(); renderCtx(true); } });
  Sync.on("part.reset",m=>{ parts.delete(m.id); applyAllPaint(); renderCtx(true); });
  /* while a variant is shown on this screen the scene's own changes are kept in variantView.real and applied when it is left */
  const putReal=(id,doc)=>{ if(variantView) variantView.real.set(id,normDoc(doc)); else syncItem(id,doc); };
  const dropReal=id=>{ if(variantView) variantView.real.delete(id); else dropItem(id); };
  Sync.on("item.set",m=>{ if(validItem(m.doc)) putReal(m.id,m.doc); });
  Sync.on("item.delete",m=>dropReal(m.id));
  Sync.on("items.set",m=>{ for(const e of m.items||[]) if(e&&validItem(e.doc)) putReal(e.id,e.doc); });
  Sync.on("items.delete",m=>{ for(const id of m.ids||[]) dropReal(id); });
  Sync.on("folder.added",m=>{ if(validFolder(m.doc)){ folders.set(m.id,m.doc); renderLib(); } });
  Sync.on("folder.updated",m=>{ if(validFolder(m.doc)){ folders.set(m.id,m.doc); renderLib(); } });
  Sync.on("folder.deleted",m=>{ folders.delete(m.id); if(libFolder===m.id) libFolder=null; for(const id of [...libSel]) if(!models.has(id)) libSel.delete(id); renderLib(); });
  Sync.on("model.added",m=>{ if(validModel(m.doc)){ models.set(m.id,m.doc); renderLib(); } });
  Sync.on("model.updated",m=>applyModels([m]));
  Sync.on("models.updated",m=>applyModels(Array.isArray(m.docs)?m.docs:[]));
  Sync.on("compress.progress",m=>{ compState={total:m.total|0,done:m.done|0}; updateLibExtras(); pv?.upd(); });
  Sync.on("model.deleted",m=>{ models.delete(m.id); modelCache.delete(m.id); modelReady.delete(m.id); renderLib(); pv?.upd(); });
  Sync.on("house.updated",m=>onHouseVersion(m.v,true));
  Sync.on("items.replaced",onItemsReplaced);
  for(const t of ["preset.added","preset.updated","preset.deleted"]) Sync.on(t,()=>presetsChanged());
  Sync.on("sandbox.reset",()=>{ toast(_t("Тренировочная среда сброшена. Перезагружаю сцену…")); setTimeout(()=>location.reload(),600); });
  Sync.on("texture.added",m=>{ if(validTex(m.doc)){ Tex.library.set(m.id,m.doc); libVer++; renderLib(); renderCtx(); renderTools(); } });
  Sync.on("texture.updated",m=>{ if(validTex(m.doc)&&Tex.library.has(m.id)){ Tex.library.set(m.id,m.doc); libVer++; applyAllPaint(); refreshItemTex(); renderLib(); renderCtx(); renderTools(); ti?.upd(); } });
  Sync.on("texture.removed",m=>{ Tex.library.delete(m.id); Tex.forget(m.id); libVer++; applyAllPaint(); refreshItemTex(); renderLib(); renderCtx(); renderTools(); ti?.upd(); });
  Sync.on("swatches.set",m=>Picker.setProject(m.doc?.colors||[]));
  Sync.on("handoff",onHandoff);
  const go=()=>Sync.connect();
  if(Sync.profile.name) go();
  else askName(_t("Как вас зовут?"),"",false).then(n=>{ Sync.setName(n); go(); });
}
/* read-only snapshot for the Playwright test (tests/house.e2e.js) */
window.__villa=()=>({modelReady:modelReady.size>0,preview:pv?{az:pv.controls.getAzimuthalAngle(),polar:pv.controls.getPolarAngle(),loaded:!!pv.mv.obj}:null,
  cards:[...cards.keys()],houseV,shownV,mode,items:items.size,geoms:renderer.info.memory.geometries,walkY:walk.pos.y,
  colors:Object.fromEntries([...materials].map(([n,m])=>[n,hexOf(m.mat.color)])),ownCount:meshes.filter(o=>o.userData.ownMat).length,
  tool,brushColor:brush[brushIdx],brushFinish,placing:placing?{temp:!!placing.temp,model:(placing.doc&&placing.doc.model)||null,moveId:placing.moveId||null}:null,handBar:!!document.getElementById("handBar"),uvTex:[...items.values()].filter(h=>h.texMats&&h.texMats.some(m=>m.userData.mapClone)).length,texLib:Tex.library.size,texMats:houseTex.size,texCache:Tex.cacheSize(),texItems:texItems.size,texBrush});
/* test hooks (read only): what a mesh wears, and where a world point lands on screen */
window.__villaTex=()=>({meshes:meshes.map(o=>({box:(b=>[b.min.toArray(),b.max.toArray()])(new THREE.Box3().setFromObject(o)),name:o.name,mat:o.userData.matName,tex:!!(o.material.userData&&o.material.userData.tp),size:o.material.userData?.tp?o.material.userData.tp.tpSize.value.toArray():null,rot:o.material.userData?.tp?o.material.userData.tp.tpRot.value.elements.slice(0,2):null})),
  project:(x,y,z)=>{ const v=new THREE.Vector3(x,y,z).project(camera); const r=renderer.domElement.getBoundingClientRect(); return [r.left+(v.x+1)/2*r.width,r.top+(1-v.y)/2*r.height]; }});
/* test hooks (read only): the live transform of an item and where a gizmo handle is on screen */
window.__villaItem=id=>{ const h=items.get(id); if(!h) return null; const o=h.obj; return {doc:h.doc,visible:o.visible,p:o.position.toArray(),r:[o.rotation.x,o.rotation.y,o.rotation.z],s:o.scale.toArray(),sel:[...selIds],folder:libFolder}; };
window.__villaUpq=()=>({items:upq.items().map(i=>({name:i.fileName,rel:i.rel.join("/"),status:i.status,err:i.err||"",wait:i.waitMsg||"",pct:i.pct,note:i.note||"",modelId:i.modelId||null})),...upq.state()});
window.__villaFolder=()=>libFolder;
/* test hooks (read only): triangles of a loaded library model, what the E tool would offer, whether the built-in furniture code was fetched */
window.__villaModelTris=async id=>{ const w=await modelCache.get(id); let t=0; w.traverse(o=>{ if(o.isMesh){ const g=o.geometry; t+=(g.index?g.index.count:g.attributes.position.count)/3; } }); return t; };
window.__villaAddList=()=>addList().map(x=>x.doc.type);
window.__villaBuiltinLoaded=()=>!!LIB;
window.__villaSkins=()=>meshes.flatMap(o=>(o.userData.skins||[]).map(s=>({name:o.name,color:hexOf(s.material.color),tex:!!s.material.userData.tp,visible:isVisible(s),tris:s.geometry.attributes.position.count/3})));   // test hook (read only): the painted faces
window.__villaMeshes=()=>meshes.map(o=>({name:o.name,mat:o.userData.matName,visible:isVisible(o),cast:o.castShadow,solid:solids.includes(o)}));   // test hook (read only): what the house is made of and what the roof button hides
window.__villaLevels=()=>levelModel?{view:viewMode,buildings:levelModel.buildings.map(b=>({id:b.id,key:b.key,box:[b.box.x0,b.box.x1,b.box.z0,b.box.z1].map(v=>+v.toFixed(1)),y0:+b.y0.toFixed(2),floors:b.floors.map(v=>+v.toFixed(2)),planes:b.planes.map(v=>+v.toFixed(2)),n:b.n,top:b.top==null?null:+b.top.toFixed(2)})),meshes:levelModel.list.map(([o,lv])=>({name:o.name,b:lv.b,l:lv.l,visible:isVisible(o)})),sliced:levelModel.pieces.length,log:Levels.log}:null;   // test hook (read only): buildings, their floors and the level of every mesh
window.__villaWalkAim=(x,z,yaw,pitch)=>{ walk.pos.set(x,walk.pos.y,z); walk.yaw=yaw; walk.pitch=pitch==null?-0.1:pitch; };
window.__villaCrosshairClick=()=>clickSelect(true);   // what a click does while the pointer is locked in Walk
window.__villaPick=(x,y)=>{ const r=renderer.domElement.getBoundingClientRect(); ndc.set((x-r.left)/r.width*2-1,-((y-r.top)/r.height)*2+1); const h=pickAt(false); return h?{name:h.object.name,mat:h.object.userData.matName||null,item:itemIdOf(h.object),dist:h.distance,p:h.point.toArray()}:null; };
window.__villaGround=(x,z)=>groundAt(x,z);
window.__villaUtil=()=>({...utils.debug(),materials:[...new Set(meshes.map(o=>o.material))].map(m=>[m.uuid,m.transparent,m.opacity,m.depthWrite,m.color.getHexString()].join(" ")).sort()});   // test hook (read only): the utilities layer and what the house materials are between frames
window.__villaCam=()=>({pos:camera.position.toArray(),fov:camera.fov,yaw:walk.yaw,pitch:walk.pitch,locked:!!document.pointerLockElement});
window.__villaGizmo=()=>xf.debug();
window.__villaGizmoAt=(x,y)=>xf.axisAt(x,y);
window.__villaSelectItems=ids=>selectItems(ids);
window.__villaScreen=(x,y,z)=>{ const v=new THREE.Vector3(x,y,z).project(camera); const r=renderer.domElement.getBoundingClientRect(); return [r.left+(v.x+1)/2*r.width,r.top+(1-v.y)/2*r.height]; };
window.__villaOrbit=()=>({target:orbit.target.toArray(),dist:camera.position.distanceTo(orbit.target),pos:camera.position.toArray(),min:orbit.minDistance,max:orbit.maxDistance,manual:typeof centerManual!=="undefined"?centerManual:null,pan:orbit.screenSpacePanning});
window.__villaView=(pos,target)=>{ if(mode!=="orbit") return; camera.position.set(...pos); orbit.target.set(...target); orbit.update(); orbit.jumped(); };
window.__villaSelect=(name,i)=>{ const mesh=meshes.find(o=>o.userData.matName===name&&(i==null||o.name===i)); if(mesh) select({kind:"mat",name,mesh}); return !!mesh; };
xf=Xform.create({
  scene,camera,renderer,orbit,items,selIds,el,
  mode:()=>mode,canWrite:()=>canWrite,tool:()=>tool,placing:()=>placing,pv:()=>pv,house:()=>house,me:()=>myId,
  setMode,select,selectItems,syncItem,pushUndo,toast,sendOk,rid,updateHint,refreshHl,
  renderCtx:soft=>renderCtx(soft),sendPresence:force=>sendPresence(force),
  commitMany:list=>Sync.commitItems(list),removeMany,
  floorHit:floorHitAt,isVisible,isPass:o=>isPassName(o.userData.matName),
  movePlacing:liftPlacing,
  walkState:()=>({pos:walk.pos.clone(),yaw:walk.yaw,pitch:walk.pitch}),
  restoreWalk:r=>{ walk.pos.copy(r.pos); walk.yaw=r.yaw; walk.pitch=r.pitch; },
  switching:v=>{ tabSwitch=v; },switchingNow:()=>tabSwitch,
});
vid=Video.create({
  THREE,el,toast,Sync,isTouch,renderer,camera,orbit,scene,
  solids:()=>solids, getRoof:()=>viewMode, setRoof:v=>setRoof(v),
  /* nothing of the interface may be in the picture: no selection frames, no gizmo, no half-made operation, no avatars */
  clean:()=>{ select(null); if(xf) xf.cancel(); if(placing) cancelPlacing(); if(xf) xf.frame(); },
  suspend:on=>{ videoBusy=on; },
  hidePeers:()=>{ for(const v of peerViews.values()){ v.group.visible=false; v.tag.hidden=true; } },
  frame:()=>{ for(const h of texItems) for(const m of h.texMats) Tex.setSpace(m,h.obj); },
  /* every model of the shown items is loaded and put in place before the first frame */
  loaded:async()=>{ const ids=[...new Set([...items.values()].map(h=>h.doc.model).filter(Boolean))]; await Promise.all(ids.map(id=>loadModel(id))); await new Promise(r=>setTimeout(r,600)); },
  enterVariant, exitVariant,
  currentView:()=>{
    if(mode==="walk"){ const f=new THREE.Vector3(-Math.sin(walk.yaw)*Math.cos(walk.pitch),Math.sin(walk.pitch),-Math.cos(walk.yaw)*Math.cos(walk.pitch)), p=walk.pos.clone(); return {p:p.toArray(),t:p.clone().addScaledVector(f,3).toArray(),roof:true}; }
    return {p:camera.position.toArray(),t:orbit.target.toArray(),roof:false};
  },
  goTo:pt=>{
    if(mode==="walk"){ walk.pos.set(pt.p[0],pt.p[1],pt.p[2]); const d=new THREE.Vector3(pt.t[0]-pt.p[0],pt.t[1]-pt.p[1],pt.t[2]-pt.p[2]); walk.yaw=Math.atan2(-d.x,-d.z); walk.pitch=Math.max(-1.45,Math.min(1.45,Math.asin(d.y/(d.length()||1)))); }
    else { camera.position.set(pt.p[0],pt.p[1],pt.p[2]); orbit.target.set(pt.t[0],pt.t[1],pt.t[2]); orbit.update(); orbit.jumped(); }
    setRoof(!!pt.roof);   // a point remembers only whether the roof shows (roof: false = the roofs hidden); old routes read as before
  },
});
window.__video=vid;window.__enterVariant=enterVariant; window.__itemCount=()=>items.size;   // test hooks
boot();
updateHint(); renderLib(); renderTools();
})();
