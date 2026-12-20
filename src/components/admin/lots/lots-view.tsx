"use client";
import {downloadCustomerLotsPdf} from "@/app/actions/customer-lots-pdf";
import { LotPrice } from "@/components/shared/lot-price";


import { useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  KeyRound,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  ArrowDownUp,
  Images,
  RotateCcw,
  Download,
  Printer,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { inviteLinkForCustomer } from "@/app/actions/invites";
import { getLotDetailAction, logWaMessage, setLotStatus, recoverExpiredLotAction, recoverCancelledLotsAction, deleteLotAction } from "@/app/actions/lots";
import { lotDeletionBlock } from "@/lib/lot-deletion";
import { LotStatusBadge } from "@/components/admin/lots/lot-status-badge";
import { LotFormSheet } from "@/components/admin/lots/lot-form";
import { ImageLightbox } from "@/components/client/image-lightbox";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  buildLotMessage,
  formatDateBR,
  lotImageUrl,
  LOT_STATUSES,
  LOT_STATUS_LABELS,
  waMessageLink,
  type Lot,
  type LotStatus,
} from "@/lib/lots";
import type { Player, StockItem } from "@/lib/stock";
import type { AppSettings } from "@/lib/settings";
import { spDayOf, spTimeOf, spToday } from "@/lib/dates";
import { LOT_SHIFTS, lotShiftRange, parseLotRange } from "@/lib/lot-filters";
import { adminListHref } from "@/lib/admin-list-filters";
import { LOT_SORTS, normalizeLotSort, type LotSort } from "@/lib/lot-sort";

const ALL = "all";

const formatQty = (qty: number | undefined) => (qty ? `${qty} un.` : "—");

export function LotsView({
  lots,
  total,
  page,
  pageSize,
  q,
  status,
  players,
  stock,
  settings,
  qtyByLot,
  dateFrom = "",
  dateTo = "",
  filterError = "",
  shippingDate = "",
  sort = "newest",
  withVoucher = false,
}: {
  lots: Lot[];
  total: number;
  page: number;
  pageSize: number;
  q: string;
  status: string;
  players: Player[];
  stock: StockItem[];
  settings: AppSettings;
  qtyByLot: Map<string, number>;
  dateFrom?: string;
  dateTo?: string;
  filterError?: string;
  shippingDate?: string;
  sort?: LotSort;
  withVoucher?: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState(q);
  const [advanced, setAdvanced] = useState(Boolean(dateFrom || filterError));
  const [from, setFrom] = useState(dateFrom);
  const [to, setTo] = useState(dateTo);
  const [day, setDay] = useState(dateFrom.slice(0, 10) || spToday());
  const [shift, setShift] = useState<keyof typeof LOT_SHIFTS>("day");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Lot | null>(null);
  const [gallery, setGallery] = useState<{ src: string; alt: string }[]>([]);
  const [imageIndex, setImageIndex] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();

  const [reportSelection,setReportSelection] = useState<Record<string,{customerId:string;name:string;status:string}>>({});
  const [downloadingReport,setDownloadingReport] = useState(false);
  const reportIds=Object.keys(reportSelection);
  const reportCustomers=new Set(Object.values(reportSelection).map(item=>item.customerId));
  const reportCustomer=Object.values(reportSelection)[0];
  const allCancelled = reportIds.length > 0 && Object.values(reportSelection).every(item => item.status === "cancelled");
  const hasCancelled = Object.values(reportSelection).some(item => item.status === "cancelled");
  const recoverSelected = () => {
    if (!allCancelled || pending) return;
    const who = reportCustomers.size === 1 ? ` de ${reportCustomer.name}` : ` de ${reportCustomers.size} clientes`;
    if (!window.confirm(`Recuperar os ${reportIds.length} lotes cancelados selecionados${who}? Todos voltarão para Aguardando pagamento com o prazo original reiniciado (12h no primeiro leilão de novos clientes, 24h nos demais). Advertências e bloqueios existentes não serão removidos. Nenhum Pix antigo será reutilizado. Se algum lote não puder ser recuperado, nenhum será alterado.`)) return;
    startTransition(async () => {
      const result = await recoverCancelledLotsAction(reportIds);
      if (!result.ok) { toast.error(result.error); return; }
      toast.success(`${result.data.count} lote(s) recuperado(s). Prazo de pagamento reiniciado.`);
      setReportSelection({}); router.refresh();
    });
  };
  const toggleReportLot=(lot:Lot,checked:boolean)=>{
    if(checked && reportIds.length>=200){toast.error("Selecione até 200 lotes por operação.");return;}
    setReportSelection(previous=>{const next={...previous};if(checked)next[lot.id]={customerId:lot.customer_id,name:lot.customer?.name||"Cliente",status:lot.status};else delete next[lot.id];return next;});
  };
  const visibleSelectable=lots.filter(lot=>lot.customer_id);
  const allVisibleSelected=visibleSelectable.length>0&&visibleSelectable.every(lot=>reportSelection[lot.id]);
  const toggleVisibleSelection=()=>{
    if(allVisibleSelected){
      setReportSelection(previous=>{const next={...previous};for(const lot of visibleSelectable)delete next[lot.id];return next;});
      return;
    }
    let capped=false;
    setReportSelection(previous=>{
      const next={...previous};
      for(const lot of visibleSelectable){
        if(next[lot.id])continue;
        if(Object.keys(next).length>=200){capped=true;break;}
        next[lot.id]={customerId:lot.customer_id,name:lot.customer?.name||"Cliente",status:lot.status};
      }
      return next;
    });
    if(capped)toast.info("Seleção limitada a 200 lotes por operação.");
  };
  const selectCancelledOnPage=()=>{
    const cancelled=lots.filter(lot=>lot.status==="cancelled"&&lot.customer_id);
    if(!cancelled.length){toast.info("Nenhum lote cancelado nesta página.");return;}
    setReportSelection(previous=>{
      const next={...previous};
      for(const lot of cancelled){
        if(Object.keys(next).length>=200) break;
        next[lot.id]={customerId:lot.customer_id,name:lot.customer?.name||"Cliente",status:lot.status};
      }
      return next;
    });
  };
  const downloadReport=async()=>{
    if(!reportIds.length||reportCustomers.size!==1||downloadingReport)return;
    setDownloadingReport(true);
    try{
      const result=await downloadCustomerLotsPdf(reportIds);
      if(!result.ok){toast.error(result.error);return;}
      const bytes=Uint8Array.from(atob(result.data.base64),char=>char.charCodeAt(0));
      const url=URL.createObjectURL(new Blob([bytes],{type:"application/pdf"}));
      const anchor=document.createElement("a");anchor.href=url;anchor.download=result.data.filename;document.body.appendChild(anchor);anchor.click();anchor.remove();
      window.setTimeout(()=>URL.revokeObjectURL(url),60000);
      toast.success("Relatório baixado.");
    }catch{toast.error("Não foi possível baixar o relatório. Atualize a página e tente novamente.");}
    finally{setDownloadingReport(false);}
  };

  const pages = Math.max(1, Math.ceil(total / pageSize));

  const removeLot = (lot: Lot) => {
    const blocked = lotDeletionBlock(lot);
    if (blocked) { toast.error(blocked); return; }
    if (!window.confirm(`Excluir definitivamente o lote ${lot.code}?\n${lot.title}\nCliente: ${lot.customer?.name || "Cliente cadastrado"}\n\nO lote sairá do painel e seus itens serão devolvidos ao estoque. Esta ação não pode ser desfeita pela tela.`)) return;
    startTransition(async () => {
      const result = await deleteLotAction(lot.id, lot.updated_at);
      if (!result.ok) { toast.error(result.error); return; }
      setReportSelection(previous => { const next = { ...previous }; delete next[lot.id]; return next; });
      if (editing?.id === lot.id) setEditing(null);
      toast.success(`Lote ${result.data.code} excluído.`);
      if (lots.length === 1 && page > 1) router.replace(buildHref(q, status, page - 1));
      router.refresh();
    });
  };

  const buildHref = (nextQuery: string, nextStatus: string, nextPage: number, range = { from: dateFrom, to: dateTo }, nextSort = sort) => {
    const params = new URLSearchParams();
    if (nextQuery.trim()) params.set("q", nextQuery.trim());
    if (nextStatus !== ALL) params.set("status", nextStatus);
    if (nextPage > 1) params.set("p", String(nextPage));
    if (range.from) params.set("from", range.from);
    if (range.to) params.set("to", range.to);
    if (shippingDate) params.set("shipping", shippingDate);
    if (nextSort !== "newest") params.set("sort", nextSort);
    if (withVoucher) params.set("voucher", "1");
    const search = params.toString();
    return `/admin/lotes${search ? `?${search}` : ""}`;
  };

  const search = (event: FormEvent) => {
    event.preventDefault();
    router.replace(buildHref(query, status, 1));
  };

  const changeFilter = (value: string) => {
    router.replace(buildHref(query, value, 1));
  };

  const openNew = () => {
    setEditing(null);
    setSheetOpen(true);
  };

  const openEdit = (lot: Lot) => {
    // A lista é magra: itens, fotos e descrição vêm do detalhe, senão o form
    // abriria vazio e apagaria dados no próximo save.
    startTransition(async () => {
      const result = await getLotDetailAction(lot.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setEditing(result.data);
      setSheetOpen(true);
    });
  };

  const openImages = (lot: Lot) => {
    startTransition(async () => {
      const result = await getLotDetailAction(lot.id);
      if (!result.ok) { toast.error(result.error); return; }
      const images = (result.data.images ?? [])
        .map(path => lotImageUrl(path))
        .filter((url): url is string => Boolean(url));
      if (!images.length) { toast.info("Este lote não possui imagens cadastradas."); return; }
      setGallery(images.map((src, index) => ({ src, alt: `Lote ${lot.code} · ${lot.title} · Foto ${index + 1}` })));
      setImageIndex(0);
    });
  };

  const changeStatus = (lot: Lot, next: LotStatus) => {
    if (next === lot.status) return;
    if (lot.charge_id && lot.status === "pending_payment" && !window.confirm(
      "Esta alteração encerrará o Pix aberto no Mercado Pago, incluindo os outros lotes dessa cobrança. O cliente poderá gerar um novo Pix com o total atualizado. Continuar?",
    )) return;
    startTransition(async () => {
      const result = await setLotStatus(lot.id, next);
      if (!result.ok) toast.error(result.error);
    });
  };

  const recoverLot = (lot: Lot) => {
    if (!window.confirm("Recuperar este lote? Ele voltará para o cliente com um novo prazo conforme a regra do lote (12h ou 24h). O Pix anterior não será reutilizado.")) return;
    startTransition(async () => {
      const result = await recoverExpiredLotAction(lot.id);
      if (!result.ok) { toast.error(result.error); return; }
      toast.success("Lote recuperado. O prazo original de pagamento foi reiniciado.");
      router.refresh();
    });
  };

  const sendWhatsApp = (lot: Lot) => {
    if (!lot.customer) return;
    const text = buildLotMessage(lot, settings.wa_notice_template);
    const link = waMessageLink(lot.customer.phone_e164, text);
    window.open(link, "_blank", "noopener,noreferrer");
    startTransition(async () => {
      const result = await logWaMessage({
        lot_id: lot.id,
        kind: "auction_notice",
        text_body: text,
        link,
      });
      if (!result.ok) toast.error(result.error);
    });
  };

  // Cliente ainda sem senha: o botão manda o convite de acesso em vez da
  // mensagem de lote. Assim que ele define a senha, volta a mensagem.
  const sendInvite = (lot: Lot) => {
    const customer = lot.customer;
    if (!customer) return;
    startTransition(async () => {
      const result = await inviteLinkForCustomer(customer.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      const url = result.data.url;
      const first = customer.name?.trim().split(" ")[0];
      const text = `Oi${first ? `, ${first}` : ""}! Seu acesso ao painel dos Caras das Legends: ${url}`;
      const link = waMessageLink(customer.phone_e164, text);
      window.open(link, "_blank", "noopener,noreferrer");

      const logged = await logWaMessage({
        customer_id: customer.id,
        kind: "access_invite",
        text_body: text,
        link,
      });
      if (!logged.ok) {
        toast.info(`Convite aberto, mas o registro falhou: ${logged.error}`);
      } else {
        toast.success("Convite aberto no WhatsApp.");
      }
    });
  };

  const hasAccess = (lot: Lot) => Boolean(lot.customer?.auth_user_id);

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-6 p-4 md:gap-8 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Lotes</h2>
          <p className="text-sm text-muted-foreground">
            {total === 0
              ? "Nenhum lote encontrado."
              : `${total} ${total === 1 ? "lote encontrado" : "lotes encontrados"}${dateFrom ? " no período selecionado" : ""}.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            asChild
            variant="outline"
            title="Imprime todos os lotes do filtro aplicado, agrupados por cliente"
          >
            <Link
              href={`/admin/lotes/imprimir${(() => {
                const params = new URLSearchParams();
                if (q.trim()) params.set("q", q.trim());
                if (status !== ALL) params.set("status", status);
                if (dateFrom) params.set("from", dateFrom);
                if (dateTo) params.set("to", dateTo);
                if (shippingDate) params.set("shipping", shippingDate);
                if (withVoucher) params.set("voucher", "1");
                const search = params.toString();
                return search ? `?${search}` : "";
              })()}`}
              target="_blank"
              rel="noopener noreferrer"
              aria-disabled={total === 0 || Boolean(filterError)}
              className={total === 0 || filterError ? "pointer-events-none opacity-50" : undefined}
            >
              <Printer />
              Imprimir tudo{total > 0 ? ` (${total})` : ""}
            </Link>
          </Button>
          <Button onClick={openNew}>
            <Plus />
            Novo lote
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <form onSubmit={search} className="flex min-w-0 basis-full items-center gap-2 sm:flex-1 sm:basis-0">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar por lote, código, cliente ou telefone"
              className="pl-9"
            />
          </div>
          <Button type="submit" variant="outline">
            Buscar
          </Button>
          {q && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setQuery("");
                router.replace(buildHref("", status, 1));
              }}
            >
              Limpar
            </Button>
          )}
        </form>

        <Button variant={withVoucher?"default":"outline"} aria-pressed={withVoucher} onClick={()=>{const href=new URL(buildHref(query,status,1),window.location.origin);if(withVoucher)href.searchParams.delete("voucher");else href.searchParams.set("voucher","1");router.replace(href.pathname+href.search);}}>Com voucher{withVoucher?" · ativo":""}</Button>
        <Link href="/admin/vouchers-leilao" className="px-2 py-2 text-sm font-semibold underline">Controle de vouchers</Link>
        <Select value={status} onValueChange={changeFilter}>
          <SelectTrigger className="w-full shrink-0 sm:w-56">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Todos os status</SelectItem>
            {LOT_STATUSES.map((item) => (
              <SelectItem key={item} value={item}>
                {LOT_STATUS_LABELS[item]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" title={`Ordenação: ${LOT_SORTS[sort].label}`}><ArrowDownUp className="size-4" />Ordenar{sort !== "newest" ? " · ativo" : ""}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-[min(520px,var(--radix-dropdown-menu-content-available-height))] w-80 max-w-[calc(100vw-24px)] overflow-y-auto p-2">
            <DropdownMenuLabel className="px-3 py-2">Ordenar todos os resultados</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup value={sort} onValueChange={value => router.replace(buildHref(query, status, 1, { from: dateFrom, to: dateTo }, normalizeLotSort(value)))}>
              {Object.entries(LOT_SORTS).map(([value, option]) => <DropdownMenuRadioItem key={value} value={value} className="min-h-9 py-2 pr-8 pl-3 leading-5">{option.label}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="outline" aria-expanded={advanced} onClick={() => {
          if (!advanced && !from && !to) { const range = lotShiftRange(day, shift); setFrom(range.from); setTo(range.to); }
          setAdvanced(!advanced);
        }}>
          Filtros avançados{dateFrom ? " · ativo" : ""}
        </Button>
      </div>

      {advanced && (
        <form className="min-w-0 space-y-4 rounded-lg border bg-muted/20 p-4" onSubmit={(event) => {
          event.preventDefault();
          const range = parseLotRange(from, to);
          if (range.error) return toast.error(range.error);
          router.replace(buildHref(query, status, 1, range));
        }}>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="min-w-0 space-y-1 text-sm">Dia do cadastro
              <Input type="date" value={day} onChange={(event) => {
                setDay(event.target.value);
                if (event.target.value) { const range = lotShiftRange(event.target.value, shift); setFrom(range.from); setTo(range.to); }
              }} />
            </label>
            <label className="min-w-0 space-y-1 text-sm">Atalho de período
              <select className="h-9 w-full min-w-0 rounded-md border bg-background px-3 text-sm" value={shift} onChange={(event) => {
                const value = event.target.value as keyof typeof LOT_SHIFTS;
                setShift(value);
                if (day) { const range = lotShiftRange(day, value); setFrom(range.from); setTo(range.to); }
              }}>
                {Object.entries(LOT_SHIFTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <Button type="button" variant="outline" className="self-end" onClick={() => {
              const range = lotShiftRange(spToday(), "day"); setDay(spToday()); setShift("day"); setFrom(range.from); setTo(range.to);
            }}>Hoje</Button>
            <label className="min-w-0 space-y-1 text-sm">Início
              <Input type="datetime-local" required value={from} onChange={(event) => setFrom(event.target.value)} className="min-w-0" />
            </label>
            <label className="min-w-0 space-y-1 text-sm">Fim
              <Input type="datetime-local" required value={to} onChange={(event) => setTo(event.target.value)} className="min-w-0" />
            </label>
          </div>
          <p className="text-xs text-muted-foreground">Horário de São Paulo. Filtra pela data/hora do cadastro. O início é incluído e o horário final fica para o próximo período. Você pode ajustar os horários livremente.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit">Aplicar filtros</Button>
            <Button type="button" variant="outline" onClick={() => { setFrom(""); setTo(""); setQuery(""); router.replace("/admin/lotes"); }}>Limpar todos os filtros</Button>
          </div>
        </form>
      )}
      {filterError && <p role="alert" className="text-sm text-destructive">{filterError}</p>}
      {shippingDate && <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 p-3 text-sm">
        <p>Envio previsto: {formatDateBR(shippingDate)}.</p>
        <Button asChild size="sm" variant="outline"><Link href={adminListHref("/admin/lotes", { q, status: status === ALL ? undefined : status, from: dateFrom, to: dateTo, sort: sort === "newest" ? undefined : sort })}>Remover filtro de envio</Link></Button>
      </div>}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 p-3">
        <div className="min-w-0 text-sm">
          {reportIds.length ? <><p className="break-words font-medium">{reportCustomers.size===1?reportCustomer?.name:`${reportCustomers.size} clientes`} · {reportIds.length} lote(s) selecionado(s)</p><p className="text-xs text-muted-foreground">Imprima os selecionados agrupados por cliente, recupere cancelados em massa, ou baixe o PDF de um mesmo cliente.</p></> : <p className="text-muted-foreground">Selecione os lotes visíveis para imprimir só os selecionados, ou marque cancelados para recuperar em massa.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {reportIds.length>0 && <Button type="button" variant="ghost" disabled={downloadingReport||pending} onClick={()=>setReportSelection({})}>Limpar seleção</Button>}
          <Button type="button" variant="outline" disabled={pending||downloadingReport||visibleSelectable.length===0} onClick={toggleVisibleSelection}>{allVisibleSelected?"Desmarcar lotes visíveis":"Selecionar lotes visíveis"}</Button>
          <Button type="button" variant="outline" disabled={pending||downloadingReport} onClick={selectCancelledOnPage}>Selecionar cancelados da página</Button>
          <Button asChild variant="outline" title="Imprime só os lotes selecionados, agrupados por cliente">
            <Link href={`/admin/lotes/imprimir?ids=${reportIds.join(",")}`} target="_blank" rel="noopener noreferrer" aria-disabled={reportIds.length===0} className={reportIds.length===0?"pointer-events-none opacity-50":undefined}><Printer />Imprimir selecionados{reportIds.length>0?` (${reportIds.length})`:""}</Link>
          </Button>
          <Button type="button" variant="outline" disabled={!allCancelled||pending||downloadingReport} onClick={recoverSelected}><RotateCcw />{pending?"Recuperando…":"Recuperar selecionados"}</Button>
          <Button type="button" variant="outline" disabled={!reportIds.length||reportCustomers.size!==1||downloadingReport||pending||hasCancelled} onClick={downloadReport}><Download />{downloadingReport?"Gerando PDF…":"Baixar relatório"}</Button>
        </div>
      </div>
      <div className="min-w-0 rounded-md border">
        <Table className="min-w-[1100px] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="w-9"><span className="sr-only">Selecionar lote</span></TableHead>
              <TableHead className="w-[72px]">Código</TableHead>
              <TableHead className="w-[104px]" title="Data e hora do cadastro, no horário de São Paulo">Cadastro</TableHead>
              <TableHead className="w-[22%]">Cliente</TableHead>
              <TableHead>Lote</TableHead>
              <TableHead className="hidden w-20 text-right text-xs md:table-cell">
                Figurinhas
              </TableHead>
              <TableHead className="w-[160px] text-right">Arremate</TableHead>
              <TableHead className="w-[152px]">Status</TableHead>
              <TableHead className="hidden w-24 md:table-cell">Envio</TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {lots.map((lot) => (
              <TableRow key={lot.id} data-state={reportSelection[lot.id]?"selected":undefined}>
                <TableCell>
                  <input type="checkbox" className="size-4 accent-yellow-500" aria-label={`Selecionar lote ${lot.code} para ações`} checked={!!reportSelection[lot.id]} disabled={downloadingReport||pending||!lot.customer_id} title="Selecionar lote" onChange={event=>toggleReportLot(lot,event.target.checked)} />
                </TableCell>
                <TableCell className="font-mono text-xs">{lot.code}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  <time dateTime={lot.created_at} title="Horário de São Paulo">
                    <span className="block text-sm">{formatDateBR(spDayOf(lot.created_at))}</span>
                    <span className="block text-xs text-muted-foreground">{spTimeOf(lot.created_at)}</span>
                  </time>
                </TableCell>
                <TableCell className="whitespace-normal">
                  <div className="flex min-w-0 flex-col">
                    <span className="line-clamp-2 break-words font-medium" title={lot.customer?.name ?? "Sem nome"}>
                      {lot.customer?.name ?? "Sem nome"}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {lot.customer?.phone_e164 ?? "—"}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="whitespace-normal">
                  <span className="line-clamp-2 break-words" title={lot.title}>{lot.title}</span>
                </TableCell>
                <TableCell className="hidden text-right tabular-nums text-muted-foreground md:table-cell">
                  {formatQty(qtyByLot.get(lot.id))}
                </TableCell>
                <TableCell className="overflow-hidden whitespace-normal text-right font-medium tabular-nums">
                  {<LotPrice value={lot.arremate_value} discount={lot.discount_amount} discountPercent={lot.discount_percent} voucher={lot.voucher_amount} stacked />}
                </TableCell>
                <TableCell className="whitespace-normal [&_[data-slot=badge]]:h-auto [&_[data-slot=badge]]:max-w-full [&_[data-slot=badge]]:whitespace-normal [&_[data-slot=badge]]:text-center">
                  <LotStatusBadge status={lot.status} size="sm" />
                  {lot.payment_expired_at && <span className="mt-1 block text-[10px] text-muted-foreground">Prazo de {lot.payment_term_hours ?? 24}h encerrado</span>}
                </TableCell>
                <TableCell className="hidden whitespace-nowrap text-muted-foreground md:table-cell">
                  {formatDateBR(lot.shipping_date)}
                </TableCell>
                <TableCell>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        disabled={pending}
                        aria-label={`Ações do lote ${lot.code}`}
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      {lot.status === "cancelled" && lot.payment_expired_at && (
                        <DropdownMenuItem disabled={pending} onSelect={() => recoverLot(lot)}>
                          <RotateCcw />
                          Recuperar lote
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onSelect={() => openImages(lot)}>
                        <Images />
                        Ver imagens
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => openEdit(lot)}>
                        <Pencil />
                        Editar
                      </DropdownMenuItem>
                      {hasAccess(lot) ? (
                        <DropdownMenuItem
                          disabled={!lot.customer}
                          onSelect={() => sendWhatsApp(lot)}
                        >
                          <MessageCircle />
                          Mensagem do lote
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem
                          disabled={!lot.customer}
                          onSelect={() => sendInvite(lot)}
                        >
                          <KeyRound />
                          Enviar convite
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel className="text-xs text-muted-foreground">
                        Mudar status
                      </DropdownMenuLabel>
                      {LOT_STATUSES.map((item) => (
                        <DropdownMenuItem
                          key={item}
                          disabled={item === lot.status}
                          onSelect={() => changeStatus(lot, item)}
                        >
                          {LOT_STATUS_LABELS[item]}
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" disabled={pending || Boolean(lotDeletionBlock(lot))} title={lotDeletionBlock(lot) ?? undefined} onSelect={() => removeLot(lot)}>
                        <Trash2 />
                        Excluir lote
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))}

            {lots.length === 0 && (
              <TableRow>
                <TableCell colSpan={10} className="h-32 text-center">
                  <span className="text-muted-foreground">
                    {total === 0 && !q && status === ALL
                      ? "Cadastre o primeiro arremate com o botão “Novo lote”."
                      : "Nenhum lote corresponde à busca."}
                  </span>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {total > pageSize && (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            Página {page} de {pages} · {total} lotes
          </span>
          <div className="flex gap-2">
            {page > 1 ? (
              <Button asChild variant="outline" size="sm">
                <Link href={buildHref(q, status, page - 1)}>
                  <ChevronLeft />
                  Anterior
                </Link>
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled>
                <ChevronLeft />
                Anterior
              </Button>
            )}
            {page < pages ? (
              <Button asChild variant="outline" size="sm">
                <Link href={buildHref(q, status, page + 1)}>
                  Próxima
                  <ChevronRight />
                </Link>
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled>
                Próxima
                <ChevronRight />
              </Button>
            )}
          </div>
        </div>
      )}

      <ImageLightbox images={gallery} index={imageIndex} onOpenChange={setImageIndex} />
      <LotFormSheet
        lot={editing}
        players={players}
        stock={stock}
        bidIncrement={settings.bid_increment}
        shippingWeekday={settings.shipping_weekday}
        open={sheetOpen}
        onOpenChange={(open) => {
          setSheetOpen(open);
          if (!open) setEditing(null);
        }}
      />
    </div>
  );
}
