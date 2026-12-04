// Shared cartographic data contract; never generate a straight-line trip or replace GPS.
export type RegionalPoint = {lat:number;lng:number};
export type RegionalMarkerKind = "pickup" | "destination" | "stop" | "driver" | "nearby" | "demand";
export type RegionalMarker = RegionalPoint & {kind:RegionalMarkerKind;heading?:number;level?:string;order?:number;online?:boolean};
export const REGION = {west:-46.8,south:-18.6,east:-34.5,north:-1} as const;
export const REGIONAL_DEFAULT_CENTER:RegionalPoint = {lat:-9.3891,lng:-40.5031};
export const isRegionalPoint=(p:RegionalPoint|null|undefined):p is RegionalPoint=>!!p&&Number.isFinite(p.lat)&&Number.isFinite(p.lng)&&p.lat>=REGION.south&&p.lat<=REGION.north&&p.lng>=REGION.west&&p.lng<=REGION.east;
export const lngLat=(p:RegionalPoint):[number,number]=>[p.lng,p.lat];
const kinds=new Set<RegionalMarkerKind>(["pickup","destination","stop","driver","nearby","demand"]);
export function routeGeometry(points:readonly RegionalPoint[]|null|undefined) {
  // Invalid point anywhere invalidates the whole line, never bridge gaps.
  const valid=!!points&&points.length>=2&&points.length<=20000&&points.every(isRegionalPoint);
  return {type:"FeatureCollection" as const,features:valid?[{type:"Feature" as const,properties:{},geometry:{type:"LineString" as const,coordinates:points.map(lngLat)}}]:[]};
}
export function markerGeometry(markers:readonly RegionalMarker[]|null|undefined) {
  const safe=(markers??[]).slice(0,256).filter(p=>isRegionalPoint(p)&&kinds.has(p.kind));
  return {type:"FeatureCollection" as const,features:safe.map(p=>({
    type:"Feature" as const,
    properties:{kind:p.kind,online:p.online===true,heading:typeof p.heading==="number"&&Number.isFinite(p.heading)?((p.heading%360)+360)%360:0,
      order:typeof p.order==="number"&&Number.isInteger(p.order)&&p.order>=1&&p.order<=3?String(p.order):"",
      level:p.level==="muito_alta"?"muito_alta":p.level==="alta"?"alta":"normal"},
    geometry:{type:"Point" as const,coordinates:lngLat(p)}
  }))};
}
export function regionalBounds(points:readonly (RegionalPoint|null|undefined)[]):[[number,number],[number,number]]|null {
  const valid=points.filter(isRegionalPoint);if(valid.length===0)return null;
  let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
  for(const p of valid){west=Math.min(west,p.lng);east=Math.max(east,p.lng);south=Math.min(south,p.lat);north=Math.max(north,p.lat);}
  return [[west,south],[east,north]];
}
export function boundedPadding(width:number,height:number,requested:{top:number;right:number;bottom:number;left:number}){
  // Camera fits must not reserve more room than the WebView actually has.
  const w=Number.isFinite(width)?Math.max(0,width):0,h=Number.isFinite(height)?Math.max(0,height):0;
  const scale=(a:number,b:number,space:number)=>{
    a=Number.isFinite(a)?Math.max(0,a):0;b=Number.isFinite(b)?Math.max(0,b):0;
    const ratio=Math.min(1,Math.max(0,space-80)/Math.max(1,a+b));return [Math.round(a*ratio),Math.round(b*ratio)] as const;
  };
  const [left,right]=scale(requested.left,requested.right,w),[top,bottom]=scale(requested.top,requested.bottom,h);
  return {top,right,bottom,left};
}
