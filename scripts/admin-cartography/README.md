# Admin own map candidate — 04/12/2026
Review-only; not imported by deployed Admin or normal branch routes. Disposable composition pins b092f457a31513231f31dbb7d1b7a4571b41e1c4. Renderer/model derived from Superapp c37c4aa99905bc7c7dbca2c4f9784b9d8ecb011c; range transport/queue from passenger 81ba01c1fc82f40b7129cd22c4c66c2ab725655b. MapLibre 5.13.0/PMTiles 4.5.0. Fixed admin path, original Auth/AAL2, exact official origin and explicit HML flag; no Google fallback in candidate routes. No normal lockfile change. Gateway candidate is not activated. Stored geometry is a planned route, not travel trace; no route requests from admin. 250m endpoint consistency is provisional display policy. Need browser, authorization/CORS, quota, performance and lockfile activation review before deployment.

## Integration gate 04/12
The HML workflow validates the exact source revision and regenerates the real Bun lockfile in isolation, then applies only the tested patch in a separate job using fast-forward push and a HEAD check. Includes admin.mapa with operations.read, GPS freshness and no synthetic route; the legacy route remains blocked by AdminGuard until a separate menu/authorization decision. Flag remains false. No deploy or live credentials.

## After integration b5b2733
Normal HML source is authoritative now; the overlay is historical and must not be reapplied. CI validates frozen committed bun.lock, the integrated routes and guards directly, with no write permission. Map menu reuses operations.read; tile feature remains off pending activation. No new database privileges.
