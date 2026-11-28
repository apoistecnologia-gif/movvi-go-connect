import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { z } from "zod";
import {
  AlertTriangle,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  LockKeyhole,
  Mail,
  ShieldCheck,
} from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { loadDriverProfile } from "@/lib/driverProfile";
import { MovviLogo } from "@/components/MovviLogo";

export const Route = createFileRoute("/motorista/login")({
  head: () => ({ meta: [{ title: "Entrar — APOIS Motorista" }, { name: "robots", content: "noindex" }] }),
  component: DriverLoginPage,
});

const schema = z.object({
  email: z.string().trim().email("E-mail inválido"),
  password: z.string().min(1, "Informe a senha"),
});

const DriverRecoveryLink = Link as unknown as (props: {
  to: "/motorista/recuperar-senha";
  className?: string;
  children: React.ReactNode;
}) => React.ReactElement;

const LOGIN_TIMEOUT_MS = 20_000;

class NetworkTimeoutError extends Error {
  constructor(msg = "Sem resposta do servidor. Verifique sua conexão.") {
    super(msg);
    this.name = "NetworkTimeoutError";
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => reject(new NetworkTimeoutError()), ms);
    promise.then(
      (value) => { if (timer) clearTimeout(timer); resolve(value); },
      (error) => { if (timer) clearTimeout(timer); reject(error); },
    );
  });
}

function isNetworkFailure(error: unknown): boolean {
  if (error instanceof NetworkTimeoutError) return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /network|fetch failed|failed to fetch|load failed|timeout|timed out|abort/i.test(message);
}

function DriverLoginPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const inFlight = useRef(false);
  const navigated = useRef(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || loading) return;
    inFlight.current = true;
    setError(null);
    setLoading(true);

    try {
      let parsed: { email: string; password: string };
      try {
        parsed = schema.parse(Object.fromEntries(new FormData(event.currentTarget).entries()));
      } catch (zerr) {
        const first = zerr instanceof z.ZodError ? zerr.issues[0]?.message : null;
        setError(first ?? "Preencha os campos corretamente.");
        return;
      }

      let signInResult: Awaited<ReturnType<typeof supabase.auth.signInWithPassword>>;
      try {
        signInResult = await withTimeout(supabase.auth.signInWithPassword(parsed), LOGIN_TIMEOUT_MS);
      } catch (caughtError) {
        setError(isNetworkFailure(caughtError) ? "Falha de conexão. Verifique sua internet e tente novamente." : "Não foi possível entrar agora. Tente novamente.");
        return;
      }

      const { data, error: authError } = signInResult;
      if (authError) {
        setError(isNetworkFailure(authError) ? "Falha de conexão. Verifique sua internet e tente novamente." : "E-mail ou senha inválidos.");
        return;
      }
      if (!data?.session || !data?.user) { setError("Não foi possível iniciar a sessão. Tente novamente."); return; }

      const profileResult = await withTimeout(loadDriverProfile(), 10_000);
      if (!profileResult.ok) {
        if (profileResult.reason === "not_found") setError("Cadastro de motorista não encontrado. Use a opção de cadastro para concluir seu perfil.");
        else if (profileResult.reason === "no_session") setError("Sessão não confirmada. Tente novamente.");
        else setError(profileResult.message || "Falha ao consultar cadastro de motorista.");
        return;
      }

      const confirmed = await withTimeout(supabase.auth.getSession(), 5_000);
      if (!confirmed.data.session) { setError("Sessão não confirmada. Tente novamente."); return; }

      if (navigated.current) return;
      navigated.current = true;
      navigate({ to: profileResult.profile.approval_status === "aprovado" ? "/motorista/app" : "/motorista/status", replace: true });
    } catch (caughtError) {
      console.error("[apois.motorista.login] erro:", caughtError);
      setError(isNetworkFailure(caughtError) ? "Falha de conexão ao consultar cadastro. Tente novamente." : "Erro inesperado. Tente novamente.");
    } finally {
      setLoading(false);
      inFlight.current = false;
    }
  }

  return (
    <main data-apois-hml-official-brand="v1" className="relative min-h-[100dvh] min-w-0 overflow-hidden bg-[#F7F7F8] text-[#111111]">
      <div aria-hidden className="pointer-events-none absolute inset-0" style={{ background: "radial-gradient(circle at 50% 14%, rgba(229,27,35,0.09) 0%, transparent 48%), #F7F7F8" }} />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[36vh] opacity-25" style={{ background: "linear-gradient(180deg,transparent,rgba(229,27,35,.06))" }} />

      <div className="relative mx-auto flex min-h-[100dvh] w-full min-w-0 max-w-md flex-col overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+24px)] pt-[calc(env(safe-area-inset-top)+20px)] sm:px-5">
        <header className="flex justify-center pt-1 [&_[role=img]]:text-[#111111] [&_.text-foreground]:text-[#111111]"><MovviLogo size={112} showTagline productLabel="" /></header>

        <section className="mt-5 min-w-0">
          <h1 className="break-words text-[clamp(27px,9vw,31px)] font-black leading-[1.08] tracking-[-0.04em]">Bem-vindo(a) à<br /><span className="text-[#E51B23]">APOIS</span> Motorista</h1>
          <p className="mt-3 break-words text-[13px] font-medium leading-5 text-[#666B73]">Faça login para começar a receber corridas.</p>
        </section>

        <form onSubmit={onSubmit} method="post" className="mt-6 min-w-0 space-y-4" aria-busy={loading}>
          <label className="block min-w-0">
            <span className="mb-2 block text-[11px] font-black uppercase tracking-[0.12em] text-[#666B73]">E-mail</span>
            <div className="flex h-[58px] min-w-0 items-center gap-3 rounded-[17px] border border-[#E2E4E8] bg-white px-4 shadow-[inset_0_1px_0_rgba(255,255,255,.025)] focus-within:border-[#E51B23]/55 focus-within:ring-1 focus-within:ring-[#E51B23]/20">
              <Mail className="h-[20px] w-[20px] shrink-0 text-[#E51B23]" strokeWidth={1.9} aria-hidden="true" />
              <input name="email" type="email" required autoComplete="email" inputMode="email" placeholder="Digite seu e-mail" className="h-full min-w-0 flex-1 bg-transparent text-base font-semibold text-[#111111] outline-none placeholder:text-[#596372]" />
            </div>
          </label>

          <label className="block min-w-0">
            <span className="mb-2 block text-[11px] font-black uppercase tracking-[0.12em] text-[#666B73]">Senha</span>
            <div className="flex h-[58px] min-w-0 items-center gap-3 rounded-[17px] border border-[#E2E4E8] bg-white px-3 pl-4 shadow-[inset_0_1px_0_rgba(255,255,255,.025)] focus-within:border-[#E51B23]/55 focus-within:ring-1 focus-within:ring-[#E51B23]/20">
              <LockKeyhole className="h-[20px] w-[20px] shrink-0 text-[#E51B23]" strokeWidth={1.9} aria-hidden="true" />
              <input name="password" type={showPassword ? "text" : "password"} required autoComplete="current-password" placeholder="Digite sua senha" className="h-full min-w-0 flex-1 bg-transparent text-base font-semibold text-[#111111] outline-none placeholder:text-[#596372]" />
              <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"} aria-pressed={showPassword} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#666B73] transition active:scale-95 hover:bg-[#F7F7F8] hover:text-[#111111] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E51B23]">{showPassword ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}</button>
            </div>
          </label>

          <div className="flex justify-end"><DriverRecoveryLink to="/motorista/recuperar-senha" className="inline-flex min-h-11 items-center px-2 py-2 text-[12px] font-black text-[#E51B23] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E51B23]">Esqueci minha senha</DriverRecoveryLink></div>

          {error ? <div role="alert" aria-live="assertive" className="flex min-w-0 items-start gap-2 rounded-[16px] border border-red-400/20 bg-red-400/8 px-3.5 py-3 text-[11px] font-semibold leading-relaxed text-[#A30D14]"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span className="min-w-0 flex-1 break-words">{error}</span></div> : null}

          <button type="submit" disabled={loading} aria-busy={loading} className="flex min-h-[58px] w-full items-center justify-center gap-2 rounded-[17px] bg-[#E51B23] px-4 py-3 text-center text-[16px] font-black leading-5 text-white shadow-[0_20px_44px_-26px_rgba(229,27,35,0.9)] transition active:scale-[0.99] disabled:opacity-60">{loading ? <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden="true" /> : null}{loading ? "Entrando..." : "Entrar"}{!loading ? <ChevronRight className="h-5 w-5 shrink-0" strokeWidth={2.7} aria-hidden="true" /> : null}</button>
        </form>

        <div className="mt-5 min-w-0 text-center"><p className="break-words text-[12px] font-semibold text-[#666B73]">Ainda não tem uma conta?</p><Link to="/motorista/cadastro" className="mt-1 inline-flex min-h-11 max-w-full items-center justify-center gap-1.5 px-3 py-2 text-center text-[13px] font-black leading-5 text-[#E51B23] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E51B23]">Cadastrar como motorista<ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" /></Link></div>

        <div className="mt-4 flex min-w-0 items-start gap-3 rounded-[20px] border border-[#E2E4E8] bg-white px-4 py-3.5"><ShieldCheck className="mt-0.5 h-6 w-6 shrink-0 text-[#E51B23]" aria-hidden="true" /><div className="min-w-0"><p className="break-words text-[12px] font-black text-[#111111]">Sua segurança é prioridade</p><p className="mt-1 break-words text-[10.5px] font-medium leading-relaxed text-[#666B73]">PIN no embarque e recursos de segurança durante a corrida.</p></div></div>
      </div>
    </main>
  );
}
