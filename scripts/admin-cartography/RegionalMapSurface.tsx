import {useEffect,useRef,useState} from "react";
import type {Map as LibreMap,GeoJSONSource,StyleSpecification} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {supabase} from "@/integrations/supabase/client";
import {HML_ORIGIN,adminMapsEnabled,validAdminSession} from "./admin-map-session";
import {createHmlRegionalAssets} from "./admin-map-assets";
import {createRegionalTileSource} from "./admin-map-tiles";
import {REGION,REGIONAL_DEFAULT_CENTER,isRegionalPoint,lngLat,markerGeometry,routeGeometry,type RegionalMarker,type RegionalPoint} from "./regional-map-model";
export type {RegionalPoint,RegionalMarker};
const protocol="apoisregional";
const baseLayers=["green","water","waterway","buildings","roads","place-label","road-label"];
const markerSource="apois-markers",routeSource="apois-route";
type Archive=InstanceType<typeof import("pmtiles").PMTiles>;
type Owner={archive:Archive;alive:()=>boolean;markTile:()=>void};
const owners=new Map<string,Owner>();
let serial=0,registered=false;
function register(lib:Pick<typeof import("maplibre-gl"),"addProtocol"|"removeProtocol">,owner:Owner){
 const id="view"+(++serial);
 if(!registered){
  lib.addProtocol(protocol,async(params,abort)=>{
   const match=/^apoisregional:\/\/(view[0-9]+)\/(\d{1,2})\/(\d{1,5})\/(\d{1,5})$/.exec(params.url);
   if(!match||abort.signal.aborted)throw Error("regional_cancelled");
   const target=owners.get(match[1]!);
   const z=Number(match[2]),x=Number(match[3]),y=Number(match[4]);
   if(!target?.alive()||z<6||z>15||x<0||y<0||x>=2**z||y>=2**z)throw Error("regional_tile_denied");
   let tile;
   try{tile=await target.archive.getZxy(z,x,y,abort.signal);}
   catch(e){
    // A refresh may invalidate an in-flight read. Retry once under the same owner and archive guard.
    if(!target.alive()||abort.signal.aborted||!(e instanceof Error)||e.message!=="hml_session_changed")throw e;
    tile=await target.archive.getZxy(z,x,y,abort.signal);
   }
   if(!target.alive()||abort.signal.aborted)throw Error("regional_cancelled");
   if(tile?.data.byteLength)target.markTile();
   return {data:tile?.data??new ArrayBuffer(0)};
  });
  registered=true;
 }
 owners.set(id,owner);
 return {id,dispose:()=>{
  owners.delete(id);
  if(owners.size===0&&registered){lib.removeProtocol(protocol);registered=false;}
 }};
}
function makeStyle(id:string):StyleSpecification{
 return {version:8,name:"APOIS — cartografia administrativa HML",light:{anchor:"viewport",color:"#FFF9EF",intensity:0.42,position:[1.15,210,35]},sources:{
  regional:{type:"vector",tiles:[protocol+"://"+id+"/{z}/{x}/{y}"],bounds:[REGION.west,REGION.south,REGION.east,REGION.north],minzoom:6,maxzoom:15,attribution:'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>'},
  [routeSource]:{type:"geojson",data:routeGeometry([])},[markerSource]:{type:"geojson",data:markerGeometry([])}
 },layers:[
  {id:"background",type:"background",paint:{"background-color":"#F2F4F0"}},
  {id:"green",type:"fill",source:"regional","source-layer":"green",paint:{"fill-color":"#D7E9D5"}},
  {id:"water",type:"fill",source:"regional","source-layer":"water",paint:{"fill-color":"#A9D7E8"}},
  {id:"waterway",type:"line",source:"regional","source-layer":"waterway",paint:{"line-color":"#88BCD2","line-width":1.4}},
  {id:"buildings",type:"fill",source:"regional","source-layer":"buildings",minzoom:15,paint:{"fill-color":"#E4E3DF","fill-opacity":0.55}},
  {id:"roads-outline",type:"line",source:"regional","source-layer":"roads",layout:{"line-cap":"round","line-join":"round"},paint:{"line-color":"#C2BDB6","line-width":["interpolate",["linear"],["zoom"],8,1.1,12,2.4,15,6.5,18,16]}},
  {id:"roads",type:"line",source:"regional","source-layer":"roads",layout:{"line-cap":"round","line-join":"round"},paint:{"line-color":["match",["get","class"],["motorway","trunk","primary","motorway_link","trunk_link","primary_link"],"#F5D19A",["secondary","secondary_link","tertiary","tertiary_link"],"#FFF3D8","track","#ECE4D2","#FFFFFF"],"line-width":["interpolate",["linear"],["zoom"],8,0.7,12,1.6,15,4.8,18,13]}},
  // Existing tiles contain footprints but no verified heights. Symbolic relief
  // is deliberately small, opt-in, and identified as illustrative in the UI.
  {id:"apois-buildings-relief",type:"fill-extrusion",source:"regional","source-layer":"buildings",minzoom:15,layout:{visibility:"none"},paint:{"fill-extrusion-color":"#D9D4CB","fill-extrusion-height":5,"fill-extrusion-base":0,"fill-extrusion-opacity":0.85}},
  // No glyph URL: MapLibre 5.13 rasterizes local glyphs with TinySDF.
  {id:"place-label",type:"symbol",source:"regional","source-layer":"places",minzoom:9,filter:["has","name"],layout:{"text-field":["get","name"],"text-font":["sans-serif"],"text-size":["interpolate",["linear"],["zoom"],9,11,15,15],"text-max-width":10},paint:{"text-color":"#34383C","text-halo-color":"#F2F4F0","text-halo-width":1.4}},
  {id:"road-label",type:"symbol",source:"regional","source-layer":"roads",minzoom:14,filter:["has","name"],layout:{"symbol-placement":"line","text-field":["get","name"],"text-font":["sans-serif"],"text-size":["interpolate",["linear"],["zoom"],13,10,17,13],"text-keep-upright":true,"symbol-spacing":420},paint:{"text-color":"#53575A","text-halo-color":"#FFFFFF","text-halo-width":1.3}},
  {id:"apois-route-halo",type:"line",source:routeSource,layout:{"line-cap":"round","line-join":"round"},paint:{"line-color":"#FFFFFF","line-width":["interpolate",["linear"],["zoom"],7,6,12,9,17,12]}},
  {id:"apois-route-line",type:"line",source:routeSource,layout:{"line-cap":"round","line-join":"round"},paint:{"line-color":"#D91C28","line-width":["interpolate",["linear"],["zoom"],7,3.5,12,5.5,17,8]}},
  {id:"apois-map-points",type:"circle",source:markerSource,paint:{"circle-radius":["match",["get","kind"],"driver",10,"nearby",5,"demand",9,8],"circle-color":["match",["get","kind"],"pickup","#2563EB","destination","#E51B23","driver",["case",["boolean",["get","online"],false],"#E51B23","#94A3B8"],"nearby","#16A34A","demand","#B91C1C","#E51B23"],"circle-stroke-width":2,"circle-stroke-color":"#FFFFFF"}},
  {id:"apois-endpoint-labels",type:"symbol",source:markerSource,filter:["in",["get","kind"],["literal",["pickup","destination"]]],layout:{"text-field":["match",["get","kind"],"pickup","A","B"],"text-font":["sans-serif"],"text-size":10,"text-allow-overlap":true},paint:{"text-color":"#FFFFFF"}},
  {id:"apois-stop-labels",type:"symbol",source:markerSource,filter:["==",["get","kind"],"stop"],layout:{"text-field":["get","order"],"text-font":["sans-serif"],"text-size":10,"text-allow-overlap":true},paint:{"text-color":"#FFFFFF"}},
  {id:"apois-driver-heading",type:"symbol",source:markerSource,filter:["==",["get","kind"],"driver"],layout:{"text-field":"▲","text-font":["sans-serif"],"text-size":12,"text-rotate":["get","heading"],"text-rotation-alignment":"map","text-allow-overlap":true},paint:{"text-color":"#FFFFFF"}}
 ]};
}
type Props={
 center?:RegionalPoint|null;zoom?:number;markers?:readonly RegionalMarker[];route?:readonly RegionalPoint[];
 isStatic?:boolean;selectionMode?:boolean;selectionOrigin?:RegionalPoint|null;allowPerspective?:boolean;recoverOnReconnect?:boolean;
 onSelectionCenterChange?:(p:RegionalPoint|null)=>void;onMapChange?:(m:LibreMap|null)=>void;
};
async function currentSession(){
 if(!adminMapsEnabled())return null;
 const {data,error}=await supabase.auth.getSession();
 return error||!validAdminSession(data.session)?null:data.session;
}
/** Provider surface only. No ride mutation or production JWT forwarding. */
export function RegionalMapSurface(props:Props){
 const hostRef=useRef<HTMLDivElement>(null),ref=useRef<LibreMap|null>(null);
 const latest=useRef(props);latest.current=props;
 const [account,setAccount]=useState<string|null>(null),[attempt,setAttempt]=useState(0);
 const [perspective,setPerspective]=useState(false);
 const appliedPerspective=useRef<LibreMap|null>(null);
 const [loaded,setLoaded]=useState(false),[state,setState]=useState<"auth"|"loading"|"ready"|"empty"|"error">("auth");
 const [diagnosticCodes,setDiagnosticCodes]=useState<readonly string[]>([]);
 // Reuse the same authenticated initialization and cleanup as manual retry.
 const recoveryState=useRef(state);recoveryState.current=state;
 useEffect(()=>{
  if(!props.recoverOnReconnect||!account)return;
  let wasOffline=navigator.onLine===false;
  const sync=()=>{
   if(navigator.onLine===false){wasOffline=true;return;}
   if(!wasOffline)return;
   wasOffline=false;
   if(recoveryState.current==="error"||recoveryState.current==="loading"||recoveryState.current==="empty")setAttempt(n=>n+1);
  };
  window.addEventListener("offline",sync);window.addEventListener("online",sync);
  document.addEventListener("visibilitychange",sync);sync();
  return()=>{window.removeEventListener("offline",sync);window.removeEventListener("online",sync);document.removeEventListener("visibilitychange",sync);};
 },[account,props.recoverOnReconnect]);
 useEffect(()=>{
  if(!adminMapsEnabled()){setAccount(null);return;}
  let live=true,epoch=0;
  const {data:{subscription}}=supabase.auth.onAuthStateChange((_event,s)=>{
   epoch++;if(live)setAccount(validAdminSession(s)?s.user.id:null);
  });
  const e=epoch;
  void currentSession().then(s=>{if(live&&epoch===e)setAccount(s?.user.id??null);}).catch(()=>{if(live&&epoch===e)setAccount(null);});
  return()=>{live=false;subscription.unsubscribe();};
 },[]);
 useEffect(()=>{
  const host=hostRef.current;
  if(!host||!account){setDiagnosticCodes([]);setState("auth");setLoaded(false);return;}
  let alive=true,nonempty=false,gesture=false,disposed=false;
  const diagnostics=new Set<string>();
  const report=(code:string)=>{if(!alive||diagnostics.has(code)||diagnostics.size>=24)return;diagnostics.add(code);setDiagnosticCodes(Array.from(diagnostics));console.warn("[APOIS_MAP]",code);};
  const category=(e:unknown)=>{const m=e instanceof Error?e.message:"";return /^hml_(regional_(invalid_range_response|version_changed|truncated|oversized|busy|upstream_busy|timeout|queue_full|assets_unavailable|cancelled|redirect)|session_(required|changed))$/.test(m)||/^regional_(archive_contract|tile_denied|external_resource_denied|cancelled)$/.test(m)?m:"maplibre_or_archive_error";};
  let map:LibreMap|undefined,unregister:(()=>void)|undefined,observer:ResizeObserver|undefined,timeout:number|undefined;
  let removeCanvasListeners:(()=>void)|undefined;
  const source=createRegionalTileSource(createHmlRegionalAssets({origin:HML_ORIGIN,account,session:currentSession}));
  const publishSelection=(p:RegionalPoint|null)=>latest.current.onSelectionCenterChange?.(p);
  const cleanup=()=>{
   if(disposed)return;disposed=true;alive=false;
   if(timeout!==undefined)window.clearTimeout(timeout);
   observer?.disconnect();removeCanvasListeners?.();latest.current.onMapChange?.(null);publishSelection(null);
   source.dispose();map?.remove();map=undefined;ref.current=null;unregister?.();
  };
  setDiagnosticCodes([]);setLoaded(false);setState("loading");publishSelection(null);
  // Bound the whole initialization, including module imports and the first archive read.
  timeout=window.setTimeout(()=>{if(alive){report("initial_render_timeout");setState("error");publishSelection(null);}},30000);
  void(async()=>{
   report("renderer_import");
   const [{default:lib},{PMTiles}]=await Promise.all([import("maplibre-gl"),import("pmtiles")]);
   if(!alive)return;
   report("archive_header_request");
   const archive=new PMTiles(source),header=await archive.getHeader();
   if(!alive)return;
   if(header.tileType!==1||header.minZoom!==6||header.maxZoom!==15)throw Error("regional_archive_contract");
   report("archive_header_valid");
   const owner=register(lib,{archive,alive:()=>alive,markTile:()=>{nonempty=true;report("vector_tile_received");}});
   unregister=owner.dispose;
   const p=latest.current,initial=isRegionalPoint(p.center)?p.center:REGIONAL_DEFAULT_CENTER;
   map=new lib.Map({container:host,style:makeStyle(owner.id),center:lngLat(initial),
    zoom:Math.max(6,Math.min(17,p.zoom??(isRegionalPoint(p.center)?15:11))),minZoom:6,maxZoom:17,
    maxBounds:[[REGION.west,REGION.south],[REGION.east,REGION.north]],attributionControl:{compact:true},
    renderWorldCopies:false,dragRotate:false,pitchWithRotate:false,maxTileCacheSize:48,
    transformRequest:url=>{if(!url.startsWith(protocol+"://"+owner.id+"/"))throw Error("regional_external_resource_denied");return {url};}});
   ref.current=map;
   report("map_created");
   const canvas=map.getCanvas(),canvasContainer=map.getCanvasContainer();
   const checkLayout=()=>{if(!alive||!map)return;const h=host.getBoundingClientRect(),c=canvas.getBoundingClientRect();if(h.width<1||h.height<1||c.width<1||c.height<1){report("map_zero_size");return;}report("map_layout_valid");};
   const pointer=()=>report("map_pointer_received");
   const lost=()=>{if(alive){report("webgl_context_lost");setState("error");publishSelection(null);}};
   const restored=()=>{if(alive){report("webgl_context_restored");map?.resize();map?.triggerRepaint();}};
   canvasContainer.addEventListener("pointerdown",pointer,{passive:true,capture:true});
   canvas.addEventListener("webglcontextlost",lost);canvas.addEventListener("webglcontextrestored",restored);
   removeCanvasListeners=()=>{canvasContainer.removeEventListener("pointerdown",pointer,true);canvas.removeEventListener("webglcontextlost",lost);canvas.removeEventListener("webglcontextrestored",restored);};
   observer=new ResizeObserver(()=>{if(alive){map?.resize();checkLayout();}});observer.observe(host);checkLayout();
   map.on("movestart",e=>{if(e.originalEvent)gesture=true;if(latest.current.selectionMode)publishSelection(null);});
   map.on("error",e=>{
    if(!alive||/abort|cancelled/i.test(e.error?.message??""))return;
    report(category(e.error));setState("error");publishSelection(null);
   });
   map.once("load",()=>{if(alive&&map){checkLayout();report("map_load");setLoaded(true);latest.current.onMapChange?.(map);}});
   map.on("idle",()=>{
    if(!alive||!map||!map.isStyleLoaded())return;
    checkLayout();
    const bounds=map.getCanvas().getBoundingClientRect();
    if(bounds.width<1||bounds.height<1){report("map_zero_size");return;}
    let visible=false;
    try{visible=nonempty&&map.queryRenderedFeatures({layers:baseLayers}).length>0;}catch{report("map_feature_query_failed");setState("error");publishSelection(null);return;}
    if(timeout!==undefined){window.clearTimeout(timeout);timeout=undefined;}
    report(visible?"visible_features":"no_visible_features");
    setState(visible?"ready":"empty");
    if(latest.current.selectionMode){
     const c=map.getCenter(),point={lat:c.lat,lng:c.lng};
     publishSelection(visible&&(gesture||isRegionalPoint(latest.current.selectionOrigin))&&isRegionalPoint(point)?point:null);
    }
   });
  })().catch(e=>{if(alive){report(category(e));cleanup();setLoaded(false);setState("error");}});
  return()=>{cleanup();host.replaceChildren();};
 },[account,attempt]);
 useEffect(()=>{
  const map=ref.current;if(!loaded||!map)return;
  (map.getSource(markerSource) as GeoJSONSource|undefined)?.setData(markerGeometry(props.markers));
  (map.getSource(routeSource) as GeoJSONSource|undefined)?.setData(routeGeometry(props.route));
 },[loaded,props.markers,props.route]);
 useEffect(()=>{
  const map=ref.current;if(!map||!loaded)return;
  if(props.isStatic){map.dragPan.disable();map.scrollZoom.disable();map.doubleClickZoom.disable();map.touchZoomRotate.disable();map.boxZoom.disable();map.keyboard.disable();}
  else{map.dragPan.enable();map.scrollZoom.enable();map.doubleClickZoom.enable();map.touchZoomRotate.enable();map.boxZoom.enable();map.keyboard.enable();}
  const rotate=perspective&&props.allowPerspective&&!props.selectionMode&&!props.isStatic;
  if(rotate){map.dragRotate.enable();map.touchZoomRotate.enableRotation();}
  else{map.dragRotate.disable();map.touchZoomRotate.disableRotation();}
 },[loaded,props.isStatic,perspective,props.allowPerspective,props.selectionMode]);
 // APOIS_MAP_PREMIUM_RELIEF_V1 — no terrain, remote sprites or external tiles.
 useEffect(()=>{
  const map=ref.current;if(!loaded||!map)return;
  const enabled=perspective&&props.allowPerspective&&!props.selectionMode&&!props.isStatic;
  if(enabled){
   map.setLayoutProperty("apois-buildings-relief","visibility","visible");
   map.easeTo({pitch:50,duration:350});
   appliedPerspective.current=map;
  }else if(appliedPerspective.current===map){
   map.setLayoutProperty("apois-buildings-relief","visibility","none");
   map.easeTo({pitch:0,bearing:0,duration:300});
   appliedPerspective.current=null;
  }
  if(!props.allowPerspective&&perspective)setPerspective(false);
 },[loaded,perspective,props.allowPerspective,props.selectionMode,props.isStatic]);
 return <div className="relative h-full min-h-0 w-full overflow-hidden bg-[#F2F4F0]" style={{position:"relative",width:"100%",height:"100%",minHeight:0,overflow:"hidden"}} data-apois-regional-provider="maplibre-pmtiles">
  <div ref={hostRef} className="absolute inset-0" style={{position:"absolute",inset:0,width:"100%",height:"100%"}} aria-label="Mapa APOIS"/>
  {state==="ready"&&props.allowPerspective&&!props.selectionMode&&!props.isStatic&&<button type="button" aria-label={perspective?"Voltar ao mapa 2D":"Ativar perspectiva 3D ilustrativa"} aria-pressed={perspective} onClick={()=>setPerspective(v=>!v)}
    className="absolute left-3 top-[34%] z-10 rounded-full border border-[#E2E4E8] bg-white px-3 py-2 text-xs font-bold text-[#30343B] shadow-md">{perspective?"2D":"3D"}</button>}
  {state!=="ready"&&<div role={state==="error"?"alert":"status"} data-apois-map-state={state}
    style={{position:"absolute",left:12,right:12,top:"40%",transform:"translateY(-50%)",zIndex:20}}
    className="rounded-[20px] border border-[#E2E4E8] bg-white/95 p-3 text-center text-sm font-semibold text-[#111827] shadow-lg">
    {state==="loading"?"Carregando mapa…":state==="auth"?"Mapa administrativo exige sessão válida com MFA.":state==="empty"?"Nenhuma feição cartográfica visível nesta área. Mova ou aproxime o mapa.":"Não foi possível carregar os dados do mapa."}
    <div hidden aria-hidden="true" data-apois-map-diagnostic="v1" data-apois-map-codes={diagnosticCodes.join(" · ")||"initialization_pending"}/>
    {(state==="error"||state==="empty")&&<button type="button" onClick={()=>setAttempt(n=>n+1)} className="mx-auto mt-2 block min-h-11 rounded-xl bg-[#E51B23] px-4 font-bold text-white">{state==="empty"?"Recarregar mapa":"Tentar novamente"}</button>}
   </div>}
  {state==="ready"&&<div hidden aria-hidden="true" data-apois-map-state="ready" data-apois-map-diagnostic="v1" data-apois-map-codes={diagnosticCodes.join(" · ")}/>}
  {props.center&&!isRegionalPoint(props.center)&&<div role="status" className="absolute inset-x-3 top-[28%] z-10 rounded-xl bg-white/95 px-3 py-2 text-center text-xs font-semibold text-[#374151] shadow">Localização fora da cobertura cartográfica de teste.</div>}
 </div>;
}
export function clearRegionalRoute(map:LibreMap|null){(map?.getSource(routeSource) as GeoJSONSource|undefined)?.setData(routeGeometry([]));}
