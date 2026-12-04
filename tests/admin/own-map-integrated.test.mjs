import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const map=read('src/routes/admin.mapa.tsx'),nav=read('src/components/admin/AdminSidebar.tsx'),guard=read('src/components/AdminGuard.tsx'),session=read('src/components/admin/maps/admin-map-session.ts'),own=read('src/components/admin/maps/AdminOwnMap.tsx');
test('map menu and content enforce existing operations read, guard retains MFA',()=>{
 assert.match(nav,/to: "\/admin\/mapa", label: "Mapa ao vivo", icon: MapPin, permission: "operations.read"/);
 assert.match(map,/<AdminLayout[^\n]+<AdminLiveMapContent \/><\/AdminLayout>/);
 assert.match(map,/hasAdminPermission\(access, "operations.read"\)/);
 assert.match(map,/if \(!canRead \|\| !live.current \|\| inFlight.current \|\| !navigator.onLine\) return/);
 assert.match(guard,/assurance.currentLevel !== "aal2"/);
 assert.match(guard,/permissionSet.has\(routePermission.permission\)/);
});
test('no stale/partial GPS or prior request from disconnected snapshot',()=>{
 assert.match(map,/result.count!==\(result.data\?\?\[\]\).length/);
 assert.match(map,/freshPosition\(row.last_location_at,clock\)/);
 assert.match(map,/if\(!navigator.onLine\)\{requestRef.current\+=1;inFlight.current=false;setSnapshotAt\(null\)/);
 assert.match(map,/if \(requestId !== requestRef.current\) return/);
 assert.doesNotMatch(map,/\.select\([^)]*driver_latitude|MovviMap|@react-google-maps/);
});
test('own renderer remains off by default and no legacy fallback on all 3 routes',()=>{
 assert.match(session,/VITE_APOIS_ADMIN_OWN_MAPS_HML.*==="true"/);
 assert.match(session,/c.aal==="aal2"/);
 assert.match(own,/if\(!adminMapsEnabled\(\)\)/);
 for(const route of ['dashboard','operacoes','mapa']){
 const s=read('src/routes/admin.'+route+'.tsx');
 assert.match(s,/AdminOwnMap/);assert.doesNotMatch(s,/MovviMap|@react-google-maps/);
 }
});
