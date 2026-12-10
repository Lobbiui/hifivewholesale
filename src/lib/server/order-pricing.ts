import type { Product } from "@/lib/data";
import { calculateHdcpTax, type HdcpTaxCalculation } from "@/lib/hdcp-tax";
import { sellingUnitLabel } from "@/lib/selling-unit";

type RequestedQuantity = { id: string; variantId?: string; quantity: number };
type OrderableProduct = Product & { variantId?: string; cartKey: string };

export type RequestedCatalogItem = {
  product: OrderableProduct | undefined;
  quantity: number;
  tax: HdcpTaxCalculation | null;
};

export function resolveRequestedCatalogItems(
  products: Product[],
  requests: RequestedQuantity[],
) {
  const catalog = new Map(products.map((product) => [product.id, product]));
  return requests.map((request) => {
    const base = catalog.get(request.id);
    const variant = request.variantId
      ? base?.variants?.find((candidate) => candidate.id === request.variantId)
      : base?.variants?.[0];
    const product: OrderableProduct | undefined =
      base && variant
        ? {
            ...base,
            variantId: variant.id,
            cartKey: `${base.id}:${variant.id}`,
            flavor: variant.name,
            price: variant.price,
            casePrice: variant.casePrice,
            regularPrice: variant.regularPrice,
            regularCasePrice: variant.regularCasePrice,
            saleStartsAt: variant.saleStartsAt,
            saleEndsAt: variant.saleEndsAt,
            onSale: variant.onSale,
            unitsPerCase: variant.unitsPerCase,
            sellingUnit: variant.sellingUnit,
            availableQuantity: variant.availableQuantity,
            hdcpTaxProfile: variant.hdcpTaxProfile,
            hdcpTaxValue: variant.hdcpTaxValue,
          }
        : base && !request.variantId && !base.variants?.length
          ? { ...base, variantId: undefined, cartKey: `${base.id}:default` }
          : undefined;
    return { product, quantity: request.quantity };
  });
}

export function stockIssue(items: ReturnType<typeof resolveRequestedCatalogItems>) {
  const totals = new Map<string, number>();
  for (const { product, quantity } of items) {
    if (!product) return "A selected product or flavor is no longer available.";
    const requested = (totals.get(product.cartKey) ?? 0) + quantity;
    totals.set(product.cartKey, requested);
    const available = product.availableQuantity ?? 0;
    if (requested > available) {
      const label = product.variantId ? `${product.name} — ${product.flavor}` : product.name;
      return available === 0
        ? `${label} is out of stock.`
        : `Only ${available} ${sellingUnitLabel(product.sellingUnit, available)} of ${label} left in stock.`;
    }
  }
  return null;
}

export function priceRequestedCatalogItems(
  products: Product[],
  requests: RequestedQuantity[],
) {
  const items: RequestedCatalogItem[] = resolveRequestedCatalogItems(products, requests).map(({ product, quantity }) => {
    const tax =
      product?.casePrice === null || product?.casePrice === undefined
        ? null
        : calculateHdcpTax({
            profile: product.hdcpTaxProfile,
            value: product.hdcpTaxValue,
            unitsPerCase: product.unitsPerCase,
            quantityCases: quantity,
            casePriceCents: Math.round(product.casePrice * 100),
          });
    return { product, quantity, tax };
  });
  const pricingPending = items.some(
    (item) => !item.product || item.product.casePrice === null || !item.tax,
  );
  const subtotalCents = pricingPending
    ? null
    : items.reduce((sum, item) => sum + item.tax!.lineSubtotalCents, 0);
  const hdcpTaxCents = pricingPending
    ? null
    : items.reduce((sum, item) => sum + item.tax!.totalTaxCents, 0);
  const totalCents =
    subtotalCents === null || hdcpTaxCents === null
      ? null
      : subtotalCents + hdcpTaxCents;
  return { items, pricingPending, subtotalCents, hdcpTaxCents, totalCents };
}
