import {readFileSync,writeFileSync,mkdirSync,copyFileSync,realpathSync} from "node:fs";
import {resolve,dirname} from "node:path";import {fileURLToPath} from "node:url";import {createHash} from "node:crypto";import assert from "node:assert/strict";
const here=dirname(fileURLToPath(import.meta.url)),root=realpathSync(process.argv[2]);
assert.ok(root.endsWith("/admin-cartography-review-workspace")&&root!==realpathSync(resolve(here,"../..")));
const expected={"ops":"673bcccfd5864f7c055faf93cd32622c1d9063ec","dash":"420075fb54c266deaaf00fc72cc709564d0a25eb","map":"65594d41a9b9a90927201e79afdbf59fcbc32486"};
const hash=s=>createHash("sha1").update("blob "+s.length+"\0").update(s).digest("hex");
for(const [file,key] of [["admin.operacoes","ops"],["admin.dashboard","dash"],["admin.mapa","map"]]){const path=resolve(root,"src/routes",file+".tsx");assert.equal(hash(readFileSync(path)),expected[key],"Admin source drift");copyFileSync(resolve(here,file+".candidate.tsx"),path);}
const dest=resolve(root,"src/components/admin/maps");mkdirSync(dest,{recursive:true});
for(const file of ["RegionalMapSurface.tsx","regional-map-model.ts","admin-map-session.ts","admin-map-assets.ts","admin-map-tiles.ts","admin-map-model.ts","AdminOwnMap.tsx"])copyFileSync(resolve(here,file),resolve(dest,file));
const pkgPath=resolve(root,"package.json"),pkg=JSON.parse(readFileSync(pkgPath,"utf8"));assert.ok(!pkg.dependencies["maplibre-gl"]&&!pkg.dependencies.pmtiles);pkg.dependencies["maplibre-gl"]="5.13.0";pkg.dependencies.pmtiles="4.5.0";writeFileSync(pkgPath,JSON.stringify(pkg,null,2)+"\n");
console.log("ADMIN_OWN_MAP_DISPOSABLE_OVERLAY_APPLIED_NO_DEPLOY");
