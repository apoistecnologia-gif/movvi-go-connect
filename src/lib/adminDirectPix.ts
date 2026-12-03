// Direct Pix is a declaration, not an electronic settlement or bank verification.
export function directRideReceiptState(paymentStatus: unknown, rideStatus: string): string {
  if (paymentStatus === "paid" && rideStatus === "finalizada") return "recebimento declarado pelo motorista";
  if (rideStatus.startsWith("cancelada") || rideStatus === "expired") return "corrida encerrada sem confirmação";
  return "recebimento não confirmado";
}
export function directSettlementConfirmed(paymentStatus: unknown, settlementStatus: unknown): boolean {
  return paymentStatus === "confirmed" && settlementStatus === "settled";
}
