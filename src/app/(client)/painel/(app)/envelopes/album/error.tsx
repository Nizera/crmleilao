"use client";
export default function AlbumError({reset}:{reset:()=>void}){
  return <div role="alert">Não foi possível carregar os álbuns. <button className="underline" onClick={reset}>Tentar novamente</button></div>;
}
