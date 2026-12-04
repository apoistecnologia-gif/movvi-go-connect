import {useEffect,useRef,useState} from "react";
import type {Map as LibreMap} from "maplibre-gl";
import {RegionalMapSurface} from "./RegionalMapSurface";
import {adminMapsEnabled} from "./admin-map-session";
import {regionalBounds,boundedPadding,isRegionalPoint,type RegionalMarker,type RegionalPoint} from "./regional-map-model";
export type {RegionalMarker};
export function AdminOwnMap({markers,route=[],focusKey="overview"}:{markers:readonly RegionalMarker[];route?:readonly RegionalPoint[];focusKey?:string}){
 const [map,setMap]=useState<LibreMap|null>(null);const focused=useRef<{map:LibreMap;key:string}|null>(null);
 const valid=markers.filter(isRegionalPoint),safe=valid.slice(0,256);
 useEffect(()=>{if(!map||!safe.length||focused.current?.map===map&&focused.current.key===focusKey)return;
 const endpoints=focusKey==="overview"?safe:safe.filter(m=>m.kind==="pickup"||m.kind==="destination");
 const bounds=regionalBounds([...endpoints,...route]);if(!bounds)return;const el=map.getContainer();if(el.clientWidth<1||el.clientHeight<1)return;
 map.fitBounds(bounds,{padding:boundedPadding(el.clientWidth,el.clientHeight,{top:42,right:42,bottom:42,left:42}),maxZoom:15,duration:350});focused.current={map,key:focusKey};
 },[map,focusKey,safe,route]);
 if(!adminMapsEnabled())return <div className="grid h-full place-items-center p-6 text-center text-sm" role="status">Cartografia própria administrativa aguardando autorização HML do gateway. Nenhum serviço externo será acionado.</div>;
 return <div className="flex h-full min-h-0 flex-col"><div className="min-h-0 flex-1"><RegionalMapSurface center={safe[0]??null} zoom={12} markers={safe} route={route} recoverOnReconnect onMapChange={setMap}/></div>
 <p className="px-3 py-2 text-xs text-muted-foreground">Verde: GPS recente · vermelho: em corrida ou alerta SOS · A/B: origem/destino. {valid.length!==markers.length?"Há pontos fora da cobertura visual. ":""}{valid.length>256?"Exibindo até 256 pontos. ":""}{route.length>1?"Trajeto planejado registrado; não representa o percurso realizado.":""}</p></div>;
}
