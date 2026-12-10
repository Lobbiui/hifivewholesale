import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { getBuyerIdentity } from "@/lib/server/buyer-auth";
import { getDatabase } from "@/lib/server/database";
import { getStorefrontProductsByIds } from "@/lib/server/catalog";
import { resolveRequestedCatalogItems, stockIssue } from "@/lib/server/order-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cartSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: z.string().min(1).max(160),
            variantId: z.string().min(1).max(160).optional(),
            quantity: z.number().int().min(1).max(999),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

type CartItemRow = { product_snapshot_json: unknown; quantity_cases: number };

export async function GET() {
  const buyer = await getBuyerIdentity();
  if (!buyer) return NextResponse.json({ ok: false }, { status: 401 });
  if (buyer.mustChangePassword) return NextResponse.json({ok:false,message:"Change the temporary password before using the cart."},{status:403});
  const database = await getDatabase();
  const result = await database.query<CartItemRow>(
    `SELECT ci.product_snapshot_json, ci.quantity_cases
       FROM carts c JOIN cart_items ci ON ci.cart_id = c.id
      WHERE c.buyer_user_id = $1 AND c.status = 'ACTIVE'
      ORDER BY ci.created_at`,
    [buyer.id],
  );
  const snapshots = result.rows.map((row) => {
    const snapshot = row.product_snapshot_json as Record<string, unknown> | null;
    return {
      id: typeof snapshot?.id === "string" ? snapshot.id : "",
      variantId: typeof snapshot?.variantId === "string" ? snapshot.variantId : undefined,
      quantity: row.quantity_cases,
    };
  });
  const products = await getStorefrontProductsByIds(snapshots.map(({ id }) => id));
  const requested = resolveRequestedCatalogItems(products, snapshots);
  const items = new Map<string, NonNullable<(typeof requested)[number]["product"]> & { quantity: number }>();
  let removedUnavailable = 0;
  let quantitiesReduced = false;
  for (const { product, quantity } of requested) {
    if (!product?.availableQuantity) {
      removedUnavailable++;
      continue;
    }
    const combined = (items.get(product.cartKey)?.quantity ?? 0) + quantity;
    const adjusted = Math.min(combined, product.availableQuantity, 999);
    quantitiesReduced ||= adjusted < combined;
    items.set(product.cartKey, { ...product, quantity: adjusted });
  }
  return NextResponse.json({
    ok: true,
    items: [...items.values()],
    removedUnavailable,
    quantitiesReduced,
  });
}

export async function PUT(request: Request) {
  if (!hasValidRequestOrigin(request))
    return NextResponse.json({ ok: false }, { status: 403 });
  const buyer = await getBuyerIdentity();
  if (!buyer) return NextResponse.json({ ok: false }, { status: 401 });
  if (buyer.mustChangePassword) return NextResponse.json({ok:false,message:"Change the temporary password before using the cart."},{status:403});
  const parsed = cartSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { ok: false, message: "The cart is invalid." },
      { status: 422 },
    );

  const products = await getStorefrontProductsByIds(
    parsed.data.items.map((item) => item.id),
  );
  const requested = resolveRequestedCatalogItems(products, parsed.data.items);
  const unavailable = stockIssue(requested);
  if (unavailable)
    return NextResponse.json(
      { ok: false, inventoryChanged: true, message: unavailable },
      { status: 409 },
    );

  const database = await getDatabase();
  await database.transaction(async (transaction) => {
    const existing = await transaction.query<{ id: string }>(
      "SELECT id FROM carts WHERE buyer_user_id = $1 AND status = 'ACTIVE' FOR UPDATE",
      [buyer.id],
    );
    const cartId = existing.rows[0]?.id ?? `cart_${randomUUID()}`;
    if (!existing.rows[0]) {
      await transaction.query(
        "INSERT INTO carts (id, organization_id, buyer_user_id) VALUES ($1, $2, $3)",
        [cartId, buyer.organizationId, buyer.id],
      );
    }
    await transaction.query("DELETE FROM cart_items WHERE cart_id = $1", [
      cartId,
    ]);
    for (const item of requested) {
      await transaction.query(
        `INSERT INTO cart_items (id, cart_id, catalog_product_id, quantity_cases, product_snapshot_json)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          randomUUID(),
          cartId,
          item.product!.cartKey,
          item.quantity,
          item.product!,
        ],
      );
    }
    await transaction.query(
      "UPDATE carts SET updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [cartId],
    );
  });
  return NextResponse.json({ ok: true });
}
