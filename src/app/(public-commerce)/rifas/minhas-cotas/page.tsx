import Link from "next/link";
import { GuestForm } from "@/components/raffles/guest-checkout";
import { whatsappEnabled } from "@/lib/raffle-express.mjs";
export const metadata={title:"Minhas cotas",robots:{index:false}};
export const instant=false;
export default function Page(){
  return <section className="mx-auto grid max-w-md gap-4 rounded-2xl border p-5">
    <h1 className="text-xl font-bold">Minhas cotas</h1>
    {whatsappEnabled() && <GuestForm/>}
    <Link className="text-center text-sm underline" href="/painel/rifas?tab=orders">Entrar pelo painel</Link>
  </section>;
}
