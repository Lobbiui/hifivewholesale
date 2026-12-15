export const paymentTerms = ["DUE_IN_FULL", "NET_15"] as const;
export type PaymentTerms = (typeof paymentTerms)[number];

export const NET_15_DEPOSIT_BPS = 5000;
export const NET_15_MINIMUM_INSTALLMENT_BPS = 2500;
export const MAX_CARD_FEE_BPS = 300;

export function percentAmount(totalCents: number, rateBps: number) {
  return Math.ceil((totalCents * rateBps) / 10_000);
}

export function paymentRequirements(input: {
  totalCents: number;
  paidCents: number;
  terms: PaymentTerms;
  depositBps: number;
  minimumInstallmentBps: number;
}) {
  const balanceCents = Math.max(0, input.totalCents - input.paidCents);
  if (balanceCents === 0)
    return { balanceCents: 0, minimumCents: 0, requiredNowCents: 0 };
  if (input.terms === "DUE_IN_FULL")
    return { balanceCents, minimumCents: balanceCents, requiredNowCents: balanceCents };
  const remainingDeposit = percentAmount(input.totalCents, input.depositBps) - input.paidCents;
  const installment = percentAmount(input.totalCents, input.minimumInstallmentBps);
  const minimumCents = Math.min(balanceCents,
    input.paidCents === 0 ? remainingDeposit : Math.max(remainingDeposit, installment));
  return { balanceCents, minimumCents, requiredNowCents: minimumCents };
}

export function cardFeeCents(principalCents: number, rateBps: number, enabled: boolean) {
  if (!enabled || rateBps <= 0) return 0;
  return Math.round((principalCents * rateBps) / 10_000);
}

export function cardFeeChargingEnabled() {
  return process.env.AUTHORIZE_NET_CARD_FEE_ENABLED === "true";
}
