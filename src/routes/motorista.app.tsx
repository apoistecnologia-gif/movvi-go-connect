import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Avatar } from "@/components/Avatar";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Marker, Polyline } from "@react-google-maps/api";
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Crosshair,
  LogOut,
  MapPin,
  Menu,
  MessageCircle,
  Navigation2,
  Phone,
  Star,
  Clock,
  Circle,
  Route as RouteIcon,
  X,
  ChevronRight,
} from "lucide-react";
import { RIDE_CATEGORIES } from "@/lib/rideCategories";
import { HmlDriverRegionalMap } from "@/components/hml/HmlDriverRegionalMap";
import { MovviMap } from "@/components/MovviMap";
import { DriverSideMenu } from "@/components/DriverSideMenu";
import { ApoisDriverBottomNav } from "@/components/ApoisDriverBottomNav";
import { DriverVoiceToggle } from "@/components/DriverVoiceToggle";
import { BrandSplash } from "@/components/BrandSplash";
import { MovviSheet, type MovviSheetHandle } from "@/components/MovviSheet";
import { PassengerProfessionalProfileDialog } from "@/components/profile/PassengerProfessionalProfileDialog";
import { SafetyCard } from "@/components/safety/SafetyCard";
import {
  InterpolatedDriverMarker,
  PlacePinMarker,
} from "@/components/mapMarkers";
import { smoothPanZoom } from "@/lib/mapCamera";
import { supabase } from "@/integrations/supabase/client";
import {
  BRAZIL_CENTER,
  isBrazilCoordinate,
  purgeForeignMapCache,
  safePoint,
  safeSymbol,
} from "@/lib/googleMaps";
import { useDriverBroadcast } from "@/hooks/useDriverBroadcast";
import { loadDriverProfile, driverProfileCompletionIssues } from "@/lib/driverProfile";
import { isDevelopmentEnvironment } from "@/lib/environment";
import { computeDriverRoute, type DriverRouteStep } from "@/lib/driverRoutes.mobile";
import { primeVoice, resetSpokenCache, speak, tickNavigation, type NavStep } from "@/lib/voiceNav";
import { startRideRingtone, stopRideRingtone } from "@/lib/rideRingtone";
import { type RideStatus } from "@/lib/rideLifecycle";
import {
  aceitarCorridaMobile,
  recusarCorridaMobile,
  informarChegadaMobile,
  iniciarCorridaMobile,
  finalizarCorridaMobile,
  cancelarPeloMotoristaMobile,
  avaliarPassageiroMobile,
} from "@/lib/driverRideLifecycle.mobile";
import { isHmlDispatch, listHmlDriverRides, recoverHmlDriverState } from "@/lib/hml-dispatch-client";
import { notifyRideStatus } from "@/lib/rideStatusToast";
import { toast } from "sonner";

import { showPush } from "@/lib/pushNotifications";
import { formatBRL } from "@/lib/rideCategories";
import type { Database } from "@/integrations/supabase/types";
import { DSButton } from "@/design-system";
import { useRideFeatureFlags } from "@/hooks/useRideFeatureFlags";
import { isRideCategoryEnabled } from "@/lib/rideFeatureFlags";

const TEST_DRIVER_LOCATION = {
  lat: -7.446,
  lng: -41.478,
};

/** Tempo máximo (em segundos) que uma oferta de corrida fica visível para
 *  o motorista antes de ser recusada automaticamente. */
const RIDE_OFFER_TIMEOUT_SECONDS = 60;

export const Route = createFileRoute("/motorista/app")({
  head: () => ({ meta: [{ title: "APOIS Motorista" }] }),
  // Auth guard: mesmo padrão do passageiro — sem sessão → login (sem loop).
  beforeLoad: async () => {
    const { redirect } = await import("@tanstack/react-router");
    const { supabase } = await import("@/integrations/supabase/client");
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      if (!data.session) throw redirect({ to: "/motorista/login", replace: true });
    } catch (err) {
      if (err && typeof err === "object" && "to" in (err as object)) throw err;
      try { await supabase.auth.signOut(); } catch { /* noop */ }
      throw redirect({ to: "/motorista/login", replace: true });
    }
  },
  component: MotoristaAppRoute,
});

function MotoristaAppRoute() {
  return (
    <>
      <BrandSplash storageKey="apois:splash:motorista" />
      <MotoristaApp />
    </>
  );
}

type LatLng = { lat: number; lng: number };
type RideRow = Database["public"]["Tables"]["rides"]["Row"];
type Passenger = {
  name: string | null;
  phone: string | null;
  avatar_url: string | null;
  average_rating: number | null;
  total_ratings: number | null;
};

function passengerRatingText(passenger: Passenger | null, digits = 1) {
  const total = Number(passenger?.total_ratings ?? 0);
  if (!passenger || !Number.isFinite(total) || total <= 0) return "Novo";
  const value = Number(passenger.average_rating);
  return Number.isFinite(value) ? value.toFixed(digits) : "Novo";
}

const EMPTY_ROUTE: LatLng[] = [];

function decodePolyline(encoded: string): LatLng[] {
  const points: LatLng[] = []; let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    let b, shift = 0, result = 0;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);
    shift = 0; result = 0;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);
    points.push({ lat: lat * 1e-5, lng: lng * 1e-5 });
  }
  return points;
}

function haversineKm(a: LatLng, b: LatLng) {
  const R = 6371, toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const NAVIGATION_STATUSES = new Set(["motorista_a_caminho", "em_viagem", "active", "in_progress", "started"]);
const NAVIGATION_ZOOM = 18;
const NAVIGATION_CENTER_AHEAD_METERS = 105;

function isNavigationRideStatus(status: string | null | undefined) {
  return !!status && NAVIGATION_STATUSES.has(status);
}

function normalizeHeading(value: number | null | undefined): number | null {
  if (!Number.isFinite(value as number)) return null;
  return (((value as number) % 360) + 360) % 360;
}

function bearingBetween(a: LatLng, b: LatLng): number | null {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const lat1 = toRad(a.lat), lat2 = toRad(b.lat), dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const bearing = toDeg(Math.atan2(y, x));
  return normalizeHeading(bearing);
}

function offsetLatLng(origin: LatLng, heading: number, meters: number): LatLng {
  const radius = 6378137;
  const δ = meters / radius;
  const θ = (heading * Math.PI) / 180;
  const φ1 = (origin.lat * Math.PI) / 180;
  const λ1 = (origin.lng * Math.PI) / 180;
  const sinφ2 = Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ);
  const φ2 = Math.asin(sinφ2);
  const y = Math.sin(θ) * Math.sin(δ) * Math.cos(φ1);
  const x = Math.cos(δ) - Math.sin(φ1) * sinφ2;
  const λ2 = λ1 + Math.atan2(y, x);
  return { lat: (φ2 * 180) / Math.PI, lng: (λ2 * 180) / Math.PI };
}

function routeHeadingFrom(position: LatLng, route: LatLng[], destination?: LatLng | null): number | null {
  if (route.length >= 2) {
    let nearestIndex = 0;
    let nearestKm = Number.POSITIVE_INFINITY;
    for (let i = 0; i < route.length; i += 1) {
      const km = haversineKm(position, route[i]);
      if (km < nearestKm) {
        nearestKm = km;
        nearestIndex = i;
      }
    }
    for (let i = nearestIndex + 1; i < route.length; i += 1) {
      if (haversineKm(position, route[i]) > 0.018) return bearingBetween(position, route[i]);
    }
    if (route[nearestIndex + 1]) return bearingBetween(route[nearestIndex], route[nearestIndex + 1]);
  }
  return destination ? bearingBetween(position, destination) : null;
}

function navigationHeadingFor(
  position: LatLng & { heading?: number | null },
  route: LatLng[],
  destination?: LatLng | null,
) {
  return normalizeHeading(position.heading) ?? routeHeadingFrom(position, route, destination);
}

function applyNavigationCamera(
  map: google.maps.Map,
  position: LatLng & { heading?: number | null },
  route: LatLng[],
  destination?: LatLng | null,
  immediate = false,
) {
  const heading = navigationHeadingFor(position, route, destination);
  const center = heading == null ? position : offsetLatLng(position, heading, NAVIGATION_CENTER_AHEAD_METERS);
  const navMap = map as google.maps.Map & {
    moveCamera?: (cameraOptions: google.maps.CameraOptions) => void;
    setHeading?: (heading: number) => void;
    setTilt?: (tilt: number) => void;
  };

  try {
    if (immediate && typeof navMap.moveCamera === "function") {
      navMap.moveCamera({
        center,
        zoom: NAVIGATION_ZOOM,
        heading: heading ?? undefined,
        tilt: heading == null ? 0 : 45,
      });
      return;
    }

    map.panTo(center);
    if ((map.getZoom() ?? 0) < 17) map.setZoom(NAVIGATION_ZOOM);
    if (heading != null) {
      navMap.setHeading?.(heading);
      navMap.setTilt?.(45);
    }
  } catch {
    map.panTo(position);
    if ((map.getZoom() ?? 0) < 17) map.setZoom(17);
  }
}

type RequestRemovalReason =
  | "accepted_by_other"
  | "driver_rejected"
  | "passenger_cancelled"
  | "expired"
  | "no_longer_candidate";

const ALLOWED_REQUEST_REMOVAL_REASONS = new Set<RequestRemovalReason>([
  "accepted_by_other",
  "driver_rejected",
  "passenger_cancelled",
  "expired",
  "no_longer_candidate",
]);

function getRequestExpiresAtMs(ride: RideRow): number | null {
  const value = (ride as { request_expires_at?: string | null }).request_expires_at;
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function computeOfferCountdown(ride: RideRow): number {
  const expiresAtMs = getRequestExpiresAtMs(ride);
  if (!expiresAtMs) return RIDE_OFFER_TIMEOUT_SECONDS;
  return Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000));
}

function paymentLabelFor(method: string | null | undefined): string {
  switch (method) {
    case "dinheiro":
    case "cash":
      return "Dinheiro";
    case "pix":
      return "PIX";
    case "cartao_credito":
    case "card":
      return "Cartão de crédito";
    default:
      return method ?? "—";
  }
}

function subscriptionBlockMessage(status: string): string {
  switch (status) {
    case "overdue":
    case "pending":
      return "Sua mensalidade está pendente. Regularize para ficar online.";
    case "expired":
      return "Sua mensalidade expirou. Regularize para voltar a operar.";
    case "blocked":
    case "suspended":
      return "Acesso bloqueado. Regularize sua mensalidade para continuar.";
    case "cancelled":
      return "Assinatura cancelada. Reative seu plano para receber corridas.";
    case "inactive":
    default:
      return "Assinatura inativa. Ative seu plano para receber corridas.";
  }
}

function subscriptionBlockIsPayable(status: string): boolean {
  return ["overdue", "pending", "expired", "blocked", "suspended", "cancelled", "inactive"].includes(status);
}


function MotoristaApp() {
  const navigate = useNavigate();
  const featureFlags = useRideFeatureFlags();
  const callAccept   = aceitarCorridaMobile;
  const callReject   = recusarCorridaMobile;
  const callArrive   = informarChegadaMobile;
  const callStart    = iniciarCorridaMobile;
  const callComplete = finalizarCorridaMobile;
  const callCancel   = cancelarPeloMotoristaMobile;
  const callRate     = avaliarPassageiroMobile;
  const callRoute    = computeDriverRoute;

  // userId = public.users.id (usado em candidate_driver_ids e drivers.user_id).
  // driverId = public.drivers.id (usado em rides.driver_id/accepted_driver_id).
  const [userId, setUserId] = useState<string | null>(null);
  const [driverId, setDriverId] = useState<string | null>(null);
  const [driverName, setDriverName] = useState<string>("");
  const [driverCategory, setDriverCategory] = useState<string | null>(null);
  const [hmlTestAuthorized, setHmlTestAuthorized] = useState(false);
  const [sideMenuOpen, setSideMenuOpen] = useState(false);

  async function handleLogout() {
    if(isHmlDispatch)window.dispatchEvent(new CustomEvent("apois:driver-presence-change",{detail:{online:false}}));
    await supabase.auth.signOut();
    navigate({ to: "/" });
  }
  const [regionalRecenter, setRegionalRecenter] = useState(0);
  const [position, setPosition] = useState<(LatLng & { heading?: number | null; speed?: number | null }) | null>(null);
  const [hmlConfirmedOnline, setHmlConfirmedOnline] = useState(false);
  const [hmlPresencePending, setHmlPresencePending] = useState(false);
  const [online, setOnline] = useState(() => {
    if (isHmlDispatch) return false;
    try {
      return localStorage.getItem("apois:driver:online") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (!isHmlDispatch) return;
    const listener=(e:Event)=>{const state=(e as CustomEvent<{online:boolean;pending:boolean}>).detail;setHmlConfirmedOnline(state?.online===true);setHmlPresencePending(state?.pending===true);if(!state?.online&&!state?.pending)setOnline(false);};
    window.addEventListener("apois:hml-driver-presence-result",listener);
    return()=>window.removeEventListener("apois:hml-driver-presence-result",listener);
  },[]);
  const setDesiredOnline = useCallback((value: boolean) => {
    setOnline(value);
    if(isHmlDispatch&&!value){setHmlConfirmedOnline(false);setHmlPresencePending(false);}
    try {
      localStorage.setItem("apois:driver:online", value ? "1" : "0");
    } catch {
      // armazenamento indisponível não pode bloquear a operação do motorista
    }
    window.dispatchEvent(new CustomEvent("apois:driver-presence-change", { detail: { online: value } }));
  }, []);
  const [statusBlock, setStatusBlock] = useState<string | null>(null);
  type GpsStatus = "prompt" | "loading" | "granted" | "denied" | "timeout" | "unavailable" | "error";
  const [gpsStatus, setGpsStatus] = useState<GpsStatus>("prompt");
  const [gpsMessage, setGpsMessage] = useState<string | null>(null);
  const [showTestLocationButton, setShowTestLocationButton] = useState(false);
  const watchIdRef = useRef<number | null>(null);
  const initialCenteredRef = useRef(false);

  const [incoming, setIncoming] = useState<RideRow | null>(null);
  const [active, setActive] = useState<RideRow | null>(null);
  const [queuedRide, setQueuedRide] = useState<RideRow | null>(null);
  const [passenger, setPassenger] = useState<Passenger | null>(null);
  const [countdown, setCountdown] = useState(RIDE_OFFER_TIMEOUT_SECONDS);
  const [profilePassengerId, setProfilePassengerId] = useState<string | null>(null);
  const featureStatusBlock = isHmlDispatch
    ? (hmlTestAuthorized && ["carro","carros","car"].includes(String(driverCategory)) ? null : "Homologação restrita: aguarde a autorização temporária do servidor.")
    : driverCategory && !isRideCategoryEnabled(driverCategory, featureFlags)
      ? "A operação desta categoria está temporariamente indisponível."
      : null;
  const effectiveStatusBlock = statusBlock ?? featureStatusBlock;

  const [polyline, setPolyline] = useState<LatLng[]>([]);
  const [routeSteps, setRouteSteps] = useState<NavStep[]>([]);
  const [etaSeconds, setEtaSeconds] = useState<number | null>(null);
  const [legKm, setLegKm] = useState<number | null>(null);

  // resumo do dia
  const [todayStats, setTodayStats] = useState<{ rides: number; earnings: number }>({ rides: 0, earnings: 0 });

  // pós-corrida (rating)
  const [ratingRide, setRatingRide] = useState<RideRow | null>(null);
  const [stars, setStars] = useState<number>(5);
  const [ratingComment, setRatingComment] = useState("");
  const [submittingRating, setSubmittingRating] = useState(false);
  const [ratingSubmitted, setRatingSubmitted] = useState(false);
  const [ratingError, setRatingError] = useState<string | null>(null);
  const ratedRidesRef = useRef<Set<string>>(new Set());

  const mapRef = useRef<google.maps.Map | null>(null);
  const sheetRef = useRef<MovviSheetHandle | null>(null);

  // Refs para evitar recriação do canal Realtime e impedir loop de oferta
  const activeRef = useRef<RideRow | null>(null);
  const incomingRef = useRef<RideRow | null>(null);
  const queuedRideRef = useRef<RideRow | null>(null);
  const ratingRef = useRef<RideRow | null>(null);
  // Corridas que o motorista já tratou (aceitou/recusou) — NUNCA reabrir
  const handledRidesRef = useRef<Set<string>>(new Set());
  useEffect(() => { activeRef.current = active; }, [active]);
  useEffect(() => { incomingRef.current = incoming; }, [incoming]);
  useEffect(() => { queuedRideRef.current = queuedRide; }, [queuedRide]);
  useEffect(() => { ratingRef.current = ratingRide; }, [ratingRide]);

  const removeIncomingRequest = useCallback((ride: RideRow, removeReason: RequestRemovalReason | string) => {
    if (!ALLOWED_REQUEST_REMOVAL_REASONS.has(removeReason as RequestRemovalReason)) {
      console.error("INVALID REQUEST REMOVAL", {
        driverId: userId,
        rideId: ride.id,
        timestamp: new Date().toISOString(),
        removeReason,
      });
      return;
    }
    if (import.meta.env.DEV) console.log("[APOIS REQUEST REMOVAL]", {
      driverId: userId,
      rideId: ride.id,
      timestamp: new Date().toISOString(),
      removeReason,
    });
    setIncoming(null);
    if (removeReason !== "expired") handledRidesRef.current.add(ride.id);
  }, [userId]);

  // Toast em cada transição de status da corrida ativa (sem reload)
  const lastNotifiedStatusRef = useRef<RideStatus | null>(null);
  useEffect(() => {
    const s = active?.status as RideStatus | undefined;
    if (!s) { lastNotifiedStatusRef.current = null; return; }
    if (lastNotifiedStatusRef.current === s) return;
    const isFirst = lastNotifiedStatusRef.current === null;
    lastNotifiedStatusRef.current = s;
    if (isFirst) return; // não toasta ao restaurar uma corrida já em andamento
    notifyRideStatus("motorista", s);
  }, [active?.status]);


  useEffect(() => {
    if (featureStatusBlock && !active) setDesiredOnline(false);
  }, [active, featureStatusBlock, setDesiredOnline]);

  useDriverBroadcast(userId, online && (!featureStatusBlock || Boolean(active)), position);

  // sessão + aprovação + perfil
  useEffect(() => {
    (async () => {
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) { navigate({ to: "/motorista/login" }); return; }
      const meta = (u.user.user_metadata ?? {}) as Record<string, unknown>;
      setDriverName(((meta.name as string) || (meta.full_name as string) || u.user.email?.split("@")[0] || "").split(" ")[0]);

      const result = await loadDriverProfile();
      if (result.ok) {
        const d = result.profile;
        setUserId(d.user_id);
        setDriverId(d.id);
        setDriverCategory(d.category ?? null);
        if(isHmlDispatch)setHmlTestAuthorized(d.hml_test_presence_authorized===true);
        if (d.name) setDriverName(d.name.trim().split(/\s+/)[0] || d.name);
        if (d.approval_status !== "aprovado") {
          setStatusBlock(
            d.approval_status === "reprovado"
              ? `Cadastro reprovado.${d.motivo_reprovacao ? ` Motivo: ${d.motivo_reprovacao}` : ""}`
              : d.approval_status === "bloqueado"
                ? "Cadastro bloqueado. Entre em contato com o suporte."
                : "Cadastro em análise.",
          );
        } else if (d.subscription_status && !["active", "ativa", "teste"].includes(d.subscription_status)) {
          setStatusBlock(subscriptionBlockMessage(d.subscription_status));
        } else if(isHmlDispatch) {
          setStatusBlock(d.hml_test_presence_authorized===true?null:"Aguardando autorização exclusiva para teste. Documentação real não validada neste ambiente.");
        } else {
          const issues = driverProfileCompletionIssues(d);
          if (!issues.complete && issues.message) {
            setStatusBlock(issues.message);
          }
        }
      } else if (result.reason === "not_found") {
        setStatusBlock("Cadastro de motorista não encontrado.");
      } else if (result.reason === "error") {
        setStatusBlock("Erro ao carregar cadastro. Tente novamente.");
      }

    })();
  }, [navigate]);

  // Realtime: reage a mudanças no próprio cadastro (admin aprova/bloqueia,
  // assinatura vira inativa, etc.) sem precisar de reload.
  useEffect(() => {
    if (!userId || isHmlDispatch) return;
    const channel = supabase
      .channel(`driver-self-${userId}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "drivers", filter: `user_id=eq.${userId}` },
        (payload) => {
          const row = payload.new as {
            approval_status?: string;
            subscription_status?: string | null;
            motivo_reprovacao?: string | null;
            category?: string | null;
          };
          if (row.category !== undefined) setDriverCategory(row.category);
          if (row.approval_status && row.approval_status !== "aprovado") {
            const msg =
              row.approval_status === "reprovado"
                ? `Cadastro reprovado.${row.motivo_reprovacao ? ` Motivo: ${row.motivo_reprovacao}` : ""}`
                : row.approval_status === "bloqueado"
                  ? "Sua conta foi bloqueada pelo administrador."
                  : "Cadastro em análise.";
            setStatusBlock(msg);
            setDesiredOnline(false);
            return;
          }
          if (row.subscription_status && !["active", "ativa", "teste"].includes(row.subscription_status)) {
            setStatusBlock(subscriptionBlockMessage(row.subscription_status));
            // Se já há corrida em andamento, NÃO forçar offline imediatamente:
            // deixamos a corrida atual terminar. Apenas impedimos novas ofertas
            // marcando is_online=false no banco (o dispatch ignora offline).
            // Após finalizar, o statusBlock permanece e bloqueia voltar a online.
            if (activeRef.current) {
            } else {
              setDesiredOnline(false);
            }
            return;
          }
          // Voltou ao normal
          setStatusBlock(null);
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [userId]);

  // Restricted profile polling in HML, never broad REST or Realtime.
  useEffect(()=>{
    if(!isHmlDispatch||!userId)return;
    let alive=true,pending=false;
    const refresh=async()=>{
      if(!alive||pending)return;
      pending=true;
      try{
        const result=await loadDriverProfile();
        if(!alive)return;
        const valid=result.ok&&result.profile.user_id===userId&&result.profile.hml_test_presence_authorized===true&&
          result.profile.approval_status==="aprovado"&&["active","ativa","teste"].includes(String(result.profile.subscription_status));
        setHmlTestAuthorized(valid);
        if(result.ok&&result.profile.user_id===userId)setDriverCategory(result.profile.category??null);
        setStatusBlock(valid?null:"Autorização de teste indisponível. Nenhuma aprovação documental foi presumida.");
      }catch{if(alive){setHmlTestAuthorized(false);setStatusBlock("Não foi possível confirmar a autorização de teste.");}}
      finally{pending=false;}
    };
    void refresh();const timer=window.setInterval(()=>void refresh(),15000);
    const resume=()=>{if(document.visibilityState==="visible")void refresh();};
    document.addEventListener("visibilitychange",resume);
    return()=>{alive=false;window.clearInterval(timer);document.removeEventListener("visibilitychange",resume);};
  },[userId]);

  // estatísticas do dia
  const loadTodayStats = useCallback(async (driverRecordId: string) => {
    if(isHmlDispatch)return; // financial data not part of the isolated pilot
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const { data } = await supabase.from("rides")
      .select("final_price, estimated_price")
      .eq("driver_id", driverRecordId).eq("status", "finalizada")
      .gte("completed_at", start.toISOString());
    const rides = data?.length ?? 0;
    const earnings = (data ?? []).reduce((s, r) => s + Number(r.final_price ?? r.estimated_price ?? 0), 0);
    setTodayStats({ rides, earnings });
  }, []);
  useEffect(() => { if (driverId) loadTodayStats(driverId); }, [driverId, loadTodayStats]);

  // ===== GPS =====
  const startWatch = useCallback(() => {
    if (watchIdRef.current != null) return;
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const lat = pos.coords.latitude, lng = pos.coords.longitude;
        if (!isBrazilCoordinate(lat, lng)) return;
        const heading = Number.isFinite(pos.coords.heading as number) ? (pos.coords.heading as number) : null;
        const speed = Number.isFinite(pos.coords.speed as number) ? (pos.coords.speed as number) : null;
        setPosition((prev) => {
          if (!prev || Math.abs(prev.lat - lat) > 0.0001 || Math.abs(prev.lng - lng) > 0.0001) {
            if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] localização:", { lat, lng, heading, speed, accuracy: pos.coords.accuracy });
          }
          return { lat, lng, heading, speed };
        });
      },
      (err) => { if (import.meta.env.DEV) console.warn("[APOIS MOTORISTA] watch GPS:", err.message); },
      { enableHighAccuracy: true, maximumAge: 4000, timeout: 15000 },
    );
  }, []);

  const requestLocation = useCallback(() => {
    if (!("geolocation" in navigator)) {
      setGpsStatus("unavailable");
      setGpsMessage("GPS indisponível neste dispositivo.");
      setShowTestLocationButton(isDevelopmentEnvironment());
      return;
    }
    setGpsStatus("loading");
    setGpsMessage(null);
    if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] solicitando GPS manualmente");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude, lng = pos.coords.longitude;
        if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] GPS concedido:", { lat, lng });
        if (!isBrazilCoordinate(lat, lng)) {
          setGpsStatus("error");
          setGpsMessage("Sua localização não parece estar no Brasil. Ative o GPS real do aparelho e tente novamente.");
          setShowTestLocationButton(isDevelopmentEnvironment());
          return;
        }
        setPosition({ lat, lng });
        setGpsStatus("granted");
        setGpsMessage(null);
        setShowTestLocationButton(false);
        // centraliza mapa
        if (mapRef.current && !initialCenteredRef.current) {
          smoothPanZoom(mapRef.current, { lat, lng }, 16, 700);
          initialCenteredRef.current = true;
        }
        startWatch();
      },
      (err) => {
        if (import.meta.env.DEV) console.warn("[APOIS MOTORISTA] GPS erro:", err.code, err.message);
        if (err.code === err.PERMISSION_DENIED) {
          setGpsStatus("denied");
          setGpsMessage("Localização negada. Ative a permissão do navegador para receber corridas.");
          setShowTestLocationButton(isDevelopmentEnvironment());
        } else if (err.code === err.TIMEOUT) {
          setGpsStatus("timeout");
          setGpsMessage("Não conseguimos obter sua localização. Tente novamente.");
          setShowTestLocationButton(isDevelopmentEnvironment());
        } else {
          setGpsStatus("error");
          setGpsMessage("Erro ao obter localização. Tente novamente.");
          setShowTestLocationButton(isDevelopmentEnvironment());
        }
      },
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 300000 },
    );
  }, [startWatch]);

  // Verifica permissão ao montar sem solicitar localização automaticamente.
  // A captura real do GPS deve acontecer somente no clique em FICAR ONLINE.
  useEffect(() => {
    purgeForeignMapCache();
    if (!("geolocation" in navigator)) {
      setGpsStatus("unavailable");
      setGpsMessage("GPS indisponível neste dispositivo.");
      return;
    }
    const permsApi = (navigator as Navigator & { permissions?: { query: (p: { name: PermissionName }) => Promise<PermissionStatus> } }).permissions;
    if (permsApi?.query) {
      permsApi.query({ name: "geolocation" as PermissionName }).then((st) => {
        if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] permissão GPS:", st.state);
        if (st.state === "granted") {
          setGpsStatus("granted");
          setGpsMessage(null);
        } else if (st.state === "denied") {
          setGpsStatus("denied");
          setGpsMessage("Localização negada. Ative a permissão do navegador para receber corridas.");
        } else {
          setGpsStatus("prompt");
        }
      }).catch(() => setGpsStatus("prompt"));
    } else {
      setGpsStatus("prompt");
    }
    return () => {
      if (watchIdRef.current != null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, []);

  // Ativa o motorista como ONLINE com uma coordenada brasileira válida.
  // Usado tanto pelo GPS real quanto pelo modo teste (preview/dev).
  const activateOnlineWithCoords = useCallback(
    (lat: number, lng: number, heading: number | null, speed: number | null, isTest: boolean) => {
      if (!isBrazilCoordinate(lat, lng)) {
        if (import.meta.env.DEV) console.warn("[APOIS MOTORISTA] activate ignorado — coord inválida:", { lat, lng });
        return;
      }
      setPosition({ lat, lng, heading, speed });
      setGpsStatus("granted");
      setGpsMessage(isTest ? "Modo teste ativo com localização no Brasil." : null);
      setShowTestLocationButton(false);
      if (mapRef.current) {
        smoothPanZoom(mapRef.current, { lat, lng }, 16, 700);
        initialCenteredRef.current = true;
      }
      if (!isTest) startWatch();
      setDesiredOnline(true);
      if (import.meta.env.DEV) console.log(`[APOIS MOTORISTA] online: true (${isTest ? "modo teste" : "GPS real"})`);
    },
    [userId, startWatch],
  );

  async function ativarLocalizacaoTesteBrasil() {
    if (!userId || isHmlDispatch) return;

    const lat = TEST_DRIVER_LOCATION.lat;
    const lng = TEST_DRIVER_LOCATION.lng;

    setPosition({ lat, lng });
    setGpsStatus("granted");
    setGpsMessage("Modo teste ativo com localização no Brasil.");
    setShowTestLocationButton(false);
    setDesiredOnline(true);

    if (mapRef.current) {
      smoothPanZoom(mapRef.current, { lat, lng }, 16, 700);
    }
  }

  // Toggle Online/Offline.
  // IMPORTANTE: a chamada a navigator.geolocation.getCurrentPosition é feita
  // SINCRONAMENTE dentro do click handler para preservar o gesto do usuário
  // (alguns navegadores bloqueiam o prompt se houver await antes).
  const toggleOnline = useCallback(() => {
    // Se já está online → fica offline imediatamente
    if (online) {
      if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] indo offline");
      // Para o watcher de GPS para não continuar consumindo bateria nem
      // gravando posições fantasmas enquanto o motorista está offline.
      if (watchIdRef.current != null && "geolocation" in navigator) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      setDesiredOnline(false);
      return;
    }
    // Offline → tentar ficar online
    if (!("geolocation" in navigator)) {
      setGpsMessage("Não foi possível obter sua localização. Ative o GPS e permita o acesso.");
      setGpsStatus("unavailable");
      setShowTestLocationButton(isDevelopmentEnvironment());
      return;
    }
    if (effectiveStatusBlock) return;
    setGpsStatus("loading");
    setGpsMessage("Obtendo sua localização...");
    setShowTestLocationButton(false);
    if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] FICAR ONLINE clicado → solicitando GPS no clique");

    const onSuccess = (pos: GeolocationPosition) => {
      const rawLat = pos.coords.latitude, rawLng = pos.coords.longitude;
      if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] GPS ok:", { lat: rawLat, lng: rawLng });
      if (!isBrazilCoordinate(rawLat, rawLng)) {
        if (!isHmlDispatch && isDevelopmentEnvironment()) {
          if (import.meta.env.DEV) console.warn("[APOIS MOTORISTA] GPS fora do Brasil — fallback automático para localização de teste (dev):", { lat: rawLat, lng: rawLng });
          setGpsMessage("GPS fora do Brasil detectado. Usando localização de teste no Brasil (modo dev).");
          activateOnlineWithCoords(TEST_DRIVER_LOCATION.lat, TEST_DRIVER_LOCATION.lng, null, null, true);
          return;
        }
        if (import.meta.env.DEV) console.warn("[APOIS MOTORISTA] GPS fora do Brasil — bloqueando online:", { lat: rawLat, lng: rawLng });
        setGpsStatus("error");
        setGpsMessage("Sua localização não parece estar no Brasil. Ative o GPS real do aparelho e tente novamente.");
        setShowTestLocationButton(true);
        return;
      }
      const heading = Number.isFinite(pos.coords.heading as number) ? (pos.coords.heading as number) : null;
      const speed = Number.isFinite(pos.coords.speed as number) ? (pos.coords.speed as number) : null;
      activateOnlineWithCoords(rawLat, rawLng, heading, speed, false);
    };


    const finalFail = (err: GeolocationPositionError) => {
      if (import.meta.env.DEV) console.warn("[APOIS MOTORISTA] GPS erro final:", err.code, err.message);
      setGpsStatus(err.code === err.PERMISSION_DENIED ? "denied" : err.code === err.TIMEOUT ? "timeout" : "error");
      setGpsMessage("Não foi possível obter sua localização. Verifique se o GPS está ativo e tente novamente.");
      setShowTestLocationButton(isDevelopmentEnvironment());
    };

    const requestFastLocation = () => {
      navigator.geolocation.getCurrentPosition(
        onSuccess,
        (err) => {
          if (import.meta.env.DEV) console.warn("[APOIS MOTORISTA] GPS tentativa rápida falhou:", err.code, err.message);
          if (err.code === err.PERMISSION_DENIED) {
            finalFail(err);
            return;
          }
          navigator.geolocation.getCurrentPosition(
            onSuccess,
            finalFail,
            { enableHighAccuracy: true, timeout: 30000, maximumAge: 300000 },
          );
        },
        { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 },
      );
    };

    const permsApi = (navigator as Navigator & { permissions?: { query: (p: { name: PermissionName }) => Promise<PermissionStatus> } }).permissions;
    if (permsApi?.query) {
      permsApi.query({ name: "geolocation" as PermissionName })
        .then((st) => {
          if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] permissão GPS no clique:", st.state);
          if (st.state === "denied") {
            setGpsStatus("denied");
            setGpsMessage("Localização negada. Ative a permissão do navegador para receber corridas.");
            setShowTestLocationButton(isDevelopmentEnvironment());
            return;
          }
          requestFastLocation();
        })
        .catch(requestFastLocation);
    } else {
      requestFastLocation();
    }
  }, [online, effectiveStatusBlock, activateOnlineWithCoords]);

  // realtime: ofertas (broadcast) + corrida ativa — canal estável
  useEffect(() => {
    if (!userId) return;

    const presentOffer = (r: RideRow) => {
      if (!isRideCategoryEnabled(r.category, featureFlags)) {
        if (incomingRef.current?.id === r.id) setIncoming(null);
        handledRidesRef.current.add(r.id);
        return;
      }
      const candidates: string[] = Array.isArray((r as any).candidate_driver_ids) ? (r as any).candidate_driver_ids : [];
      const rejected: string[] = Array.isArray((r as any).rejected_driver_ids) ? (r as any).rejected_driver_ids : [];
      const acceptedDriverId = (r as any).accepted_driver_id ?? r.driver_id ?? null;
      const isCandidate = candidates.includes(userId as string);
      const didReject = rejected.includes(userId as string);
      const expired = computeOfferCountdown(r) <= 0;

      if (incomingRef.current?.id === r.id) {
        if (acceptedDriverId && acceptedDriverId !== driverId) {
          removeIncomingRequest(r, "accepted_by_other");
          toast.info("Corrida aceita por outro motorista");
          return;
        }
        if (r.status === "cancelada_passageiro") {
          removeIncomingRequest(r, "passenger_cancelled");
          return;
        }
        if (didReject) {
          removeIncomingRequest(r, "driver_rejected");
          return;
        }
        if (!isCandidate) {
          removeIncomingRequest(r, "no_longer_candidate");
          return;
        }
        if (expired) {
          removeIncomingRequest(r, "expired");
          return;
        }
      }

      if (r.status !== "procurar_motorista") return;
      if (acceptedDriverId || didReject || !isCandidate || expired) return;
      if (handledRidesRef.current.has(r.id)) return;
      if (ratingRef.current) return;
      const currentRide = activeRef.current;
      if (currentRide && currentRide.status !== "em_viagem") return;
      if (currentRide?.status === "em_viagem" && queuedRideRef.current) return;
      if (incomingRef.current && incomingRef.current.id !== r.id) return;

      if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] corrida recebida (broadcast candidatos):", r.id, {
        category: r.category,
        origin: r.origin_name,
        destination: r.destination_name,
        candidateCount: candidates.length,
        request_expires_at: (r as any).request_expires_at,
      });
      setIncoming(r);
      setCountdown(computeOfferCountdown(r));
      if (navigator.vibrate) navigator.vibrate([280, 120, 280, 120, 280]);
    };

    const applyActive = (r: RideRow) => {
      if (incomingRef.current?.id === r.id) {
        if (r.status === "cancelada_passageiro") {
          removeIncomingRequest(r, "passenger_cancelled");
          return;
        }
        const acceptedDriverId = (r as any).accepted_driver_id ?? r.driver_id ?? null;
        if (acceptedDriverId && acceptedDriverId !== driverId) {
          removeIncomingRequest(r, "accepted_by_other");
          toast.info("Corrida aceita por outro motorista");
          return;
        }
      }
      if (!driverId || (r.driver_id !== driverId && (r as any).accepted_driver_id !== driverId)) return;

      const queuedAfterRideId = (r as any).queued_after_ride_id as string | null | undefined;
      if (r.status === "procurar_motorista" && queuedAfterRideId && r.driver_id === driverId) {
        if (incomingRef.current?.id === r.id) setIncoming(null);
        handledRidesRef.current.add(r.id);
        setQueuedRide(r);
        return;
      }

      if (r.status === "finalizada") {
        setActive(null); setPolyline([]);
        if (ratedRidesRef.current.has(r.id)) {
          if (ratingRef.current?.id === r.id && !ratingSubmitted) setRatingRide(null);
        } else if (!r.driver_rated_at && !ratingRef.current) {
          setRatingRide(r); setStars(5); setRatingComment(""); setRatingSubmitted(false);
        } else if (r.driver_rated_at) {
          ratedRidesRef.current.add(r.id);
          if (ratingRef.current?.id === r.id && !ratingSubmitted) setRatingRide(null);
        }
        if (driverId) loadTodayStats(driverId);
      } else if (r.status === "cancelada_passageiro" || r.status === "cancelada_motorista") {
        const wasQueued = queuedRideRef.current?.id === r.id || Boolean((r as any).queued_after_ride_id && r.driver_id === driverId);
        if (wasQueued) {
          handledRidesRef.current.add(r.id);
          setIncoming(null);
          setQueuedRide(null);
          toast.warning("Próxima corrida cancelada", {
            description: "A corrida reservada foi cancelada. Sua viagem atual continua normalmente.",
            duration: 6000,
          });
          return;
        }
        const wasActive = activeRef.current?.id === r.id || r.driver_id === driverId || (r as any).accepted_driver_id === driverId;
        if (wasActive && r.status === "cancelada_passageiro") {
          const reason = (r.cancellation_reason ?? "").trim();
          toast.warning("Passageiro cancelou a corrida", {
            description: reason ? `Motivo: ${reason}` : "Você está disponível para novas ofertas.",
            duration: 7000,
          });
          if (navigator.vibrate) navigator.vibrate([220, 90, 220, 90, 220]);
          showPush({
            title: "APOIS • Corrida cancelada",
            body: reason ? `Motivo: ${reason}` : "O passageiro cancelou a corrida.",
            tag: `apois-ride-motorista-cancelada_passageiro-${r.id}`,
            url: "/motorista/app",
          });
        }
        handledRidesRef.current.add(r.id);
        setIncoming(null);
        setActive(null);
        setPolyline([]);
      } else if (r.status === "motorista_a_caminho" || r.status === "motorista_chegou" || r.status === "em_viagem") {
        if (incomingRef.current?.id === r.id) setIncoming(null);
        if (queuedRideRef.current?.id === r.id) setQueuedRide(null);
        handledRidesRef.current.add(r.id);
        setActive(r);
      }
    };

    if (isHmlDispatch) {
      // The HML contract is scoped polling only: never query REST/realtime rides.
      if (!driverId) return;
      let alive = true, busy = false;
      const pollHml = async () => {
        if (!alive || busy || document.visibilityState !== "visible" || !navigator.onLine) return;
        busy = true;
        try {
          const rows = await listHmlDriverRides();
          if (!alive) return;
          const assigned = rows.filter(x=>x.visibility==="accepted"||x.visibility==="queued");
          for(const x of assigned) if(x.ride.driver_id===driverId) applyActive(x.ride as unknown as RideRow);
          const prior = activeRef.current;
          if(prior&&!assigned.some(x=>x.ride.id===prior.id)){
            const state=await recoverHmlDriverState(prior.id);
            if(!alive)return;
            if(state==="finalizada"||state==="cancelada_motorista"||state==="cancelada_passageiro"||state==="released"){
              if(activeRef.current?.id===prior.id){setActive(null);setPolyline([]);}
            }
          }
          const queued=queuedRideRef.current;
          if(queued&&!assigned.some(x=>x.ride.id===queued.id)){
            const state=await recoverHmlDriverState(queued.id);
            if(!alive)return;
            if(["finalizada","cancelada_motorista","cancelada_passageiro","released"].includes(state??"")&&queuedRideRef.current?.id===queued.id)setQueuedRide(null);
          }
          const offer=rows.find(x=>x.visibility==="offered");
          const existing=incomingRef.current;
          if(existing&&!rows.some(x=>x.visibility==="offered"&&x.ride.id===existing.id))setIncoming(null);
          if(offer&&!handledRidesRef.current.has(String(offer.ride.id))&&!ratingRef.current&&(!activeRef.current||activeRef.current.status==="em_viagem"&&!queuedRideRef.current)){
            const row=offer.ride as unknown as RideRow;
            if(isRideCategoryEnabled(row.category,featureFlags)&&computeOfferCountdown(row)>0&&(!existing||existing.id===row.id)){
              setIncoming(row);setCountdown(computeOfferCountdown(row));
            }
          }
        } catch { /* absence of a response is not confirmation that an assignment ended */ }
        finally {busy=false;}
      };
      void pollHml();
      const timer=window.setInterval(()=>void pollHml(),4000);
      const resume=()=>void pollHml();
      window.addEventListener("online",resume);document.addEventListener("visibilitychange",resume);
      return()=>{alive=false;window.clearInterval(timer);window.removeEventListener("online",resume);document.removeEventListener("visibilitychange",resume);};
    }

    if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] escutando corridas: canal driver-rides-" + userId);
    // Sem filtro por coluna: a RLS já garante que só recebo rides em que estou
    // envolvido (passageiro/driver/candidate_driver_ids/accepted_driver_id).
    const ch = supabase.channel(`driver-rides-${userId}`)
      .on("postgres_changes",
        { event: "*", schema: "public", table: "rides" },
        (p) => {
          const row = (p.new ?? p.old) as RideRow;
          if (!row) return;
          presentOffer(row);
          applyActive(row);
        })
      .subscribe(async (status) => {
        if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] status do canal:", status);
        if (status !== "SUBSCRIBED") return;
        await resyncDriverRides();
      });

    const resyncDriverRides = async () => {
      const ongoing = await supabase
        .from("rides").select("*")
        .eq("driver_id", driverId as string)
        .in("status", ["motorista_a_caminho", "motorista_chegou", "em_viagem"])
        .order("created_at", { ascending: false })
        .limit(1).maybeSingle();
      const current = ongoing.data as RideRow | null;
      if (current) applyActive(current);

      const queued = await (supabase.from("rides") as any)
        .select("*")
        .eq("driver_id", driverId as string)
        .eq("status", "procurar_motorista")
        .not("queued_after_ride_id", "is", null)
        .order("queued_at", { ascending: true })
        .limit(1).maybeSingle();
      if (queued.data) applyActive(queued.data as RideRow);
      else setQueuedRide(null);

      const canReceiveNext = !current || (current.status === "em_viagem" && !queued.data);
      if (!canReceiveNext || ratingRef.current) return;
      const pending = await supabase
        .from("rides").select("*")
        .contains("candidate_driver_ids", [userId as string])
        .eq("status", "procurar_motorista")
        .is("driver_id", null)
        .order("created_at", { ascending: false })
        .limit(1).maybeSingle();
      if (pending.data) presentOffer(pending.data as RideRow);
    };

    // Rede de segurança 1: re-sincroniza ao retomar a aba (após background no mobile)
    const onVisibility = async () => {
      if (document.visibilityState !== "visible") return;
      if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] aba visível — ressincronizando corrida ativa/fila");
      await resyncDriverRides();
    };
    document.addEventListener("visibilitychange", onVisibility);
    // Também refetch em focus da janela e reconexão de rede
    const onFocus = () => { void onVisibility(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);


    // Rede de segurança 2: polling leve da corrida ativa a cada 8s caso o realtime caia
    const poll = window.setInterval(async () => {
      const cur = activeRef.current;
      if (cur) {
        const { data } = await supabase.from("rides").select("*").eq("id", cur.id).maybeSingle();
        if (data && (data as RideRow).status !== cur.status) {
          if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] polling detectou mudança de status:", cur.status, "→", (data as RideRow).status);
          applyActive(data as RideRow);
        }
      }
      const queued = queuedRideRef.current;
      if (queued) {
        const { data } = await supabase.from("rides").select("*").eq("id", queued.id).maybeSingle();
        if (data) applyActive(data as RideRow);
      }
    }, 8000);

    return () => {
      supabase.removeChannel(ch);

      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
      window.clearInterval(poll);
    };
  }, [userId, driverId, loadTodayStats, featureFlags]);



  // carrega dados do passageiro
  useEffect(() => {
    const pid = incoming?.passenger_id ?? active?.passenger_id ?? ratingRide?.passenger_id;
    if (!pid) { setPassenger(null); return; }
    supabase.from("users").select("name, phone, avatar_url, average_rating, total_ratings").eq("id", pid).maybeSingle()
      .then(({ data }) => setPassenger(data ?? { name: null, phone: null, avatar_url: null, average_rating: null, total_ratings: 0 }));
  }, [active?.passenger_id, ratingRide?.passenger_id, incoming?.passenger_id]);

  // countdown da oferta
  useEffect(() => {
    if (!incoming) return;
    if (countdown <= 0) {
      removeIncomingRequest(incoming, "expired");
      if (isHmlDispatch) return; // server scheduler owns offer expiry
      void callReject({ data: { rideId: incoming.id } }).catch((e) => console.error("[APOIS MOTORISTA] erro ao expirar oferta:", e));
      return;
    }
    const t = window.setTimeout(() => setCountdown(computeOfferCountdown(incoming)), 1000);
    return () => window.clearTimeout(t);
  }, [incoming, countdown, callReject, removeIncomingRequest]);

  async function handleAccept() {
    const offer = incomingRef.current;
    if (!offer) return;
    try {
      const r = await callAccept({ data: { rideId: offer.id } });
      if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] corrida aceita:", offer.id);
      // Só remove o alerta depois que o backend confirma o aceite da MESMA corrida.
      handledRidesRef.current.add(offer.id);
      setIncoming(null);
      const accepted = r as RideRow;
      if ((accepted as any).queued_after_ride_id && accepted.status === "procurar_motorista") {
        setQueuedRide(accepted);
        toast.success("Próxima corrida reservada", {
          description: "Finalize a viagem atual. Depois, a rota para o próximo embarque será aberta automaticamente.",
          duration: 6500,
        });
      } else {
        setActive(accepted);
        sheetRef.current?.snapTo(34);
      }
    } catch (e) {
      if (isHmlDispatch) {
        if (incomingRef.current?.id === offer.id) setIncoming(null);
        setGpsMessage("Aceite não confirmado. Aguardando sincronização do servidor.");
        return;
      }
      console.error("[APOIS MOTORISTA] erro ao aceitar:", e);
      handledRidesRef.current.delete(offer.id);
      setIncoming(offer);
      setGpsMessage(e instanceof Error ? e.message : "Não foi possível aceitar a corrida. Tente novamente.");
    }
  }
  async function handleReject() {
    const offer = incomingRef.current;
    if (!offer) return;
    if (isHmlDispatch) {
      try {
        await callReject({ data: { rideId: offer.id } });
        if (incomingRef.current?.id === offer.id) removeIncomingRequest(offer, "driver_rejected");
      } catch {
        toast.error("Recusa não confirmada", { description: "Atualize a corrida antes de repetir a ação." });
      }
      return;
    }
    removeIncomingRequest(offer, "driver_rejected");
    if (import.meta.env.DEV) console.log("[APOIS MOTORISTA] corrida recusada:", offer.id);
    try { await callReject({ data: { rideId: offer.id } }); }
    catch (e) { console.error("[APOIS MOTORISTA] erro ao recusar:", e); }
  }

  async function handleDriverCancelRide(motivo: string) {
    const ride = activeRef.current;
    if (!ride) return;
    try {
      await callCancel({ data: { rideId: ride.id, motivo } });
      handledRidesRef.current.add(ride.id);
      setActive(null);
      setPolyline([]);
      setEtaSeconds(null);
      setLegKm(null);
      toast.success("Corrida cancelada", {
        description: "Você está disponível para receber outra chamada.",
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Não foi possível cancelar a corrida.";
      toast.error("Falha ao cancelar", { description: msg });
      throw e;
    }
  }

  // ===== CONTROLADOR ÚNICO DE CÂMERA =====
  // Regras:
  //  - initialCenter é congelado na primeira coord válida (evita setCenter
  //    repetido a cada render — passar `position` ao vivo no <MovviMap>
  //    causava o "pulo" vertical do mapa).
  //  - autoFollow segue o motorista suavemente com panTo throttled.
  //  - Arrastar o mapa desativa o follow até o usuário tocar em "recenter".
  //  - fitBounds só roda quando muda rideId/status (NUNCA por GPS).
  const positionRef = useRef<typeof position>(null);
  useEffect(() => { positionRef.current = position; }, [position]);

  const [initialMapCenter, setInitialMapCenter] = useState<LatLng | null>(null);
  useEffect(() => {
    if (!initialMapCenter && position && isBrazilCoordinate(position.lat, position.lng)) {
      setInitialMapCenter({ lat: position.lat, lng: position.lng });
    }
  }, [position, initialMapCenter]);
  // Centro/zoom estáveis para o <MovviMap>. Memoizados por referência para
  // que o componente <GoogleMap> não chame setCenter/setZoom a cada render.
  const stableMapCenter = useMemo(
    () => initialMapCenter ?? BRAZIL_CENTER,
    [initialMapCenter],
  );
  const stableMapZoom = useMemo(() => (initialMapCenter ? 16 : 13), [initialMapCenter]);

  const autoFollowRef = useRef(true);
  const lastFollowAtRef = useRef(0);
  const lastFitKeyRef = useRef<string | null>(null);
  const lastRouteRequestKeyRef = useRef<string | null>(null);
  const navigationModeKeyRef = useRef<string | null>(null);
  const lastNavigationPositionRef = useRef<LatLng | null>(null);
  const routeFailToastedRef = useRef<string | null>(null);
  const [mapReadyNonce, setMapReadyNonce] = useState(0);
  const inNavigationMode = isNavigationRideStatus(active?.status);
  const activeRouteKey = active ? `${active.id}-${active.status}` : null;
  const activeNavigationDestination = useMemo(() => {
    if (!active) return null;
    if (active.status === "motorista_a_caminho" || active.status === "motorista_chegou") {
      return { lat: active.origin_lat, lng: active.origin_lng };
    }
    if (isNavigationRideStatus(active.status)) {
      return { lat: active.destination_lat, lng: active.destination_lng };
    }
    return null;
  }, [active]);
  const cameraPolyline = activeRouteKey && lastFitKeyRef.current === activeRouteKey ? polyline : EMPTY_ROUTE;

  // Detecta arrasto manual → desliga follow.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const onDragStart = () => {
      if (!isNavigationRideStatus(activeRef.current?.status)) autoFollowRef.current = false;
    };
    const listener = google.maps.event.addListener(map, "dragstart", onDragStart);
    return () => { google.maps.event.removeListener(listener); };
  }, [initialMapCenter]); // re-anexa quando o mapa fica disponível

  // Follow do motorista. Durante a viagem ativa vira câmera de navegação:
  // zoom próximo, carro no terço inferior e orientação pela rota/movimento.
  useEffect(() => {
    if (!position || !mapRef.current || !autoFollowRef.current) return;
    if (!active) return; // só segue durante corrida ativa
    const now = Date.now();
    if (now - lastFollowAtRef.current < (inNavigationMode ? 900 : 1500)) return;

    if (inNavigationMode) {
      const previous = lastNavigationPositionRef.current;
      const movementHeading = previous && haversineKm(previous, position) > 0.006
        ? bearingBetween(previous, position)
        : null;
      lastNavigationPositionRef.current = { lat: position.lat, lng: position.lng };
      lastFollowAtRef.current = now;
      applyNavigationCamera(
        mapRef.current,
        { ...position, heading: normalizeHeading(position.heading) ?? movementHeading },
        cameraPolyline,
        activeNavigationDestination,
      );
      return;
    }

    const center = mapRef.current.getCenter();
    if (center) {
      const dKm = haversineKm({ lat: center.lat(), lng: center.lng() }, position);
      if (dKm < 0.015) return; // <15m — não vale repintar
    }
    lastFollowAtRef.current = now;
    mapRef.current.panTo(position);
  }, [position?.lat, position?.lng, position?.heading, active?.id, active?.status, polyline, activeNavigationDestination, inNavigationMode]);

  // Entrada/saída do modo navegação. Ao entrar, reposiciona imediatamente no
  // carro; ao sair, devolve o mapa ao comportamento normal sem rotação/tilt.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const navMap = map as google.maps.Map & { setHeading?: (heading: number) => void; setTilt?: (tilt: number) => void };
    if (!inNavigationMode) {
      navigationModeKeyRef.current = null;
      lastNavigationPositionRef.current = null;
      navMap.setHeading?.(0);
      navMap.setTilt?.(0);
      return;
    }
    if (!position) return;
    const navKey = `${active?.id ?? "ride"}-${active?.status ?? "status"}`;
    if (navigationModeKeyRef.current === navKey) return;
    navigationModeKeyRef.current = navKey;
    autoFollowRef.current = true;
    lastFollowAtRef.current = Date.now();
    lastNavigationPositionRef.current = { lat: position.lat, lng: position.lng };
    applyNavigationCamera(map, position, cameraPolyline, activeNavigationDestination, true);
  }, [inNavigationMode, active?.id, active?.status, position, cameraPolyline, activeNavigationDestination]);

  // Rota da corrida ativa.
  // Importante: depende também da primeira posição válida e do carregamento do
  // mapa. Antes, se a corrida ativa chegasse antes do GPS/mapa, o efeito saía
  // cedo e não tentava de novo — por isso não aparecia rota nem zoom.
  useEffect(() => {
    if (!active) {
      setPolyline([]);
      setEtaSeconds(null);
      setLegKm(null);
      lastFitKeyRef.current = null;
      lastRouteRequestKeyRef.current = null;
      return;
    }
    const pos = position;
    if (!pos) return;
    const toPickup = active.status === "motorista_a_caminho" || active.status === "motorista_chegou";
    const dest = toPickup
      ? { lat: active.origin_lat, lng: active.origin_lng }
      : isNavigationRideStatus(active.status)
        ? { lat: active.destination_lat, lng: active.destination_lng }
        : null;
    if (!dest) { setPolyline([]); return; }
    const fitKey = `${active.id}-${active.status}`;
    const routeRequestKey = fitKey;

    const focusRoute = (points: LatLng[]) => {
      const map = mapRef.current;
      if (!map) return;
      lastFitKeyRef.current = fitKey;
      if (isNavigationRideStatus(active.status)) {
        autoFollowRef.current = true;
        lastFollowAtRef.current = Date.now();
        lastNavigationPositionRef.current = { lat: pos.lat, lng: pos.lng };
        applyNavigationCamera(map, pos, points, dest, true);
        return;
      }
      autoFollowRef.current = false;
      const b = new google.maps.LatLngBounds();
      b.extend(pos);
      b.extend(dest);
      points.forEach((p) => b.extend(p));
      map.fitBounds(b, { top: 110, bottom: Math.round(window.innerHeight * 0.62), left: 56, right: 56 });
      window.setTimeout(() => { autoFollowRef.current = true; }, 1200);
    };

    if (lastRouteRequestKeyRef.current === routeRequestKey) {
      if (polyline.length > 0 && lastFitKeyRef.current !== fitKey) focusRoute(polyline);
      return;
    }

    lastRouteRequestKeyRef.current = routeRequestKey;
    if (lastFitKeyRef.current !== fitKey) setPolyline([]);
    let cancelled = false;
    callRoute({ data: { origin: pos, destination: dest } })
      .then((res) => {
        if (cancelled) return;
        const points = decodePolyline(res.encodedPolyline);
        setPolyline(points);
        setEtaSeconds(res.durationSeconds);
        setLegKm(res.distanceMeters / 1000);
        setRouteSteps(
          (res.steps ?? []).map((s: DriverRouteStep) => ({
            lat: s.lat, lng: s.lng,
            distanceMeters: s.distanceMeters,
            instruction: s.instruction,
            maneuver: s.maneuver ?? undefined,
          })),
        );
        resetSpokenCache();
        if (routeFailToastedRef.current === fitKey) routeFailToastedRef.current = null;
        focusRoute(points);
      })
      .catch(() => {
        if (cancelled) return;
        // Fallback: mantém marcadores e desenha linha reta para não quebrar UX.
        const fallback = [pos, dest];
        setPolyline(fallback);
        setRouteSteps([]);
        const km = haversineKm(pos, dest);
        setLegKm(km); setEtaSeconds(Math.round((km / 35) * 3600));
        focusRoute(fallback);
        // Aviso não-bloqueante — apenas uma vez por transição de status.
        if (routeFailToastedRef.current !== fitKey) {
          routeFailToastedRef.current = fitKey;
          toast.message("Não foi possível traçar a rota agora. Use navegação externa.");
        }
      });
    return () => { cancelled = true; };
  }, [active?.id, active?.status, position?.lat, position?.lng, mapReadyNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Voz de navegação curva a curva — usa vozes nativas do navegador (pt-BR).
  useEffect(() => { void primeVoice(); }, []);

  // Anuncia manobras conforme o motorista se aproxima.
  useEffect(() => {
    if (!active) return;
    if (!position) return;
    if (routeSteps.length === 0) return;
    if (active.status !== "motorista_a_caminho" && active.status !== "em_viagem") return;
    tickNavigation({ lat: position.lat, lng: position.lng }, routeSteps, active.id);
  }, [position?.lat, position?.lng, routeSteps, active?.id, active?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // Avisos automáticos de chegada exigidos pelo checklist do Motorista.
  // O botão “Cheguei” continua existindo; este aviso é apenas orientação por voz.
  useEffect(() => {
    if (!active || !position) return;
    if (active.status === "motorista_a_caminho") {
      const km = haversineKm(position, { lat: active.origin_lat, lng: active.origin_lng });
      if (km <= 0.05) {
        void speak("Você chegou ao ponto de embarque.", { dedupKey: `${active.id}:pickup-arrival` });
      }
      return;
    }
    if (active.status === "em_viagem") {
      const km = haversineKm(position, { lat: active.destination_lat, lng: active.destination_lng });
      if (km <= 0.05) {
        void speak("Você chegou ao destino final.", { dedupKey: `${active.id}:destination-arrival` });
      }
    }
  }, [position?.lat, position?.lng, active?.id, active?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fala transições de status importantes.
  const lastSpokenStatusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!active) { lastSpokenStatusRef.current = null; return; }
    const key = `${active.id}:${active.status}`;
    if (lastSpokenStatusRef.current === key) return;
    lastSpokenStatusRef.current = key;
    // Cancela qualquer instrução passo-a-passo em curso antes de anunciar a transição,
    // senão o último "vire à direita" da rota engole o "Você chegou ao ponto de embarque".
    resetSpokenCache();
    // Pequeno atraso garante que o cancel() foi processado pelo SpeechSynthesis antes do novo speak.
    const t = setTimeout(() => {
      if (active.status === "motorista_a_caminho") {
        void speak("Corrida aceita. Siga até o ponto de embarque.", { interrupt: true });
      } else if (active.status === "motorista_chegou") {
        // Já é anunciado sincronamente pelo clique em "Cheguei" (gesto do usuário),
        // não repete aqui para não cortar a fala com interrupt:true.

      } else if (active.status === "em_viagem") {
        void speak("Viagem iniciada. Boa viagem.", { interrupt: true });
      } else if (active.status === "finalizada") {
        void speak("Corrida finalizada.", { interrupt: true });
      }
    }, 180);
    return () => clearTimeout(t);
  }, [active?.id, active?.status]);


  function recenter() {
    if (isHmlDispatch) { setRegionalRecenter(n => n + 1); return; }
    autoFollowRef.current = true;
    lastFollowAtRef.current = 0;
    const pos = positionRef.current;
    if (pos && mapRef.current) {
      if (inNavigationMode) applyNavigationCamera(mapRef.current, pos, cameraPolyline, activeNavigationDestination, true);
      else smoothPanZoom(mapRef.current, pos, 16, 650);
    }
  }


  async function submitRating() {
    if (!ratingRide) return;
    if (submittingRating || ratingSubmitted) return; // garante envio único
    if (ratedRidesRef.current.has(ratingRide.id)) {
      setRatingSubmitted(true);
      return;
    }
    setSubmittingRating(true);
    setRatingError(null);
    try {
      await callRate({ data: { rideId: ratingRide.id, stars, comment: ratingComment || null } });
      ratedRidesRef.current.add(ratingRide.id);
      setRatingSubmitted(true);
    } catch (e) {
      const msg = (e as Error)?.message ?? "Falha ao enviar avaliação.";
      if (import.meta.env.DEV) console.warn("[APOIS MOTORISTA] erro ao avaliar:", msg);
      setRatingError(msg);
    } finally { setSubmittingRating(false); }
  }

  function dismissRating() {
    setRatingRide(null);
    setRatingSubmitted(false);
    setRatingError(null);
    setRatingComment("");
    setStars(5);
  }

  function skipRating() {
    if (ratingRide) ratedRidesRef.current.add(ratingRide.id);
    dismissRating();
  }

  
  const phase = active?.status;
  const hasRideUI = !!active || !!incoming || !!ratingRide;

  return (
    <div className="relative h-[100dvh] w-screen overflow-hidden bg-background text-foreground">
      {/* MAPA */}
      <div className="absolute inset-0">
        {isHmlDispatch ? <HmlDriverRegionalMap position={position} recenterKey={regionalRecenter} /> : <MovviMap center={stableMapCenter} zoom={stableMapZoom} height="100%"
          themeOverride="dark"
          onLoad={(m) => {
            mapRef.current = m;
            setMapReadyNonce((n) => n + 1);
            if (inNavigationMode && position) {
              autoFollowRef.current = true;
              navigationModeKeyRef.current = `${active?.id ?? "ride"}-${active?.status ?? "status"}`;
              lastNavigationPositionRef.current = { lat: position.lat, lng: position.lng };
              applyNavigationCamera(m, position, polyline, activeNavigationDestination, true);
            }
          }}>
          {position && (
            <InterpolatedDriverMarker
              position={position}
              heading={position.heading ?? 0}
              color={(isHmlDispatch ? hmlConfirmedOnline : online) ? "#F6BE1C" : "#94a3b8"}
            />
          )}
          {active && (
            <>
              <PlacePinMarker
                position={{ lat: active.origin_lat, lng: active.origin_lng }}
                color="#F6BE1C"
                zIndexBase={9990}
              />
              <PlacePinMarker
                position={{ lat: active.destination_lat, lng: active.destination_lng }}
                color="#ef4444"
                zIndexBase={9992}
              />
            </>
          )}
          {polyline.length > 0 && (
            <>
              {/* sombra difusa — profundidade sutil */}
              <Polyline path={polyline} options={{
                strokeColor: "#000000", strokeOpacity: 0.12, strokeWeight: 20, geodesic: true, zIndex: 1,
              }} />
              {/* halo branco — legibilidade em qualquer terreno */}
              <Polyline path={polyline} options={{
                strokeColor: "#ffffff", strokeOpacity: 0.95, strokeWeight: 14, geodesic: true, zIndex: 2,
              }} />
              {/* rota — dourado APOIS, encorpado */}
              <Polyline path={polyline} options={{
                strokeColor: "#F6BE1C", strokeOpacity: 1, strokeWeight: 9, geodesic: true, zIndex: 3,
              }} />
            </>
          )}
        </MovviMap>}
      </div>

      {/* Top bar — glass flutuante premium (60px, radius 22, backdrop blur) */}
      {!active && (
      <div className="absolute inset-x-0 top-0 z-40 px-3 pt-[calc(env(safe-area-inset-top)+8px)] motion-safe:animate-[fadeIn_320ms_ease-out]">
        <div
          className="mx-auto flex h-[52px] max-w-5xl items-center gap-3 rounded-[20px] px-3 shadow-[0_8px_22px_-14px_rgba(0,0,0,0.45)]"
          style={{
            background: "color-mix(in oklab, #0b0d10 68%, transparent)",
            border: "1px solid rgba(255,255,255,0.06)",
            backdropFilter: "blur(8px) saturate(140%)",
          }}
        >
          <button
            onClick={() => setSideMenuOpen(true)}
            aria-label="Abrir menu"
            className="press-scale inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-foreground/90 transition hover:bg-white/5"
            style={{ border: "1px solid rgba(255,255,255,0.08)" }}
          >
            <Menu className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[11px] font-normal text-muted-foreground">
              {greetingForNow()},
            </div>
            <div className="truncate text-[15px] font-bold text-foreground">
              {driverName || "Motorista"}
            </div>
          </div>
          <button
            onClick={handleLogout}
            aria-label="Sair"
            className="press-scale inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-foreground/80 transition hover:bg-white/5 hover:text-destructive"
            style={{ border: "1px solid rgba(255,255,255,0.08)" }}
          >
            <LogOut className="h-[16px] w-[16px]" strokeWidth={1.75} />
          </button>
        </div>
      </div>
      )}

      <DriverSideMenu
        open={sideMenuOpen}
        onOpenChange={setSideMenuOpen}
        onLogout={handleLogout}
      />

      {isHmlDispatch && <div className="absolute left-1/2 top-16 z-20 -translate-x-1/2 rounded-full bg-card/95 px-3 py-1 text-[11px] font-semibold text-muted-foreground">HOMOLOGAÇÃO — SOMENTE TESTES</div>}
      {/* (status de GPS é mostrado dentro do painel inferior) */}

      {/* Bloqueio aprovação */}
      {effectiveStatusBlock && !hasRideUI && (
        <div className="absolute left-1/2 top-24 z-20 -translate-x-1/2 max-w-xs rounded-2xl bg-card/95 px-4 py-3 text-center shadow-2xl ring-1 ring-border backdrop-blur-md">
          <div className="flex items-center justify-center gap-2 text-yellow-400">
            <AlertTriangle className="h-4 w-4" />
            <span className="text-xs font-semibold uppercase tracking-wide">
              {isHmlDispatch ? "Homologação restrita" : featureStatusBlock ? "Operação indisponível" : "Mensalidade"}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{effectiveStatusBlock}</p>
          {!isHmlDispatch && !featureStatusBlock && (
            <button
              onClick={() => navigate({ to: "/motorista/assinatura" })}
              className="mt-2 inline-flex items-center justify-center rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground shadow hover:brightness-110"
            >
              Pagar mensalidade
            </button>
          )}
        </div>
      )}

      {/* Recenter — floating GPS button (56px, glass) */}
      {!incoming && !ratingRide && (() => {
        const inTrip = isNavigationRideStatus(active?.status);
        const bottomOffset = inTrip
          ? "calc(env(safe-area-inset-bottom) + 148px)"
          : active
            ? "calc(78dvh + 12px)"
            : "calc(env(safe-area-inset-bottom) + 260px)";
        return (
          <button onClick={recenter}
            aria-label="Centralizar mapa"
            className="press-scale absolute z-30 flex h-12 w-12 items-center justify-center rounded-full text-foreground shadow-[0_12px_28px_-14px_rgba(0,0,0,0.55)] transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            style={{
              right: 20,
              bottom: bottomOffset,
              background: "color-mix(in oklab, #111418 72%, transparent)",
              border: "1px solid rgba(255,255,255,0.10)",
              backdropFilter: "blur(8px) saturate(140%)",
            }}>
            <Crosshair className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>
        );
      })()}

      {/* ===== Corrida ativa =====
          Fases "a caminho" e "aguardando passageiro" usam o MovviSheet compacto.
          Fase "em_viagem" entra em modo de navegação em tela cheia — sem sheet
          grande cobrindo a rota, apenas um painel inferior compacto fixo. */}
      {!incoming && !ratingRide && active && active.status === "motorista_a_caminho" && (
        <PickupNavOverlay
          ride={active}
          passenger={passenger}
          etaSeconds={etaSeconds}
          legKm={legKm}
          onOpenProfile={() => active.passenger_id && setProfilePassengerId(active.passenger_id)}
          onArrive={async () => {
            // Fala sincronamente dentro do gesto do clique — alguns navegadores
            // móveis bloqueiam SpeechSynthesis.speak depois de um await.
            resetSpokenCache();
            if (!isHmlDispatch) void speak("Você chegou ao ponto de embarque. Aguarde o passageiro.", { interrupt: true });
            await callArrive({ data: { rideId: active.id } });
            if (isHmlDispatch && activeRef.current?.id === active.id) void speak("Você chegou ao ponto de embarque. Aguarde o passageiro.", { interrupt: true });
            setActive((prev) => (prev && prev.id === active.id ? { ...prev, status: "motorista_chegou" } : prev));
          }}
          onCancel={async () => { await handleDriverCancelRide("Cancelado pelo motorista"); }}
        />
      )}

      {!incoming && !ratingRide && active && active.status === "em_viagem" && (
        <ActiveTripNavOverlay
          ride={active}
          passenger={passenger}
          etaSeconds={etaSeconds}
          legKm={legKm}
          onOpenProfile={() => active.passenger_id && setProfilePassengerId(active.passenger_id)}
          onComplete={async () => {
            await callComplete({ data: {
              rideId: active.id,
              final_price: active.estimated_price ? Number(active.estimated_price) : undefined,
            } });
          }}
        />
      )}

      {!incoming && !ratingRide && active && active.status !== "motorista_a_caminho" && active.status !== "em_viagem" && (() => {
        return (
        <MovviSheet ref={sheetRef} snaps={[58, 78, 92]} initial={70}>
          <ActiveRidePanel
            ride={active}
            passenger={passenger}
            etaSeconds={etaSeconds}
            legKm={legKm}
            onOpenProfile={() => active.passenger_id && setProfilePassengerId(active.passenger_id)}
            onArrive={async () => { await callArrive({ data: { rideId: active.id } }); }}
            onStart={async (code) => {
              await callStart({ data: { rideId: active.id, safety_code: code } });
              // Optimistic: flip UI to full-screen navigation immediately —
              // don't wait for the realtime echo, which may lag or be missed
              // (e.g. tab was backgrounded during PIN entry).
              setActive((prev) => (prev && prev.id === active.id ? { ...prev, status: "em_viagem" } : prev));
            }}
            onComplete={async () => {
              await callComplete({ data: {
                rideId: active.id,
                final_price: active.estimated_price ? Number(active.estimated_price) : undefined,
              } });
            }}
            onCancel={handleDriverCancelRide}
          />
        </MovviSheet>
        );
      })()}

      {/* ===== Idle — painel fixo compacto (~28vh) com botão ONLINE/OFFLINE sempre visível ===== */}
      {!incoming && !ratingRide && !active && (
        <IdleBottomPanel
          driverName={driverName}
          online={isHmlDispatch ? hmlConfirmedOnline : online}
          disabled={(!online && !!effectiveStatusBlock) || gpsStatus === "loading"}
          presencePending={isHmlDispatch && hmlPresencePending}
          toggleOnline={toggleOnline}
          stats={todayStats}
          gpsMessage={gpsMessage}
          loading={gpsStatus === "loading"}
          canUseTestLocation={
            !isHmlDispatch && !online &&
            isDevelopmentEnvironment() &&
            showTestLocationButton &&
            (gpsStatus === "error" || gpsStatus === "denied" || gpsStatus === "timeout" || gpsStatus === "unavailable")
          }
          onUseTestLocation={ativarLocalizacaoTesteBrasil}
        />
      )}

      {/* ===== Oferta entrante ===== */}
      {incoming && (
        <IncomingOffer
          ride={incoming}
          passenger={passenger}
          countdown={countdown}
          driverPos={position}
          onAccept={handleAccept}
          onReject={handleReject}
          onOpenProfile={() => incoming.passenger_id && setProfilePassengerId(incoming.passenger_id)}
        />

      )}

      {/* Perfil profissional do passageiro (modal público de confiança) */}
      <PassengerProfessionalProfileDialog
        open={profilePassengerId !== null}
        onOpenChange={(v) => { if (!v) setProfilePassengerId(null); }}
        passengerUserId={profilePassengerId}
      />


      {queuedRide && active?.status === "em_viagem" && !incoming && (
        <div
          className="fixed left-4 right-4 z-[45] mx-auto max-w-md rounded-[18px] border border-[#F6BE1C]/25 bg-[#0D0F11]/94 px-4 py-3 shadow-[0_18px_44px_-22px_rgba(0,0,0,0.95)] backdrop-blur-md"
          style={{ top: "calc(env(safe-area-inset-top) + 134px)" }}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[9px] font-black uppercase tracking-[0.17em] text-[#F6BE1C]">Próxima corrida reservada</p>
              <p className="mt-1 truncate text-[12px] font-bold text-white">{queuedRide.pickup_label || queuedRide.origin_name}</p>
              <p className="mt-0.5 truncate text-[10px] font-medium text-zinc-500">Finalize a atual para seguir ao próximo embarque</p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[14px] font-black text-[#F6BE1C]">{formatBRL(Number(queuedRide.estimated_price ?? 0))}</p>
              <p className="mt-0.5 text-[9px] font-bold text-zinc-600">reservada</p>
            </div>
          </div>
        </div>
      )}

      {/* ===== Rating ===== */}
      {ratingRide && (
        <RatingScreen
          ride={ratingRide}
          passenger={passenger}
          stars={stars} setStars={setStars}
          comment={ratingComment} setComment={setRatingComment}
          submitting={submittingRating}
          submitted={ratingSubmitted}
          errorMessage={ratingError}
          onSubmit={submitRating}
          onDismiss={dismissRating}
          onSkip={skipRating}
        />
      )}

      <DriverVoiceToggle
        visible={!!active && (active.status === "motorista_a_caminho" || active.status === "em_viagem")}
      />

      <ApoisDriverBottomNav hidden={!!ratingRide} />
    </div>
  );
}

/* ============================================================
   IDLE — painel fixo (sem bottom sheet)
   Sempre visível, nunca exige rolagem para mostrar o CTA.
   ============================================================ */
function greetingForNow(): string {
  const h = new Date().getHours();
  if (h < 5) return "Boa madrugada";
  if (h < 12) return "Bom dia";
  if (h < 18) return "Boa tarde";
  return "Boa noite";
}

function IdleBottomPanel({
  driverName, online, disabled, toggleOnline, stats, gpsMessage, loading, presencePending = false,
  canUseTestLocation, onUseTestLocation,
}: {
  driverName: string; online: boolean; disabled: boolean; presencePending?: boolean;
  toggleOnline: () => void; stats: { rides: number; earnings: number };
  gpsMessage: string | null;
  loading: boolean;
  canUseTestLocation: boolean;
  onUseTestLocation: () => void;
}) {
  const navReserve = "calc(env(safe-area-inset-bottom) + 76px)";
  const firstName = (driverName || "").trim().split(/\s+/)[0] || "Motorista";

  return (
    <div
      className="absolute inset-x-0 z-30 rounded-t-[28px] text-foreground shadow-[0_-24px_60px_-28px_rgba(0,0,0,0.7)] animate-sheet-in"
      style={{
        bottom: navReserve,
        background: "#111418",
        borderTop: "1px solid rgba(255,255,255,0.06)",
      }}
    >
      <div className="mx-auto mt-2.5 h-[4px] w-10 rounded-full bg-white/10" />

      <div className="flex flex-col gap-3 px-6 pb-5 pt-3">
        {/* Greeting + status */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-[15px] font-bold leading-tight text-foreground">
              Olá, {firstName}
            </div>
            <div className="text-[12px] font-medium text-muted-foreground">
              {online ? "Recebendo solicitações" : presencePending ? "Aguardando confirmação do servidor" : "Toque para ativar"}
            </div>
          </div>
          <div
            className={`inline-flex shrink-0 items-center gap-2 rounded-full px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.14em] transition ${
              online
                ? "bg-primary/12 text-primary"
                : "bg-white/5 text-muted-foreground"
            }`}
            style={{ border: online ? "1px solid color-mix(in oklab, var(--color-primary) 30%, transparent)" : "1px solid rgba(255,255,255,0.06)" }}
          >
            <span className="relative flex h-2 w-2">
              {online && <span className="absolute inset-0 animate-ping rounded-full bg-primary/60" />}
              <span className={`relative h-2 w-2 rounded-full ${online ? "bg-primary" : "bg-muted-foreground/60"}`} />
            </span>
            {online ? "Online" : presencePending ? "Sincronizando" : "Offline"}
          </div>
        </div>

        {/* Stats — 2 cards */}
        <div className="grid grid-cols-2 gap-2.5">
          <StatMini label="Corridas hoje" value={stats.rides.toString()} />
          <StatMini label="Ganhos hoje" value={formatBRL(stats.earnings || 0)} />
        </div>


        {/* GPS error */}
        {gpsMessage && (
          <div
            className="rounded-xl px-3 py-2 text-[12px] text-destructive"
            style={{ background: "color-mix(in oklab, var(--color-destructive) 12%, transparent)", border: "1px solid color-mix(in oklab, var(--color-destructive) 22%, transparent)" }}
          >
            {gpsMessage}
          </div>
        )}

        {canUseTestLocation && (
          <button
            type="button"
            onClick={onUseTestLocation}
            className="press-scale w-full rounded-xl px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-primary transition hover:bg-primary/15"
            style={{ background: "color-mix(in oklab, var(--color-primary) 8%, transparent)", border: "1px dashed color-mix(in oklab, var(--color-primary) 45%, transparent)" }}
          >
            Usar localização de teste no Brasil
          </button>
        )}

        {/* Primary CTA — 56px, radius 18, 1px border */}
        <button
          type="button"
          disabled={disabled}
          onClick={toggleOnline}
          className={`press-scale w-full h-14 rounded-[18px] text-[15px] font-semibold tracking-[0.01em] transition disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 ${
            online
              ? "text-foreground hover:bg-white/[0.04]"
              : "bg-primary text-primary-foreground shadow-[0_14px_36px_-16px_color-mix(in_oklab,var(--color-primary)_70%,transparent)] hover:brightness-105"
          }`}
          style={
            online
              ? { background: "#0e1114", border: "1px solid rgba(255,255,255,0.08)" }
              : { border: "1px solid color-mix(in oklab, var(--color-primary) 40%, transparent)" }
          }
        >
          {loading ? "Obtendo localização..." : presencePending ? "Cancelar disponibilidade" : online ? "Ficar offline" : "Ficar online"}
        </button>
      </div>
    </div>
  );
}

function StatMini({ label, value }: { label: string; value: string }) {
  return (
    <div
      className="flex flex-col gap-1 rounded-2xl px-3.5 py-2.5"
      style={{ background: "#0e1114", border: "1px solid rgba(255,255,255,0.06)" }}
    >
      <span className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">{label}</span>
      <span className="tabular-nums text-[20px] font-bold leading-none text-foreground">
        {value}
      </span>
    </div>

  );
}


/* ============================================================
   OFERTA ENTRANTE
   ============================================================ */
function IncomingOffer({
  ride, passenger, countdown, driverPos, onAccept, onReject, onOpenProfile,
}: {
  ride: RideRow; passenger: Passenger | null; countdown: number;
  driverPos: LatLng | null;
  onAccept: () => void; onReject: () => void; onOpenProfile?: () => void;
}) {
  const pct = (countdown / RIDE_OFFER_TIMEOUT_SECONDS) * 100;

  // Distância motorista → embarque (haversine local; sem chamadas de rede).
  const pickupKm = useMemo(() => {
    if (!driverPos || ride.origin_lat == null || ride.origin_lng == null) return null;
    return haversineKm(driverPos, { lat: ride.origin_lat, lng: ride.origin_lng });
  }, [driverPos, ride.origin_lat, ride.origin_lng]);
  const pickupMin = pickupKm != null ? Math.max(1, Math.round((pickupKm / 32) * 60)) : null;
  const tripKm = ride.distance_km != null ? Number(ride.distance_km) : null;
  const totalKm = pickupKm != null && tripKm != null ? pickupKm + tripKm : null;

  const cat = RIDE_CATEGORIES.find((c) => c.key === ride.category);
  const CatIcon = cat?.icon ?? RouteIcon;
  const catLabel = cat?.label?.toUpperCase() ?? "CORRIDA";

  // APOIS Ride Score — badge visual (deriva de distance_km, sem backend novo).
  const score = useMemo(() => {
    const km = Number(ride.distance_km ?? 0);
    const pk = pickupKm ?? 0;
    if (pk >= 4) return { label: "Embarque distante", tone: "text-sky-400", dot: "bg-sky-400", bg: "bg-sky-400/10", border: "border-sky-400/25" };
    if (km >= 10) return { label: "Corrida excelente", tone: "text-primary", dot: "bg-primary", bg: "bg-primary/12", border: "border-primary/30" };
    if (km >= 5)  return { label: "Ótima corrida",     tone: "text-primary", dot: "bg-primary", bg: "bg-primary/10", border: "border-primary/25" };
    if (km > 0)   return { label: "Boa corrida",        tone: "text-amber-400", dot: "bg-amber-400", bg: "bg-amber-400/10", border: "border-amber-400/25" };
    return { label: "Corrida disponível", tone: "text-primary", dot: "bg-primary", bg: "bg-primary/10", border: "border-primary/25" };
  }, [ride.distance_km, pickupKm]);

  const ratingText = passengerRatingText(passenger, 2);

  // Toque de chamada + voz "Nova corrida" enquanto a oferta estiver visível.
  useEffect(() => {
    startRideRingtone();
    void speak("Nova corrida", { interrupt: true });
    return () => { stopRideRingtone(); };
  }, []);

  return (
    <div
      className="fixed inset-x-0 top-0 z-50 flex items-end justify-center bg-black/40 animate-in fade-in duration-200"
      style={{ bottom: "calc(env(safe-area-inset-bottom) + 68px)" }}
      role="dialog" aria-modal="true"
    >
      <div
        className="relative flex w-full max-w-md flex-col rounded-t-[28px] border border-border bg-card shadow-[0_-20px_60px_-24px_rgba(0,0,0,0.55)] animate-in fade-in slide-in-from-bottom-6 zoom-in-95 duration-[260ms] ease-out"
        style={{ maxHeight: "min(94dvh, 680px)" }}
      >
        {/* Área rolável */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 sm:px-5">
          {/* Header: score + countdown */}
          <div className="flex items-start justify-between gap-3">
            <div className={`inline-flex min-w-0 items-center gap-1.5 rounded-full border ${score.border} ${score.bg} px-3 py-1 text-[11px] font-semibold ${score.tone}`}>
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${score.dot}`} />
              <span className="truncate">{score.label}</span>
            </div>
            <div className="shrink-0">
              <CountdownRing seconds={countdown} pct={pct} />
            </div>
          </div>

          {/* Preço hero */}
          <div className="mt-2 flex flex-col items-center">
            <div className="text-[26px] font-extrabold leading-none tracking-tight text-foreground tabular-nums sm:text-[30px]">
              {ride.estimated_price != null ? formatBRL(Number(ride.estimated_price)) : "—"}
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-muted-foreground">
              Ganho da corrida
            </div>
          </div>

          {/* Quatro cards compactos */}
          <div className="mt-3 grid grid-cols-4 gap-1.5 sm:gap-2">
            <InfoCard icon={<Clock className="h-[14px] w-[14px]" strokeWidth={1.75} />} value={pickupMin != null ? `${pickupMin} min` : "—"} label="Até coleta" />
            <InfoCard icon={<MapPin className="h-[14px] w-[14px]" strokeWidth={1.75} />} value={pickupKm != null ? `${pickupKm.toFixed(1)} km` : "—"} label="Embarque" />
            <InfoCard icon={<RouteIcon className="h-[14px] w-[14px]" strokeWidth={1.75} />} value={ride.distance_km != null ? `${Number(ride.distance_km).toFixed(1)} km` : "—"} label="Corrida" />
            <InfoCard icon={<CatIcon className="h-[14px] w-[14px]" strokeWidth={1.75} />} value={catLabel} label="Categoria" compactValue />
          </div>


          {/* Passageiro — nome + rating */}
          <button
            type="button"
            onClick={onOpenProfile}
            className="press-scale mt-2.5 flex w-full items-center gap-3 rounded-2xl border border-border bg-background/40 px-3 py-2 text-left transition hover:bg-muted/30"
            aria-label="Ver perfil do passageiro"
          >
            <Avatar
              src={passenger?.avatar_url ?? (ride as { passenger_photo_url?: string | null }).passenger_photo_url ?? null}
              name={passenger?.name ?? "Passageiro"}
              size={34}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-semibold text-foreground">
                {passenger?.name ?? "Passageiro"}
              </div>
              <div className="mt-0.5 flex items-center gap-1 text-[12px] text-muted-foreground">
                <Star className="h-3 w-3 fill-amber-400 text-amber-400" strokeWidth={0} />
                <span className="tabular-nums">{ratingText}</span>
              </div>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60" />
          </button>

          {/* Endereços */}
          <div className="mt-2.5 rounded-2xl border border-border bg-background/40 px-4 py-3">
            <AddressRow dotColor="bg-primary" label="Embarque" name={ride.pickup_label || ride.origin_name} />
            <div className="my-2 ml-[5px] h-px w-full bg-border/60" />
            <AddressRow dotColor="bg-destructive" label="Destino" name={ride.destination_name} />
          </div>

          {/* Total de deslocamento + pagamento */}
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <div className="rounded-2xl border border-[#F6BE1C]/20 bg-[#F6BE1C]/8 px-3 py-2">
              <span className="block text-[9px] font-black uppercase tracking-[0.12em] text-[#F6BE1C]">Km total</span>
              <span className="mt-0.5 block text-[13px] font-black tabular-nums text-foreground">
                {totalKm != null ? `${totalKm.toFixed(1)} km` : "—"}
              </span>
            </div>
            <div className="rounded-2xl border border-border bg-background/40 px-3 py-2 text-right">
              <span className="block text-[9px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Pagamento</span>
              <span className="mt-0.5 block truncate text-[12px] font-semibold text-foreground">{paymentLabelFor(ride.payment_method)}</span>
            </div>
          </div>
        </div>


        {/* Footer sticky — botões sempre visíveis */}
        <div
          className="sticky bottom-0 z-10 shrink-0 border-t border-white/5 bg-[#08090A] px-4 pt-3"
          style={{ paddingBottom: "16px" }}
        >
          <div className="grid grid-cols-2 gap-3">
            <DSButton type="button" variant="outline" size="lg" onClick={onReject}>
              Recusar
            </DSButton>
            <DSButton type="button" size="lg" onClick={onAccept}>
              Aceitar corrida
            </DSButton>
          </div>
        </div>
      </div>
    </div>
  );
}

function InfoCard({
  icon, value, label, compactValue,
}: { icon: ReactNode; value: string; label: string; compactValue?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-1 rounded-2xl border border-border bg-background/40 px-1.5 py-2.5">
      <div className="flex h-6 w-6 items-center justify-center rounded-full text-primary" style={{ background: "color-mix(in oklab, var(--color-primary) 12%, transparent)" }}>
        {icon}
      </div>
      <div className={`w-full truncate text-center font-bold tabular-nums text-foreground leading-none ${compactValue ? "text-[11px] tracking-wide" : "text-[14px]"}`}>
        {value}
      </div>
      <div className="text-[10px] font-medium text-muted-foreground text-center leading-tight">
        {label}
      </div>
    </div>
  );
}

function AddressRow({
  dotColor, label, name,
}: { dotColor: string; label: string; name: string | null | undefined }) {
  const display = (name && name.trim()) || "Endereço não identificado";
  return (
    <div className="flex items-start gap-3">
      <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${dotColor}`} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-normal text-muted-foreground">{label}</div>
        <div className="mt-0.5 line-clamp-1 text-[15px] font-semibold text-foreground">{display}</div>
      </div>
    </div>
  );
}

function CountdownRing({ seconds, pct }: { seconds: number; pct: number }) {
  const r = 18, c = 2 * Math.PI * r;
  const isLow = seconds <= 5;
  return (
    <div className={`relative h-12 w-12 ${isLow ? "animate-pulse-soft" : ""}`}>
      <svg viewBox="0 0 44 44" className="h-12 w-12 -rotate-90">
        <circle cx="22" cy="22" r={r} stroke="hsl(var(--border))" strokeWidth="3" fill="none" />
        <circle cx="22" cy="22" r={r} stroke="#F6BE1C" strokeWidth="3" fill="none"
          strokeDasharray={c} strokeDashoffset={c - (c * pct) / 100}
          strokeLinecap="round" className="transition-[stroke-dashoffset] duration-700 ease-linear" />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-[13px] font-bold text-primary tabular-nums">
        {seconds}
      </span>
    </div>
  );
}

function Metric({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`rounded-xl px-2.5 py-2 ring-1 text-center transition ${
      highlight ? "bg-primary/10 ring-primary/25" : "bg-background/55 ring-border/60"
    }`}>
      <div className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">{label}</div>
      <div className={`mt-1 text-[14px] font-bold tabular-nums leading-none ${highlight ? "text-primary" : "text-foreground"}`}>{value}</div>
    </div>
  );
}

/* ============================================================
   CORRIDA ATIVA
   ============================================================ */
function ActiveRidePanel({
  ride, passenger, etaSeconds, legKm, onArrive, onStart, onComplete, onCancel, onOpenProfile,
}: {
  ride: RideRow; passenger: Passenger | null;
  etaSeconds: number | null; legKm: number | null;
  onArrive: () => Promise<void> | void;
  onStart: (code: string) => Promise<void> | void;
  onComplete: () => Promise<void> | void;
  onCancel: (motivo: string) => Promise<void> | void;
  onOpenProfile?: () => void;
}) {
  const [pinOpen, setPinOpen] = useState(false);
  const [pinCode, setPinCode] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelReason, setCancelReason] = useState("Passageiro não apareceu");

  const cancelReasons = [
    "Passageiro não apareceu",
    "Passageiro pediu para cancelar",
    "Problema no ponto de embarque",
    "Não consigo atender esta corrida",
  ];

  async function submitCancelRide() {
    if (cancelBusy) return;
    const motivo = cancelReason.trim() || "Cancelada pelo motorista";
    setCancelBusy(true);
    try {
      await onCancel(motivo);
      setCancelOpen(false);
    } finally {
      setCancelBusy(false);
    }
  }

  async function submitPin() {
    if (pinBusy) return;
    if (!/^\d{4}$/.test(pinCode)) {
      setPinError("Digite os 4 dígitos do código.");
      return;
    }
    setPinBusy(true);
    setPinError(null);
    try {
      await onStart(pinCode);
      setPinOpen(false);
      setPinCode("");
    } catch (e) {
      const msg = (e as Error)?.message ?? "";
      setPinError(
        /[Cc]ódigo incorreto/.test(msg)
          ? "Código incorreto. Peça o código ao passageiro e tente novamente."
          : msg || "Não foi possível iniciar a corrida.",
      );
    } finally {
      setPinBusy(false);
    }
  }
  const phase = ride.status;
  const toPickup = phase === "motorista_a_caminho" || phase === "motorista_chegou";

  const header = useMemo(() => {
    if (phase === "motorista_a_caminho") return { title: "A caminho do passageiro", tone: "text-primary", dot: "bg-primary" };
    if (phase === "motorista_chegou")  return { title: "Aguardando passageiro",   tone: "text-[color:var(--color-status-arrived)]", dot: "bg-[color:var(--color-status-arrived)]" };
    if (phase === "em_viagem")     return { title: "Em viagem",               tone: "text-primary", dot: "bg-primary" };
    return { title: "", tone: "", dot: "bg-primary" };
  }, [phase]);

  const minutes = etaSeconds != null ? Math.max(1, Math.round(etaSeconds / 60)) : null;
  const cancelRideDialog = cancelOpen ? (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm animate-in fade-in"
      role="dialog"
      aria-modal="true"
      onClick={() => { if (!cancelBusy) setCancelOpen(false); }}
    >
      <div
        className="w-full max-w-md rounded-t-[28px] bg-card p-5 shadow-[0_-28px_80px_-24px_rgba(0,0,0,0.65)] ring-1 ring-border animate-sheet-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto -mt-1 mb-4 h-1.5 w-11 rounded-full bg-muted-foreground/25" />
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-destructive">Cancelar corrida</div>
            <h3 className="mt-1 text-[22px] font-extrabold leading-tight text-foreground">Informe o motivo</h3>
            <p className="mt-1 text-[13px] leading-snug text-muted-foreground">
              A corrida será encerrada e o app ficará livre para receber novas chamadas.
            </p>
          </div>
          <button
            type="button"
            aria-label="Fechar cancelamento"
            disabled={cancelBusy}
            onClick={() => setCancelOpen(false)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted/40 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 grid gap-2">
          {cancelReasons.map((reason) => {
            const selected = cancelReason === reason;
            return (
              <button
                key={reason}
                type="button"
                disabled={cancelBusy}
                onClick={() => setCancelReason(reason)}
                className={`flex min-h-12 items-center justify-between rounded-2xl px-4 text-left text-[14px] font-semibold transition disabled:opacity-60 ${
                  selected
                    ? "bg-destructive/12 text-destructive ring-1 ring-destructive/35"
                    : "bg-background/70 text-foreground ring-1 ring-border hover:bg-background"
                }`}
              >
                <span>{reason}</span>
                {selected && <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={2} />}
              </button>
            );
          })}
        </div>

        <div className="mt-5 grid grid-cols-[auto_1fr] gap-2" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
          <DSButton variant="outline" size="lg" disabled={cancelBusy} onClick={() => setCancelOpen(false)}>
            Voltar
          </DSButton>
          <DSButton
            size="lg"
            disabled={cancelBusy}
            onClick={submitCancelRide}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {cancelBusy ? "Cancelando…" : "Confirmar cancelamento"}
          </DSButton>
        </div>
      </div>
    </div>
  ) : null;

  // ==========================================================
  // FASE 1 — A CAMINHO DO PASSAGEIRO (redesign premium 2026)
  // ==========================================================
  if (phase === "motorista_a_caminho") {
    const arrivalTime = etaSeconds != null
      ? new Date(Date.now() + etaSeconds * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
      : null;
    const category = RIDE_CATEGORIES.find((c) => c.key === ride.category);
    const CatIcon = category?.icon ?? RIDE_CATEGORIES[0].icon;
    const navHref = `https://www.google.com/maps/dir/?api=1&destination=${ride.origin_lat},${ride.origin_lng}&travelmode=driving`;

    return (
      <>
        {/* ===== TOP FLOATING GLASS CARD — ETA · Distância · Chegada ===== */}
        <div
          className="fixed left-1/2 z-40 -translate-x-1/2 px-4 w-full max-w-md pointer-events-none"
          style={{ top: "calc(env(safe-area-inset-top) + 12px)" }}
        >
          <div className="pointer-events-auto flex items-center justify-between gap-2 rounded-[22px] border border-white/70 bg-white/85 px-4 py-3 shadow-[0_12px_36px_-16px_rgba(0,0,0,0.35)] backdrop-blur-md backdrop-saturate-150 animate-in fade-in slide-in-from-top-3 duration-300">
            <TopStat icon={<Clock className="h-[15px] w-[15px]" strokeWidth={1.75} />} value={minutes != null ? String(minutes) : "—"} unit="min" label="ETA" highlight />
            <div className="h-9 w-px bg-black/10" />
            <TopStat icon={<RouteIcon className="h-[15px] w-[15px]" strokeWidth={1.75} />} value={legKm != null ? legKm.toFixed(1) : "—"} unit="km" label="Distância" />
            <div className="h-9 w-px bg-black/10" />
            <TopStat icon={<MapPin className="h-[15px] w-[15px]" strokeWidth={1.75} />} value={arrivalTime ?? "—"} unit="" label="Chegada" />
          </div>
        </div>

        {/* ===== BOTTOM SHEET CONTENT ===== */}
        <div className="flex flex-col gap-4 pt-1 animate-sheet-in">
          {/* Progress indicator */}
          <div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-70" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                </span>
                <span className="text-[11px] font-bold uppercase tracking-[0.18em] text-primary">A caminho do passageiro</span>
              </div>
              <DSButton
                variant="ghost"
                size="icon"
                onClick={() => setCancelOpen(true)}
                aria-label="Cancelar corrida"
                className="h-9 w-9 text-muted-foreground hover:text-destructive"
              >
                <X className="h-4 w-4" />
              </DSButton>
            </div>
            <div className="mt-2 h-[3px] w-full overflow-hidden rounded-full bg-muted/50">
              <div className="animate-movvi-indeterminate h-full w-1/3 rounded-full bg-primary" />
            </div>
          </div>

          {/* Live ETA hero */}
          <div className="text-center">
            <div className="text-[13px] font-semibold text-foreground/75">Chegando em</div>
            <div className="mt-0.5 text-[28px] font-extrabold tabular-nums leading-none tracking-tight text-foreground">
              {minutes != null ? `${minutes} min` : "—"}
            </div>
          </div>

          {/* Passenger card */}
          <button
            type="button"
            onClick={onOpenProfile}
            aria-label="Ver perfil do passageiro"
            className="flex items-center gap-3 rounded-[20px] bg-background/70 p-3 text-left ring-1 ring-border transition active:scale-[0.99] hover:bg-background/85"
          >
            <Avatar
              src={passenger?.avatar_url ?? (ride as { passenger_photo_url?: string | null }).passenger_photo_url ?? null}
              name={passenger?.name ?? "Passageiro"}
              size={52}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[20px] font-bold leading-tight tracking-tight">{passenger?.name ?? "Passageiro"}</div>
              <div className="mt-1 flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground">
                <Star className="h-3.5 w-3.5 fill-yellow-400 text-yellow-400" /> {passengerRatingText(passenger)}
                <span className="text-muted-foreground/50">·</span>
                <CatIcon className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>APOIS {(category?.label ?? "CAR").toUpperCase()}</span>
              </div>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/70" />
          </button>

          {/* Pickup + destination */}
          <div className="rounded-[20px] bg-background/70 p-3 ring-1 ring-border">
            <div className="flex items-start gap-3">
              <span className="mt-1.5 h-3 w-3 shrink-0 rounded-full bg-primary ring-2 ring-card animate-pulse" />
              <div className="min-w-0 flex-1">
                <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-primary">Embarque</div>
                <div className="mt-0.5 line-clamp-2 text-[15px] text-foreground">
                  {ride.pickup_label || ride.origin_name || "Endereço não identificado"}
                </div>
              </div>
            </div>
            <div className="my-2.5 ml-[5px] h-px w-full bg-border/60" />
            <div className="flex items-start gap-3">
              <span className="mt-1.5 h-3 w-3 shrink-0 rounded-full bg-destructive ring-2 ring-card" />
              <div className="min-w-0 flex-1">
                <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Destino</div>
                <div className="mt-0.5 line-clamp-1 text-[13px] text-muted-foreground">
                  {ride.destination_name || "—"}
                </div>
              </div>
            </div>
          </div>

          {/* Primary CTA — Cheguei no embarque */}
          <DSButton size="lg" onClick={() => onArrive()} className="h-14 w-full text-[15px] font-bold uppercase tracking-[0.06em]">
            <CheckCircle2 className="h-5 w-5" strokeWidth={2} />
            Cheguei no embarque
          </DSButton>

          <button
            type="button"
            onClick={() => { setCancelReason("Não consigo atender esta corrida"); setCancelOpen(true); }}
            className="press-scale flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-destructive/10 px-4 py-3 text-[13px] font-bold uppercase tracking-[0.12em] text-destructive ring-1 ring-destructive/25 transition hover:bg-destructive/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/50"
          >
            <AlertTriangle className="h-4 w-4" strokeWidth={2} />
            Cancelar corrida
          </button>

          {/* Secondary circular actions — Call · Chat · Navigate */}
          <div className="mt-1 flex items-center justify-center gap-6">
            <CircleAction
              icon={Phone}
              label="Ligar"
              href={passenger?.phone ? `tel:${passenger.phone}` : undefined}
              disabled={!passenger?.phone}
            />
            <CircleAction
              icon={MessageCircle}
              label="Chat"
              onClick={() => toast.info("Chat em breve")}
            />
            <CircleAction
              icon={Navigation2}
              label="Navegar"
              href={navHref}
              target="_blank"
            />
          </div>

          {/* Safety card mantida (SOS, share, incidente) */}
          <SafetyCard
            role="driver"
            rideId={ride.id}
            counterpartLabel={`Passageiro ${passenger?.name ?? ""}`.trim()}
            shareInput={{
              role: "driver",
              status: ride.status,
              passengerName: passenger?.name ?? null,
              originName: ride.pickup_label ?? ride.origin_name ?? null,
              destinationName: ride.destination_name,
            }}
          />
          {cancelRideDialog}
        </div>
      </>
    );
  }

  // ==========================================================
  // FASE 3 — EM VIAGEM (redesign premium 2026)
  // ==========================================================
  if (phase === "em_viagem") {
    const arrivalTime = etaSeconds != null
      ? new Date(Date.now() + etaSeconds * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
      : null;
    const category = RIDE_CATEGORIES.find((c) => c.key === ride.category);
    const CatIcon = category?.icon ?? RIDE_CATEGORIES[0].icon;
    const navHref = `https://www.google.com/maps/dir/?api=1&destination=${ride.destination_lat},${ride.destination_lng}&travelmode=driving`;

    return (
      <>
        {/* ===== TOP FLOATING GLASS NAV CARD — ETA · Distância · Chegada ===== */}
        <div
          className="fixed left-1/2 z-40 -translate-x-1/2 px-4 w-full max-w-md pointer-events-none"
          style={{ top: "calc(env(safe-area-inset-top) + 12px)" }}
        >
          <div className="pointer-events-auto flex items-center justify-between gap-2 rounded-[22px] bg-white/85 border border-white/70 backdrop-blur-md backdrop-saturate-150 px-4 py-3 shadow-[0_12px_36px_-16px_rgba(0,0,0,0.35)] animate-in fade-in slide-in-from-top-3 duration-300">
            <TopStat icon={<Clock className="h-[15px] w-[15px]" strokeWidth={1.75} />} value={minutes != null ? String(minutes) : "—"} unit="min" label="ETA" highlight />
            <div className="h-9 w-px bg-black/10" />
            <TopStat icon={<RouteIcon className="h-[15px] w-[15px]" strokeWidth={1.75} />} value={legKm != null ? legKm.toFixed(1) : "—"} unit="km" label="Restante" />
            <div className="h-9 w-px bg-black/10" />
            <TopStat icon={<MapPin className="h-[15px] w-[15px]" strokeWidth={1.75} />} value={arrivalTime ?? "—"} unit="" label="Chegada" />
          </div>
        </div>


        {/* ===== BOTTOM SHEET CONTENT ===== */}
        <div className="flex flex-col gap-4 pt-1 animate-sheet-in">
          {/* Live status */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-70" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
              </span>
              <span className="text-[11px] font-bold uppercase tracking-[0.18em] text-primary">Em viagem</span>
            </div>
            <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
              {legKm != null ? `${legKm.toFixed(1)} km restantes` : ""}
            </span>
          </div>

          {/* Live ETA hero */}
          <div className="text-center">
            <div className="text-[13px] font-semibold text-foreground/75">Chegando ao destino em</div>
            <div className="mt-0.5 text-[30px] font-extrabold tabular-nums leading-none tracking-tight text-foreground">
              {minutes != null ? `${minutes} min` : "—"}
            </div>
          </div>

          {/* Passenger card */}
          <button
            type="button"
            onClick={onOpenProfile}
            aria-label="Ver perfil do passageiro"
            className="flex items-center gap-3 rounded-[20px] bg-background/70 p-3 text-left ring-1 ring-border transition active:scale-[0.99] hover:bg-background/85"
          >
            <Avatar
              src={passenger?.avatar_url ?? (ride as { passenger_photo_url?: string | null }).passenger_photo_url ?? null}
              name={passenger?.name ?? "Passageiro"}
              size={52}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[20px] font-bold leading-tight tracking-tight">{passenger?.name ?? "Passageiro"}</div>
              <div className="mt-1 flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground">
                <Star className="h-3.5 w-3.5 fill-yellow-400 text-yellow-400" /> {passengerRatingText(passenger)}
                <span className="text-muted-foreground/50">·</span>
                <CatIcon className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>APOIS {(category?.label ?? "CAR").toUpperCase()}</span>
              </div>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/70" />
          </button>

          {/* Destination address */}
          <div className="flex items-start gap-3 rounded-[20px] bg-background/70 p-3 ring-1 ring-border">
            <span className="mt-1.5 h-3 w-3 shrink-0 rounded-full bg-destructive ring-2 ring-card animate-pulse" />
            <div className="min-w-0 flex-1">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-destructive">Destino</div>
              <div className="mt-0.5 line-clamp-2 text-[15px] text-foreground">
                {ride.destination_name || "Endereço não identificado"}
              </div>
            </div>
          </div>

          {/* Primary CTA — Finalizar corrida */}
          <DSButton onClick={onComplete} size="lg" className="w-full">
            <CheckCircle2 className="h-5 w-5" strokeWidth={2} />
            Finalizar corrida
          </DSButton>


          {/* Secondary circular actions — Call · Chat · Navigate */}
          <div className="mt-1 flex items-center justify-center gap-6">
            <CircleAction
              icon={Phone}
              label="Ligar"
              href={passenger?.phone ? `tel:${passenger.phone}` : undefined}
              disabled={!passenger?.phone}
            />
            <CircleAction
              icon={MessageCircle}
              label="Chat"
              onClick={() => toast.info("Chat em breve")}
            />
            <CircleAction
              icon={Navigation2}
              label="Navegar"
              href={navHref}
              target="_blank"
            />
          </div>

          {/* Safety card (SOS, share, incident) */}
          <SafetyCard
            role="driver"
            rideId={ride.id}
            counterpartLabel={`Passageiro ${passenger?.name ?? ""}`.trim()}
            shareInput={{
              role: "driver",
              status: ride.status,
              passengerName: passenger?.name ?? null,
              originName: ride.pickup_label ?? ride.origin_name ?? null,
              destinationName: ride.destination_name,
            }}
          />
        </div>
      </>
    );
  }

  const isArrived = phase === "motorista_chegou";

  return (
    <div className="flex flex-col gap-2.5 pt-1">
      {/* status pill */}
      <div className="flex items-center justify-between">
        <div className="min-w-0 flex items-center gap-2">
          <span className={`relative flex h-2 w-2 shrink-0`}>
            <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-70 ${header.dot}`} />
            <span className={`relative inline-flex h-2 w-2 rounded-full ${header.dot}`} />
          </span>
          <span className={`truncate text-[11px] font-bold uppercase tracking-widest ${header.tone}`}>{header.title}</span>
        </div>
        {isArrived && (
          <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.14em] text-primary ring-1 ring-primary/30">
            Peça o PIN
          </span>
        )}
      </div>

      {/* ETA / distância — apenas a caminho; ao chegar, esses dados são irrelevantes */}
      {!isArrived && (minutes != null || legKm != null) && (
        <div className="grid grid-cols-2 gap-2">
          <Metric label="ETA" value={minutes != null ? `${minutes} min` : "—"} highlight />
          <Metric label="Distância" value={legKm != null ? `${legKm.toFixed(1)} km` : "—"} />
        </div>
      )}

      {/* passageiro — compacto */}
      <div className="flex items-center gap-2 rounded-2xl bg-background/55 p-1.5 ring-1 ring-border/60">
        <button
          type="button"
          onClick={onOpenProfile}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-1 text-left transition active:scale-[0.99] hover:bg-background/70"
          aria-label="Ver perfil do passageiro"
        >
          <div className="shrink-0 rounded-full ring-2 ring-white/85 shadow-[0_6px_18px_-6px_rgba(0,0,0,0.5)]">
            <Avatar src={passenger?.avatar_url ?? (ride as { passenger_photo_url?: string | null }).passenger_photo_url ?? null} name={passenger?.name ?? "Passageiro"} size={44} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-semibold tracking-tight">{passenger?.name ?? "Passageiro"}</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <Star className="h-3 w-3 fill-yellow-400 text-yellow-400" /> {passengerRatingText(passenger)}
              <span className="text-muted-foreground/50">·</span>
              <span className="truncate">{paymentLabelFor(ride.payment_method)}</span>
            </div>
          </div>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/70" />
        </button>
        {passenger?.phone && (
          <a href={`tel:${passenger.phone}`}
            aria-label="Ligar para passageiro"
            className="active-press flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary ring-1 ring-primary/30 hover:bg-primary/20">
            <Phone className="h-[16px] w-[16px]" />
          </a>
        )}
      </div>

      {/* endereços compactos — 1 linha cada, sem espaços verticais grandes */}
      <div className="space-y-2 rounded-2xl bg-background/60 p-2.5 ring-1 ring-border">
        <div className="flex items-center gap-2.5">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-card ${
            toPickup ? "bg-[#F6BE1C] animate-pulse" : "bg-[#F6BE1C]/60"}`} />
          <div className="min-w-0 flex-1">
            <div className="text-[9.5px] uppercase tracking-widest text-muted-foreground leading-none mb-0.5">Embarque</div>
            <div className="truncate text-[13px] font-medium">{ride.pickup_short_label || ride.pickup_label || ride.origin_name || "—"}</div>
          </div>
          {toPickup && (
            <a target="_blank" rel="noreferrer"
              aria-label="Navegar até embarque"
              href={`https://www.google.com/maps/dir/?api=1&destination=${ride.origin_lat},${ride.origin_lng}&travelmode=driving`}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow shadow-primary/30">
              <Navigation2 className="h-4 w-4" />
            </a>
          )}
        </div>
        <div className="ml-[5px] h-2 w-px bg-border" />
        <div className="flex items-center gap-2.5">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-card bg-destructive/60" />
          <div className="min-w-0 flex-1">
            <div className="text-[9.5px] uppercase tracking-widest text-muted-foreground leading-none mb-0.5">Destino</div>
            <div className="truncate text-[13px] font-medium">{ride.destination_name || "—"}</div>
          </div>
        </div>
      </div>

      {/* Segurança — no estado "aguardando", vira accordion compacto para não empurrar o CTA */}
      {isArrived ? (
        <details className="group rounded-2xl bg-background/50 ring-1 ring-border/60 [&_summary::-webkit-details-marker]:hidden">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[12.5px] font-semibold text-foreground/90">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 text-primary" strokeWidth={2} />
              Segurança APOIS
            </span>
            <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90" />
          </summary>
          <div className="px-3 pb-3 pt-1">
            <SafetyCard
              role="driver"
              rideId={ride.id}
              counterpartLabel={`Passageiro ${passenger?.name ?? ""}`.trim()}
              shareInput={{
                role: "driver",
                status: ride.status,
                passengerName: passenger?.name ?? null,
                originName: ride.pickup_label ?? ride.origin_name ?? null,
                destinationName: ride.destination_name,
              }}
            />
          </div>
        </details>
      ) : (
        <SafetyCard
          role="driver"
          rideId={ride.id}
          counterpartLabel={`Passageiro ${passenger?.name ?? ""}`.trim()}
          shareInput={{
            role: "driver",
            status: ride.status,
            passengerName: passenger?.name ?? null,
            originName: ride.pickup_label ?? ride.origin_name ?? null,
            destinationName: ride.destination_name,
          }}
        />
      )}

      {/* CTA — sticky no rodapé da sheet para nunca sair da tela */}
      <div
        key={phase}
        className="sticky bottom-0 -mx-1 mt-1 animate-in fade-in slide-in-from-bottom-2 duration-300 bg-gradient-to-t from-card via-card/95 to-transparent px-1 pt-2"
        style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 4px)" }}
      >
        {isArrived && (
          <div className="space-y-2">
            <ActionButton label="Iniciar corrida" onClick={() => { setPinError(null); setPinCode(""); setPinOpen(true); }} icon={ChevronRight} emphasize />
            <button
              type="button"
              onClick={() => { setCancelReason("Passageiro não apareceu"); setCancelOpen(true); }}
              className="press-scale flex min-h-10 w-full items-center justify-center gap-2 rounded-2xl bg-destructive/10 px-4 py-2 text-[12px] font-bold uppercase tracking-[0.12em] text-destructive ring-1 ring-destructive/25 transition hover:bg-destructive/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/50"
            >
              <AlertTriangle className="h-3.5 w-3.5" strokeWidth={2} />
              Passageiro não apareceu
            </button>
          </div>
        )}
      </div>

      {cancelRideDialog}


      {/* Modal de validação do PIN de segurança — PIN é o herói da tela */}
      {pinOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm animate-in fade-in"
          onClick={() => { if (!pinBusy) { setPinOpen(false); setPinCode(""); setPinError(null); } }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-t-[28px] sm:rounded-[28px] bg-card ring-1 ring-border animate-sheet-in flex flex-col"
            style={{
              maxHeight: "calc(100dvh - env(safe-area-inset-top) - 16px)",
              boxShadow: "0 -32px 72px -20px rgba(0,0,0,0.6)",
            }}
          >
            {/* Header */}
            <div className="shrink-0 px-5 pt-3 pb-2">
              <div className="mx-auto mb-3 h-1.5 w-11 rounded-full bg-muted-foreground/30 sm:hidden" />
              <div className="flex items-center justify-between">
                <div className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-primary">
                  Código de segurança
                </div>
                <button
                  type="button"
                  onClick={() => { if (!pinBusy) { setPinOpen(false); setPinCode(""); setPinError(null); } }}
                  disabled={pinBusy}
                  aria-label="Fechar"
                  className="-mr-2 flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted/40 disabled:opacity-40"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Scroll area (protege telas 320) */}
            <div className="flex-1 overflow-y-auto px-5">
              <div className="text-center">
                <h3 className="text-[22px] font-extrabold leading-tight tracking-tight text-foreground">
                  Peça o PIN ao passageiro
                </h3>
                <p className="mx-auto mt-1.5 max-w-[260px] text-[13px] leading-snug text-muted-foreground">
                  Ele precisa informar o código de 4 dígitos para iniciar a viagem.
                </p>
              </div>

              {/* PIN input — herói visual */}
              <div className="relative mt-5">
                <input
                  autoFocus
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={4}
                  value={pinCode}
                  onChange={(e) => {
                    const v = e.target.value.replace(/\D/g, "").slice(0, 4);
                    setPinCode(v);
                    setPinError(null);
                  }}
                  onKeyDown={(e) => { if (e.key === "Enter") submitPin(); }}
                  aria-label="PIN de 4 dígitos"
                  className={`w-full rounded-[22px] bg-background/70 px-4 py-5 text-center text-[40px] font-black tracking-[0.55em] tabular-nums text-foreground caret-primary outline-none ring-2 transition ${
                    pinError
                      ? "ring-destructive/60 focus:ring-destructive"
                      : "ring-border/70 focus:ring-primary"
                  }`}
                  placeholder="————"
                />
                {/* Underlines dos 4 dígitos como affordance visual */}
                <div className="pointer-events-none absolute inset-x-0 bottom-3 flex items-center justify-center gap-[14%] px-8">
                  {[0, 1, 2, 3].map((i) => (
                    <span
                      key={i}
                      className={`h-[3px] w-[14%] rounded-full transition ${
                        pinCode.length > i ? "bg-primary" : "bg-border"
                      }`}
                    />
                  ))}
                </div>
              </div>

              {pinError && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-xl bg-destructive/10 px-3 py-2.5 text-[12.5px] font-medium text-destructive ring-1 ring-destructive/30"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{pinError}</span>
                </div>
              )}

              <p className="mt-4 text-center text-[11.5px] text-muted-foreground">
                Não inicie sem o código. O passageiro vê o PIN no app dele.
              </p>
            </div>

            {/* Footer sticky — CTA sempre visível */}
            <div
              className="shrink-0 border-t border-border/60 bg-card/95 backdrop-blur"
              style={{ padding: "12px 20px calc(env(safe-area-inset-bottom) + 16px)" }}
            >
              <div className="grid grid-cols-[auto_1fr] gap-2">
                <DSButton
                  variant="outline"
                  size="lg"
                  onClick={() => { if (!pinBusy) { setPinOpen(false); setPinCode(""); setPinError(null); } }}
                  disabled={pinBusy}
                >
                  Cancelar
                </DSButton>
                <DSButton
                  size="lg"
                  onClick={submitPin}
                  disabled={pinBusy || pinCode.length !== 4}
                >
                  {pinBusy ? "Validando…" : "Iniciar viagem"}
                </DSButton>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ActionButton({
  label, onClick, icon: Icon, variant = "primary", emphasize = false,
}: {
  label: string;
  onClick: () => void | Promise<void>;
  icon: React.ComponentType<{ className?: string }>;
  variant?: "primary" | "success";
  emphasize?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      disabled={busy}
      onClick={async () => { setBusy(true); try { await onClick(); } finally { setBusy(false); } }}
      className={`press-scale relative mt-1 flex w-full items-center justify-center gap-2 rounded-2xl min-h-14 py-4 text-[14px] font-bold uppercase tracking-[0.15em] transition disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-card ${
        variant === "success"
          ? "bg-primary text-primary-foreground shadow-[0_14px_32px_-14px_color-mix(in_oklab,var(--color-primary)_60%,transparent)] hover:brightness-105"
          : "bg-primary text-primary-foreground shadow-[0_14px_32px_-14px_color-mix(in_oklab,var(--color-primary)_60%,transparent)] hover:brightness-105"} ${
        emphasize ? "ring-2 ring-primary/40 ring-offset-2 ring-offset-card" : ""}`}>
      {emphasize && (
        <span className="pointer-events-none absolute inset-0 rounded-2xl ring-2 ring-primary/50 animate-ping opacity-40" />
      )}
      <Icon className="h-[17px] w-[17px]" />
      {busy ? "…" : label}
    </button>
  );
}

/* ============================================================
   AVALIAÇÃO + RESUMO
   ============================================================ */
function RatingScreen({
  ride, passenger, stars, setStars, comment, setComment, submitting, submitted,
  errorMessage, onSubmit, onDismiss, onSkip,
}: {
  ride: RideRow; passenger: Passenger | null;
  stars: number; setStars: (n: number) => void;
  comment: string; setComment: (s: string) => void;
  submitting: boolean; submitted: boolean;
  errorMessage: string | null;
  onSubmit: () => void; onDismiss: () => void; onSkip: () => void;
}) {
  const total = Number(ride.final_price ?? ride.estimated_price ?? 0);
  const paymentLabel = paymentLabelFor(ride.payment_method);
  const distanceLabel = ride.distance_km ? `${Number(ride.distance_km).toFixed(1)} km` : "—";
  const durationLabel = ride.duration_min ? `${Math.round(Number(ride.duration_min))} min` : "—";
  const category = RIDE_CATEGORIES.find((c) => c.key === ride.category);
  const CatIcon = category?.icon ?? RIDE_CATEGORIES[0].icon;
  const pickupLabel = ride.pickup_short_label || ride.pickup_label || ride.origin_name || "—";
  const destinationLabel = ride.destination_name || "—";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 animate-in fade-in duration-300"
      style={{ backdropFilter: "blur(10px) saturate(140%)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          (submitted ? onDismiss : onSkip)();
        }
      }}
    >
      <div className="w-full max-w-md rounded-t-[28px] bg-card p-5 pb-6 shadow-[0_-24px_80px_-24px_rgba(0,0,0,0.55)] ring-1 ring-border animate-sheet-in">
        <div className="mx-auto -mt-1 mb-5 h-1.5 w-11 rounded-full bg-muted-foreground/25" />

        {/* ===== SUCCESS HEADER — premium animated checkmark ===== */}
        <div className="flex flex-col items-center text-center">
          <div className="relative">
            <span
              className="absolute inset-0 rounded-full animate-ping bg-primary/30"
              style={{ animationDuration: "1600ms" }}
            />
            <div className="relative flex h-16 w-16 items-center justify-center rounded-full bg-primary shadow-[0_14px_36px_-14px_color-mix(in_oklab,var(--color-primary)_60%,transparent)] animate-in zoom-in-50 duration-500">
              <CheckCircle2 className="h-8 w-8 text-primary-foreground animate-in fade-in zoom-in-75 duration-700" strokeWidth={2.2} />
            </div>
          </div>
          <h2 className="mt-4 text-[26px] font-bold tracking-tight text-foreground">Corrida concluída</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">O passageiro chegou com segurança.</p>
        </div>

        {submitted ? (
          <>
            {/* Earnings card */}
            <div className="mt-5 rounded-[24px] bg-background/70 p-5 text-center ring-1 ring-border shadow-[0_10px_28px_-18px_rgba(0,0,0,0.25)] animate-in fade-in zoom-in-95 duration-400">
              <div className="text-[13px] font-medium text-muted-foreground">Ganhos da corrida</div>
              <div className="mt-1 text-[36px] font-bold tabular-nums leading-none tracking-tight text-primary">
                {formatBRL(total)}
              </div>
              <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-primary ring-1 ring-primary/25">
                <Banknote className="h-3 w-3" /> {paymentLabel}
              </div>
            </div>


            {/* Next status */}
            <div className="mt-4 flex items-center gap-3 rounded-[18px] bg-primary/10 p-3.5 ring-1 ring-primary/25 animate-in fade-in slide-in-from-bottom-2 duration-500">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
                <CheckCircle2 className="h-4 w-4" strokeWidth={2} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-semibold text-foreground">Pronto para novas corridas</div>
                <div className="text-[12px] text-muted-foreground">Você segue online e disponível.</div>
              </div>
            </div>

            <DSButton onClick={onDismiss} size="lg" className="mt-5 w-full">
              Concluir
            </DSButton>
          </>
        ) : (
          <>
            {/* ===== EARNINGS CARD ===== */}
            <div className="mt-5 rounded-[24px] bg-background/70 p-5 text-center ring-1 ring-border shadow-[0_10px_28px_-18px_rgba(0,0,0,0.25)] animate-in fade-in zoom-in-95 duration-400">
              <div className="text-[13px] font-medium text-muted-foreground">Ganhos da corrida</div>
              <div className="mt-1 text-[36px] font-bold tabular-nums leading-none tracking-tight text-primary">
                {formatBRL(total)}
              </div>
              <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-primary ring-1 ring-primary/25">
                <Banknote className="h-3 w-3" /> {paymentLabel}
              </div>
            </div>

            {/* ===== TRIP SUMMARY ===== */}

            <div className="mt-3 rounded-[20px] bg-background/60 p-3.5 ring-1 ring-border animate-in fade-in slide-in-from-bottom-2 duration-500">
              <div className="grid grid-cols-2 gap-3">
                <SummaryRow icon={<RouteIcon className="h-3.5 w-3.5" strokeWidth={1.75} />} label="Distância" value={distanceLabel} />
                <SummaryRow icon={<Clock className="h-3.5 w-3.5" strokeWidth={1.75} />} label="Duração" value={durationLabel} />
              </div>
              <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
                <div className="flex items-start gap-2.5">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Embarque</div>
                    <div className="line-clamp-1 text-[13px] text-foreground">{pickupLabel}</div>
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-destructive" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Destino</div>
                    <div className="line-clamp-1 text-[13px] text-foreground">{destinationLabel}</div>
                  </div>
                </div>
              </div>
            </div>

            {/* ===== PASSENGER CARD + RATING ===== */}
            <div className="mt-3 rounded-[20px] bg-background/60 p-4 ring-1 ring-border animate-in fade-in slide-in-from-bottom-2 duration-500">
              <div className="flex items-center gap-3">
                <Avatar
                  src={passenger?.avatar_url ?? (ride as { passenger_photo_url?: string | null }).passenger_photo_url ?? null}
                  name={passenger?.name ?? "Passageiro"}
                  size={48}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[16px] font-semibold leading-tight tracking-tight">{passenger?.name ?? "Passageiro"}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                    <CatIcon className="h-3 w-3" strokeWidth={1.75} />
                    <span>APOIS {(category?.label ?? "CAR").toUpperCase()}</span>
                  </div>
                </div>
              </div>
              <div className="mt-3 text-center">
                <div className="text-[12px] font-medium text-muted-foreground">Como foi o passageiro?</div>
                <div className="mt-1.5 flex items-center justify-center gap-1">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" onClick={() => setStars(n)} className="p-1 transition active:scale-90">
                      <Star
                        className={`h-8 w-8 transition ${
                          n <= stars ? "fill-amber-400 text-amber-400" : "text-muted-foreground/35"
                        }`}
                        strokeWidth={1.5}
                      />
                    </button>
                  ))}
                </div>
                <textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Comentário (opcional)"
                  className="mt-2.5 w-full resize-none rounded-[14px] bg-card p-2.5 text-[13px] ring-1 ring-border focus:outline-none focus:ring-primary/40"
                  rows={2}
                />
              </div>
            </div>

            {errorMessage && (
              <div className="mt-3 rounded-[14px] bg-destructive/10 px-3 py-2 text-[12px] text-destructive ring-1 ring-destructive/30">
                {errorMessage} Toque em <strong>Tentar novamente</strong> ou pule esta avaliação.
              </div>
            )}

            <DSButton disabled={submitting} onClick={onSubmit} size="lg" className="mt-4 w-full">
              {submitting ? "Enviando…" : errorMessage ? "Tentar novamente" : "Concluir"}
            </DSButton>
            <DSButton
              type="button"
              variant="ghost"
              onClick={onSkip}
              disabled={submitting}
              className="mt-1 w-full text-[12px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Pular avaliação
            </DSButton>
          </>
        )}
      </div>
    </div>
  );
}

function SummaryRow({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className="text-[15px] font-semibold tabular-nums text-foreground">{value}</div>
    </div>
  );
}

/* ============================================================
   TOP FLOATING GLASS STAT (usado na fase "a caminho")
   ============================================================ */
function TopStat({
  icon, value, unit, label, highlight,
}: { icon: ReactNode; value: string; unit?: string; label: string; highlight?: boolean }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center">
      <div className={`flex items-center gap-1.5 ${highlight ? "text-primary" : "text-foreground/85"}`}>
        {icon}
        <span className="text-[17px] font-extrabold tabular-nums leading-none">{value}</span>
        {unit && <span className="text-[11px] font-semibold uppercase tracking-wider opacity-70">{unit}</span>}
      </div>
      <div className="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">{label}</div>
    </div>
  );
}

function PickupNavOverlay({
  ride,
  passenger,
  etaSeconds,
  legKm,
  onOpenProfile,
  onArrive,
  onCancel,
}: {
  ride: RideRow;
  passenger: Passenger | null;
  etaSeconds: number | null;
  legKm: number | null;
  onOpenProfile?: () => void;
  onArrive: () => Promise<void> | void;
  onCancel: () => Promise<void> | void;
}) {
  const [arriveBusy, setArriveBusy] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const minutes = etaSeconds != null ? Math.max(1, Math.round(etaSeconds / 60)) : null;
  const arrivalTime = etaSeconds != null
    ? new Date(Date.now() + etaSeconds * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : null;

  const handleArrive = async () => {
    if (arriveBusy) return;
    setArriveBusy(true);
    try { await onArrive(); }
    finally { setArriveBusy(false); }
  };

  const handleCancel = async () => {
    if (cancelBusy) return;
    if (!window.confirm("Cancelar esta corrida?")) return;
    setCancelBusy(true);
    try { await onCancel(); }
    finally { setCancelBusy(false); }
  };

  return (
    <>
      <div className="fixed left-1/2 z-40 w-full max-w-md -translate-x-1/2 px-4 pointer-events-none" style={{ top: "calc(env(safe-area-inset-top) + 12px)" }}>
        <div className="pointer-events-auto rounded-[22px] border border-white/70 bg-white/90 px-4 py-3 shadow-[0_12px_36px_-16px_rgba(0,0,0,0.35)] backdrop-blur-md backdrop-saturate-150 animate-in fade-in slide-in-from-top-3 duration-300">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-70" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
              </span>
              <span className="truncate text-[11px] font-bold uppercase tracking-[0.16em] text-primary">Indo até o passageiro</span>
            </div>
            <button type="button" onClick={handleCancel} disabled={cancelBusy} aria-label="Cancelar corrida" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-black/[0.04] text-black/60 ring-1 ring-black/10 transition hover:bg-black/[0.08] hover:text-destructive disabled:opacity-50">
              <X className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <TopStat icon={<Clock className="h-[15px] w-[15px]" strokeWidth={1.75} />} value={minutes != null ? String(minutes) : "—"} unit="min" label="ETA" highlight />
            <div className="h-9 w-px bg-black/10" />
            <TopStat icon={<RouteIcon className="h-[15px] w-[15px]" strokeWidth={1.75} />} value={legKm != null ? legKm.toFixed(1) : "—"} unit="km" label="Até coleta" />
            <div className="h-9 w-px bg-black/10" />
            <TopStat icon={<MapPin className="h-[15px] w-[15px]" strokeWidth={1.75} />} value={arrivalTime ?? "—"} unit="" label="Chegada" />
          </div>
        </div>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.08] bg-[#0B0F17]/95 backdrop-blur-xl animate-in fade-in slide-in-from-bottom-2 duration-200" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        <div className="mx-auto flex w-full max-w-md flex-col gap-2.5 px-4 pb-3 pt-3">
          <button type="button" onClick={onOpenProfile} aria-label="Ver perfil do passageiro" className="flex min-w-0 items-center gap-2.5 rounded-2xl bg-white/[0.05] px-2.5 py-2 text-left ring-1 ring-white/10 transition active:scale-[0.99] hover:bg-white/[0.08]">
            <Avatar src={passenger?.avatar_url ?? (ride as { passenger_photo_url?: string | null }).passenger_photo_url ?? null} name={passenger?.name ?? "Passageiro"} size={38} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-bold leading-tight text-white">{passenger?.name ?? "Passageiro"}</div>
              <div className="mt-0.5 flex items-center gap-1 truncate text-[11.5px] text-white/60">
                <MapPin className="h-3 w-3 shrink-0" strokeWidth={2} />
                <span className="truncate">{ride.pickup_label || ride.origin_name || "Embarque"}</span>
              </div>
            </div>
            <a href={passenger?.phone ? `tel:${passenger.phone}` : undefined} onClick={(event) => event.stopPropagation()} aria-label="Ligar para o passageiro" className={`grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/[0.06] text-white ring-1 ring-white/10 transition active:scale-[0.95] hover:bg-white/[0.1] ${passenger?.phone ? "" : "pointer-events-none opacity-40"}`}>
              <Phone className="h-[16px] w-[16px]" strokeWidth={1.9} />
            </a>
          </button>

          <button type="button" disabled={arriveBusy} onClick={handleArrive} className="flex h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[#F6BE1C] text-[15px] font-bold uppercase tracking-[0.06em] text-black shadow-[0_10px_22px_-14px_rgba(246,190,28,0.45)] transition active:scale-[0.98] hover:brightness-[1.05] disabled:cursor-not-allowed disabled:opacity-60">
            {arriveBusy ? (
              <><span className="h-4 w-4 rounded-full border-2 border-black/70 border-t-transparent animate-spin" />Confirmando…</>
            ) : (
              <><CheckCircle2 className="h-5 w-5" strokeWidth={2} />Cheguei no embarque</>
            )}
          </button>
        </div>
      </div>
    </>
  );
}

/* ============================================================
   CIRCULAR SECONDARY ACTION (Call / Chat / Navigate)
   ============================================================ */
function CircleAction({
  icon: Icon, label, onClick, href, target, disabled,
}: {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  onClick?: () => void;
  href?: string;
  target?: string;
  disabled?: boolean;
}) {
  const cls =
    "press-scale flex h-12 w-12 items-center justify-center rounded-full bg-background ring-1 ring-border shadow-[0_8px_20px_-12px_rgba(0,0,0,0.25)] text-foreground transition hover:bg-muted/40 disabled:opacity-40 disabled:pointer-events-none";
  const content = <Icon className="h-[19px] w-[19px]" strokeWidth={1.75} />;
  return (
    <div className="flex flex-col items-center gap-1.5">
      {href && !disabled ? (
        <a href={href} target={target} rel={target === "_blank" ? "noreferrer" : undefined} aria-label={label} className={cls}>
          {content}
        </a>
      ) : (
        <button type="button" onClick={onClick} disabled={disabled} aria-label={label} className={cls}>
          {content}
        </button>
      )}
      <span className="sr-only">{label}</span>
    </div>
  );
}

/* ============================================================
   FULL-SCREEN NAVIGATION OVERLAY — Fase EM_VIAGEM
   Sem MovviSheet. Painel superior compacto (ETA/km/chegada) +
   painel inferior fixo (~128px) com passageiro, destino,
   ações rápidas e CTA "Finalizar corrida".
   ============================================================ */
function ActiveTripNavOverlay({
  ride,
  passenger,
  etaSeconds,
  legKm,
  onOpenProfile,
  onComplete,
}: {
  ride: RideRow;
  passenger: Passenger | null;
  etaSeconds: number | null;
  legKm: number | null;
  onOpenProfile?: () => void;
  onComplete: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const minutes = etaSeconds != null ? Math.max(1, Math.round(etaSeconds / 60)) : null;
  const arrivalTime = etaSeconds != null
    ? new Date(Date.now() + etaSeconds * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : null;

  const handleComplete = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onComplete();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível finalizar a corrida.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* Top overlay — instrução + ETA/km/chegada */}
      <div
        className="fixed left-1/2 z-40 -translate-x-1/2 px-4 w-full max-w-md pointer-events-none"
        style={{ top: "calc(env(safe-area-inset-top) + 12px)" }}
      >
        <div className="pointer-events-auto rounded-[22px] border border-white/70 bg-white/90 px-4 py-3 shadow-[0_12px_36px_-16px_rgba(0,0,0,0.35)] backdrop-blur-md backdrop-saturate-150 animate-in fade-in slide-in-from-top-3 duration-300">
          <div className="mb-2 flex items-center gap-2">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-70" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
            </span>
            <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-primary">
              Indo para o destino
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <TopStat
              icon={<Clock className="h-[15px] w-[15px]" strokeWidth={1.75} />}
              value={minutes != null ? String(minutes) : "—"}
              unit="min"
              label="ETA"
              highlight
            />
            <div className="h-9 w-px bg-black/10" />
            <TopStat
              icon={<RouteIcon className="h-[15px] w-[15px]" strokeWidth={1.75} />}
              value={legKm != null ? legKm.toFixed(1) : "—"}
              unit="km"
              label="Restante"
            />
            <div className="h-9 w-px bg-black/10" />
            <TopStat
              icon={<MapPin className="h-[15px] w-[15px]" strokeWidth={1.75} />}
              value={arrivalTime ?? "—"}
              unit=""
              label="Chegada"
            />
          </div>
        </div>
      </div>

      {/* Bottom compact bar — passageiro, destino, ações e CTA */}
      <div
        className="fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.08] bg-[#0B0F17]/95 backdrop-blur-xl animate-in fade-in slide-in-from-bottom-2 duration-200"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="mx-auto flex w-full max-w-md flex-col gap-2.5 px-4 pt-3 pb-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onOpenProfile}
              aria-label="Ver perfil do passageiro"
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl bg-white/[0.05] px-2.5 py-2 text-left ring-1 ring-white/10 transition active:scale-[0.99] hover:bg-white/[0.08]"
            >
              <Avatar
                src={passenger?.avatar_url ?? (ride as { passenger_photo_url?: string | null }).passenger_photo_url ?? null}
                name={passenger?.name ?? "Passageiro"}
                size={36}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-bold leading-tight text-white">
                  {passenger?.name ?? "Passageiro"}
                </div>
                <div className="mt-0.5 flex items-center gap-1 truncate text-[11.5px] text-white/60">
                  <MapPin className="h-3 w-3 shrink-0" strokeWidth={2} />
                  <span className="truncate">{ride.destination_name || "Destino"}</span>
                </div>
              </div>
            </button>
            <a
              href={passenger?.phone ? `tel:${passenger.phone}` : undefined}
              aria-label="Ligar para o passageiro"
              className={`grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/[0.05] text-white ring-1 ring-white/10 transition active:scale-[0.95] hover:bg-white/[0.1] ${
                passenger?.phone ? "" : "pointer-events-none opacity-40"
              }`}
            >
              <Phone className="h-[17px] w-[17px]" strokeWidth={1.9} />
            </a>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleComplete}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[#F6BE1C] text-[15px] font-bold uppercase tracking-[0.06em] text-black shadow-[0_10px_22px_-14px_rgba(246,190,28,0.45)] transition active:scale-[0.98] hover:brightness-[1.05] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? (
              <>
                <span className="h-4 w-4 rounded-full border-2 border-black/70 border-t-transparent animate-spin" />
                Finalizando…
              </>
            ) : (
              <>
                <CheckCircle2 className="h-5 w-5" strokeWidth={2} />
                Finalizar corrida
              </>
            )}
          </button>
        </div>
      </div>
    </>
  );
}
