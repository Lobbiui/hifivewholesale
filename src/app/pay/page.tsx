import type { Metadata } from "next";
import { InvoiceCheckout } from "./invoice-checkout";
import "./pay.css";

export const metadata: Metadata = {
  title: "Pay an invoice | HiFive Supply",
  robots: { index: false, follow: false }, referrer: "no-referrer",
};

export default function PayPage() {
  return <InvoiceCheckout />;
}
