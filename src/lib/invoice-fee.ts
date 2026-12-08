import { z } from "zod";

export const MAX_INVOICE_TOTAL_CENTS = 100_000_000;
export const DEFAULT_INVOICE_FEE_NAME = "Convenience Fee";
export const MAX_INVOICE_FEE_PERCENT = 3;

export const invoiceFeeSchema = z.object({
  name: z.string().trim().min(1).max(80),
  rateBps: z.number().int().min(0).max(MAX_INVOICE_FEE_PERCENT * 100),
}).strict();

export type InvoiceFee = z.infer<typeof invoiceFeeSchema>;

export function invoiceFeeCents(baseCents: number, fee: InvoiceFee | null) {
  return Math.round(baseCents * (fee?.rateBps ?? 0) / 10_000);
}
