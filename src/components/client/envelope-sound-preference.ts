"use client";
import { useSyncExternalStore } from "react";

const key = "ocdl:envelopes:sound";
const event = "envelope-sound";
let memory = true;
function read() {try {return localStorage.getItem(key) !== "off";} catch {return memory;}}
function subscribe(notify: () => void) {
  window.addEventListener(event,notify); window.addEventListener("storage",notify);
  return () => {window.removeEventListener(event,notify);window.removeEventListener("storage",notify);};
}
export function useEnvelopeSound() {
  const enabled = useSyncExternalStore(subscribe,read,() => true);
  return [enabled,(value: boolean) => {
    memory = value;
    try {localStorage.setItem(key,value ? "on" : "off");} catch { /* A preferência continua nesta sessão. */ }
    window.dispatchEvent(new Event(event));
  }] as const;
}
