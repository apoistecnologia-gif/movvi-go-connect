import {isRegionalPoint,type RegionalPoint} from "./regional-map-model.ts";
export function safeMapPoint(lat:unknown,lng:unknown):RegionalPoint|null{
 if(typeof lat!=="number"||typeof lng!=="number")return null;const p={lat,lng};return isRegionalPoint(p)?p:null;
}
const metres=(a:RegionalPoint,b:RegionalPoint)=>Math.hypot((a.lat-b.lat)*111320,(a.lng-b.lng)*111320*Math.cos((a.lat+b.lat)*Math.PI/360));
/** Stored precision 5 geometry; no fallback. 250m is a provisional presentation guard. */
export function recordedRoute(raw:unknown,origin:RegionalPoint|null,destination:RegionalPoint|null):RegionalPoint[]{
 if(!origin||!destination||typeof raw!=="string"||raw.length<4||raw.length>300000)return [];
 const encoded=raw;let i=0,lat=0,lng=0;const out:RegionalPoint[]=[];
 function next(){let n=0,factor=1;for(let j=0;j<7;j++){if(i>=encoded.length)throw Error("truncated");const b=encoded.charCodeAt(i++)-63;if(b<0||b>63)throw Error("encoding");n+=(b%32)*factor;if(b<32)return n%2?-(n+1)/2:n/2;factor*=32;}throw Error("overflow");}
 try{while(i<encoded.length){lat+=next();lng+=next();const p=safeMapPoint(lat/1e5,lng/1e5);if(!p||out.length>=20000)return [];out.push(p);}}catch{return [];}
 const first=out[0],last=out.at(-1);return out.length>=2&&first&&last&&metres(first,origin)<=250&&metres(last,destination)<=250?out:[];
}
export function freshPosition(stamp:unknown,now:number,maxAge=60000){const t=typeof stamp==="string"?Date.parse(stamp):NaN;return Number.isFinite(t)&&Number.isFinite(now)&&now-t>=0&&now-t<=maxAge;}
