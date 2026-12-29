"use client";

import {filterReportCustomers} from "@/lib/report-search";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import {filterReportMovement, type ReportMovementFilter} from "@/lib/report-movement";
import { toast } from "sonner";
import { CalendarClock, Eye, LoaderCircle, PackageCheck } from "lucide-react";
import { getLotDetailAction } from "@/app/actions/lots";
import { ImageLightbox } from "@/components/client/image-lightbox";

import { changeReportItemsShippingAction, getSeparationReportAction, moveReportItemsToBoxesAction, unmoveReportItemsAction } from "@/app/actions/reports";
import { handleStoreOrderAction } from "@/app/actions/store";
import { PrintButton } from "@/components/admin/reports/print-button";
import { BoxPhotoButton } from "@/components/admin/reports/box-photo-button";
import { boxPhotoDatesForCustomer } from "@/lib/box-photo";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatPhoneBR } from "@/lib/customers";
import { formatDateBR, lotImageUrl, LOT_STATUS_LABELS, nextShippingDate, previousShippingDate } from "@/lib/lots";
import type { SeparationAddress, SeparationReport } from "@/lib/reports-server";
import { WEEKDAY_LABELS_FULL } from "@/lib/settings";
import { isoDayAdd, spDayOf, spTimeOf } from "@/lib/dates";

const ALL = "all";
const UNMOVED = "unmoved";
const MOVED = "moved";

function lotRegistrationLabel(createdAt: string): string {
  if (!createdAt || Number.isNaN(Date.parse(createdAt))) return "";
  const day = spDayOf(createdAt);
  const time = spTimeOf(createdAt);
  const hour = Number(time.slice(0, 2));
  const period = hour >= 6 && hour < 12 ? "Manhã" : hour >= 12 && hour < 18 ? "Tarde" : "Noite";
  const auctionDay = hour < 6 ? isoDayAdd(day, -1) : day;
  return `Cadastro: ${formatDateBR(day)} às ${time} · ${period}${auctionDay !== day ? ` de ${formatDateBR(auctionDay)}` : ""}`;
}

/** Dia da semana por extenso de uma data ISO. Cálculo em UTC puro: idêntico
 *  no servidor e no cliente (sem hydration mismatch). */
function weekdayOf(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return "";
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return WEEKDAY_LABELS_FULL[day] ?? "";
}

function addressLine(address: SeparationAddress): string {
  const street = [address.street, address.number].filter(Boolean).join(", ");
  const withComplement = address.complement
    ? `${street} - ${address.complement}`
    : street;
  const city = [address.city, address.state].filter(Boolean).join("/");
  const place = [address.district, city].filter(Boolean).join(", ");
  const cep = address.cep ? `CEP ${address.cep}` : "";
  return [withComplement, place, cep].filter(Boolean).join(" · ");
}

function shippingLabel(day?: string): string {
  if (!day) return "";
  const overdue = day < spDayOf(new Date().toISOString());
  return `Envio previsto: ${formatDateBR(day)}${overdue ? " · Data prevista já passou" : ""}`;
}

function movementLabel(movedAt?: string | null, dispatched = false): string {
  if (movedAt) return `Movimentado em ${formatDateBR(spDayOf(movedAt))} às ${spTimeOf(movedAt)}${dispatched ? " · Já enviado" : ""}`;
  return dispatched ? "Já enviado · Sem registro de separação" : "Não movimentado · A separar";
}

type Props = {
  initialDate: string;
  initialReport: SeparationReport;
  readOnly?: boolean;
};

type MoveConfirmation = {
  ids: string[];
  description: string;
  clearSelection?: boolean;
  store?: {
    orderId: string;
    status: string;
    declaredValue: string;
  };
};

export function SeparationReportView({ initialDate, initialReport, readOnly = false }: Props) {
  const [storeDeclared,setStoreDeclared]=useState<Record<string,string>>({});
  const [date, setDate] = useState(initialDate);
  const [specificDate, setSpecificDate] = useState(initialDate === ALL ? spDayOf(new Date().toISOString()) : initialDate);
  const [report, setReport] = useState(initialReport);
  const [customerId, setCustomerId] = useState(ALL);
  const [search,setSearch] = useState("");
  const [movementFilter, setMovementFilter] = useState<ReportMovementFilter>(UNMOVED);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [moveConfirmation, setMoveConfirmation] = useState<MoveConfirmation | null>(null);
  const [postponeOpen, setPostponeOpen] = useState(false);
  const [postponeIds, setPostponeIds] = useState<string[]>([]);
  const [postponeRequestId, setPostponeRequestId] = useState<string | null>(null);
  const [postponeReason, setPostponeReason] = useState("");
  const [postponeResponsible, setPostponeResponsible] = useState("");
  const [postponeError, setPostponeError] = useState<string | null>(null);
  const [changeDirection, setChangeDirection] = useState<"postpone" | "anticipate">("postpone");
  const [changeTargetDate, setChangeTargetDate] = useState("");
  const [gallery, setGallery] = useState<{ src: string; alt: string }[]>([]);
  const [imageIndex, setImageIndex] = useState<number | null>(null);
  const [loadingImages, setLoadingImages] = useState<string | null>(null);
  const [showMovedPhotoHint, setShowMovedPhotoHint] = useState(false);
  const [isPending, startTransition] = useTransition();
  const busy = useRef(false);
  const moveConfirming = useRef(false);
  const postponeConfirming = useRef(false);
  const idleErrorShown = useRef(false);
  useEffect(() => { busy.current = isPending || moveConfirmation !== null || postponeOpen || selectedIds.length > 0; }, [isPending, moveConfirmation, postponeOpen, selectedIds.length]);

  // A report left open by SAC must reload movements saved by another operator.
  useEffect(() => {
    let disposed = false;
    let refreshing = false;
    const refresh = () => {
      if (disposed || refreshing || busy.current || document.visibilityState === "hidden" || !navigator.onLine) return;
      refreshing = true;
      startTransition(async () => {
        try {
          const result = await getSeparationReportAction(date);
          if (disposed) return;
          if (result.ok) { setReport(result.data); idleErrorShown.current = false; }
          else if (!idleErrorShown.current) { idleErrorShown.current = true; toast.error(result.error); }
        } catch {
          // A suspended phone, failed request or old deployment must not unmount the report.
          // Keep current data and let the next focus/interval retry this read-only operation.
        } finally {
          refreshing = false;
        }
      });
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const interval = window.setInterval(refresh, 120_000);
    return () => {
      disposed = true;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(interval);
    };
  }, [date]);

  const openImages = async (id: string) => {
    if (loadingImages) return;
    setLoadingImages(id);
    try {
      const result = await getLotDetailAction(id);
      if (!result.ok) { toast.error(result.error); return; }
      const lot = result.data;
      const images = (lot.images ?? []).map(path => lotImageUrl(path)).filter((url): url is string => Boolean(url));
      if (!images.length) { toast.info("Este lote não possui imagens cadastradas."); return; }
      setGallery(images.map((src, index) => ({ src, alt: `Lote ${lot.code} · ${lot.title} · Foto ${index + 1}` })));
      setImageIndex(0);
    } catch {
      toast.error("Não foi possível carregar as imagens. Tente novamente.");
    } finally {
      setLoadingImages(null);
    }
  };

  // Empty results must never silently broaden a selected customer to everyone.
  const selectedId = customerId;
  const movementCustomers = filterReportMovement(report.customers, date, movementFilter, selectedId);

  const customers = filterReportCustomers(movementCustomers,search);
  const lotsCount = customers.reduce((sum, c) => sum + c.lots.length, 0);
  const moveIds = new Set(customers.flatMap(customer => [...customer.lots.filter(lot => lot.status === "paid" && !lot.movedAt && !lot.dispatched).map(lot => lot.id), ...(customer.logisticsPending ?? []).filter(issue => !issue.moved_at && !issue.dispatched && !issue.moveBlockedReason).map(issue => `issue:${issue.id}`)]));
  const selectedMoveIds = selectedIds.filter((id) => moveIds.has(id));
  const unmoveIds = new Set(customers.flatMap(customer => [...customer.lots.filter(lot => lot.status === "paid" && lot.movedAt && !lot.dispatched).map(lot => lot.id), ...(customer.logisticsPending ?? []).filter(issue => issue.moved_at && !issue.dispatched).map(issue => `issue:${issue.id}`)]));
  const selectedUnmoveIds = selectedIds.filter((id) => unmoveIds.has(id));
  const selectedBlockedMoveItems = customers.flatMap(customer => (customer.logisticsPending ?? [])
    .filter(issue => selectedIds.includes(`issue:${issue.id}`) && !issue.moved_at && !issue.dispatched && issue.moveBlockedReason)
    .map(issue => ({ ...issue, customer: customer.name ?? "Sem nome" })));
  type PostponableItem = { key: string; kind: string; label: string; customer: string; shippingDate?: string; shipmentCode?: string | null; shipmentStatus?: string | null };
  const postponableItems: PostponableItem[] = customers.flatMap(customer => [
    ...customer.lots.filter(lot => lot.status === "paid" && !lot.dispatched)
      .map(lot => ({ key: lot.id, kind: "Lote", label: `${lot.code} · ${lot.title}`, customer: customer.name ?? "Sem nome", shippingDate: lot.shippingDate, shipmentCode: lot.shipmentCode, shipmentStatus: lot.shipmentStatus })),
    ...(customer.logisticsPending ?? []).filter(issue => !issue.dispatched)
      .map(issue => ({ key: `issue:${issue.id}`, kind: issue.source_kind === "raffle" ? "Prêmio de rifa" : issue.source_kind === "envelope" ? "Pacotinho" : "Pendência logística", label: `${issue.code} · ${issue.quantity} × ${issue.title}`, customer: customer.name ?? "Sem nome", shippingDate: issue.shippingDate, shipmentCode: issue.shipmentCode, shipmentStatus: issue.shipmentStatus })),
    ...(customer.storeOrders ?? []).filter(order => !order.dispatched && order.fulfillment_status !== "fulfilled")
      .map(order => ({ key: `store:${order.id}`, kind: "Loja", label: `${order.code} · ${order.items.filter(item => item.delivery_kind === "physical").map(item => `${item.quantity}× ${item.name}`).join(", ")}`, customer: customer.name ?? "Sem nome", shippingDate: order.shippingDate, shipmentCode: order.shipmentCode, shipmentStatus: order.shipmentStatus })),
  ]);
  const postponableIds = new Set(postponableItems.map(item => item.key));
  const selectedPostponableIds = selectedIds.filter(id => postponableIds.has(id));
  const selectedPostponableItems = postponableItems.filter(item => (postponeOpen ? postponeIds : selectedPostponableIds).includes(item.key));
  const linkedSelectedItems = selectedPostponableItems.filter(item => item.shipmentStatus === "pending" || item.shipmentStatus === "released");
  const selectedShippingDates = selectedPostponableItems.map(item => item.shippingDate).filter((d): d is string => Boolean(d)).sort();
  const earliestSelectedDate = selectedShippingDates[0] ?? (date !== ALL ? date : spDayOf(new Date().toISOString()));
  const latestSelectedDate = selectedShippingDates.at(-1) ?? earliestSelectedDate;
  const todayIso = spDayOf(new Date().toISOString());
  const postponeBase = latestSelectedDate > todayIso ? latestSelectedDate : todayIso;
  const postponeDateOptions = [1, 2, 3, 4].reduce<string[]>((acc) => [...acc, nextShippingDate(acc.at(-1) ?? postponeBase)], []);
  const anticipateDateOptions = [1, 2, 3, 4].reduce<string[]>((acc) => [...acc, previousShippingDate(acc.at(-1) ?? earliestSelectedDate)], []);
  const changeDateOptions = changeDirection === "postpone" ? postponeDateOptions : anticipateDateOptions;
  const effectiveTargetDate = changeDateOptions.includes(changeTargetDate) ? changeTargetDate : (changeDateOptions[0] ?? "");

  const changeDate = (value: string) => {
    if (!value) return;
    startTransition(async () => {
      try {
      const result = await getSeparationReportAction(value);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setSelectedIds([]);
      setDate(value);
      if (value !== ALL) setSpecificDate(value);
      setReport(result.data);
      } catch { toast.error("Não foi possível carregar o relatório. Tente novamente."); }
    });
  };

  const refreshMovement = (value: ReportMovementFilter = movementFilter) => {
    startTransition(async () => {
      try {
        const result = await getSeparationReportAction(date);
        if (!result.ok) { toast.error(result.error); return; }
        setSelectedIds([]);
        setReport(result.data);
        setMovementFilter(value);
      } catch { toast.error("Não foi possível atualizar o relatório. Tente novamente."); }
    });
  };

  const openMoveConfirmation = (confirmation: MoveConfirmation) => {
    if (isPending || moveConfirming.current) return;
    setMoveConfirmation({ ...confirmation, ids: [...confirmation.ids] });
  };

  const confirmMove = () => {
    const confirmation = moveConfirmation;
    if (!confirmation || isPending || moveConfirming.current) return;
    moveConfirming.current = true;
    startTransition(async () => {
      try {
        if (confirmation.store) {
          const form = new FormData();
          form.set("order_id", confirmation.store.orderId);
          form.set("status", confirmation.store.status);
          form.set("declared_value", confirmation.store.declaredValue);
          const result = await handleStoreOrderAction(form);
          if (!result.ok) {
            toast.error(result.error);
            setMoveConfirmation(null);
            const refreshed = await getSeparationReportAction(date);
            if (refreshed.ok) { setReport(refreshed.data); setSelectedIds([]); }
            return;
          }
          setMoveConfirmation(null);
          if (movementFilter === UNMOVED) setShowMovedPhotoHint(true);
          const refreshed = await getSeparationReportAction(date);
          if (refreshed.ok) setReport(refreshed.data); else toast.error(refreshed.error);
          return;
        }

        const ids = confirmation.ids;
        if (!ids.length) return;
        const result = await moveReportItemsToBoxesAction({ lotIds: ids.filter(id => !id.startsWith("issue:")), issueIds: ids.filter(id => id.startsWith("issue:")).map(id => id.slice(6)) });
        if (!result.ok) {
          toast.error(result.error);
          setMoveConfirmation(null);
          const refreshed = await getSeparationReportAction(date);
          if (refreshed.ok) { setReport(refreshed.data); setSelectedIds([]); }
          return;
        }
        toast.success(`${result.data.moved} item(ns) movimentado(s) para a caixa do cliente.`);
        if (movementFilter === UNMOVED) setShowMovedPhotoHint(true);
        setMoveConfirmation(null);
        if (confirmation.clearSelection) setSelectedIds(current => current.filter(id => !ids.includes(id)));
        const refreshed = await getSeparationReportAction(date);
        if (refreshed.ok) setReport(refreshed.data);
        else toast.error(refreshed.error);
      } catch {
        toast.error("Não foi possível confirmar a movimentação. Atualize o relatório antes de repetir.");
        setMoveConfirmation(null);
      } finally {
        moveConfirming.current = false;
      }
    });
  };

  const unmoveItems = (ids: string[]) => {
    if (!ids.length || ids.length > 100 || isPending) return;
    if (!window.confirm(`Estornar a movimentação de ${ids.length} item(ns)? Eles voltam para "a separar" e são desvinculados de etiqueta emitida ainda não postada (a etiqueta não é cancelada). Item já postado bloqueia.`)) return;
    startTransition(async () => {
      try {
        const result = await unmoveReportItemsAction({ lotIds: ids.filter(id => !id.startsWith("issue:")), issueIds: ids.filter(id => id.startsWith("issue:")).map(id => id.slice(6)) });
        if (!result.ok) { toast.error(result.error); return; }
        toast.success(`${result.data.unmoved} item(ns) voltaram para "a separar".`);
        setSelectedIds([]);
        const refreshed = await getSeparationReportAction(date);
        if (refreshed.ok) setReport(refreshed.data); else toast.error(refreshed.error);
      } catch { toast.error("Não foi possível estornar a movimentação. Atualize o relatório antes de repetir."); }
    });
  };

  const unmoveSelected = () => unmoveItems(selectedUnmoveIds);

  const submitPostpone = (event: FormEvent) => {
    event.preventDefault();
    const reason = postponeReason.trim();
    const responsible = postponeResponsible.trim();
    if ([...reason].length < 3 || [...reason].length > 500) { setPostponeError("Informe o motivo da alteração."); return; }
    if ([...responsible].length < 2 || [...responsible].length > 120) { setPostponeError("Informe o nome do responsável."); return; }
    const ids = [...postponeIds];
    if (!ids.length || ids.length > 100) { setPostponeError("Selecione de 1 a 100 itens para alterar o envio."); return; }
    if (!effectiveTargetDate) { setPostponeError("Escolha a data de envio."); return; }
    if (isPending || postponeConfirming.current) return;
    postponeConfirming.current = true;
    setPostponeError(null);
    startTransition(async () => {
      try {
      const result = await changeReportItemsShippingAction({
        lotIds: ids.filter(id => !id.startsWith("issue:") && !id.startsWith("store:")),
        issueIds: ids.filter(id => id.startsWith("issue:")).map(id => id.slice(6)),
        storeIds: ids.filter(id => id.startsWith("store:")).map(id => id.slice(6)),
        direction: changeDirection,
        targetDate: effectiveTargetDate,
        reason,
        responsible,
        requestId: postponeRequestId ?? undefined,
      });
      if (!result.ok) { setPostponeError(result.error); return; }
      toast.success(`${result.data.changed} item(ns) ${changeDirection === "anticipate" ? "antecipado(s)" : "adiado(s)"} para o envio de ${formatDateBR(effectiveTargetDate)}${result.data.linked ? `; ${result.data.linked} desvinculado(s) da etiqueta atual` : ""}. Se havia foto da caixa: adiamento total levou a foto junto; parcial marcou a foto original para refazer e a caixa nova precisa de foto nova.`);
      setPostponeOpen(false);
      setPostponeReason("");
      setPostponeResponsible("");
      setSelectedIds([]);
      const refreshed = await getSeparationReportAction(date);
      if (refreshed.ok) setReport(refreshed.data);
      else toast.error(refreshed.error);
      } catch {
        toast.error("Não foi possível confirmar a alteração de envio. Atualize o relatório antes de repetir.");
      } finally {
        postponeConfirming.current = false;
      }
    });
  };

  return (
    <div className="flex flex-1 flex-col gap-6 p-4 md:gap-8 md:p-6 print:gap-0 print:p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Relatórios</h2>
          <p className="text-sm text-muted-foreground">
            Separação de arremates, produtos da loja e pendências logísticas por dia de envio.
          </p>
        </div>
        <div className="flex gap-2"><Button variant="outline" disabled={isPending} onClick={() => refreshMovement()}>Atualizar relatório</Button><PrintButton variant="outline" disabled={isPending || customers.length === 0} /></div>
      </div>

      {(report.warnings ?? []).map(warning => <p key={warning} role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-800 dark:text-amber-200 print:text-black">{warning}</p>)}

      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <Field className="w-full">
          <FieldLabel htmlFor="report-search">Pesquisar no relatório</FieldLabel>
          <div className="flex min-w-0 gap-2">
            <Input id="report-search" className="min-w-0 flex-1" type="search" value={search} maxLength={160} onChange={event=>{setSearch(event.target.value);setSelectedIds([]);}} placeholder="Cliente, código, jogador, card ou descrição…" disabled={isPending} />
            {search && <Button type="button" variant="outline" onClick={()=>{setSearch("");setSelectedIds([]);}}>Limpar busca</Button>}
          </div>
        </Field>
        <Field className="w-full sm:w-48">
          <FieldLabel>Período de envio</FieldLabel>
          <Select value={date === ALL ? ALL : "date"} onValueChange={value => changeDate(value === ALL ? ALL : specificDate)} disabled={isPending}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="date">Uma data específica</SelectItem><SelectItem value={ALL}>Todas as datas</SelectItem></SelectContent>
          </Select>
        </Field>
        {date !== ALL && <Field className="w-full sm:w-44">
          <FieldLabel htmlFor="separation-date">Data de envio</FieldLabel>
          <Input
            id="separation-date"
            type="date"
            value={date}
            onChange={(event) => changeDate(event.target.value)}
            disabled={isPending}
          />
        </Field>}

        <Field className="w-full sm:w-64">
          <FieldLabel>Cliente</FieldLabel>
          <Select
            value={selectedId}
            onValueChange={value => { setCustomerId(value); refreshMovement(); }}
            disabled={isPending}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Cliente" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>
                Todos os clientes ({report.customers.length})
              </SelectItem>
              {customerId !== ALL && !report.customers.some(customer => customer.customerId === customerId) && <SelectItem value={customerId}>Cliente selecionado · Sem itens nesta data</SelectItem>}
              {report.customers.map((customer) => (
                <SelectItem
                  key={customer.customerId}
                  value={customer.customerId}
                >
                  {customer.name ?? "Sem nome"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <Field className="w-48">
          <FieldLabel>Movimentação</FieldLabel>
          <Select value={movementFilter} onValueChange={value => refreshMovement(value as ReportMovementFilter)} disabled={isPending}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={UNMOVED}>Não movimentados</SelectItem>
              <SelectItem value={MOVED}>Movimentados</SelectItem>
              <SelectItem value={ALL}>Todos</SelectItem>
            </SelectContent>
          </Select>
        </Field>

        <p className="pb-2 text-sm text-muted-foreground">
          Lotes pagos aparecem para separação mesmo quando o cliente tem outros pagamentos pendentes. Os lotes pendentes não aparecem nesta lista. Confira os pagamentos e o frete antes de emitir o envio.
        </p>
        {selectedId === ALL && !search.trim() && report.totals.excludedCustomers > 0 && (
          <p className="pb-2 text-sm text-amber-700 dark:text-amber-300">
            Resumo geral da data: {report.totals.excludedCustomers} cliente(s) sem itens elegíveis por pagamento ou frete pendente. Reposições gratuitas continuam disponíveis para conferência.
          </p>
        )}
        {!readOnly && moveIds.size > 0 && <Button type="button" variant="outline" disabled={isPending} className="mb-1" onClick={() => { setSelectedIds([...moveIds].slice(0,100)); if (moveIds.size > 100) toast.info("Selecionados os primeiros 100 itens movimentáveis. Movimente este grupo antes dos demais."); }}>Selecionar itens movimentáveis</Button>}
        {selectedIds.length > 0 && <Button type="button" variant="ghost" disabled={isPending} className="mb-1" onClick={() => setSelectedIds([])}>Limpar seleção</Button>}
        {Math.max(selectedMoveIds.length, selectedPostponableIds.length) > 100 && <p role="alert" className="text-xs text-destructive">Selecione no máximo 100 itens por operação.</p>}
        {!readOnly && (selectedMoveIds.length > 0 || selectedPostponableIds.length > 0 || selectedUnmoveIds.length > 0) && (
          <div className="flex w-full flex-col gap-3 rounded-md border bg-muted/30 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col items-start gap-1">
              {selectedPostponableIds.length > 0 && (
                <Button type="button" variant="outline" onClick={() => { setPostponeError(null); setPostponeIds([...selectedPostponableIds]); setPostponeRequestId(crypto.randomUUID()); setPostponeOpen(true); }} disabled={isPending || selectedPostponableIds.length > 100} className="border-amber-500/70 bg-amber-500/10 text-amber-900 hover:bg-amber-500/20 dark:text-amber-100">
                  <CalendarClock /> Alterar envio ({selectedPostponableIds.length})
                </Button>
              )}
              <span className="text-xs text-muted-foreground">Adia para um envio futuro ou antecipa para um envio anterior.</span>
            </div>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              {selectedMoveIds.length > 0 && (
                <Button type="button" onClick={() => openMoveConfirmation({ ids: selectedMoveIds, clearSelection: true, description: `${selectedMoveIds.length} item(ns) elegível(is) serão movimentados para a caixa/separação.${selectedBlockedMoveItems.length ? ` ${selectedBlockedMoveItems.length} item(ns) bloqueado(s) não serão movimentados.` : ""}` })} disabled={isPending || selectedMoveIds.length > 100}>
                  <PackageCheck /> Movimentar para caixa ({selectedMoveIds.length})
                </Button>
              )}
              <span className="text-xs text-muted-foreground">Mantém no envio atual; pede confirmação.</span>
              {selectedUnmoveIds.length > 0 && (
                <Button type="button" variant="outline" onClick={unmoveSelected} disabled={isPending || selectedUnmoveIds.length > 100}>
                  Estornar movimentação ({selectedUnmoveIds.length})
                </Button>
              )}
              {selectedUnmoveIds.length > 0 && <span className="text-xs text-muted-foreground">Volta os movimentados para “a separar”, em lote.</span>}
              {selectedBlockedMoveItems.length > 0 && (
                <div role="alert" className="max-w-xl rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-left text-xs text-amber-950 dark:text-amber-100">
                  <p className="font-semibold">Não entra na movimentação:</p>
                  <ul className="mt-1 grid gap-1">
                    {selectedBlockedMoveItems.map(issue => <li key={issue.id}>{issue.code} · {issue.title} · {issue.customer} — {issue.moveBlockedReason}</li>)}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}

        {isPending && (
          <span className="pb-2 text-sm text-muted-foreground">
            Carregando…
          </span>
        )}
      </div>

      {showMovedPhotoHint && movementFilter === UNMOVED && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm print:hidden">
          <p className="min-w-0 flex-1">
            Itens movimentados somem deste filtro. Para fotografar a caixa fechada, abra
            <strong> Movimentados</strong> ou <strong>Todos</strong> — o botão
            <strong> Foto da caixa</strong> fica no cliente, por data de envio.
          </p>
          <Button type="button" size="sm" className="min-h-11" disabled={isPending} onClick={() => { setShowMovedPhotoHint(false); refreshMovement(MOVED); }}>
            Ver movimentados e fotografar
          </Button>
          <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => setShowMovedPhotoHint(false)}>
            Agora não
          </Button>
        </div>
      )}

      {/* Folha do relatório: é ela que vai para o papel. */}
      <div className="mx-auto w-full max-w-3xl rounded-md border bg-card p-6 print:max-w-none print:rounded-none print:border-0 print:bg-transparent print:p-0">
        <header className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-1 border-b pb-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Os Caras das Legends · Separação
            </p>
            <h3 className="text-lg font-semibold">
              {report.shippingDate === ALL ? "Todas as datas" : formatDateBR(report.shippingDate)}
              <span className="ml-2 font-normal text-muted-foreground">
                {report.shippingDate === ALL ? "" : weekdayOf(report.shippingDate)}
              </span>
            </h3>
            <p className="text-sm font-medium">{movementFilter === UNMOVED ? "Não movimentados" : movementFilter === MOVED ? "Movimentados / já enviados" : "Todos os estados de movimentação"}</p>
          </div>
          <p className="text-sm text-muted-foreground">
            {customers.length} {customers.length === 1 ? "cliente" : "clientes"}{" "}
            · {lotsCount} {lotsCount === 1 ? "lote" : "lotes"}
            {" · "}{customers.reduce((sum, customer) => sum + customer.logisticsPending.length, 0)} pendência(s)
            {" · "}{customers.reduce((sum, customer) => sum + (customer.storeOrders?.length ?? 0), 0)} pedido(s) da loja
          </p>
        </header>

        {customers.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Nenhum item encontrado com os filtros selecionados para o período: {" "}
            {report.shippingDate === ALL ? "Todas as datas" : formatDateBR(report.shippingDate)}.
          </p>
        ) : (
          customers.map((customer) => {
            const address = addressLine(customer.address);
            return (
              <section key={customer.customerId} className="mb-6 last:mb-0">
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 break-after-avoid break-inside-avoid">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <h4 className="text-base font-semibold">
                      {customer.name ?? "Sem nome"}
                    </h4>
                    <span className="font-mono text-xs text-muted-foreground">
                      {formatPhoneBR(customer.phone_e164)}
                    </span>
                  </div>
                  {address && (
                    <span className="text-xs text-muted-foreground">
                      {address}
                    </span>
                  )}
                </div>

                {boxPhotoDatesForCustomer(report.shippingDate !== ALL ? [report.shippingDate] : [...customer.lots.map(lot => lot.shippingDate), ...(customer.logisticsPending ?? []).map(issue => issue.shippingDate), ...(customer.storeOrders ?? []).map(order => order.shippingDate)]).map(boxDate => (
                  <BoxPhotoButton key={`${customer.customerId}:${boxDate}`} customerId={customer.customerId} customerName={customer.name ?? "Sem nome"} shippingDate={boxDate} readOnly={readOnly} />
                ))}
                {customer.hasPendingPayment && <p className="mb-3 rounded-md border border-amber-500/40 bg-amber-50 p-3 text-xs font-medium text-amber-950 dark:bg-amber-950/20 dark:text-amber-200 print:bg-transparent print:text-black">Cliente com pagamentos pendentes para este envio. Os lotes pagos continuam visíveis para separação; os pendentes não estão nesta lista. Confira antes de enviar.</p>}
                {customer.storeOrders.map(order => <div key={order.id} className="mb-3 rounded-md border border-ouro/40 p-3 break-inside-avoid">
                  <p className="flex items-center gap-2 text-sm font-semibold">{!readOnly && !order.dispatched && order.fulfillment_status !== "fulfilled" && <input type="checkbox" aria-label={`Selecionar pedido da loja ${order.code} para alterar envio`} checked={selectedIds.includes(`store:${order.id}`)} disabled={isPending} onChange={event => setSelectedIds(current => event.target.checked ? [...new Set([...current, `store:${order.id}`])] : current.filter(id => id !== `store:${order.id}`))} className="size-4 shrink-0 print:hidden" />}Loja · {order.code} {"· " + movementLabel(order.boxed_at, order.dispatched)}{order.shipmentCode ? ` · Envio ${order.shipmentCode}` : ""}</p>
                  {date === ALL && <p className="mt-1 text-xs text-muted-foreground">{shippingLabel(order.shippingDate)}</p>}
                  <ul className="mt-2 grid gap-1 text-xs">{order.items.filter(item=>item.delivery_kind==='physical').map((item,index)=><li key={index}>{item.quantity}× {item.name}</li>)}</ul>
                  {order.shipping_declared_value ? (
                    <p className="mt-2 text-xs">Valor declarado: {new Intl.NumberFormat("pt-BR", {style:"currency",currency:"BRL"}).format(order.shipping_declared_value)}</p>
                  ) : !order.dispatched && order.fulfillment_status==='processing' && !order.boxed_at && (
                    <label className="mt-3 grid gap-1 text-xs print:hidden">Valor declarado em reais
                      <input type="number" min="0.01" max="100000" step="0.01" value={storeDeclared[order.id]??''} onChange={event=>setStoreDeclared(values=>({...values,[order.id]:event.target.value}))} className="h-9 max-w-sm rounded-md border bg-background px-2"/>
                    </label>
                  )}
                  {!readOnly && !order.dispatched && !order.boxed_at && <Button size="sm" variant="outline" disabled={isPending} className="mt-3 print:hidden" onClick={() => openMoveConfirmation({
                    ids: [],
                    description: order.fulfillment_status === "awaiting" ? "1 pedido da loja terá a separação iniciada." : "1 pedido da loja será colocado na caixa do cliente.",
                    store: {
                      orderId: order.id,
                      status: order.fulfillment_status === "awaiting" ? "processing" : "boxed",
                      declaredValue: order.shipping_declared_value?.toString() ?? storeDeclared[order.id] ?? "",
                    },
                  })}>{order.fulfillment_status==='awaiting'?'Iniciar separação':'Colocar na caixa do cliente'}</Button>}
                </div>)}
                {customer.logisticsPending.map(issue => <div key={issue.id} className="mb-3 rounded-md border border-amber-500/40 p-3 break-inside-avoid">
                  <p className="flex items-center gap-2 text-sm font-semibold">{!readOnly && !issue.dispatched && <input type="checkbox" aria-label={`Selecionar ${issue.source_kind === "raffle" ? "prêmio" : issue.source_kind === "envelope" ? "pacotinho" : "pendência"} ${issue.code} para movimentação ou alteração de envio`} checked={selectedIds.includes(`issue:${issue.id}`)} disabled={isPending} onChange={event => setSelectedIds(current => event.target.checked ? [...new Set([...current, `issue:${issue.id}`])] : current.filter(id => id !== `issue:${issue.id}`))} className="size-4 shrink-0 print:hidden" />}{issue.source_kind === "raffle" ? "Prêmio de rifa" : issue.source_kind === "envelope" ? "Pacotinho" : "Pendência logística — sem cobrança"} · {issue.code}</p>
                  {date === ALL && <p className="mt-1 text-xs text-muted-foreground">{shippingLabel(issue.shippingDate)}</p>}
                  <p className="mt-1 break-words text-sm">{issue.quantity} × {issue.title}</p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-xs">Motivo: {issue.reason}</p>
                  <p className="mt-1 text-xs">{movementLabel(issue.moved_at, issue.dispatched)}{issue.shipmentCode ? ` · Envio ${issue.shipmentCode}` : ""}</p>
                  {!readOnly && issue.moved_at && !issue.dispatched && <Button variant="outline" size="sm" className="mt-2 print:hidden" disabled={isPending} onClick={() => unmoveItems([`issue:${issue.id}`])}>Estornar movimentação</Button>}
                  {!readOnly && !issue.moved_at && !issue.dispatched && (issue.moveBlockedReason
                    ? <p role="alert" className="mt-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-xs text-amber-950 print:hidden dark:text-amber-100">{issue.moveBlockedReason} O item continua selecionável para Alterar envio.</p>
                    : <Button variant="outline" size="sm" className="mt-2 print:hidden" disabled={isPending} onClick={() => openMoveConfirmation({ ids: [`issue:${issue.id}`], description: "1 item será movimentado para a caixa/separação." })}>Colocar na caixa do cliente</Button>)}
                </div>)}
                {customer.lots.map((lot) => (
                  <div
                    key={lot.id}
                    className="mb-3 overflow-hidden rounded-md border break-inside-avoid last:mb-0"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 bg-muted/40 px-3 py-1.5 print:bg-transparent">
                      <p className="flex min-w-0 flex-1 items-center gap-2 break-words text-sm">
                        {!readOnly && lot.status === "paid" && !lot.dispatched && (
                          <input type="checkbox" aria-label={`Selecionar lote ${lot.code} para movimentação ou alteração de envio`} checked={selectedIds.includes(lot.id)} disabled={isPending} onChange={(event) => setSelectedIds((current) => event.target.checked ? [...new Set([...current, lot.id])] : current.filter((id) => id !== lot.id))} className="size-4 shrink-0 print:hidden" />
                        )}
                        {(lot.movedAt || lot.dispatched) && (
                          <span className="rounded border px-1.5 py-0.5 text-[10px] ">{lot.movedAt ? "Movimentado" : "Já enviado"}</span>
                        )}
                        <span className="hidden size-3.5 shrink-0 border border-black print:block" />
                        <span className="font-mono font-semibold">
                          {lot.code}
                        </span>
                        <span className="text-muted-foreground/60">·</span>
                        <span className="min-w-0 break-words">{lot.title}</span>
                      </p>
                      <div className="flex shrink-0 items-center gap-2">
                      <p className="text-xs text-muted-foreground">
                        {LOT_STATUS_LABELS[lot.status]}
                      </p>
                      <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 print:hidden" aria-label={`Ver imagens do lote ${lot.code}`} title="Ver imagens" disabled={loadingImages !== null} onClick={() => void openImages(lot.id)}>
                        {loadingImages === lot.id ? <LoaderCircle className="size-4 animate-spin" /> : <Eye className="size-4" />}
                      </Button>
                      </div>
                    </div>
                    {date === ALL && <p className="px-3 py-1 text-xs text-muted-foreground">{shippingLabel(lot.shippingDate)}</p>}
                    <p className="px-3 py-1 text-xs font-medium">{movementLabel(lot.movedAt, lot.dispatched)}{lot.shipmentCode ? ` · Envio ${lot.shipmentCode}` : ""}</p>
                    {!readOnly && lot.status === "paid" && lot.movedAt && !lot.dispatched && <div className="px-3 pb-2 print:hidden"><Button variant="outline" size="sm" disabled={isPending} onClick={() => unmoveItems([lot.id])}>Estornar movimentação</Button></div>}
                    {lot.createdAt && <p className="border-t px-3 py-1.5 text-[11px] leading-relaxed text-muted-foreground print:text-black">{lotRegistrationLabel(lot.createdAt)}</p>}
                    {(lot.movedItems.length > 0 || lot.description?.trim() || lot.notes?.trim()) && (
                      <div className="grid gap-1 px-3 py-2 text-xs print:text-black">
                        {lot.movedItems.length > 0 ? (
                          <p className="whitespace-pre-wrap break-words"><span className="font-semibold">{lot.movedAt ? "Movimentado:" : "Itens:"}</span> {lot.movedItems.join(", ")}</p>
                        ) : lot.description?.trim() ? (
                          <p className="whitespace-pre-wrap break-words">
                            <span className="font-semibold">Descrição:</span>{" "}
                            {lot.description}
                          </p>
                        ) : null}
                        {lot.notes?.trim() && (
                          <p className="whitespace-pre-wrap break-words">
                            <span className="font-semibold">Observação:</span>{" "}
                            {lot.notes}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                ))}

                <p className="text-right text-xs text-muted-foreground">
                  {customer.lots.length}{" "}
                  {customer.lots.length === 1 ? "lote" : "lotes"}
                  {" · "}{customer.logisticsPending.length} pendência(s)
                  {" · "}{(customer.storeOrders?.length ?? 0)} pedido(s) da loja
                </p>
              </section>
            );
          })
        )}
      </div>
      {moveConfirmation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 print:hidden" role="dialog" aria-modal="true" aria-label="Confirmar movimentação para a caixa">
          <div className="grid w-full max-w-lg gap-4 rounded-lg border bg-background p-5 shadow-lg">
            <div>
              <h3 className="text-lg font-semibold">Confirmar movimentação</h3>
              <p className="mt-1 text-sm text-muted-foreground">{moveConfirmation.description}</p>
            </div>
            <p className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
              Isso <strong>não altera o envio</strong> e não desvincula etiqueta. Se a intenção é mudar o item de envio, volte e use <strong>Alterar envio</strong>.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={isPending} onClick={() => setMoveConfirmation(null)}>Voltar</Button>
              <Button type="button" disabled={isPending} onClick={confirmMove}>
                {isPending ? "Movimentando…" : "Confirmar movimentação"}
              </Button>
            </div>
          </div>
        </div>
      )}
      {postponeOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 print:hidden" role="dialog" aria-modal="true" aria-label="Alterar envio dos itens selecionados">
          <form onSubmit={submitPostpone} className="grid max-h-[90vh] w-full max-w-lg gap-4 overflow-y-auto rounded-lg border bg-background p-5 shadow-lg">
            <div>
              <h3 className="text-lg font-semibold">Alterar envio</h3>
              <p className="text-sm text-muted-foreground">
                {selectedPostponableItems.length} item(ns) selecionado(s), inclusive de clientes diferentes. Escolha adiar ou antecipar e a data de envio de destino. Os itens ficarão sem movimentação para separação no novo envio.
              </p>
            </div>
            {linkedSelectedItems.length > 0 ? (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
                <p className="font-semibold">Itens com envio/etiqueta vinculado</p>
                <p className="mt-1 text-muted-foreground">Estes itens serão desvinculados do envio atual e movidos para a data escolhida. A etiqueta não será cancelada.</p>
                <ul className="mt-2 grid gap-1">
                  {linkedSelectedItems.map(item => (
                    <li key={item.key} className="break-words">
                      {item.kind} · {item.label} · {item.customer} · Envio {item.shipmentCode ?? "vinculado"}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="rounded-md border p-3 text-sm text-muted-foreground">Nenhum item selecionado está vinculado a uma etiqueta.</p>
            )}
            <p className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
              <strong>Foto da caixa:</strong> se a caixa já foi fotografada, mover
              <strong> tudo</strong> leva a foto junto para a nova data. Mover só
              <strong> parte</strong> mantém a foto na data original marcada para
              refazer, e a caixa nova precisa de uma foto nova.
            </p>
            <Field>
              <FieldLabel>O que fazer</FieldLabel>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Adiar ou antecipar">
                <Button type="button" variant={changeDirection === "postpone" ? "default" : "outline"} disabled={isPending} onClick={() => { setChangeDirection("postpone"); setChangeTargetDate(""); setPostponeRequestId(crypto.randomUUID()); }}>Adiar</Button>
                <Button type="button" variant={changeDirection === "anticipate" ? "default" : "outline"} disabled={isPending} onClick={() => { setChangeDirection("anticipate"); setChangeTargetDate(""); setPostponeRequestId(crypto.randomUUID()); }}>Antecipar</Button>
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="change-target-date">{changeDirection === "anticipate" ? "Antecipar para o envio de" : "Adiar para o envio de"}</FieldLabel>
              <Select value={effectiveTargetDate} onValueChange={value => { setChangeTargetDate(value); setPostponeRequestId(crypto.randomUUID()); }} disabled={isPending}>
                <SelectTrigger id="change-target-date" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {changeDateOptions.map(option => (
                    <SelectItem key={option} value={option}>{formatDateBR(option)} · {weekdayOf(option)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {changeDirection === "anticipate" && (
                <p className="text-xs text-muted-foreground">Antecipar é uma exceção manual à regra de segunda-feira. Envio já postado/encerrado não recebe itens antecipados.</p>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="postpone-reason">Motivo</FieldLabel>
              <textarea id="postpone-reason" required minLength={3} maxLength={500} value={postponeReason} disabled={isPending} onChange={event => setPostponeReason(event.target.value)} placeholder="Ex.: item não encontrado na embalagem" className="min-h-20 w-full rounded-md border bg-background px-3 py-2 text-sm" />
            </Field>
            <Field>
              <FieldLabel htmlFor="postpone-responsible">Nome do responsável</FieldLabel>
              <Input id="postpone-responsible" required minLength={2} maxLength={120} value={postponeResponsible} disabled={isPending} onChange={event => setPostponeResponsible(event.target.value)} placeholder="Quem autorizou/conferiu a alteração" />
            </Field>
            {postponeError && <p role="alert" className="text-sm text-destructive">{postponeError}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={isPending} onClick={() => setPostponeOpen(false)}>Voltar</Button>
              <Button type="submit" disabled={isPending || postponeReason.trim().length < 3 || postponeResponsible.trim().length < 2}>
                {isPending ? "Alterando…" : changeDirection === "anticipate" ? "Confirmar antecipação" : "Confirmar adiamento"}
              </Button>
            </div>
          </form>
        </div>
      )}
      <div className="print:hidden"><ImageLightbox images={gallery} index={imageIndex} onOpenChange={setImageIndex} /></div>
    </div>
  );
}
