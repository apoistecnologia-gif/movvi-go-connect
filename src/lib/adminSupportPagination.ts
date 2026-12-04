// Exact-count pagination; never present a truncated/duplicate result as complete.
export async function completeSupportRows<T extends {id:string}>(
  fetchPage:(from:number,to:number)=>PromiseLike<{data:T[]|null;count:number|null;error:unknown}>,
  current:()=>boolean,
  pageSize=100,
  maxRows=10000,
):Promise<T[]> {
  const rows:T[]=[]; const ids=new Set<string>(); let expected:number|null=null;
  for(let offset=0;;){
    if(!current())throw Error("support_scope_changed");
    const page=await fetchPage(offset,offset+pageSize-1);
    if(!current())throw Error("support_scope_changed");
    if(page.error)throw page.error;
    if(typeof page.count!=="number"||!Number.isSafeInteger(page.count)||page.count<0||page.count>maxRows||!Array.isArray(page.data))throw Error("support_snapshot_incomplete");
    if(expected===null)expected=page.count;
    if(page.count!==expected||page.data.length>pageSize||offset+page.data.length>expected)throw Error("support_snapshot_incomplete");
    for(const row of page.data){
      if(typeof row?.id!=="string"||!row.id||ids.has(row.id))throw Error("support_snapshot_incomplete");
      ids.add(row.id);rows.push(row);
    }
    offset+=page.data.length;
    if(offset===expected)return rows;
    if(page.data.length===0)throw Error("support_snapshot_incomplete");
  }
}
