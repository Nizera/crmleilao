"use client";
import {useEffect,useRef,type ReactNode} from "react";
import {X} from "lucide-react";
import "./pack-room.css";

export function PackRoom({children,exit,name,edition,busy,simulation}:{
  children:ReactNode;exit:()=>void;name:string;edition?:string|null;busy:boolean;simulation:boolean;
}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    const prior=document.activeElement;
    dialog.showModal();
    return ()=>{
      dialog.close();
      if(prior instanceof HTMLElement&&prior!==document.body&&prior.isConnected)prior.focus({preventScroll:true});
      else document.querySelector<HTMLElement>(".client-envelope-sections [aria-current=page]")?.focus();
    };
  },[]);
  return <dialog className="pack-room" ref={ref} data-pack={edition} aria-label={"Abertura · "+name}
    onCancel={e=>{e.preventDefault();if(!busy)exit();}}>
    <div className="room-body">
      <header className="room-head">
        <button type="button" aria-label="Voltar aos pacotinhos" disabled={busy} onClick={exit}><X size={21}/></button>
        <div><small>{simulation?"SIMULAÇÃO ADM":"OS CARAS DAS LEGENDS"}</small><h2>{name}</h2></div>
      </header>
      {children}
    </div>
  </dialog>;
}
