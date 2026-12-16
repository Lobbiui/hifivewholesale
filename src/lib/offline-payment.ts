export const offlinePaymentLabels = {
  PAPER_CHECK: "Paper check",
  CASH: "Cash",
} as const;

export type OfflinePaymentProvider = keyof typeof offlinePaymentLabels;
