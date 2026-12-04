import test from "node:test";
import assert from "node:assert/strict";
import {completeSupportRows} from "../../src/lib/adminSupportPagination.ts";
const rows=Array.from({length:503},(_,i)=>({id:String(i)}));
const page=(from,to)=>Promise.resolve({data:rows.slice(from,to+1),count:rows.length,error:null});
test("all pages, including 503rd ticket",async()=>assert.deepEqual(await completeSupportRows(page,()=>true),rows));
test("empty result",async()=>assert.deepEqual(await completeSupportRows(async()=>({data:[],count:0,error:null}),()=>true),[]));
test("duplicate or changed total is rejected",async()=>{
 await assert.rejects(completeSupportRows(async(from,to)=>({data:from?rows.slice(0,100):rows.slice(from,to+1),count:503,error:null}),()=>true),/incomplete/);
 await assert.rejects(completeSupportRows(async(from,to)=>({data:rows.slice(from,to+1),count:from?504:503,error:null}),()=>true),/incomplete/);
});
test("short page progresses; empty premature page and scope change rejected",async()=>{
 assert.deepEqual(await completeSupportRows(async(from,to)=>({data:rows.slice(from,Math.min(to+1,from+23)),count:503,error:null}),()=>true),rows);
 await assert.rejects(completeSupportRows(async()=>({data:[],count:503,error:null}),()=>true),/incomplete/);
 let live=true;await assert.rejects(completeSupportRows(async(from,to)=>{live=false;return page(from,to)},()=>live),/scope_changed/);
 await assert.rejects(completeSupportRows(async()=>({data:[],count:10001,error:null}),()=>true),/incomplete/);
});
