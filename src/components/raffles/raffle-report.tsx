"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PrintButton } from "@/components/admin/reports/print-button";
import { raffleMoney, raffleStatus } from "@/lib/raffles";
import { filterReport, groupReport, kinds, stages, type RaffleLine, type ReportFilters } from "@/lib/raffle-report";

const date=(s:string)=>s?s.split("-").reverse().join("/"):"A definir";
const base="/admin/rifa/relatorios";
const paymentStates=Object.fromEntries(["paid","pending","creating","review","expired","cancelled","failed"].map(k=>[k,raffleStatus[k]]));
const logistics:Record<string,string>={...stages,moved:"Movimentados"};
const empty={q:"",campaign:"",customer:"",status:"",from:"",to:"",kind:""};
const label="grid min-w-0 content-start gap-1.5 text-xs font-medium";
const select="h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm font-normal";

export function RaffleReport({rows,orders,initial}:{
  rows:RaffleLine[];orders:boolean;initial:Pick<ReportFilters,"campaign"|"status"|"q">;
}){
  const router=useRouter();
  const [filters,setFilters]=useState({...empty,...initial});
  const [marked,setMarked]=useState<Set<string>>(new Set());
  const options=useMemo(()=>{
    const byTitle=(a:[string,string],b:[string,string])=>a[1].localeCompare(b[1],"pt-BR");
    return {
      campaigns:Array.from(new Map(rows.map(r=>[r.campaign,r.title]))).sort(byTitle),
      customers:Array.from(new Map(rows.map(r=>[r.customer,r.name]))).sort(byTitle),
    };
  },[rows]);
  const states=orders?paymentStates:logistics;
  const invalid=!!filters.to&&filters.from>filters.to;
  const filtered=useMemo(()=>filterReport(rows,filters),[rows,filters]);
  const selected=filtered.filter(r=>marked.has(r.id));
  const report=groupReport(selected.length?selected:filtered);
  const title=orders?"Reservas e pagamentos":"Separação de prêmios";
  const change=(field:keyof ReportFilters,value:string)=>{
    setFilters(old=>({...old,[field]:value}));
    setMarked(new Set());
  };
  const toggle=(id:string)=>{
    const next=new Set(marked);
    if(next.has(id))next.delete(id);else next.add(id);
    setMarked(next);
  };
  function dropdown(field:keyof ReportFilters,caption:string,all:string,items:[string,string][]){
    return <label className={label}>{caption}
      <select className={select} value={filters[field]} onChange={e=>change(field,e.target.value)}>
        <option value="">{all}</option>
        {filters[field]&&!items.some(([id])=>id===filters[field])&&<option value={filters[field]}>Sem registros</option>}
        {items.map(([id,name])=><option value={id} key={id}>{name}</option>)}
      </select>
    </label>;
  }
  const summary=[filters.campaign&&options.campaigns.find(([id])=>id===filters.campaign)?.[1],
    filters.customer&&options.customers.find(([id])=>id===filters.customer)?.[1],
    states[filters.status]||"Todos os status",kinds[filters.kind],filters.q&&"Busca por “"+filters.q+"”",
    (orders?"Reserva":"Envio")+" · "+(filters.from||filters.to?
      filters.from===filters.to?date(filters.from):[filters.from&&"de "+date(filters.from),filters.to&&"até "+date(filters.to)].filter(Boolean).join(" "):"Todas as datas")
  ].filter(Boolean).join(" · ");
  const totals=(quantity:number,paid:number)=>orders?
    quantity+" cota(s) · Pago "+raffleMoney(paid/100):quantity+" item(ns)";
  const other=new URLSearchParams();
  if(!orders)other.set("tipo","reservas");
  if(filters.campaign)other.set("campaign",filters.campaign);
  return <main className="min-w-0 space-y-5 p-4 md:p-6 print:space-y-2 print:p-0">
    <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
      <div><h1 className="text-xl font-semibold tracking-tight">Relatórios de rifas</h1>
        <p className="text-sm text-muted-foreground">Agrupado por cliente. Marque linhas para imprimir apenas uma parte do resultado.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={()=>router.refresh()}><RefreshCw/>Atualizar</Button>
        <PrintButton disabled={invalid||!filtered.length} aria-label={selected.length?"Imprimir selecionados":"Imprimir resultado"}/>
      </div>
    </div>
    <nav className="flex flex-wrap gap-2 print:hidden" aria-label="Tipo de relatório">
      {[false,true].map(mode=><Button key={String(mode)} variant={mode===orders?"default":"outline"} asChild>
        <Link aria-current={mode===orders?"page":undefined} href={mode===orders?"#filtros":base+"?"+other.toString()}>{mode?"Reservas e pagamentos":"Prêmios e separação"}</Link>
      </Button>)}
    </nav>
    <div id="filtros" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 print:hidden">
      {dropdown("campaign","Rifa","Todas as rifas",options.campaigns)}
      {dropdown("customer","Cliente","Todos os clientes",options.customers)}
      {dropdown("status",orders?"Pagamento":"Movimentação","Todos os status",Object.entries(states))}
      {!orders&&dropdown("kind","Tipo de prêmio","Todos os tipos",Object.entries(kinds))}
      <label className={label}>{orders?"Reserva a partir de":"Envio a partir de"}<Input type="date" value={filters.from} onChange={e=>change("from",e.target.value)}/></label>
      <label className={label}>Até (inclusive)<Input type="date" value={filters.to} onChange={e=>change("to",e.target.value)}/></label>
      <label className={label+" lg:col-span-2"}>Buscar
        <Input type="search" placeholder={orders?"Cliente, campanha, pedido ou cota":"Cliente, campanha, prêmio, código ou cota"} value={filters.q} onChange={e=>change("q",e.target.value)}/>
      </label>
      <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-full">
        <Button size="sm" variant="outline" disabled={!filters.from} onClick={()=>change("to",filters.from)}>Somente o dia inicial</Button>
        <Button size="sm" variant="ghost" onClick={()=>{setFilters(empty);setMarked(new Set());}}>Limpar filtros</Button>
        <span className="ml-auto self-center text-sm text-muted-foreground">{filtered.length} registros</span>
      </div>
    </div>
    {invalid?<p role="alert">A data final precisa ser igual ou posterior à inicial.</p>:!filtered.length?
      <p className="border-y py-10 text-center text-sm text-muted-foreground">Nenhum registro com estes filtros.</p>:<>
      <div className="flex flex-wrap items-center gap-3 border-y py-2 text-sm print:hidden">
        <label className="flex items-center gap-2"><input type="checkbox" checked={selected.length===filtered.length}
          onChange={e=>setMarked(new Set(e.target.checked?filtered.map(r=>r.id):[]))}/>Selecionar tudo</label>
        {selected.length>0&&<Button variant="link" size="sm" onClick={()=>setMarked(new Set())}>Desmarcar todos</Button>}
        <span className="ml-auto font-medium">{selected.length?"Impressão de "+selected.length+" selecionado(s)":"Impressão de todos os resultados"}</span>
      </div>
      <section className="space-y-1">
        <h2 className="text-lg font-semibold">Rifas · {title}</h2>
        <p className="text-sm text-muted-foreground print:text-black">{summary}</p>
        {!orders&&<p className="text-xs text-muted-foreground">Somente prêmios de cotas pagas, sem itens cancelados. A separação segue o destinatário atual.</p>}
        <p className="font-semibold">{selected.length?"Seleção · ":""}{report.groups.length} cliente(s) · {totals(report.quantity,report.paid)}</p>
      </section>
      {groupReport(filtered).groups.map(g=>{
        const included=selected.length?g.items.filter(r=>marked.has(r.id)):g.items;
        return <section key={g.items[0].customer} className={included.length?"":"print:hidden"}>
          <div className="flex flex-wrap justify-between gap-1 border-y bg-muted/50 px-2 py-2 text-sm font-semibold print:break-after-avoid">
            <span>{g.name}</span><span>{totals(included.reduce((n,r)=>n+r.quantity,0),included.reduce((n,r)=>n+(r.status==="paid"?r.cents??0:0),0))}{orders&&" · "+included.reduce((n,r)=>n+(r.status==="paid"?r.coins??0:0),0).toLocaleString("pt-BR")+" CC"}</span>
          </div>
          {g.items.map(r=><label key={r.id} className={"flex cursor-pointer items-start gap-3 border-b px-2 py-2 text-sm print:break-inside-avoid print:text-xs "+(selected.length&&!marked.has(r.id)?"opacity-60 print:hidden":"")}>
            <input type="checkbox" className="mt-1 print:hidden" checked={marked.has(r.id)} onChange={()=>toggle(r.id)} aria-label={"Selecionar "+r.code}/>
            {!orders&&<span className="mt-0.5 hidden size-3 shrink-0 border border-black print:block"/>}
            <span className="grid min-w-0 flex-1 gap-1 sm:grid-cols-[8rem_1fr_10rem] print:grid-cols-[6rem_1fr_8rem]">
              <span>{date(r.date)}<small className="block break-all text-muted-foreground">{r.code}</small></span>
              <span className="min-w-0 wrap-anywhere">
                <strong>{orders?r.title:r.quantity+"× "+r.prize}</strong>
                {!orders&&<span className="block">{r.title} · {kinds[r.kind??""]}</span>}
                {!!r.quotas.length&&<span className="block tabular-nums">{r.quotas.length===1?"Cota ":"Cotas "}{r.quotas.join(", ")}</span>}
                {r.transferred&&<strong className="block">Destinatário alterado</strong>}
              </span>
              <span className="sm:text-right print:text-right">{orders&&<strong className="block">{r.coins?r.coins.toLocaleString("pt-BR")+" CC":raffleMoney((r.cents??0)/100)}</strong>}{states[r.status]??r.status}</span>
            </span>
          </label>)}
        </section>;
      })}
    </>}
  </main>;
}
