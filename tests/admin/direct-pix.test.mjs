import test from "node:test";
import assert from "node:assert/strict";
import { directRideReceiptState, directSettlementConfirmed } from "../../src/lib/adminDirectPix.ts";
test("ride declaration needs completed ride and paid state",()=>{
 assert.equal(directRideReceiptState("paid","finalizada"),"recebimento declarado pelo motorista");
 for(const status of ["em_viagem","motorista_chegou","procurar_motorista"])assert.equal(directRideReceiptState("paid",status),"recebimento não confirmado");
 assert.equal(directRideReceiptState("pending","finalizada"),"recebimento não confirmado");
 assert.equal(directRideReceiptState("pending","cancelada_passageiro"),"corrida encerrada sem confirmação");
});
test("both settlement flags required; no bank confirmation inference",()=>{
 assert.equal(directSettlementConfirmed("confirmed","settled"),true);
 for(const [payment,status] of [["pending","settled"],["confirmed","awaiting_payment"],["paid","settled"],[null,"settled"]])assert.equal(directSettlementConfirmed(payment,status),false);
});
