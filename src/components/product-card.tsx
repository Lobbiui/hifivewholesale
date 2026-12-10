"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Check, Plus } from "lucide-react";
import { useState } from "react";
import type { Product } from "@/lib/data";
import { formatSaleEnd } from "@/lib/scheduled-sales";
import { sellingUnitLabel } from "@/lib/selling-unit";
import { useCart } from "./cart-provider";

export function ProductCard({ product }: { product: Product }) {
  const { add } = useCart();
  const router = useRouter();
  const [added, setAdded] = useState(false);
  const soldOut = !product.availableQuantity;
  const quickAdd = () => {
    if (soldOut) return;
    if (product.variants?.length) {
      router.push(`/shop/${product.id}`);
      return;
    }
    add(product);
    setAdded(true);
    window.setTimeout(() => setAdded(false), 1600);
  };
  return <article className="product-card">
    <Link href={`/shop/${product.id}`} className="product-visual" style={{ "--product": product.color, "--accent": product.accent } as React.CSSProperties}>
      {(soldOut || product.badge) && <span className="product-badge">{soldOut ? "Out of stock" : product.badge}</span>}
      <Image
        className="product-photo"
        src={product.images[0]}
        alt={`${product.brand} ${product.name}`}
        fill
        sizes="(max-width: 560px) 100vw, (max-width: 1050px) 50vw, 25vw"
        unoptimized={product.images[0].startsWith("https://")}
      />
      <span className="zoom-note">View product <ArrowUpRight size={13}/></span>
    </Link>
    <div className="product-info"><div><span>{product.brand} · {product.strength}</span><h3><Link href={`/shop/${product.id}`}>{product.name}</Link></h3><p className={product.onSale ? "sale-price-card" : ""}>{product.onSale && product.regularCasePrice !== null && product.regularCasePrice !== undefined ? <s>${product.regularCasePrice.toFixed(2)}</s> : null}{product.casePrice === null ? "Account pricing" : `$${product.casePrice.toFixed(2)} / ${sellingUnitLabel(product.sellingUnit)}`}</p>{product.onSale && product.saleEndsAt ? <small className="sale-ends-card">Ends {formatSaleEnd(product.saleEndsAt)}</small> : null}</div>{!soldOut && <button className={added ? "quick-add added" : "quick-add"} onClick={quickAdd} aria-label={product.variants?.length ? `Choose an option for ${product.name}` : added ? `${product.name} added to cart` : `Add ${product.name} to cart`}>{added ? <Check /> : <Plus />}</button>}</div>
    <span className="sr-only" aria-live="polite">{added ? `${product.name} added to cart` : ""}</span>
  </article>;
}
