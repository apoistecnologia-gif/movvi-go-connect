export const HML_ORIGIN="https://cartografia-hml.apoisbrasil.com.br";
const ADMIN_ORIGIN="https://admin-corridas.apoisbrasil.com.br",BACKEND="https://tbbzkrfupmqdywnzgnms.supabase.co";
export const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
export function adminMapsEnabled(){return import.meta.env["VITE_APOIS_ADMIN_OWN_MAPS_HML"]==="true"&&import.meta.env["VITE_SUPABASE_URL"]===BACKEND&&typeof window!=="undefined"&&window.location.origin===ADMIN_ORIGIN;}
type Session={access_token:string;user:{id:string}};
export function validAdminSession(s:Session|null):s is Session{
 if(!adminMapsEnabled()||!s||!uuid(s.user.id)||s.access_token.length>4096||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(s.access_token))return false;
 try{const raw=s.access_token.split(".")[1];if(!raw)return false;const p=raw.replaceAll("-","+").replaceAll("_","/");const c=JSON.parse(atob(p.padEnd(Math.ceil(p.length/4)*4,"=")));
 return c.iss===BACKEND+"/auth/v1"&&c.sub===s.user.id&&c.role==="authenticated"&&c.aal==="aal2"&&c.is_anonymous!==true&&uuid(c.session_id)&&Number.isSafeInteger(c.exp)&&c.exp>Date.now()/1000;
 }catch{return false;}
}
