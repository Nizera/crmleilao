"use client";
import { useEffect, useRef, useState } from "react";
import { getEnvelopePanelAction, getEnvelopePaymentAction } from "@/app/actions/envelopes";
import type { EnvelopeOrder, EnvelopePanelState } from "@/lib/envelopes";

type Saved = { id: string; dismissed: boolean };
const pendingStatus = (status: string) => ["creating", "pending", "review"].includes(status);

// Store only a purchase identifier. All payment data and ownership come from the server.
export function useEnvelopePayment(customerId: string, onConfirmed: (state: EnvelopePanelState) => void) {
  const [payment, setPayment] = useState<EnvelopeOrder | null>(null);
  const [checking, setChecking] = useState(false);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState("");
  const [recoverable, setRecoverable] = useState(false);
  const [showPayment, setShowPayment] = useState(false);
  const confirm = useRef(onConfirmed);
  useEffect(() => {confirm.current = onConfirmed;});
  const state = useRef({ saved: null as Saved | null, order: null as EnvelopeOrder | null, busy: false, lastCheck: 0, attempts: 0, generation: 0 });
  const storageKey = `envelope-payment:${customerId}`;
  function save(value: Saved | null) {
    state.current.saved = value;
    setRecoverable(!!value);
    try { if (value) sessionStorage.setItem(storageKey, JSON.stringify(value)); else sessionStorage.removeItem(storageKey); } catch { /* Recovery still works while this page stays open. */ }
  }
  function openPayment(order: EnvelopeOrder) {
    state.current.generation++;
    state.current.busy = false;
    state.current.order = order;
    state.current.attempts = 0;
    state.current.lastCheck = 0;
    save({id:order.id,dismissed:false});
    setError(""); setPaused(false); setChecking(false); setPayment(order); setShowPayment(true);
  }
  function closePayment() {
    // A response that began before dismissal must not overwrite later inventory actions.
    state.current.generation++;
    state.current.busy = false;
    const order = state.current.order;
    if (state.current.saved && (!order || pendingStatus(order.status))) save({...state.current.saved,dismissed:true});
    else save(null);
    setPayment(null); setError(""); setChecking(false); setShowPayment(false);
  }
  async function check(manual = false, foreground = false) {
    const current = state.current;
    const saved = current.saved;
    if (!saved || current.busy || document.visibilityState !== "visible") return;
    if (!manual && Date.now() - current.lastCheck < 2500) return;
    if (manual) current.attempts = 0;
    if (!manual && current.attempts >= 45) {setPaused(true); return;}
    const generation = current.generation;
    const valid = () => generation === state.current.generation;
    current.busy = true; current.lastCheck = Date.now(); current.attempts++;
    if (!saved.dismissed && (manual || foreground)) setChecking(true);
    try {
      const result = await getEnvelopePaymentAction(saved.id);
      if (!valid()) return;
      if (!result.ok) {setError("Não foi possível conferir agora. Seu pagamento foi preservado. Tente verificar novamente."); return;}
      current.order = result.data;
      if (!current.saved?.dismissed) setPayment(result.data);
      setError(""); setPaused(false);
      if (result.data.status === "paid") {
        const panel = await getEnvelopePanelAction();
        if (!valid()) return;
        if (!panel.ok) {setError("Pagamento confirmado. Toque em verificar para carregar seus pacotinhos."); return;}
        confirm.current(panel.data);
        if (current.saved?.dismissed) save(null);
      } else if (!pendingStatus(result.data.status)) save(null);
    } catch {
      if (valid()) setError("Não foi possível conferir agora. Seu pagamento foi preservado. Tente verificar novamente.");
    } finally {
      if (valid()) { current.busy = false; setChecking(false); }
    }
  }
  const checkRef = useRef(check);
  useEffect(() => {checkRef.current = check;});
  useEffect(() => {
    const current = state.current;
    current.generation++; current.order = null; current.saved = null; current.busy = false;
    const generation = current.generation;
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (saved && typeof saved.id === "string" && /^[0-9a-f-]{36}$/i.test(saved.id)) {
        current.saved = {id:saved.id,dismissed:saved.dismissed === true};
        queueMicrotask(() => {
          if (!current.saved || current.generation !== generation) return;
          setRecoverable(true);
          if (!current.saved.dismissed) {setChecking(true);setShowPayment(true);}
          void checkRef.current(true);
        });
      }
    } catch { /* Unavailable storage or an invalid local hint must not block checkout. */ }
    const resume = () => {
      if (document.visibilityState !== "visible" || !current.saved) return;
      current.attempts = 0; setPaused(false);
      void checkRef.current(false, true);
    };
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", resume);
    const timer = setInterval(() => {
      if (!current.saved || current.saved.dismissed || (current.order && !pendingStatus(current.order.status))) return;
      void checkRef.current();
    }, 5000);
    return () => {
      current.generation++;
      clearInterval(timer);
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [storageKey]);
  function resumePayment() {
    if (!state.current.saved) return;
    save({...state.current.saved,dismissed:false});
    state.current.attempts = 0;
    setPayment(state.current.order); setError(""); setPaused(false); setShowPayment(true);
    void check(true);
  }
  return {payment,checking,paused,error,recoverable,showPayment,openPayment,closePayment,resumePayment,checkPayment:() => check(true)};
}
