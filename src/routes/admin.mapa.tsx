import { createFileRoute } from "@tanstack/react-router";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { AdminOwnMap, type RegionalMarker } from "@/components/admin/maps/AdminOwnMap";
import { freshPosition, safeMapPoint, recordedRoute } from "@/components/admin/maps/admin-map-model";
import { VerifiedAdminAccessContext, hasAdminPermission } from "@/lib/adminAccess";
import { MapPin, Radio, RefreshCw } from "lucide-react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { supabase } from "@/integrations/supabase/client";
import { DSBadge, DSButton, DSCard, DSCardContent, EmptyState, Loading } from "@/design-system";

type DriverPresence = {
  id: string;
  name: string | null;
  category: string | null;
  current_lat: number | null;
  current_lng: number | null;
  current_heading: number | null;
  last_location_at: string | null;
  is_online: boolean;
  approval_status: string;
};

type ActiveRide = {
  id: string;
  driver_id: string | null;
  status: string;
  origin_name: string;
  destination_name: string;
  origin_lat: number | null;
  origin_lng: number | null;
  destination_lat: number | null;
  destination_lng: number | null;
  encoded_polyline: string | null;
};

export const Route = createFileRoute("/admin/mapa")({
  head: () => ({ meta: [{ title: "Mapa ao vivo — Admin APOIS" }] }),
  component: AdminLiveMapPage,
});

const ACTIVE_STATUSES = [
  "procurar_motorista",
  "motorista_a_caminho",
  "motorista_chegou",
  "em_viagem",
];

function cleanText(value: unknown, fallback = "") {
  const text = String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 180);
  return text || fallback;
}

function validCoordinate(lat: unknown, lng: unknown) {
  if (typeof lat !== "number" || typeof lng !== "number") return false;
  const latitude = lat;
  const longitude = lng;
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function validDate(value: unknown) {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function rideStatusLabel(value: unknown) {
  const status = cleanText(value).toLowerCase();
  if (status === "procurar_motorista") return "Buscando motorista";
  if (status === "motorista_a_caminho") return "Motorista a caminho";
  if (status === "motorista_chegou") return "Motorista chegou";
  if (status === "em_viagem") return "Em viagem";
  return cleanText(value, "Status não informado").replace(/_/g, " ");
}

function AdminLiveMapPage() {
  return <AdminLayout title="Mapa ao vivo" description="Presença e corridas ativas a partir das entidades canônicas"><AdminLiveMapContent /></AdminLayout>;
}

function AdminLiveMapContent() {
  const access = useContext(VerifiedAdminAccessContext);
  const canRead = hasAdminPermission(access, "operations.read");
  const [clock,setClock] = useState(() => Date.now());
  const [snapshotAt,setSnapshotAt] = useState<number|null>(null);
  const [network,setNetwork] = useState(() => typeof navigator !== "undefined" && navigator.onLine);
  const [selectedRideId,setSelectedRideId] = useState("");
  const [search,setSearch] = useState("");
  const live = useRef(false);
  const inFlight = useRef(false);
  const [drivers, setDrivers] = useState<DriverPresence[]>([]);
  const [rides, setRides] = useState<ActiveRide[]>([]);
  const [loading, setLoading] = useState(() => typeof navigator !== "undefined" && navigator.onLine);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const refreshTimerRef = useRef<number | null>(null);

  async function load() {
    if (!canRead || !live.current || inFlight.current || !navigator.onLine) return;
    inFlight.current = true;
    const requestId = ++requestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [driverResult, rideResult] = await Promise.all([
        supabase
          .from("drivers")
          .select(
            "id,name,category,current_lat,current_lng,current_heading,last_location_at,is_online,approval_status", {count:"exact"},
          )
          .eq("is_online", true)
          .not("current_lat", "is", null)
          .not("current_lng", "is", null)
          .limit(500),
        supabase
          .from("rides")
          .select(
            "id,driver_id,status,origin_name,destination_name,origin_lat,origin_lng,destination_lat,destination_lng,encoded_polyline", {count:"exact"},
          )
          .in("status", ACTIVE_STATUSES as never[])
          .limit(500),
      ]);
      if (requestId !== requestRef.current) return;
      if (driverResult.error) throw driverResult.error;
      if (rideResult.error) throw rideResult.error;
      for (const result of [driverResult,rideResult]) if(typeof result.count!=="number" || result.count!==(result.data??[]).length) throw new Error("map_snapshot_incomplete");

      const nextDrivers = ((driverResult.data ?? []) as DriverPresence[])
        .filter((row) => cleanText(row.id) && row.is_online === true && validCoordinate(row.current_lat, row.current_lng))
        .map((row) => ({
          ...row,
          id: cleanText(row.id),
          name: cleanText(row.name) || null,
          category: cleanText(row.category) || null,
          current_lat: Number(row.current_lat),
          current_lng: Number(row.current_lng),
          current_heading: typeof row.current_heading === "number" && Number.isFinite(row.current_heading)
            ? ((Number(row.current_heading) % 360) + 360) % 360
            : null,
          last_location_at: validDate(row.last_location_at)?.toISOString() ?? null,
        }));

      const nextRides = ((rideResult.data ?? []) as ActiveRide[])
        .filter((row) => cleanText(row.id) && ACTIVE_STATUSES.includes(cleanText(row.status)))
        .map((row) => ({
          ...row,
          id: cleanText(row.id),
          driver_id: cleanText(row.driver_id) || null,
          status: cleanText(row.status),
          origin_name: cleanText(row.origin_name, "Origem não informada"),
          destination_name: cleanText(row.destination_name, "Destino não informado"),

        }));

      setDrivers(nextDrivers);
      setRides(nextRides);
      const now = Date.now();setSnapshotAt(now);setClock(now);
    } catch (error) {
      if (requestId !== requestRef.current) return;
      setDrivers([]);
      setRides([]);setSnapshotAt(null);
      setLoadError("Não foi possível carregar o mapa operacional agora. Tente novamente.");
      if (import.meta.env.DEV) console.warn("[APOIS Admin] falha no mapa operacional", error);
    } finally {
      if (requestId === requestRef.current) { inFlight.current=false; setLoading(false); }
    }
  }

  useEffect(() => {
    if (!canRead) {setDrivers([]);setRides([]);setSnapshotAt(null);setLoading(false);return;}
    live.current=true;void load();
    const scheduleRefresh = () => {
      if (refreshTimerRef.current != null) window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = window.setTimeout(() => void load(), 300);
    };
    const channel = supabase
      .channel("admin-live-map-canonical")
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "drivers" },
        scheduleRefresh,
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "rides" }, scheduleRefresh)
      .subscribe(status => { if (status === "SUBSCRIBED") scheduleRefresh(); });
    const connection = () => { setClock(Date.now());setNetwork(navigator.onLine);if(!navigator.onLine){requestRef.current+=1;inFlight.current=false;setSnapshotAt(null);setLoading(false);return;}if(document.visibilityState==="visible")scheduleRefresh(); };
    const timer=window.setInterval(connection,15000);
    document.addEventListener("visibilitychange",connection);
    window.addEventListener("online",connection);window.addEventListener("offline",connection);
    return () => {
      live.current=false;inFlight.current=false;requestRef.current += 1;
      if (refreshTimerRef.current != null) window.clearTimeout(refreshTimerRef.current);
      window.clearInterval(timer);document.removeEventListener("visibilitychange", connection);
      window.removeEventListener("online",connection);window.removeEventListener("offline",connection);
      void supabase.removeChannel(channel);
    };
  }, [canRead]);

  const snapshotCurrent=canRead&&network&&!loadError&&snapshotAt!==null&&clock>=snapshotAt&&clock-snapshotAt<=45000;
  const recentDrivers = snapshotCurrent ? drivers.filter(row=>freshPosition(row.last_location_at,clock)) : [];
  const currentRides = snapshotCurrent ? rides : [];
  const filteredDrivers = recentDrivers.filter(row=>[row.name,row.category,row.id].some(v=>String(v??"").toLocaleLowerCase("pt-BR").includes(search.trim().toLocaleLowerCase("pt-BR"))));
  /* No ride driver_latitude fallback: the ride snapshot has no verified GPS timestamp. */
  const selectedRide = currentRides.find(row=>row.id===selectedRideId);
  const pickup=selectedRide?safeMapPoint(selectedRide.origin_lat,selectedRide.origin_lng):null;
  const destination=selectedRide?safeMapPoint(selectedRide.destination_lat,selectedRide.destination_lng):null;
  const geometry=selectedRide?recordedRoute(selectedRide.encoded_polyline,pickup,destination):[];
  const activeByDriver = useMemo(() => {
    const map = new Map<string, ActiveRide>();
    if(snapshotCurrent)for (const ride of rides) if (ride.driver_id) map.set(ride.driver_id, ride);
    return map;
  }, [rides,snapshotCurrent]);

  const visibleDrivers = filteredDrivers.slice(0, 50);
  const markers:RegionalMarker[]=[];
  if(pickup)markers.push({...pickup,kind:"pickup"});if(destination)markers.push({...destination,kind:"destination"});
  for(const driver of filteredDrivers){const point=safeMapPoint(driver.current_lat,driver.current_lng);if(point)markers.push({...point,kind:activeByDriver.has(driver.id)?"driver":"nearby",online:true});}
  if(!canRead)return <p role="alert">Módulo não autorizado.</p>;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <DSButton variant="outline" size="sm" onClick={()=>void load()} disabled={loading||!network} className="min-h-11 gap-2" aria-busy={loading}>
          <RefreshCw className={`h-4 w-4 ${loading?"animate-spin motion-reduce:animate-none":""}`} aria-hidden="true"/>
          {loading?"Atualizando…":"Atualizar"}
        </DSButton>
        <label className="grid gap-1 text-sm">Filtrar motoristas<input className="min-h-11 rounded border bg-background px-3" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Nome ou categoria"/></label>
        <label className="grid gap-1 text-sm">Corrida ativa<select className="min-h-11 max-w-full rounded border bg-background px-3" value={selectedRideId} onChange={e=>setSelectedRideId(e.target.value)}>
          <option value="">Visão geral</option>
          {currentRides.map(ride=><option key={ride.id} value={ride.id}>{ride.origin_name} → {ride.destination_name}</option>)}
        </select></label>
      </div>
      {!snapshotCurrent&&!loading&&!loadError?<p role="status" className="mb-3 text-sm text-muted-foreground">Posições temporariamente indisponíveis ou desatualizadas. Aguarde a reconexão.</p>:null}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Metric label="Online com GPS recente" value={recentDrivers.length} known={snapshotCurrent} />
        <Metric label="Corridas ativas" value={currentRides.length} known={snapshotCurrent} />
        <Metric label="Motoristas em corrida" value={activeByDriver.size} known={snapshotCurrent} />
      </div>

      {loading && !snapshotCurrent ? (
        <div aria-live="polite"><Loading label="Carregando posições..." /></div>
      ) : loadError ? (
        <DSCard className="border-destructive/30 bg-destructive/5">
          <DSCardContent className="space-y-3 p-4" role="alert">
            <p className="text-sm font-medium text-destructive">{loadError}</p>
            <DSButton variant="outline" className="min-h-11 gap-2" onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" /> Tentar novamente
            </DSButton>
          </DSCardContent>
        </DSCard>
      ) : !markers.length ? (
        <EmptyState
          icon={MapPin}
          title="Sem posição disponível"
          description="Nenhum ponto recente, selecionado ou dentro da cobertura visual comprovada."
        />
      ) : (
        <DSCard className="min-w-0 overflow-hidden">
          <DSCardContent className="p-0">
            <div className="h-[62dvh] min-h-[clamp(280px,45dvh,440px)] w-full min-w-0">
              <AdminOwnMap markers={markers} route={geometry} focusKey={selectedRide?.id??"overview"}/>
            </div>
          </DSCardContent>
        </DSCard>
      )}

      {snapshotCurrent && filteredDrivers.length > 0 ? (
        <div className="mt-4 space-y-2">
          {filteredDrivers.length > visibleDrivers.length ? (
            <p className="text-sm text-muted-foreground" role="status">
              Exibindo os primeiros {visibleDrivers.length} de {filteredDrivers.length} motoristas com GPS recente.
            </p>
          ) : null}
          {visibleDrivers.map((driver) => {
            const ride = activeByDriver.get(driver.id);
            const lastLocation = validDate(driver.last_location_at);
            return (
              <DSCard key={driver.id}>
                <DSCardContent className="flex min-w-0 flex-wrap items-center gap-2 p-3 text-sm">
                  <Radio className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <strong className="min-w-0 break-words">{driver.name || driver.id.slice(0, 8)}</strong>
                  <DSBadge variant="primary">Online</DSBadge>
                  <DSBadge variant={ride ? "warning" : "success"}>
                    {ride ? rideStatusLabel(ride.status) : "Sem corrida · GPS recente"}
                  </DSBadge>
                  <span className="break-words text-muted-foreground">
                    {driver.category || "Categoria não informada"}
                  </span>
                  {lastLocation ? (
                    <span className="text-xs text-muted-foreground" title={lastLocation.toLocaleString("pt-BR")}>
                      GPS {lastLocation.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  ) : null}
                  {ride ? (
                    <span className="min-w-0 basis-full break-words text-muted-foreground sm:ml-auto sm:basis-auto">
                      {ride.origin_name} → {ride.destination_name}
                    </span>
                  ) : null}
                </DSCardContent>
              </DSCard>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function Metric({ label, value, known }: { label: string; value: number; known:boolean }) {
  const safeValue = Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  return (
    <DSCard>
      <DSCardContent className="min-w-0 p-4">
        <p className="break-words text-sm text-muted-foreground">{label}</p>
        <p className="mt-1 break-words text-xl font-bold tabular-nums">{known?safeValue:"—"}</p>
      </DSCardContent>
    </DSCard>
  );
}
