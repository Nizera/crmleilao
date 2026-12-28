"use client";

import { useRef, useState, useTransition } from "react";
import { Camera, LoaderCircle, Trash2 } from "lucide-react";
import { toast } from "sonner";

import {
  deleteBoxPhotoAction,
  listBoxPhotosAction,
  uploadBoxPhotoAction,
} from "@/app/actions/box-photos";
import { Button } from "@/components/ui/button";
import { formatDateBR } from "@/lib/lots";
import type { BoxPhoto } from "@/lib/box-photo";

/**
 * Foto da mercadoria da caixa, na separação: um toque abre a câmera do
 * celular. A foto fica ligada ao cliente e à data de envio, acompanha a
 * etiqueta quando ela for emitida e o cliente vê no painel depois que o
 * período da caixa encerrar.
 */
export function BoxPhotoButton({
  customerId,
  customerName,
  shippingDate,
}: {
  customerId: string;
  customerName: string;
  shippingDate: string;
}) {
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<BoxPhoto[] | null>(null);
  const [privacyConfirmed, setPrivacyConfirmed] = useState(false);
  const [isPending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () => {
    startTransition(async () => {
      const result = await listBoxPhotosAction({ customerId, shippingDate });
      if (result.ok) setPhotos(result.data);
      else toast.error(result.error);
    });
  };

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && photos === null) load();
  };

  const send = (file: File) => {
    if (!privacyConfirmed) {
      toast.error("Confirme que a foto mostra só a mercadoria, sem endereço e sem outro cliente.");
      return;
    }
    const formData = new FormData();
    formData.set("customerId", customerId);
    formData.set("shippingDate", shippingDate);
    formData.set("privacyConfirmed", "on");
    formData.set("photo", file);
    startTransition(async () => {
      const result = await uploadBoxPhotoAction(formData);
      if (result.ok) {
        setPhotos(result.data);
        toast.success("Foto geral da caixa salva. Refazer substitui esta foto.");
      } else {
        toast.error(result.error);
      }
      if (fileRef.current) fileRef.current.value = "";
    });
  };

  const remove = (photoId: string) => {
    startTransition(async () => {
      const result = await deleteBoxPhotoAction({ customerId, shippingDate, photoId });
      if (result.ok) {
        setPhotos(result.data);
        toast.success("Foto removida.");
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <div className="mb-3 print:hidden">
      <Button type="button" variant="outline" size="sm" onClick={toggle} aria-expanded={open}>
        <Camera /> Foto da caixa · envio {formatDateBR(shippingDate)}
        {photos && photos.length > 0 ? ` (${photos.length})` : ""}
      </Button>
      {open && (
        <div className="mt-2 grid gap-3 rounded-md border bg-muted/30 p-3">
          <p className="text-xs text-muted-foreground">
            Uma foto geral do conteúdo inteiro da caixa de {customerName}, antes de fechar, igual ao
            exemplo do SAC: figurinhas e a etiqueta com o nome. O cliente vê a foto em
            Meus Envios quando o frete for emitido e o período da caixa encerrar.
          </p>
          {photos === null ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" /> Carregando fotos…
            </p>
          ) : photos.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nenhuma foto geral desta caixa ainda.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {photos.map((photo) => (
                <figure key={photo.id} className="grid gap-1">
                  {/* URL assinada temporária do bucket privado: sem otimizador. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo.url}
                    alt={`Conteúdo da caixa de ${customerName}, envio ${formatDateBR(shippingDate)}`}
                    className="aspect-[4/3] w-full rounded-md border object-cover"
                    loading="lazy"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isPending}
                    onClick={() => remove(photo.id)}
                  >
                    <Trash2 /> Remover foto errada
                  </Button>
                </figure>
              ))}
            </div>
          )}
          <label className="flex items-start gap-2 text-xs">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0"
              checked={privacyConfirmed}
              onChange={(event) => setPrivacyConfirmed(event.target.checked)}
            />
            A foto mostra só a mercadoria desta caixa, sem endereço e sem outro cliente no quadro.
          </label>
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            className="hidden"
            aria-label={`Fotografar a caixa de ${customerName}`}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) send(file);
            }}
          />
          <Button
            type="button"
            disabled={isPending || !privacyConfirmed}
            onClick={() => fileRef.current?.click()}
            className="min-h-11"
          >
            {isPending ? <LoaderCircle className="animate-spin" /> : <Camera />}
            {photos && photos.length > 0 ? "Refazer a foto geral" : "Fotografar a caixa"}
          </Button>
        </div>
      )}
    </div>
  );
}
