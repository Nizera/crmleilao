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
import { spDayOf } from "@/lib/dates";
import {
  BOX_PHOTO_MAX_BYTES,
  boxPhotoReencodeFallback,
  boxPhotoReencodedFileName,
  type BoxPhoto,
} from "@/lib/box-photo";

/**
 * Foto da mercadoria da caixa, na separação: um toque abre a câmera ou a
 * galeria do celular. A foto fica ligada ao cliente e à data de envio,
 * acompanha a etiqueta quando ela for emitida e o cliente vê no painel
 * depois que o período da caixa encerrar.
 *
 * Antes de subir, a foto é SEMPRE reencodada no navegador (canvas ->
 * WebP, lado máximo 1600, alvo ~500 KB, como nas fotos de lote): isso
 * descarta o EXIF/GPS do celular da equipe e garante que o arquivo
 * caiba no corpo que a Vercel aceita (4,5 MB). Se o reencode falhar, a
 * foto NÃO sobe crua. Safari/iPhone não encoda WebP no canvas e
 * devolve PNG em silêncio: conferir o tipo real do blob e cair para
 * JPEG, nunca rotular PNG como .webp (SAC travou nisso em 29/12/2026).
 */
export function BoxPhotoButton({
  customerId,
  customerName,
  shippingDate,
  readOnly = false,
}: {
  customerId: string;
  customerName: string;
  shippingDate: string;
  /** Sem permissão de escrita do relatório: só consulta a foto. */
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<BoxPhoto[] | null>(null);
  const [privacyConfirmed, setPrivacyConfirmed] = useState(false);
  const [isPending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const reloadTriedRef = useRef(false);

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
    // Recarrega a cada abertura: URL assinada expira com a tela aberta.
    if (next) {
      reloadTriedRef.current = false;
      load();
    }
  };

  const send = (file: File) => {
    if (!privacyConfirmed) {
      toast.error("Confirme que a foto mostra só a mercadoria, sem endereço e sem outro cliente.");
      return;
    }
    startTransition(async () => {
      let optimized: File;
      try {
        optimized = await reencodeBoxPhoto(file);
      } catch {
        toast.error(
          "Não foi possível preparar a foto neste aparelho. Tire a foto de novo ou escolha um JPG/PNG da galeria.",
        );
        if (fileRef.current) fileRef.current.value = "";
        return;
      }
      if (optimized.size > BOX_PHOTO_MAX_BYTES) {
        toast.error("A foto ficou grande demais mesmo depois de otimizar. Tire outra foto da caixa.");
        if (fileRef.current) fileRef.current.value = "";
        return;
      }
      const formData = new FormData();
      formData.set("customerId", customerId);
      formData.set("shippingDate", shippingDate);
      formData.set("privacyConfirmed", "on");
      formData.set("photo", optimized);
      const result = await uploadBoxPhotoAction(formData);
      if (result.ok) {
        setPhotos(result.data);
        // Confirmação de privacidade vale por foto, nunca fica marcada.
        setPrivacyConfirmed(false);
        toast.success("Foto geral da caixa salva. Refazer substitui esta foto.");
      } else {
        toast.error(result.error);
      }
      if (fileRef.current) fileRef.current.value = "";
    });
  };

  const remove = (photoId: string) => {
    if (!window.confirm("Remover a foto geral desta caixa? Ela some também do painel do cliente.")) {
      return;
    }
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
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={toggle}
        aria-expanded={open}
        className="min-h-11"
      >
        <Camera /> Foto da caixa · envio {formatDateBR(shippingDate)}
        {photos && photos.length > 0 ? ` (${photos.length})` : ""}
        {photos?.some((photo) => photo.needsRetake) ? " · refazer" : ""}
      </Button>
      {open && (
        <div className="mt-2 grid gap-3 rounded-md border bg-muted/30 p-3">
          <p className="text-xs text-muted-foreground">
            Uma foto geral do conteúdo inteiro da caixa de {customerName}, antes de fechar:
            só a mercadoria no quadro, sem etiqueta, sem nome, sem endereço e sem outro
            cliente. O cliente vê a foto em Meus Envios quando o frete for emitido e o
            período da caixa encerrar.
          </p>
          {photos === null ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" /> Carregando fotos…
            </p>
          ) : photos.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nenhuma foto geral desta caixa ainda.</p>
          ) : (
            <div className="grid gap-2">
              {photos.map((photo) => (
                <figure key={photo.id} className="grid gap-1">
                  {photo.needsRetake && (
                    <p role="alert" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-xs text-amber-950 dark:text-amber-100">
                      {photo.retakeReason ??
                        "O conteúdo desta caixa mudou depois da foto. Refaça a foto geral."}
                    </p>
                  )}
                  {/* URL assinada temporária do bucket privado: sem otimizador. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo.url}
                    alt={`Conteúdo da caixa de ${customerName}, envio ${formatDateBR(shippingDate)}`}
                    className="max-h-96 w-full rounded-md border object-contain"
                    loading="lazy"
                    onError={() => {
                      // URL assinada expirada com a tela aberta: busca outra, uma vez.
                      if (!reloadTriedRef.current) {
                        reloadTriedRef.current = true;
                        load();
                      }
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    Fotografada em {formatDateBR(spDayOf(photo.createdAt))}
                    {photo.createdByName ? ` por ${photo.createdByName}` : ""}.
                  </p>
                  {!readOnly && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isPending}
                      onClick={() => remove(photo.id)}
                      className="min-h-11"
                    >
                      <Trash2 /> Remover foto errada
                    </Button>
                  )}
                </figure>
              ))}
            </div>
          )}
          {readOnly ? (
            <p className="text-xs text-muted-foreground">
              Fotografar e remover são funções do relatório, exclusivas de Hellen e Daniel.
            </p>
          ) : (
            <>
              <label className="flex min-h-11 items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  className="size-5 shrink-0"
                  checked={privacyConfirmed}
                  onChange={(event) => setPrivacyConfirmed(event.target.checked)}
                />
                A foto mostra só a mercadoria desta caixa, sem etiqueta, sem endereço e sem
                outro cliente no quadro.
              </label>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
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
            </>
          )}
        </div>
      )}
    </div>
  );
}

const REENCODE_PASSES = [
  { maxEdge: 1600, quality: 0.8 },
  { maxEdge: 1400, quality: 0.7 },
  { maxEdge: 1200, quality: 0.6 },
];
const REENCODE_TARGET_BYTES = 500_000;

/**
 * Reencoda a foto no navegador (mesmos parâmetros das fotos de lote).
 * Diferente da foto de lote, aqui NUNCA devolve o arquivo original:
 * original carrega EXIF/GPS. Falha = erro, foto não sobe.
 */
async function reencodeBoxPhoto(file: File): Promise<File> {
  const bitmap = await decodeImage(file);
  try {
    let best: Blob | null = null;
    for (const pass of REENCODE_PASSES) {
      const scale = Math.min(1, pass.maxEdge / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas indisponível");
      // Fundo branco: o fallback JPEG não tem transparência.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      let blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/webp", pass.quality),
      );
      if (!blob) throw new Error("reencode falhou");
      // Safari devolve PNG quando pedem WebP, sem avisar. PNG de foto
      // é gigante e rotulado como .webp o servidor recusa: reencoda o
      // mesmo canvas em JPEG e usa o tipo real do blob.
      const fallbackType = boxPhotoReencodeFallback(blob.type);
      if (fallbackType) {
        blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, fallbackType, pass.quality),
        );
        if (!blob || blob.type !== fallbackType) throw new Error("reencode falhou");
      }
      canvas.width = 0;
      canvas.height = 0;
      best = blob;
      if (blob.size <= REENCODE_TARGET_BYTES) break;
    }
    if (!best) throw new Error("reencode falhou");
    return new File([best], boxPhotoReencodedFileName(best.type), {
      type: best.type,
      lastModified: Date.now(),
    });
  } finally {
    bitmap.close();
  }
}

async function decodeImage(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    // Alguns navegadores não aceitam a opção; tenta sem ela e, por
    // último, pelo elemento <img> (ajuda com HEIC no Safari).
    try {
      return await createImageBitmap(file);
    } catch {
      // HEIC de iPhone: quem decodifica no Safari é o elemento <img>.
      const url = URL.createObjectURL(file);
      try {
        const image = new Image();
        image.src = url;
        try {
          await image.decode();
        } catch {
          // decode() pode recusar HEIC em Safari antigo mesmo com a
          // imagem carregável: espera o load antes de desistir.
          await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve();
            image.onerror = () => reject(new Error("decode falhou"));
            if (image.complete && image.naturalWidth > 0) resolve();
          });
        }
        return await createImageBitmap(image);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  }
}
