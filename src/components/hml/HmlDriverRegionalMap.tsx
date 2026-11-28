import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { uuid } from "@/lib/hml-mobile-transport";
import { HmlRegionalMap } from "./HmlRegionalMap";

/** Only mounts the private regional map while the driver has a current session. */
export function HmlDriverRegionalMap({ position, recenterKey }: { position: { lat: number; lng: number } | null; recenterKey: number }) {
  const [account, setAccount] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let epoch = 0;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      epoch++;
      if (live) setAccount(uuid(session?.user.id) ? session.user.id : null);
    });
    const start = epoch;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (live && epoch === start) setAccount(!error && uuid(data.session?.user.id) ? data.session.user.id : null);
    }).catch(() => { if (live && epoch === start) setAccount(null); });
    return () => { live = false; subscription.unsubscribe(); };
  }, []);
  if (!account) return <div className="flex h-full items-center justify-center bg-[#F7F7F8] p-5 text-center text-sm text-[#111111]" role="status">Aguardando sessão para abrir o mapa próprio.</div>;
  return <HmlRegionalMap key={account} account={account} position={position} recenterKey={recenterKey} />;
}
