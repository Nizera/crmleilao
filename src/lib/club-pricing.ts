// Rates are stored with two decimal places. Round once on the merchandise subtotal.
export function clubSaving(cents:number,percent:number){
  if(cents<=0||!percent)return 0;
  const basisPoints=Math.round(percent*100);
  return Math.min(cents-1,Math.floor((cents*basisPoints+5000)/10000));
}
export const clubPercent=(value:number)=>value.toLocaleString("pt-BR",{maximumFractionDigits:2})+"%";
