import { getCustomerBox } from "@/lib/customer-box-server";
import { CustomerBox } from "@/components/client/customer-box";

export const instant = false;
export const metadata = { title: "Minha caixa" };

export default async function CustomerBoxPage() {
  const box = await getCustomerBox();
  return <CustomerBox items={box.items} shipments={box.shipments} />;
}
