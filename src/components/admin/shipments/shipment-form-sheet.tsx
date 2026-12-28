"use client";

import { useEffect, useState, useTransition, type FormEvent } from "react";
import { ArrowLeft, Loader2, Plus, Search, Truck, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";

import {
  emitShipmentAction,
  loadShipmentContext,
  quoteShipmentAction,
  searchShipmentCustomers,
  type ShipmentContext,
} from "@/app/actions/shipments";
import { Button } from "@/components/ui/button";
import { ProgressButton } from "@/components/shared/progress-button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { Customer } from "@/lib/dal";
import { formatPhoneBR } from "@/lib/customers";
import { formatBRL } from "@/lib/lots";
import type { SfQuoteOption } from "@/lib/superfrete";
import type { Shipment } from "@/lib/shipments";
import { defaultShipmentVolume, suggestedShipmentVolume } from "@/lib/shipments";
import { parseShipmentValue } from "@/lib/shipment-values";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (shipment: Shipment) => void;
  /** Abre já com esse cliente escolhido (fila de envios). */
  initialCustomer?: { id: string; name: string | null; phone_e164: string } | null;
  initialBatchDate?:string;
  /** Rótulo do cabeçalho. */
  title?: string;
};

type Volume = { height: number; width: number; length: number; weight: number };

export function ShipmentFormSheet({
  open,
  onOpenChange,
  onCreated,
  initialCustomer,
  initialBatchDate,
  title = "Novo envio",
}: Props) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex min-w-0 flex-col gap-0 overflow-hidden p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
      >
        <SheetHeader className="shrink-0 border-b py-4 pl-4 pr-12 sm:pl-6">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>
            Agrupe os lotes e pedidos pagos de um cliente, cote e emita a etiqueta
            SuperFrete.
          </SheetDescription>
        </SheetHeader>
        {open && (
          <ShipmentForm
            onDone={(shipment) => onCreated(shipment)}
            initialCustomer={initialCustomer}
            initialBatchDate={initialBatchDate}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function ShipmentForm({
  onDone,
  initialCustomer,
  initialBatchDate,
}: {
  onDone: (shipment: Shipment) => void;
  initialCustomer?: { id: string; name: string | null; phone_e164: string } | null;
  initialBatchDate?:string;
}) {
  const [pending, startTransition] = useTransition();
  const [serverError, setServerError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Customer[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [selected, setSelected] = useState<Customer | null>(
    initialCustomer
      ? {
          id: initialCustomer.id,
          name: initialCustomer.name,
          phone_e164: initialCustomer.phone_e164,
        }
      : null,
  );
  const [context, setContext] = useState<ShipmentContext | null>(null);
  const [loadingContext, setLoadingContext] = useState(Boolean(initialCustomer));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [batchDate, setBatchDate] = useState("");
  const [contextDay, setContextDay] = useState(initialBatchDate);
  const [volume, setVolume] = useState<Volume>(defaultShipmentVolume());
  const [volumeTouched, setVolumeTouched] = useState(false);
  const [caixaIndicada, setCaixaIndicada] = useState<string | null>(null);
  /** Editável; "0" (padrão) = sem seguro; a soma dos lotes é só a sugestão. */
  const [insurance, setInsurance] = useState("0");
  const [declared,setDeclared]=useState("0");

  const [step, setStep] = useState<"form" | "quote">("form");
  const [options, setOptions] = useState<SfQuoteOption[] | null>(null);
  const [quoteNotes, setQuoteNotes] = useState<string[]>([]);
  const [quoting, setQuoting] = useState(false);
  const [serviceId, setServiceId] = useState<number | null>(null);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;

    loadShipmentContext(selected.id,contextDay)
      .then((result) => {
        if (cancelled) return;
        if (result.ok) {
          setContext(result.data);
          setPicked(new Set(result.data.lots.map((lot) => lot.id)));
          setBatchDate(result.data.defaultBatchDate ?? "");
          setVolume(result.data.defaultVolume);
          setVolumeTouched(false);
        } else {
          setServerError(result.error);
        }
      })
      .catch(() => {
        if (!cancelled) setServerError("Falha ao carregar os dados do cliente.");
      })
      .finally(() => {
        if (!cancelled) setLoadingContext(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selected,contextDay]);

  const search = (event: FormEvent) => {
    event.preventDefault();
    setServerError(null);
    setSearching(true);

    searchShipmentCustomers(query)
      .then((result) => {
        if (result.ok) setResults(result.data);
        else setServerError(result.error);
      })
      .finally(() => setSearching(false));
  };

  const pickCustomer = (customer: Customer) => {
    setSelected(customer);
    setContext(null);
    setPicked(new Set());
    setServerError(null);
    setStep("form");
    setOptions(null);
    setServiceId(null);
    setLoadingContext(true);
  };

  const resetCustomer = () => {
    setSelected(null);
    setContext(null);
    setServerError(null);
    setLoadingContext(false);
    setStep("form");
    setOptions(null);
    setServiceId(null);
  };

  const toggleLot = (id: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);

      if (!volumeTouched) {
        const packaging = (context?.lots ?? []).filter(l => next.has(l.id)).flatMap(l => l.packaging ?? []);
        const suggested = suggestedShipmentVolume(packaging);
        setVolume(suggested);
        setCaixaIndicada(suggested.caixa);
      }
      return next;
    });
  };

  const setVolumeField = (field: keyof Volume, value: string) => {
    const numeric = Number(value);
    setVolumeTouched(true);
    setVolume((current) => ({
      ...current,
      [field]: Number.isFinite(numeric) ? numeric : 0,
    }));
  };

  const pickedLots =
    context?.lots.filter((lot) => picked.has(lot.id)) ?? [];
  const total = (context?.logisticsPending??[]).reduce((sum,item)=>sum+Number(item.shipping_declared_value??0),0)+(context?.storeOrders??[]).reduce((sum,order)=>sum+Number(order.shipping_declared_value??0),0)+pickedLots.reduce(
    (sum, lot) => sum + Number(lot.arremate_value),
    0,
  );

  const insuranceValue = (() => {
    const parsed = parseShipmentValue(insurance);
    return Number.isFinite(parsed) && parsed >= 0
      ? Math.round(parsed * 100) / 100
      : 0;
  })();
  const parsedDeclared=parseShipmentValue(declared);
  const declaredInvalid=!Number.isFinite(parsedDeclared)||parsedDeclared<0||parsedDeclared>100000;
  const declaredTotal=parsedDeclared>0?Math.round(parsedDeclared*100)/100:Math.round(total*100)/100;
  const insuranceMismatch =
    insuranceValue > 0 &&
    Math.round(insuranceValue * 100) !== Math.round(declaredTotal * 100);

  const blockedReason = (() => {
    if (!context) return null;
    if (!context.superfreteReady) {
      return "SuperFrete não configurada — defina SUPERFRETE_TOKEN no .env e reinicie.";
    }
    if (!context.originReady) {
      return "Endereço de origem incompleto — preencha em Configuração.";
    }
    if (context.missing.length > 0) {
      return `Faltam dados do destinatário: ${context.missing.join(", ")}.`;
    }
    if (context.paymentBlock) return context.paymentBlock;
    if (context.storeBlock) return context.storeBlock;
    if (picked.size === 0 && !context.storeOrders.length && !context.logisticsPending.some(i=>['raffle','envelope','replacement'].includes(i.source_kind))) return "Selecione um lote ou confira os produtos e prêmios disponíveis.";
    if(context.storeOrders.some(o=>Number(o.shipping_declared_value)<=0))return "Confira o valor declarado dos pedidos da loja.";
    if(declaredInvalid)return "Confira o valor declarado do pacote.";
    if(declaredTotal<=0)return "Os itens estão zerados. Informe o valor declarado do prêmio.";
    if (insuranceMismatch) {
      return `Com seguro, o valor precisa ser igual ao subtotal da declaração (${formatBRL(declaredTotal)}).`;
    }
    return null;
  })();

  const startQuote = () => {
    if (!selected) return;
    setServerError(null);
    setQuoting(true);

    quoteShipmentAction({
        batchDate,
      customerId: selected.id,
      lotIds: [...picked],
      volume,
      insuranceValue,
      declaredValue:declared,
    })
      .then((result) => {
        if (result.ok) {
          setOptions(result.data.options);
          setQuoteNotes(result.data.errors);
          setServiceId(result.data.options[0]?.id ?? null);
          setStep("quote");
        } else {
          setServerError(result.error);
        }
      })
      .catch(() => setServerError("Falha ao cotar o frete."))
      .finally(() => setQuoting(false));
  };

  const emit = () => {
    if (!selected || serviceId == null) return;
    setServerError(null);

    startTransition(async () => {
      const result = await emitShipmentAction({
        customerId: selected.id,
        lotIds: [...picked],
        serviceId,
        volume,
        batchDate: batchDate || null,
        insuranceValue,
      declaredValue:declared,
      });

      if (!result.ok) {
        setServerError(result.error);
        return;
      }

      toast.success(`Envio ${result.data.shipment.code} criado.`);
      if (result.data.warning) toast.warning(result.data.warning);
      onDone(result.data.shipment);
    });
  };

  const optionLabel = (option: SfQuoteOption) => ({
    // `price` já vem com o desconto da SuperFrete aplicado (a doc define
    // price como "valor total do frete"); `discount` é apenas informativo.
    final: option.price,
    text: `${option.carrier ? `${option.carrier} · ` : ""}${option.name}`,
    prazo: option.deliveryTime,
  });

  return (
    <form
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-x-hidden overflow-y-auto px-4 py-5 sm:px-6"
      onSubmit={(event) => {
        if (!selected) search(event);
        else event.preventDefault();
      }}
      noValidate
    >
      {!selected ? (
        <>
          <div className="flex flex-col gap-2">
            <label htmlFor="shipment-customer" className="text-sm font-medium">
              Cliente
            </label>
            <div className="flex gap-2">
              <Input
                id="shipment-customer"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Nome ou WhatsApp com DDD"
                autoComplete="off"
              />
              <Button type="submit" variant="outline" disabled={searching}>
                {searching ? <Loader2 className="animate-spin" /> : <Search />}
                Buscar
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Mínimo 2 letras ou 4 dígitos.
            </p>
          </div>

          {results && results.length === 0 && (
            <p className="rounded-md border bg-muted px-3 py-2 text-sm text-muted-foreground">
              Nenhum cliente encontrado.
            </p>
          )}

          {results && results.length > 0 && (
            <ul className="flex flex-col divide-y rounded-md border">
              {results.map((customer) => (
                <li key={customer.id}>
                  <button
                    type="button"
                    onClick={() => pickCustomer(customer)}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition hover:bg-muted"
                  >
                    <span className="font-medium">{customer.name ?? "Sem nome"}</span>
                    <span className="text-sm text-muted-foreground">
                      {formatPhoneBR(customer.phone_e164)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3 rounded-md border bg-muted/40 px-3 py-2.5">
            <div className="min-w-0">
              <p className="truncate font-medium">
                {selected.name ?? "Sem nome"}
              </p>
              <p className="text-sm text-muted-foreground">
                {formatPhoneBR(selected.phone_e164)}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {context?.sandbox && (
                <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                  sandbox
                </span>
              )}
              <Button type="button" variant="ghost" size="sm" onClick={resetCustomer}>
                <ArrowLeft />
                Trocar
              </Button>
            </div>
          </div>

          {loadingContext && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Carregando dados do cliente…
            </p>
          )}

          {context && !loadingContext && step === "form" && (
            <>
              {context.missing.length > 0 && (
                <div className="flex flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-700 dark:text-amber-400">
                  <p className="flex items-center gap-2 font-medium"><TriangleAlert className="size-4 shrink-0" />Revise o cadastro para emitir:</p>
                  <p>{context.missing.join(", ")}.</p>
                  <p className="text-xs">
                    <Link href={`/admin/clientes/${selected.id}`} target="_blank" rel="noopener noreferrer" className="font-medium underline">Abrir ficha do cliente</Link>. Após salvar, feche e reabra este envio para conferir os dados.
                  </p>
                </div>
              )}
              {context.paymentBlock && <div role="alert" className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-400"><TriangleAlert className="mt-0.5 size-4 shrink-0" /><div><p className="font-medium">Pagamento pendente</p><p className="mt-1 break-words">{context.paymentBlock}</p><p className="mt-1 text-xs">Conferência pela data prevista deste envio. Lotes de datas futuras não bloqueiam esta etiqueta.</p></div></div>}

              {context.addressLine && (
                <div className="rounded-md border px-3 py-2.5 text-sm">
                  <p className="text-xs font-medium text-muted-foreground">
                    Entrega em
                  </p>
                  <p>{context.addressLine}</p>
                </div>
              )}

              {context.logisticsPending.length > 0 && <div className="rounded-md border border-amber-500/40 p-3 text-sm">
                {!picked.size&&!context.storeOrders.length&&context.logisticsPending.every(i=>i.source_kind==='raffle')&&<p className="mb-2 font-medium">Envio exclusivo de prêmio: frete por conta da empresa, sem usar crédito do cliente.</p>}
                <p className="font-medium">Pendências logísticas para este envio</p>
                {context.logisticsPending.map(issue => <p key={issue.id} className="mt-1 break-words text-xs">{issue.quantity} × {issue.title} · {issue.moved_at ? "Na caixa" : "A separar no relatório"}</p>)}
                <p className="mt-2 text-xs text-muted-foreground">Estes itens serão incluídos na etiqueta mesmo sem movimentação no relatório. Confira se estão no pacote, além das dimensões e do peso. Itens de outras datas permanecem fora deste envio.</p>
              </div>}
              {context.storeOrders.length>0 && <div className="rounded-md border p-3 text-sm"><p className="font-medium">Pedidos da loja incluídos neste pacote</p>{context.storeOrders.map(order=><div key={order.id} className="mt-2 text-xs"><p>{order.code} · {order.boxed_at?'Na caixa':'A separar'} · {order.shipping_declared_value?formatBRL(Number(order.shipping_declared_value)):'Conferir valor declarado'}</p>{order.items.filter(i=>i.delivery_kind==='physical').map((item,index)=><p key={index}>{item.quantity} × {item.name}</p>)}</div>)}<p className="mt-2 text-xs text-muted-foreground">O mesmo frete do pacote é usado com ou sem lotes de leilão.</p></div>}
              {context.lots.length === 0 ? (
                <p className="rounded-md border bg-muted px-3 py-2 text-sm text-muted-foreground">
                  Nenhum lote pago disponível: todos já estão em envio ou ainda
                  não foram pagos.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  <p className="text-sm font-medium">Lotes pagos para enviar</p>
                  <ul className="flex flex-col divide-y rounded-md border">
                    {context.lots.map((lot) => (
                      <li
                        key={lot.id}
                        className="flex min-w-0 items-start gap-3 px-3 py-2.5"
                      >
                        <Checkbox
                          id={`ship-lot-${lot.id}`}
                          checked={picked.has(lot.id)}
                          onCheckedChange={() => toggleLot(lot.id)}
                          disabled={pending}
                        />
                        <label
                          htmlFor={`ship-lot-${lot.id}`}
                          className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-start justify-between gap-x-3 gap-y-1"
                        >
                          <span className="min-w-0 flex-1 basis-40">
                            <span className="block break-words text-sm font-medium [overflow-wrap:anywhere]">
                              {lot.code} · {lot.title}
                            </span>
                          </span>
                          <span className="shrink-0 whitespace-nowrap text-sm text-muted-foreground">
                            {formatBRL(lot.arremate_value)}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="batch-date" className="text-sm font-medium">
                    Data do envio (terça)
                  </label>
                  <Input
                    id="batch-date"
                    type="date"
                    value={batchDate}
                    onChange={(event) => {
                      const day = event.target.value;
                      setBatchDate(day);
                      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day !== contextDay) {
                        setContextDay(day);
                        setContext(null);
                        setPicked(new Set());
                        setLoadingContext(true);
                        setServerError(null);
                        setOptions(null);
                        setServiceId(null);
                      }
                    }}
                    disabled={pending}
                  />
                </div>
                <div className="flex flex-col justify-end">
                  <div className="flex items-center justify-between rounded-md border px-3 py-2">
                    <span className="text-sm text-muted-foreground">
                      {picked.size} {picked.size === 1 ? "lote" : "lotes"}
                    </span>
                    <span className="font-semibold">{formatBRL(total)}</span>
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">Caixa</p>
                  {!volumeTouched && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() =>
                        setVolume(defaultShipmentVolume(Math.max(1, picked.size)))
                      }
                    >
                      Padrão
                    </Button>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {(
                    [
                      ["height", "Altura", "cm"],
                      ["width", "Largura", "cm"],
                      ["length", "Compr.", "cm"],
                      ["weight", "Peso", "kg"],
                    ] as const
                  ).map(([field, label, unit]) => (
                    <div key={field} className="flex flex-col gap-1">
                      <label
                        htmlFor={`volume-${field}`}
                        className="text-xs text-muted-foreground"
                      >
                        {label} ({unit})
                      </label>
                      <Input
                        id={`volume-${field}`}
                        inputMode="decimal"
                        value={String(volume[field])}
                        onChange={(event) =>
                          setVolumeField(field, event.target.value)
                        }
                        disabled={pending}
                      />
                    </div>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  A mesma caixa vai para o cálculo e para a etiqueta — a
                  SuperFrete exige consistência.
                  {caixaIndicada ? <> Caixa indicada pelo item: <strong>{caixaIndicada}</strong> (peso somado e maior caixa dos itens selecionados; confira e ajuste se precisar).</> : null}
                </p>
              </div>

              <div className="flex flex-col gap-2"><label htmlFor="shipment-declared-value" className="text-sm font-medium">Valor declarado do pacote (R$)</label><Input id="shipment-declared-value" inputMode="decimal" value={declared} onChange={e=>setDeclared(e.target.value)} disabled={pending} placeholder="0,00"/><p className="text-xs text-muted-foreground">Zero ou vazio usa a soma dos lotes ({formatBRL(total)}). Para prêmios, informe o valor do conteúdo. Não altera cobranças ou faturamento.</p><p className="text-xs font-medium">Valor da declaração: {formatBRL(declaredTotal)}</p></div>
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">Seguro declarado</p>
                  {insuranceValue !== 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => setInsurance("0")}
                    >
                      Padrão
                    </Button>
                  )}
                </div>
                <Input
                  id="shipment-insurance"
                  inputMode="decimal"
                  value={insurance}
                  placeholder="0,00"
                  onChange={(event) => setInsurance(event.target.value)}
                  disabled={pending}
                />
                <p
                  className={`text-xs ${insuranceMismatch ? "text-destructive" : "text-muted-foreground"}`}
                >
                  Sem seguro, deixe 0. Com seguro, use o subtotal da declaração
                  ({formatBRL(total)}). Os Correios só cotam com seguro ≥ R$ 25,63.
                </p>
              </div>
            </>
          )}

          {context && !loadingContext && step === "quote" && options && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium">Opções de frete</p>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => setStep("form")}
                >
                  <ArrowLeft className="size-3.5" />
                  Voltar
                </Button>
              </div>

              {quoteNotes.length > 0 && (
                <ul className="flex flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400">
                  {quoteNotes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}

              <ul className="flex flex-col gap-2">
                {options.map((option) => {
                  const meta = optionLabel(option);
                  const active = serviceId === option.id;
                  return (
                    <li key={option.id}>
                      <button
                        type="button"
                        onClick={() => setServiceId(option.id)}
                        className={`flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2.5 text-left transition ${
                          active
                            ? "border-foreground bg-muted/60"
                            : "hover:bg-muted/50"
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">
                            {meta.text}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {meta.prazo > 0
                              ? `${meta.prazo} dia${meta.prazo === 1 ? "" : "s"} úteis`
                              : "prazo não informado"}
                          </span>
                        </span>
                        <span className="whitespace-nowrap text-sm font-semibold">
                          {formatBRL(meta.final)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <p className="text-xs text-muted-foreground">
                O valor é debitado da carteira SuperFrete ao emitir.
              </p>
            </div>
          )}

          {serverError && (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {serverError}
            </p>
          )}
        </>
      )}

      {selected && context && !loadingContext && (
        <div className="mt-auto flex flex-col gap-2 border-t pt-4">
          {blockedReason && <p role="status" className="flex items-start gap-2 break-words rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-xs text-amber-700 dark:text-amber-400"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" />{blockedReason}</p>}
          {step === "form" && (
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">
                {picked.size > 0
                  ? `Seguro declarado: ${formatBRL(insuranceValue)}`
                  : "Selecione os lotes para cotar."}
              </p>
              <Button
                type="button"
                onClick={startQuote}
                disabled={quoting || blockedReason !== null}
                title={blockedReason ?? undefined}
              >
                {quoting ? <Loader2 className="animate-spin" /> : <Truck />}
                Cotar frete
              </Button>
            </div>
          )}
          {step === "quote" && (
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setStep("form")}>
                Voltar
              </Button>
              <ProgressButton
                type="button"
                pending={pending}
                pendingLabel={picked.size > 0 ? `Emitindo etiqueta · ${picked.size} ${picked.size === 1 ? "lote" : "lotes"}…` : "Emitindo etiqueta…"}
                disabled={serviceId == null}
                onClick={emit}
              >
                <Plus />
                Emitir etiqueta
              </ProgressButton>
            </div>
          )}
        </div>
      )}
    </form>
  );
}
