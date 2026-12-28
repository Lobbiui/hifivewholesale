import type { Metadata } from "next";
import "./globals.css";
import "./logo-wave.css";
import { SiteChrome } from "@/components/site-chrome";

export const metadata: Metadata = { title: "HiFive Supply | Wholesale, Elevated", description: "Fast-moving wholesale products, flexible fulfillment, and real retailer support." };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body><SiteChrome>{children}</SiteChrome></body></html>;
}
