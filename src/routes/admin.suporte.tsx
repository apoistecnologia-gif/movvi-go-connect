/* eslint-disable @typescript-eslint/no-explicit-any -- Temporary Phase 8 bridge until generated Supabase types include canonical admin RPCs. */
import { createFileRoute } from "@tanstack/react-router";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { VerifiedAdminAccessContext, hasAdminPermission } from "@/lib/adminAccess";
import { CheckCircle2, Clock, Inbox, RefreshCw, Search } from "lucide-react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { supabase } from "@/integrations/supabase/client";
import { updateAdminSupportTicket } from "@/lib/adminControlPlane";
import { completeSupportRows } from "@/lib/adminSupportPagination";
import {
  DSBadge,
  DSButton,
  DSCard,
  DSCardContent,
  DSInput,
  EmptyState,
  Loading,
} from "@/design-system";
import { formatDate } from "@/lib/formatters";
import { toast } from "sonner";

type Priority = "low" | "normal" | "high" | "urgent";
type TicketStatus = "open" | "in_progress" | "resolved" | "closed";

type Ticket = {
  id: string;
  protocol: string;
  passenger_id: string;
  ride_id: string | null;
  category: string;
  subject: string;
  message: string;
  status: TicketStatus;
  priority: Priority;
  created_at: string;
  updated_at: string;
};

type Passenger = { id: string; name: string | null; email: string | null; phone: string | null };

export const Route = createFileRoute("/admin/suporte")({
  head: () => ({ meta: [{ title: "Suporte — Admin APOIS" }] }),
  component: AdminSupportPage,
});

const STATUS_VALUES: TicketStatus[] = ["open", "in_progress", "resolved", "closed"];
const PRIORITY_VALUES: Priority[] = ["low", "normal", "high", "urgent"];

const STATUS_LABEL: Record<TicketStatus, string> = {
  open: "Aberto",
  in_progress: "Em atendimento",
  resolved: "Resolvido",
  closed: "Fechado",
};

const PRIORITY_LABEL: Record<Priority, string> = {
  low: "Baixa",
  normal: "Normal",
  high: "Alta",
  urgent: "Urgente",
};

function cleanText(value: unknown, fallback = "") {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  return text || fallback;
}

function normalizeStatus(value: unknown): TicketStatus {
  const normalized = cleanText(value).toLowerCase();
  return STATUS_VALUES.includes(normalized as TicketStatus) ? (normalized as TicketStatus) : "open";
}

function normalizePriority(value: unknown): Priority {
  const normalized = cleanText(value).toLowerCase();
  return PRIORITY_VALUES.includes(normalized as Priority) ? (normalized as Priority) : "normal";
}

function safeDate(value: unknown) {
  const date = new Date(String(value ?? ""));
  return Number.isNaN(date.getTime()) ? null : date;
}

function priorityVariant(priority: Priority): "danger" | "warning" | "muted" {
  if (priority === "urgent") return "danger";
  if (priority === "high") return "warning";
  return "muted";
}

function AdminSupportPage() {
  return <AdminLayout title="Central de Ocorrências" description="Acompanhe protocolos e solicitações de atendimento dos passageiros."><AdminSupportContent /></AdminLayout>;
}

function AdminSupportContent() {
  const access=useContext(VerifiedAdminAccessContext);
  const canRead=hasAdminPermission(access,"support.read");
  const [selectedCase,setSelectedCase]=useState<string|null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [passengers, setPassengers] = useState<Passenger[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | TicketStatus>("all");
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestRef = useRef(0);

  async function load() {
    if(!canRead)return;
    const requestId = ++requestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const assurance=await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if(assurance.error||assurance.data?.currentLevel!=="aal2")throw Error("mfa_required");
      const current=()=>requestId===requestRef.current&&navigator.onLine!==false;
      const db = supabase as any;
      const data=await completeSupportRows<Ticket>((from,to)=>db
        .from("passenger_support_tickets")
        .select("id,protocol,passenger_id,ride_id,category,subject,message,status,priority,created_at,updated_at",{count:"exact"})
        .order("created_at",{ascending:false}).order("id",{ascending:true}).range(from,to),current);
      if(!current())return;
      const nextTickets = data
        .filter((ticket) => Boolean(cleanText(ticket.id)) && Boolean(cleanText(ticket.passenger_id)))
        .map((ticket) => ({
          ...ticket,
          id: cleanText(ticket.id),
          protocol: cleanText(ticket.protocol, "Sem protocolo").slice(0, 80),
          passenger_id: cleanText(ticket.passenger_id),
          ride_id: cleanText(ticket.ride_id) || null,
          category: cleanText(ticket.category, "Não informada").slice(0, 100),
          subject: cleanText(ticket.subject, "Sem assunto").slice(0, 200),
          message: cleanText(ticket.message, "Mensagem não informada").slice(0, 5000),
          status: normalizeStatus(ticket.status),
          priority: normalizePriority(ticket.priority),
          created_at: safeDate(ticket.created_at)?.toISOString() ?? "",
          updated_at: safeDate(ticket.updated_at)?.toISOString() ?? "",
        }));
      const ids = [...new Set(nextTickets.map((ticket) => ticket.passenger_id).filter(Boolean))];
      if (!ids.length) {
        setPassengers([]);
      } else {
        const people:Passenger[]=[];
        for(let offset=0;offset<ids.length;offset+=100){
          if(!current())return;
          const result=await db.from("users").select("id,name,email,phone",{count:"exact"}).in("id",ids.slice(offset,offset+100));
          if(!current())return;
          if(result.error)throw result.error;
          if(result.count!==(result.data??[]).length)throw Error("support_snapshot_incomplete");
          people.push(...(result.data??[]));
        }
        setPassengers(
          people
            .filter((passenger) => Boolean(cleanText(passenger.id)))
            .map((passenger) => ({
              ...passenger,
              id: cleanText(passenger.id),
              name: cleanText(passenger.name) || null,
              email: cleanText(passenger.email) || null,
              phone: cleanText(passenger.phone) || null,
            })),
        );
      }
      if(current())setTickets(nextTickets);
    } catch (error) {
      if (requestId !== requestRef.current) return;
      setTickets([]);
      setPassengers([]);
      setLoadError(error instanceof Error&&error.message==="support_snapshot_incomplete"?"Consulta incompleta ou fila alterada durante a leitura. Os totais não podem ser confirmados. Atualize e tente novamente.":"Não foi possível carregar a fila de suporte agora. Tente novamente.");
      if (import.meta.env.DEV) console.warn("[APOIS Admin] falha ao carregar suporte", error);
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if(!canRead)return;
    void load();
    let refreshTimer: number | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer != null) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void load(), 250);
    };
    const channel = supabase
      .channel("admin-passenger-support-canonical")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "passenger_support_tickets" },
        scheduleRefresh,
      )
      .subscribe(status=>{if(status==="SUBSCRIBED")scheduleRefresh();});
    const onOffline=()=>{
      requestRef.current++;
      if(refreshTimer!=null)window.clearTimeout(refreshTimer);
      setTickets([]);setPassengers([]);setSelectedCase(null);setLoading(false);
      setLoadError("Conexão interrompida. Atualize após reconectar.");
    };
    window.addEventListener("online",scheduleRefresh);
    window.addEventListener("offline",onOffline);
    const onVisible = () => {
      if (document.visibilityState === "visible") scheduleRefresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      requestRef.current += 1;
      if (refreshTimer != null) window.clearTimeout(refreshTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online",scheduleRefresh);
      window.removeEventListener("offline",onOffline);
      void supabase.removeChannel(channel);
    };
  }, [canRead]);

  const passengerById = useMemo(
    () => new Map(passengers.map((passenger) => [passenger.id, passenger])),
    [passengers],
  );
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("pt-BR");
    return tickets.filter((ticket) => {
      if (statusFilter !== "all" && ticket.status !== statusFilter) return false;
      if (!needle) return true;
      const passenger = passengerById.get(ticket.passenger_id);
      return [
        ticket.protocol,
        ticket.subject,
        ticket.category,
        ticket.message,
        passenger?.name,
        passenger?.email,
        passenger?.phone,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLocaleLowerCase("pt-BR").includes(needle));
    });
  }, [passengerById, query, statusFilter, tickets]);

  async function update(ticket: Ticket, next: Partial<Pick<Ticket, "status" | "priority">>) {
    if (busyId) return;
    const status = normalizeStatus(next.status ?? ticket.status);
    const priority = normalizePriority(next.priority ?? ticket.priority);
    if (status === ticket.status && priority === ticket.priority) return;
    setBusyId(ticket.id);
    try {
      await updateAdminSupportTicket(ticket.id, status, priority);
      setTickets((current) =>
        current.map((row) => (row.id === ticket.id ? { ...row, status, priority } : row)),
      );
      toast.success("Ticket atualizado e auditado.");
    } catch (error) {
      toast.error("Não foi possível atualizar o ticket. Tente novamente.");
      if (import.meta.env.DEV) console.warn("[APOIS Admin] falha ao atualizar ticket", error);
    } finally {
      setBusyId(null);
    }
  }

  if(!canRead)return <p role="alert">Acesso de leitura ao suporte não autorizado.</p>;
  const openCount = tickets.filter((ticket) => ["open", "in_progress"].includes(ticket.status)).length;
  const urgentCount = tickets.filter(
    (ticket) => ticket.priority === "urgent" && !["resolved", "closed"].includes(ticket.status),
  ).length;

  return (
    <>
      <div className="mb-4 flex justify-end">
        <DSButton variant="outline" size="sm" onClick={()=>void load()} disabled={loading||Boolean(busyId)} className="min-h-11 gap-2" aria-busy={loading}>
          <RefreshCw className={`h-4 w-4 ${loading?"animate-spin":""}`} aria-hidden="true"/>{loading?"Atualizando…":"Atualizar"}
        </DSButton>
      </div>
      <DSCard className="mb-4 border-primary/20 bg-primary/5">
        <DSCardContent className="p-4 text-sm leading-6 text-muted-foreground">
          Nesta área você acompanha os chamados dos passageiros. A abertura de chamados próprios pelos motoristas ainda não está disponível.
        </DSCardContent>
      </DSCard>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Metric icon={Inbox} label="Total" value={tickets.length} />
        <Metric icon={Clock} label="Em aberto" value={openCount} />
        <Metric icon={CheckCircle2} label="Urgentes" value={urgentCount} />
      </div>

      <div className="mb-4 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
        <div className="relative min-w-0">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <DSInput
            className="min-h-11 pl-9 text-base"
            value={query}
            maxLength={160}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar protocolo, assunto, mensagem ou passageiro"
            aria-label="Buscar na fila de suporte"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value as "all" | TicketStatus)}
          className="min-h-11 rounded-md border border-input bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          aria-label="Filtrar tickets por status"
        >
          <option value="all">Todos</option>
          <option value="open">Aberto</option>
          <option value="in_progress">Em atendimento</option>
          <option value="resolved">Resolvido</option>
          <option value="closed">Fechado</option>
        </select>
      </div>

      {loading && !tickets.length ? (
        <div role="status" aria-live="polite">
          <Loading label="Carregando tickets..." />
        </div>
      ) : loadError ? (
        <DSCard className="border-destructive/30 bg-destructive/5">
          <DSCardContent className="space-y-3 p-4" role="alert">
            <p className="text-sm font-medium text-destructive">{loadError}</p>
            <DSButton variant="outline" className="min-h-11" onClick={() => void load()}>
              Tentar novamente
            </DSButton>
          </DSCardContent>
        </DSCard>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title="Nenhuma ocorrência encontrada"
          description={query.trim() || statusFilter !== "all" ? "Ajuste os filtros ou a busca." : "Aguarde novas solicitações de suporte."}
        />
      ) : (
        <div className="space-y-2">
          {filtered.map((ticket) => {
            const passenger = passengerById.get(ticket.passenger_id);
            return (
              <DSCard key={ticket.id}>
                <DSCardContent className="space-y-3 p-4">
                  <div className="flex min-w-0 flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="break-all font-mono text-xs text-primary">{ticket.protocol}</p>
                      <p className="mt-1 break-words font-semibold">{ticket.subject}</p>
                      <p className="break-words text-sm text-muted-foreground">
                        {passenger?.name || ticket.passenger_id.slice(0, 8)} · {ticket.category} ·{" "}
                        {ticket.created_at ? formatDate(ticket.created_at) : "Data não informada"}
                      </p>
                    </div>
                    <DSBadge
                      variant={ticket.status === "resolved" || ticket.status === "closed" ? "success" : "warning"}
                    >
                      {STATUS_LABEL[ticket.status]}
                    </DSBadge>
                    <DSBadge variant={priorityVariant(ticket.priority)}>{PRIORITY_LABEL[ticket.priority]}</DSBadge>
                  </div>

                  <p className="break-words whitespace-pre-wrap rounded-lg border border-border bg-muted/20 p-3 text-sm leading-6">
                    {ticket.message}
                  </p>
                  {ticket.ride_id && (
                    <p className="break-all text-sm text-muted-foreground">
                      Corrida relacionada: <span className="font-mono">{ticket.ride_id}</span>
                    </p>
                  )}

                  <DSButton variant="outline" className="min-h-11 w-full" onClick={()=>setSelectedCase(current=>current===ticket.id?null:ticket.id)} aria-expanded={selectedCase===ticket.id}>{selectedCase===ticket.id?"Fechar histórico":"Ver histórico e anexos"}</DSButton>
                  {selectedCase===ticket.id&&<AdminCaseReadRoom key={ticket.id} ticketId={ticket.id} ticketStatus={ticket.status}/>}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1 text-sm">
                      <span className="font-medium text-muted-foreground">Status</span>
                      <select
                        value={ticket.status}
                        disabled={Boolean(busyId)}
                        aria-busy={busyId === ticket.id}
                        onChange={(event) => void update(ticket, { status: event.target.value as TicketStatus })}
                        className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {STATUS_VALUES.map((status) => (
                          <option key={status} value={status}>{STATUS_LABEL[status]}</option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1 text-sm">
                      <span className="font-medium text-muted-foreground">Prioridade</span>
                      <select
                        value={ticket.priority}
                        disabled={Boolean(busyId)}
                        aria-busy={busyId === ticket.id}
                        onChange={(event) => void update(ticket, { priority: event.target.value as Priority })}
                        className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {PRIORITY_VALUES.map((priority) => (
                          <option key={priority} value={priority}>{PRIORITY_LABEL[priority]}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {busyId === ticket.id ? (
                    <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                      Salvando alteração…
                    </p>
                  ) : null}
                </DSCardContent>
              </DSCard>
            );
          })}
        </div>
      )}
    </>
  );
}

function Metric({ icon: Icon, label, value }: { icon: typeof Inbox; label: string; value: number }) {
  return (
    <DSCard>
      <DSCardContent className="flex min-w-0 items-center gap-3 p-4">
        <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0">
          <p className="break-words text-sm text-muted-foreground">{label}</p>
          <p className="text-xl font-bold tabular-nums">{Math.max(0, Number.isFinite(value) ? value : 0)}</p>
        </div>
      </DSCardContent>
    </DSCard>
  );
}

type CaseEventRow={id:string;actor_role:string;kind:string;visible_to_parties:boolean;message:string;created_at:string};
type CaseEvidenceRow={id:string;file_name:string;object_path:string;uploaded_at:string};
function AdminCaseReadRoom({ticketId,ticketStatus}:{ticketId:string;ticketStatus:TicketStatus}){
  const access=useContext(VerifiedAdminAccessContext);
  const allowed=hasAdminPermission(access,"support.read");
  const [events,setEvents]=useState<CaseEventRow[]>([]);
  const [files,setFiles]=useState<CaseEvidenceRow[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState(false);
  const [revision,setRevision]=useState(0);
  const [links,setLinks]=useState<Record<string,string>>({});
  const generation=useRef(0);
  const [draft,setDraft]=useState("");
  const [noteMode,setNoteMode]=useState(false);
  const [sending,setSending]=useState(false);
  const [sendError,setSendError]=useState<string|null>(null);
  const sendLock=useRef(false);
  useEffect(()=>{
    const request=++generation.current;
    setLoading(true);setError(false);setEvents([]);setFiles([]);setLinks({});
    if(!allowed)return;
    void (async()=>{
      try{
        const assurance=await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if(assurance.error||assurance.data?.currentLevel!=="aal2")throw Error("mfa_required");
        const db=supabase as any;
        const scope=await db.rpc("apois_case_access",{_ticket_id:ticketId});
        if(scope.error||scope.data!=="staff")throw Error("case_forbidden");
        const current=()=>generation.current===request&&navigator.onLine!==false;
        const [timeline,evidence]=await Promise.all([
          completeSupportRows<CaseEventRow>((from,to)=>db.from("apois_case_events").select("id,actor_role,kind,visible_to_parties,message,created_at",{count:"exact"}).eq("ticket_id",ticketId).order("created_at",{ascending:true}).order("id",{ascending:true}).range(from,to),current),
          completeSupportRows<CaseEvidenceRow>((from,to)=>db.from("apois_case_evidence").select("id,file_name,object_path,uploaded_at",{count:"exact"}).eq("ticket_id",ticketId).order("uploaded_at",{ascending:true}).order("id",{ascending:true}).range(from,to),current)
        ]);
        if(!current())return;
        setEvents(timeline);setFiles(evidence);
      }catch{if(generation.current===request)setError(true);}
      finally{if(generation.current===request)setLoading(false);}
    })();
    return()=>{generation.current++;};
  },[ticketId,allowed,revision]);
  async function sendEvent(){
    const message=draft.trim();
    if(!allowed||sendLock.current||message.length<3||message.length>4000||(!noteMode&&!["open","in_progress"].includes(ticketStatus)))return;
    const request=generation.current;
    sendLock.current=true;setSending(true);setSendError(null);
    try{
      const assurance=await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      const db=supabase as any;
      const scope=await db.rpc("apois_case_access",{_ticket_id:ticketId});
      if(generation.current!==request||assurance.error||assurance.data?.currentLevel!=="aal2"||scope.error||scope.data!=="staff")throw Error("forbidden");
      const result=await db.rpc(noteMode?"apois_case_internal_note":"apois_case_reply",{_ticket_id:ticketId,_message:message});
      if(result.error||typeof result.data!=="string"||!result.data)throw Error("unconfirmed");
      if(generation.current===request){setDraft("");setRevision(v=>v+1);toast.success(noteMode?"Nota interna registrada.":"Resposta registrada.");}
    }catch{if(generation.current===request)setSendError("Não foi possível confirmar o registro. Atualize o histórico antes de reenviar.");}
    finally{sendLock.current=false;setSending(false);}
  }
  async function prepareFile(file:CaseEvidenceRow){
    const request=generation.current;
    try{
      const assurance=await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      const scope=await (supabase as any).rpc("apois_case_access",{_ticket_id:ticketId});
      if(generation.current!==request||!allowed||assurance.error||assurance.data?.currentLevel!=="aal2"||scope.error||scope.data!=="staff"||!file.object_path.startsWith(ticketId+"/"))throw Error("forbidden");
      const result=await supabase.storage.from("apois-case-evidence").createSignedUrl(file.object_path,60);
      if(result.error||!result.data?.signedUrl)throw Error("signed_url_failed");
      if(generation.current===request)setLinks(old=>({...old,[file.id]:result.data.signedUrl}));
    }catch{if(generation.current===request)setError(true);}
  }
  return <section className="space-y-3 rounded-xl border border-border p-3" aria-label="Histórico e anexos do protocolo">
    <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">Histórico do atendimento</h3><DSButton variant="outline" size="sm" disabled={loading||sending} onClick={()=>setRevision(v=>v+1)}>Atualizar</DSButton></div>
    {loading?<p role="status">Carregando histórico…</p>:null}
    {error?<p role="alert" className="text-destructive text-sm">Não foi possível confirmar o acesso ou carregar os dados. Atualize e tente novamente.</p>:null}
    {!loading&&!error&&!events.length?<p className="text-sm text-muted-foreground">Nenhuma atualização registrada.</p>:null}
    {events.map(event=><article key={event.id} className="rounded-lg border border-border p-3 text-sm">
      <p className="font-semibold">{event.actor_role==="staff"?"Equipe APOIS":event.actor_role==="driver"?"Motorista":"Passageiro"} · {safeDate(event.created_at)?formatDate(event.created_at):"Data indisponível"}</p>
      {!event.visible_to_parties?<p className="text-xs font-bold text-amber-700">Nota interna — não visível aos participantes</p>:null}
      <p className="whitespace-pre-wrap break-words">{event.message}</p>
    </article>)}
    <h3 className="font-semibold">Anexos privados</h3>
    {!loading&&!files.length?<p className="text-sm text-muted-foreground">Nenhum anexo disponível.</p>:null}
    {files.map(file=><div key={file.id} className="space-y-1 rounded-lg border border-border p-3 text-sm"><p className="break-words">{file.file_name}</p><DSButton variant="outline" size="sm" onClick={()=>void prepareFile(file)}>Preparar acesso temporário</DSButton>{links[file.id]?<a className="block underline text-primary" href={links[file.id]} target="_blank" rel="noopener noreferrer">Abrir anexo (link de 60 segundos)</a>:null}</div>)}
    <div className="space-y-2 border-t border-border pt-3">
      <h3 className="font-semibold">Registrar manifestação da equipe</h3>
      <label className="block text-sm">Visibilidade<select className="mt-1 min-h-11 w-full rounded-md border border-input bg-background p-2" value={noteMode?"internal":"public"} disabled={sending} onChange={event=>setNoteMode(event.target.value==="internal")}><option value="public">Resposta aos participantes</option><option value="internal">Nota interna da equipe</option></select></label>
      <p className="text-xs text-muted-foreground">{noteMode?"Somente a equipe autorizada poderá ler esta nota.":"A resposta poderá ser lida pelos participantes autorizados."}</p>
      <textarea aria-label="Manifestação da equipe" className="min-h-24 w-full rounded-md border border-input bg-background p-3 text-sm" value={draft} maxLength={4000} disabled={sending} onChange={event=>setDraft(event.target.value)}/>
      <DSButton className="min-h-11 w-full" disabled={loading||sending||draft.trim().length<3||(!noteMode&&!["open","in_progress"].includes(ticketStatus))} onClick={()=>void sendEvent()}>{sending?"Registrando…":noteMode?"Registrar nota interna":"Enviar resposta"}</DSButton>
      {sendError?<p role="alert" className="text-sm text-destructive">{sendError}</p>:null}
    </div>
    <p className="text-xs text-muted-foreground">Histórico e anexos paginados; consultas incompletas são rejeitadas. Respostas e notas seguem as permissões vigentes do servidor.</p>
  </section>;
}
