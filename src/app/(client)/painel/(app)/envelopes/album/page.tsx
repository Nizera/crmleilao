import Link from "next/link";
import {notFound} from "next/navigation";
import {myAlbums} from "@/lib/envelope-album-server";
import {EnvelopeAlbums} from "@/components/client/envelope-albums";

export const instant=false;
export const metadata={title:"Álbuns dos Caras"};
export default async function AlbumPage({searchParams}:{searchParams:Promise<{edicao?:string}>}){
  const albums=await myAlbums();
  if(!albums.length)notFound();
  const {edicao}=await searchParams;
  const initial=Math.max(0,albums.findIndex(a=>a.id===edicao));
  return <main className="grid gap-4">
    <Link href="/painel/envelopes" className="underline">Voltar aos pacotinhos</Link>
    <h1 className="text-2xl font-bold">Meus álbuns</h1>
    <p className="text-sm">Só contam para a coleção e a medalha as figurinhas que você abre em pacotinhos pagos. Brindes não contam para a coleção.</p>
    <EnvelopeAlbums key={albums[initial].id} albums={albums} initial={initial}/>
  </main>;
}
