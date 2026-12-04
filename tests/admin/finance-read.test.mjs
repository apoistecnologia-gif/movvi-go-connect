import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {financeDateRange,financeAmount,sumFinanceAmounts} from "../../src/lib/adminFinanceReadModel.ts";
import {completeSupportRows} from "../../src/lib/adminSupportPagination.ts";
test("calendar periods start at midnight, refresh uses new end time",()=>{
 const a=new Date(2026,11,4,19,30), b=new Date(2026,11,5,10,30);
 for(const preset of ["today","7d","30d","month"]){
  const range=financeDateRange(preset,"","",a);
  assert.equal(range.from.getHours(),0);assert.equal(range.to.getTime(),a.getTime());
  assert.equal(financeDateRange(preset,"","",b).to.getTime(),b.getTime());
 }
 assert.equal(financeDateRange("7d","","",a).from.getDate(),28);
 assert.equal(financeDateRange("7d","","",a).from.getMonth(),10);
 assert.equal(financeDateRange("custom","2026-02-30","2026-03-05",a),null);
 assert.equal(financeDateRange("custom","","2026-12-04",a),null);
 assert.equal(financeDateRange("custom","2026-12-05","2026-12-04",a),null);
 assert.equal(financeDateRange("custom","2026-12-04","2026-12-04",a).to.getMilliseconds(),999);
});
test("wallet amounts remain signed and unknown amounts fail instead of showing zero",()=>{
 assert.equal(sumFinanceAmounts([0.1,0.2,-0.1]),0.2);
 assert.equal(financeAmount("-3.25"),-3.25);
 for(const v of [null,undefined,"",true,NaN,Infinity,"abc",{}])assert.throws(()=>financeAmount(v));
});
test("all pending withdrawals, not just the latest 100",async()=>{
 const rows=Array.from({length:251},(_,i)=>({id:String(i),amount:1.25}));
 const full=await completeSupportRows(async(from,to)=>({data:rows.slice(from,to+1),count:rows.length,error:null}),()=>true);
 assert.equal(sumFinanceAmounts(full.map(r=>r.amount)),313.75);
});
test("both finance screens mount queries below verified layout, wallet totals use separate exact pages",()=>{
 const main=readFileSync(new URL("../../src/routes/admin.financeiro.tsx",import.meta.url),"utf8");
 const wallet=readFileSync(new URL("../../src/routes/admin.financeiro-motoristas.tsx",import.meta.url),"utf8");
 assert.match(main,/<FinanceContentGate \/><\/AdminLayout>/);
 assert.match(wallet,/<DriverFinanceContentGate \/><\/AdminLayout>/);
 for(const s of [main,wallet])assert.match(s,/hasAdminPermission\(access,"finance.read"\)/);
 assert.match(wallet,/\.in\("status",\["pending","approved","processing"\]\)/);
 assert.match(wallet,/sumFinanceAmounts\(pendingRows.map/);
 assert.match(wallet,/Saques recentes \(até 100\)/);
 assert.match(main,/financeDateRange\(preset,customFrom,customTo,new Date\(\)\)/);
});
