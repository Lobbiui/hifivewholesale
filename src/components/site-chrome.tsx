"use client";

import { usePathname } from "next/navigation";
import { CartProvider } from "./cart-provider";
import { LanguageProvider } from "./language-provider";
import { Footer } from "./footer";
import { Header } from "./header";
import { ChatWidget } from "./chat-widget";

export function SiteChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const admin = pathname.startsWith("/admin") || pathname.startsWith("/super-admin");
  const access = pathname.startsWith("/access") || pathname.startsWith("/activate");
  if (pathname === "/pay") return children;
  return <LanguageProvider><CartProvider>
    {admin || access ? children : <><Header />{children}<Footer /><ChatWidget /></>}
  </CartProvider></LanguageProvider>;
}
