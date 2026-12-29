import Image from "next/image";
import {Medal} from "lucide-react";

const editions = new Map([
  ["desafiante", "desafiante"],
  ["estrelas", "estrelas"],
  ["lendas", "lendas"],
  ["natal das legends", "natal"],
]);

export function albumMedalImage(name: string) {
  if(name==="Virada 2027")return "/envelopes/medals/ano-novo.png";
  const edition = editions.get(name.trim().toLowerCase());
  return edition ? "/envelopes/medals/" + edition + ".webp" : null;
}

export function AlbumMedal({name, className}: {name: string; className: string}) {
  const src = albumMedalImage(name);
  return src
    ? <Image unoptimized src={src} alt="" width={512} height={512} className={className}/>
    : <Medal aria-hidden className={className}/>;
}
