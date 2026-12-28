export type PayableInvoice = {
  number: string;
  revision: string;
  issuedAt: string; dueAt: string; expiresAt: string;
  purchaseOrder: string | null;
  company: string;
  storeName: string | null;
  billTo: string[];
  shipTo: string[];
  method: string;
  items: { name: string; quantity: number; price: number; subtotal: number; tax: number; unit: string }[];
  subtotal: number; hdcpTax: number; salesTax: number; shipping: number;
  invoiceFee: { name: string; cents: number } | null;
  total: number; paid: number; credit: number; cardFeesPaid: number;
  terms: string; depositBps: number; minimumInstallmentBps: number;
  cardFeeBps: number; balance: number; minimum: number;
  customerNotes: string | null;
  available: boolean;
  config: {
    enabled: boolean; apiLoginId: string; publicClientKey: string; scriptUrl: string; cardFeeChargingEnabled: boolean;
  };
};
