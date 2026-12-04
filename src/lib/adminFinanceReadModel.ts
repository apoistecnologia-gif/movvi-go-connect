type Preset="today"|"7d"|"30d"|"month"|"custom";
// Local calendar dates match the existing browser-local administrative convention.
function localDay(value:string):Date|null {
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const d=new Date(value+"T00:00:00");
 if(!Number.isFinite(d.getTime()))return null;
 const actual=[d.getFullYear().toString().padStart(4,"0"),(d.getMonth()+1).toString().padStart(2,"0"),d.getDate().toString().padStart(2,"0")].join("-");
 return actual===value?d:null;
}
export function financeDateRange(preset:Preset,fromText:string,toText:string,now:Date):{from:Date;to:Date}|null{
 if(!Number.isFinite(now.getTime()))return null;
 if(preset==="custom"){
  const from=localDay(fromText),to=localDay(toText);
  if(!from||!to)return null;
  to.setHours(23,59,59,999);
  return from<=to?{from,to}:null;
 }
 const from=new Date(now),to=new Date(now);
 from.setHours(0,0,0,0);
 if(preset==="7d")from.setDate(from.getDate()-6);
 if(preset==="30d")from.setDate(from.getDate()-29);
 if(preset==="month")from.setDate(1);
 return {from,to};
}
// Official wallet balances are nonnegative. Reject invalid data rather than masking it.
export function financeAmount(value:unknown):number {
 if(typeof value!=="number" && typeof value!=="string")throw Error("finance_amount_unavailable");
 if(typeof value==="string" && !/^-?\d+(?:\.\d+)?$/.test(value.trim()))throw Error("finance_amount_unavailable");
 const n=Number(value);
 if(!Number.isFinite(n)||n<0||!Number.isSafeInteger(Math.round(n*100)))throw Error("finance_amount_unavailable");
 return n;
}
export function sumFinanceAmounts(values:unknown[]):number {
 let cents=0;
 for(const v of values){cents+=Math.round(financeAmount(v)*100);if(!Number.isSafeInteger(cents))throw Error("finance_amount_unavailable");}
 return cents/100;
}
