"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { MessageCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requestRaffleCode, verifyRaffleCode, reserveGuest, guestOrders, type GuestRow } from "@/app/actions/raffle-express";
import { raffleMoney, raffleStatus } from "@/lib/raffles";

type Selection={campaign:string;unit:number;total:number;quantity?:number;numbers?:number[]};

export function GuestCheckout({selection,close,login}:{selection:Selection;close:()=>void;login:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const previous=document.activeElement;
    const el=dialog.current!;
    el.showModal();
    return ()=>{el.close();if(previous instanceof HTMLElement)previous.focus();};
  },[]);
  return <dialog ref={dialog} aria-labelledby="guest-title" onCancel={close}
    className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/60">
    <div className="mb-4 flex items-center justify-between gap-2">
      <h2 id="guest-title" className="text-xl font-bold">Reservar sem senha</h2>
      <Button variant="ghost" size="icon" aria-label="Fechar" onClick={close}><X/></Button>
    </div>
    <GuestForm selection={selection}/>
    <Button variant="outline" className="mt-3 h-11 w-full" onClick={login}>Entrar pelo painel</Button>
  </dialog>;
}

export function GuestForm({selection}:{selection?:Selection}){
  const [phone,setPhone]=useState(""), [email,setEmail]=useState(""), [name,setName]=useState("");
  const [challenge,setChallenge]=useState(""), [code,setCode]=useState(""), [proof,setProof]=useState("");
  const [notify,setNotify]=useState(false), [error,setError]=useState("");
  const [orders,setOrders]=useState<GuestRow[]|null>(null), [page,setPage]=useState(0);
  const [busy,start]=useTransition();
  const key=useRef(""), input=useRef<HTMLInputElement>(null);
  useEffect(()=>{input.current?.focus();},[challenge,proof]);
  const run=(fn:()=>Promise<void>)=>start(async()=>{
    setError("");
    try{await fn();}catch{setError("Falha na conexão. Confira Minhas cotas antes de repetir a compra.");}
  });
  async function list(token:string,index:number){
    const r=await guestOrders(token,email,index);
    if(!r.ok) return setError(r.error);
    setPage(index);setOrders(r.data);
  }
  function submit(){
    run(async()=>{
      if(!challenge){
        const r=await requestRaffleCode(phone);
        if(!r.ok) return setError(r.error);
        setChallenge(r.data);return;
      }
      let access=proof;
      if(!access){
        const r=await verifyRaffleCode(challenge,code);
        if(!r.ok) return setError(r.error);
        access=r.data;setProof(access);
      }
      if(!selection) return list(access,0);
      key.current ||= crypto.randomUUID();
      const r=await reserveGuest({...selection,key:key.current,notify},{phone,email,name},access);
      if(!r.ok) return setError(r.error);
      window.location.assign(r.data.path);
    });
  }
  const count=selection?.quantity??selection?.numbers?.length??0;
  return <form className="grid min-w-0 gap-4 text-sm" onSubmit={e=>{e.preventDefault();submit();}}>
    {selection && <div className="rounded-xl bg-muted p-3">
      <div className="flex justify-between gap-2 font-bold"><span>{count} {count===1?"cota":"cotas"}</span>{raffleMoney(selection.total)}</div>
      <p className="mt-1 max-h-20 overflow-auto break-words">{selection.numbers?.join(", ")??"Sorteio automático dos números"}</p>
      <p className="mt-1 text-xs">A reserva de 10 minutos começa após a confirmação.</p>
    </div>}
    {!orders && <fieldset disabled={busy} className="grid min-w-0 gap-3">
      {!challenge ? <>
        <p>Use o WhatsApp e o e-mail da compra. Se já tem cadastro, informe os mesmos dados.</p>
        {selection && <label>Nome<Input autoComplete="name" minLength={2} maxLength={120} required value={name} onChange={e=>setName(e.target.value)}/></label>}
        <label>WhatsApp com DDD<Input ref={input} autoComplete="tel" type="tel" placeholder="(11) 99999-9999" required maxLength={25} value={phone} onChange={e=>setPhone(e.target.value)}/></label>
      </> : <p role="status">{proof?"WhatsApp confirmado.":"Confira o código de 6 dígitos no WhatsApp "+phone+". Ele vale por 5 minutos."}</p>}
      <label>E-mail da compra<Input type="email" autoComplete="email" maxLength={254} required value={email} onChange={e=>setEmail(e.target.value)}/></label>
      {challenge && !proof && <label>Código do WhatsApp<Input ref={input} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required maxLength={6} value={code} onChange={e=>setCode(e.target.value)}/></label>}
      {selection && challenge && <label className="flex items-start gap-2"><input className="mt-1 size-4 shrink-0" type="checkbox" checked={notify} onChange={e=>setNotify(e.target.checked)}/>Quero receber a reserva, lembrete de Pix, confirmação e aviso de prêmio no WhatsApp.</label>}
      <Button className="h-11" type="submit" disabled={busy}><MessageCircle/>{busy?"Aguarde…":!challenge?"Receber código pelo WhatsApp":selection?"Confirmar e gerar Pix":"Consultar minhas cotas"}</Button>
    </fieldset>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {orders && <>
      <p className="text-xs">Quer acessar o painel completo? Peça à equipe um convite para este mesmo cadastro.</p>
      {!orders.length && <p>Nenhuma outra reserva encontrada.</p>}
      {orders.map(o=><article key={o.code} className="grid gap-1 rounded-xl border p-3">
        <strong>{o.title}</strong>
        <span>{o.code} · {raffleStatus[o.status]} · {raffleMoney(o.amount)}</span>
        <p className="max-h-32 overflow-auto break-words">{o.numbers.join(", ")}</p>
        {o.path && <a href={o.path} className="font-bold underline">Pagar com Pix</a>}
      </article>)}
      <div className="flex justify-between">
        {page>0 && <Button type="button" variant="outline" disabled={busy} onClick={()=>run(()=>list(proof,page-1))}>Voltar</Button>}
        {orders.length===10 && <Button type="button" disabled={busy} onClick={()=>run(()=>list(proof,page+1))}>Mais reservas</Button>}
      </div>
    </>}
    {challenge && <button type="button" className="underline" disabled={busy} onClick={()=>{
      setOrders(null);setChallenge("");setCode("");setProof("");setError("");
      if(orders){setPhone("");setEmail("");}
    }}>{orders?"Sair da consulta":"Alterar dados ou pedir outro código"}</button>}
  </form>;
}
