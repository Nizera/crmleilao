/** Valores exclusivos da etiqueta. Nunca altera o arremate ou o pagamento. */

/**
 * Aceita formato BR com milhar e centavos ("1.234,56", "1.234") e o
 * formato simples ("1234.56", "25,63"). Antes "1.234,56" era rejeitado
 * e "1.234" virava R$ 1,23.
 */
export function parseShipmentValue(raw: unknown): number {
  if (raw == null || raw === "") return 0;
  if (typeof raw === "number") return raw;
  const text = String(raw).trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (!text) return 0;
  let normalized: string;
  if (text.includes(",")) {
    normalized = text.replace(/\./g, "").replace(",", ".");
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(text)) {
    normalized = text.replace(/\./g, "");
  } else {
    normalized = text;
  }
  return Number(normalized);
}

export function shipmentValues(subtotal:number,declaredInput:unknown=0,insuranceInput:unknown=0){
 const parse=(raw:unknown,label:string)=>{
  if(raw==null||raw==='')return 0;
  const value=parseShipmentValue(raw);
  if(!Number.isFinite(value)||value<0||value>100000||(value>0&&Math.round(value*100)===0))throw new Error(`${label} inválido. Informe um valor entre R$ 0,00 e R$ 100.000,00.`);
  return Math.round(value*100)/100;
 };
 const override=parse(declaredInput,'Valor declarado');
 const declaredValue=override||parse(subtotal,'Subtotal');
 if(declaredValue<=0)throw new Error('Os lotes estão zerados. Informe o valor declarado do prêmio para emitir a etiqueta.');
 const insuranceValue=insuranceInput==null||insuranceInput===''?declaredValue:parse(insuranceInput,'Seguro');
 if(insuranceValue>0&&Math.round(insuranceValue*100)!==Math.round(declaredValue*100))throw new Error('Com seguro, use o mesmo valor declarado do pacote. Para enviar sem seguro, deixe o seguro em zero.');
 return {declaredValue,insuranceValue};
}
