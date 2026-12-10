import { randomUUID as nodeRandomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getAdminIdentity,
  hasValidRequestOrigin,
} from "@/lib/server/admin-auth";
import { getDatabase } from "@/lib/server/database";
import { hdcpTaxProfiles, type HdcpTaxProfile } from "@/lib/hdcp-tax";
import { sellingUnits, type SellingUnit } from "@/lib/selling-unit";
import {
  formatCentralDateTimeInput,
  parseCentralDateTimeInput,
} from "@/lib/scheduled-sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const randomUUID = (): string => nodeRandomUUID();

type ProductRow = {
  id: string;
  name: string;
  alternate_name: string | null;
  product_type: string;
  brand: string;
  product_line: string | null;
  category: string;
  description: string;
  tn_registered_upc: string | null;
  case_cost_cents: number | null;
  hdcp_tax_profile: HdcpTaxProfile;
  hdcp_tax_value: number | string;
  status: string;
  strength: string;
  flavor: string;
  format: string;
  image_urls: string[];
  coa_urls: string[];
  color: string;
  accent: string;
};
type VariantRow = {
  id: string;
  product_id: string;
  sku: string | null;
  upc: string | null;
  variant_name: string;
  units_per_case: number | null;
  selling_unit: SellingUnit;
  wholesale_price_cents: number | null;
  case_cost_cents: number | null;
  hdcp_tax_profile: HdcpTaxProfile | null;
  hdcp_tax_value: number | string | null;
  safety_stock_units: number;
  online_sellable: boolean;
  on_hand_units: number;
  image_urls: string[];
  coa_urls: string[];
  sale_id: string | null;
  sale_price_cents: number | null;
  sale_starts_at: Date | string | null;
  sale_ends_at: Date | string | null;
};
type ImportRow = {
  id: string;
  filename: string;
  import_type: string;
  row_count: number;
  total_units: number;
  draft_products: number;
  created_at: Date | string;
};
const imageUrlInput = z
  .string()
  .trim()
  .max(1000)
  .refine(
    (value) => !value || /^\/(?!\/)/.test(value) || isHttpsUrl(value),
    "Use an https:// URL or a site path beginning with /.",
  )
  .default("");
const hdcpTaxProfile = z.enum(hdcpTaxProfiles);
const productInput = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2).max(200),
  alternateName: z.string().trim().max(300).optional().default(""),
  productType: z.string().trim().min(2).max(120),
  brand: z.string().trim().min(2).max(150),
  productLine: z.string().trim().max(150).optional().default(""),
  category: z.string().trim().min(2).max(120),
  description: z.string().trim().max(10000).default(""),
  tnRegisteredUpc: z.string().trim().max(120).optional().default(""),
  defaultCost: z.number().min(0).max(1000000).nullable(),
  hdcpTaxProfile,
  hdcpTaxValue: z.number().min(0).max(1000000000),
  status: z.enum(["DRAFT", "SCHEDULED", "PUBLISHED", "ARCHIVED"]),
  variants: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().trim().min(1).max(200),
        upc: z.string().trim().max(120).default(""),
        unitsPerCase: z.number().int().min(1).max(10000),
        sellingUnit: z.enum(sellingUnits),
        price: z.number().min(0).max(1000000).nullable(),
        cost: z.number().min(0).max(1000000).nullable(),
        hdcpTaxProfile: z.enum(["INHERIT", ...hdcpTaxProfiles]),
        hdcpTaxValue: z.number().min(0).max(1000000000),
        stock: z.number().int().min(0).max(100000000),
        lowAt: z.number().int().min(0).max(100000000),
        active: z.boolean().default(true),
        sale: z
          .object({
            id: z.string().optional(),
            price: z.number().min(0.01).max(1000000),
            startsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
            endsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
          })
          .nullable()
          .default(null),
      }),
    )
    .min(1)
    .max(100),
  productStats: z.string().trim().max(300).default(""),
  flavor: z.string().trim().max(150).default(""),
  format: z.string().trim().max(150).default(""),
  imageUrl: imageUrlInput,
  coaUrl: imageUrlInput,
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .default("#39244d"),
  accent: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .default("#b67cff"),
});

export async function GET() {
  if (!(await getAdminIdentity()))
    return NextResponse.json({ ok: false }, { status: 401 });
  try {
    const database = await getDatabase();
    const [products, variants, imports] = await Promise.all([
      database.query<ProductRow>(
        `SELECT p.id,p.name,p.alternate_name,p.product_type,p.brand,p.product_line,p.category,p.description,p.tn_registered_upc,p.case_cost_cents,p.hdcp_tax_profile,p.hdcp_tax_value,p.status,COALESCE(d.strength,'') AS strength,COALESCE(d.flavor,'') AS flavor,COALESCE(d.format,'') AS format,COALESCE(d.image_urls,'[]'::jsonb) AS image_urls,COALESCE(d.coa_urls,'[]'::jsonb) AS coa_urls,COALESCE(d.color,'#39244d') AS color,COALESCE(d.accent,'#b67cff') AS accent FROM products p LEFT JOIN product_catalog_details d ON d.product_id=p.id WHERE p.status <> 'ARCHIVED' ORDER BY p.brand,p.name`,
      ),
      database.query<VariantRow>(
        `SELECT v.id,v.product_id,v.sku,v.upc,v.variant_name,v.units_per_case,v.selling_unit,v.wholesale_price_cents,v.case_cost_cents,v.hdcp_tax_profile,v.hdcp_tax_value,v.safety_stock_units,v.online_sellable,COALESCE(latest.on_hand_units,0)::int AS on_hand_units,COALESCE(v.image_urls,'[]'::jsonb) AS image_urls,COALESCE(v.coa_urls,'[]'::jsonb) AS coa_urls,sale.id AS sale_id,sale.sale_price_cents,sale.starts_at AS sale_starts_at,sale.ends_at AS sale_ends_at FROM product_variants v LEFT JOIN LATERAL (SELECT on_hand_units FROM inventory_snapshots s WHERE s.location_id='loc_hifive_warehouse' AND s.product_variant_id=v.id ORDER BY s.observed_at DESC,s.id DESC LIMIT 1) latest ON TRUE LEFT JOIN LATERAL (SELECT id,sale_price_cents,starts_at,ends_at FROM product_variant_sales s WHERE s.product_variant_id=v.id AND s.canceled_at IS NULL AND s.ends_at>CURRENT_TIMESTAMP ORDER BY s.starts_at LIMIT 1) sale ON TRUE ORDER BY v.created_at`,
      ),
      database.query<ImportRow>(
        "SELECT id,filename,import_type,row_count,total_units,draft_products,created_at FROM catalog_imports ORDER BY created_at DESC LIMIT 8",
      ),
    ]);
    return NextResponse.json({
      ok: true,
      products: products.rows.map((row) => {
        const productVariants = variants.rows
          .filter((variant) => variant.product_id === row.id)
          .map((variant) => ({
            id: variant.id,
            name: variant.variant_name,
            upc: variant.upc ?? "",
            unitsPerCase: variant.units_per_case ?? 1,
            sellingUnit: variant.selling_unit,
            price:
              variant.wholesale_price_cents === null
                ? null
                : variant.wholesale_price_cents / 100,
            cost:
              variant.case_cost_cents === null
                ? null
                : variant.case_cost_cents / 100,
            hdcpTaxProfile: variant.hdcp_tax_profile ?? "INHERIT",
            hdcpTaxValue:
              variant.hdcp_tax_value === null
                ? 0
                : Number(variant.hdcp_tax_value),
            stock: variant.on_hand_units,
            lowAt: variant.safety_stock_units,
            active: variant.online_sellable,
            sale:
              variant.sale_id &&
              variant.sale_price_cents !== null &&
              variant.sale_starts_at &&
              variant.sale_ends_at
                ? {
                    id: variant.sale_id,
                    price: variant.sale_price_cents / 100,
                    startsAt: formatCentralDateTimeInput(
                      variant.sale_starts_at,
                    ),
                    endsAt: formatCentralDateTimeInput(variant.sale_ends_at),
                  }
                : null,
            imageUrls: Array.isArray(variant.image_urls)
              ? variant.image_urls
              : [],
            coaUrls: Array.isArray(variant.coa_urls) ? variant.coa_urls : [],
          }));
        return {
          id: row.id,
          name: row.name,
          alternateName: row.alternate_name ?? "",
          productType: row.product_type,
          brand: row.brand,
          productLine: row.product_line ?? "",
          category: row.category,
          description: row.description,
          tnRegisteredUpc: row.tn_registered_upc ?? "",
          defaultCost:
            row.case_cost_cents === null ? null : row.case_cost_cents / 100,
          hdcpTaxProfile: row.hdcp_tax_profile,
          hdcpTaxValue: Number(row.hdcp_tax_value),
          status: title(row.status),
          variants: productVariants,
          productStats: row.strength,
          flavor: row.flavor,
          format: row.format,
          imageUrls: Array.isArray(row.image_urls) ? row.image_urls : [],
          coaUrls: Array.isArray(row.coa_urls) ? row.coa_urls : [],
          color: row.color,
          accent: row.accent,
        };
      }),
      imports: imports.rows.map((row) => ({
        id: row.id,
        filename: row.filename,
        type: row.import_type,
        rows: row.row_count,
        units: row.total_units,
        drafts: row.draft_products,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    });
  } catch (error) {
    console.error("Admin products could not be loaded", error);
    return NextResponse.json(
      { ok: false, message: "Catalog records could not be loaded." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  return save(request, false);
}
export async function PATCH(request: Request) {
  return save(request, true);
}
async function save(request: Request, updating: boolean) {
  if (!hasValidRequestOrigin(request))
    return NextResponse.json(
      { ok: false, message: "Request origin was rejected." },
      { status: 403 },
    );
  const admin = await getAdminIdentity();
  if (!admin) return NextResponse.json({ ok: false }, { status: 401 });
  const parsed = productInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      {
        ok: false,
        message: parsed.error.issues[0]
          ? `${formatField(parsed.error.issues[0].path)}: ${parsed.error.issues[0].message}`
          : "Complete all required product fields.",
      },
      { status: 422 },
    );
  if (updating && !parsed.data.id)
    return NextResponse.json(
      { ok: false, message: "The product record is missing its saved ID." },
      { status: 422 },
    );
  const invalidTax = [
    { profile: parsed.data.hdcpTaxProfile, value: parsed.data.hdcpTaxValue, label: "Product default" },
    ...parsed.data.variants.map((variant, index) => ({
      profile: variant.hdcpTaxProfile,
      value: variant.hdcpTaxValue,
      label: `Shopper option ${index + 1}`,
    })),
  ].find((rule) =>
    (rule.profile !== "NONE" && rule.profile !== "INHERIT" && rule.value <= 0) ||
    (rule.profile === "PERCENT_OF_LINE" && rule.value > 100),
  );
  if (invalidTax)
    return NextResponse.json(
      {
        ok: false,
        message:
          invalidTax.profile === "PERCENT_OF_LINE" && invalidTax.value > 100
            ? `${invalidTax.label} tax percentage cannot exceed 100%.`
            : `${invalidTax.label} requires a tax value greater than zero.`,
      },
      { status: 422 },
    );
  const invalidSale = parsed.data.variants
    .map((variant, index) => {
      if (!variant.sale) return null;
      const startsAt = parseCentralDateTimeInput(variant.sale.startsAt);
      const endsAt = parseCentralDateTimeInput(variant.sale.endsAt);
      if (!startsAt || !endsAt)
        return `Shopper option ${index + 1} has an invalid Central Time sale window.`;
      if (endsAt <= startsAt)
        return `Shopper option ${index + 1} sale must end after it starts.`;
      if (endsAt <= new Date())
        return `Shopper option ${index + 1} sale must end in the future.`;
      if (variant.price === null)
        return `Shopper option ${index + 1} needs a regular selling price before a sale can be scheduled.`;
      if (variant.sale.price >= variant.price)
        return `Shopper option ${index + 1} sale price must be lower than its regular selling price.`;
      return null;
    })
    .find(Boolean);
  if (invalidSale)
    return NextResponse.json(
      { ok: false, message: invalidSale },
      { status: 422 },
    );
  const data = parsed.data,
    database = await getDatabase();
  try {
    const productId = updating ? data.id! : randomUUID();
    await database.transaction(async (tx) => {
      if (updating) {
        await tx.query(
          "UPDATE products SET name=$2,alternate_name=NULLIF($3,''),product_type=$4,brand=$5,product_line=NULLIF($6,''),category=$7,description=$8,tn_registered_upc=NULLIF($9,''),case_cost_cents=$10,status=$11,published_at=CASE WHEN $11='PUBLISHED' THEN COALESCE(published_at,CURRENT_TIMESTAMP) ELSE published_at END,updated_at=CURRENT_TIMESTAMP WHERE id=$1",
          [
            productId,
            data.name,
            data.alternateName,
            data.productType,
            data.brand,
            data.productLine,
            data.category,
            data.description,
            data.tnRegisteredUpc,
            data.defaultCost === null
              ? null
              : Math.round(data.defaultCost * 100),
            data.status,
          ],
        );
      } else {
        await tx.query(
          "INSERT INTO products (id,name,alternate_name,product_type,brand,product_line,category,description,tn_registered_upc,case_cost_cents,status,published_at) VALUES ($1,$2,NULLIF($3,''),$4,$5,NULLIF($6,''),$7,$8,NULLIF($9,''),$10,$11,CASE WHEN $11='PUBLISHED' THEN CURRENT_TIMESTAMP ELSE NULL END)",
          [
            productId,
            data.name,
            data.alternateName,
            data.productType,
            data.brand,
            data.productLine,
            data.category,
            data.description,
            data.tnRegisteredUpc,
            data.defaultCost === null
              ? null
              : Math.round(data.defaultCost * 100),
            data.status,
          ],
        );
      }
      await tx.query(
        "UPDATE products SET hdcp_tax_profile=$2,hdcp_tax_value=$3,updated_at=CURRENT_TIMESTAMP WHERE id=$1",
        [productId, data.hdcpTaxProfile, data.hdcpTaxValue],
      );
      await tx.query(
        "INSERT INTO catalog_product_types (name) VALUES ($1) ON CONFLICT (name) DO NOTHING",
        [data.productType],
      );
      await tx.query(
        "INSERT INTO catalog_categories (name) VALUES ($1) ON CONFLICT (name) DO NOTHING",
        [data.category],
      );
      const existing = updating
        ? await tx.query<{ id: string }>(
            "SELECT id FROM product_variants WHERE product_id=$1",
            [productId],
          )
        : { rows: [] };
      const retained = new Set<string>();
      for (const option of data.variants) {
        const found =
          option.id && existing.rows.some((row) => row.id === option.id);
        const variantId = found ? option.id! : randomUUID();
        retained.add(variantId);
        const priceCents =
          option.price === null ? null : Math.round(option.price * 100);
        const costCents =
          option.cost === null ? null : Math.round(option.cost * 100);
        if (found)
          await tx.query(
            "UPDATE product_variants SET variant_name=$2,upc=NULLIF($3,''),units_per_case=$4,selling_unit=$5,wholesale_price_cents=$6,case_cost_cents=$7,hdcp_tax_profile=$8,hdcp_tax_value=$9,safety_stock_units=$10,online_sellable=$11,updated_at=CURRENT_TIMESTAMP WHERE id=$1",
            [
              variantId,
              option.name,
              option.upc,
              option.unitsPerCase,
              option.sellingUnit,
              priceCents,
              costCents,
              option.hdcpTaxProfile === "INHERIT" ? null : option.hdcpTaxProfile,
              option.hdcpTaxProfile === "INHERIT" ? null : option.hdcpTaxValue,
              option.lowAt,
              option.active,
            ],
          );
        else
          await tx.query(
            "INSERT INTO product_variants (id,product_id,variant_name,upc,units_per_case,selling_unit,wholesale_price_cents,case_cost_cents,hdcp_tax_profile,hdcp_tax_value,safety_stock_units,online_sellable) VALUES ($1,$2,$3,NULLIF($4,''),$5,$6,$7,$8,$9,$10,$11,$12)",
            [
              variantId,
              productId,
              option.name,
              option.upc,
              option.unitsPerCase,
              option.sellingUnit,
              priceCents,
              costCents,
              option.hdcpTaxProfile === "INHERIT" ? null : option.hdcpTaxProfile,
              option.hdcpTaxProfile === "INHERIT" ? null : option.hdcpTaxValue,
              option.lowAt,
              option.active,
            ],
          );
        await tx.query(
          "INSERT INTO inventory_snapshots (id,location_id,product_variant_id,on_hand_units,safety_stock_units,source,observed_at) VALUES ($1,'loc_hifive_warehouse',$2,$3,$4,'MANUAL',CURRENT_TIMESTAMP)",
          [randomUUID(), variantId, option.stock, option.lowAt],
        );
        if (!option.sale) {
          await tx.query(
            "UPDATE product_variant_sales SET canceled_at=CURRENT_TIMESTAMP,canceled_by=$2,updated_at=CURRENT_TIMESTAMP WHERE product_variant_id=$1 AND canceled_at IS NULL AND ends_at>CURRENT_TIMESTAMP",
            [variantId, admin.id],
          );
        } else {
          const startsAt = parseCentralDateTimeInput(option.sale.startsAt)!;
          const endsAt = parseCentralDateTimeInput(option.sale.endsAt)!;
          const other = await tx.query<{ id: string }>(
            "SELECT id FROM product_variant_sales WHERE product_variant_id=$1 AND canceled_at IS NULL AND ends_at>CURRENT_TIMESTAMP AND ($2::text IS NULL OR id<>$2::text) LIMIT 1",
            [variantId, option.sale.id ?? null],
          );
          if (other.rows[0]) throw new Error("SCHEDULED_SALE_CONFLICT");
          const salePriceCents = Math.round(option.sale.price * 100);
          if (option.sale.id) {
            const updated = await tx.query(
              "UPDATE product_variant_sales SET sale_price_cents=$3,starts_at=$4,ends_at=$5,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND product_variant_id=$2 AND canceled_at IS NULL",
              [option.sale.id, variantId, salePriceCents, startsAt, endsAt],
            );
            if (!updated.rowCount) throw new Error("SCHEDULED_SALE_NOT_FOUND");
          } else {
            await tx.query(
              "INSERT INTO product_variant_sales (id,product_variant_id,sale_price_cents,starts_at,ends_at,created_by) VALUES ($1,$2,$3,$4,$5,$6)",
              [randomUUID(), variantId, salePriceCents, startsAt, endsAt, admin.id],
            );
          }
        }
      }
      for (const old of existing.rows)
        if (!retained.has(old.id))
          await tx.query(
            "UPDATE product_variants SET online_sellable=FALSE,updated_at=CURRENT_TIMESTAMP WHERE id=$1",
            [old.id],
          );
      const primaryVariantId = [...retained][0];
      await tx.query(
        "DELETE FROM catalog_source_mappings WHERE source='CLOVER_ALT_NAME' AND product_variant_id IN (SELECT id FROM product_variants WHERE product_id=$1)",
        [productId],
      );
      if (data.alternateName)
        await tx.query(
          "INSERT INTO catalog_source_mappings (id,source,source_key,source_name,product_variant_id) VALUES ($1,'CLOVER_ALT_NAME',$2,$3,$4)",
          [
            randomUUID(),
            normalizeKey(data.alternateName),
            data.alternateName,
            primaryVariantId,
          ],
        );
      await tx.query(
        "INSERT INTO product_catalog_details (product_id,strength,flavor,format,image_urls,coa_urls,color,accent) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8) ON CONFLICT (product_id) DO UPDATE SET strength=EXCLUDED.strength,flavor=EXCLUDED.flavor,format=EXCLUDED.format,image_urls=CASE WHEN jsonb_array_length(EXCLUDED.image_urls)=0 THEN product_catalog_details.image_urls ELSE EXCLUDED.image_urls||(product_catalog_details.image_urls-0) END,coa_urls=CASE WHEN jsonb_array_length(EXCLUDED.coa_urls)=0 THEN product_catalog_details.coa_urls ELSE EXCLUDED.coa_urls||(product_catalog_details.coa_urls-0) END,color=EXCLUDED.color,accent=EXCLUDED.accent,updated_at=CURRENT_TIMESTAMP",
        [
          productId,
          data.productStats,
          data.flavor,
          data.format,
          JSON.stringify(data.imageUrl ? [data.imageUrl] : []),
          JSON.stringify(data.coaUrl ? [data.coaUrl] : []),
          data.color,
          data.accent,
        ],
      );
      await tx.query(
        "INSERT INTO audit_events (id,actor_user_id,action,aggregate_type,aggregate_id,after_json) VALUES ($1,$2,$3,'PRODUCT',$4,$5)",
        [
          randomUUID(),
          admin.id,
          updating ? "PRODUCT_UPDATED" : "PRODUCT_CREATED",
          productId,
          data,
        ],
      );
    });
    return NextResponse.json(
      { ok: true, id: productId },
      { status: updating ? 200 : 201 },
    );
  } catch (error) {
    console.error("Product save failed", error);
    const duplicate =
      error instanceof Error && /unique|duplicate/i.test(error.message);
    const saleConflict =
      error instanceof Error && error.message === "SCHEDULED_SALE_CONFLICT";
    const saleMissing =
      error instanceof Error && error.message === "SCHEDULED_SALE_NOT_FOUND";
    return NextResponse.json(
      {
        ok: false,
        message: duplicate
          ? "That SKU, UPC, or alternate name is already assigned."
          : saleConflict
            ? "An active or upcoming sale already exists for one of these options. Edit or clear that sale before adding another."
            : saleMissing
              ? "A scheduled sale changed before this product was saved. Reload the product and try again."
              : "The product could not be saved.",
      },
      { status: 422 },
    );
  }
}

export async function DELETE(request: Request) {
  if (!hasValidRequestOrigin(request))
    return NextResponse.json({ ok: false }, { status: 403 });
  const admin = await getAdminIdentity();
  if (!admin) return NextResponse.json({ ok: false }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ ok: false }, { status: 422 });
  const database = await getDatabase();
  await database.transaction(async (tx) => {
    await tx.query(
      "UPDATE products SET status='ARCHIVED',archived_at=CURRENT_TIMESTAMP,archive_delete_after=CURRENT_TIMESTAMP+INTERVAL '30 days',updated_at=CURRENT_TIMESTAMP WHERE id=$1",
      [id],
    );
    await tx.query(
      "UPDATE product_variants SET online_sellable=FALSE,updated_at=CURRENT_TIMESTAMP WHERE product_id=$1",
      [id],
    );
    await tx.query(
      "INSERT INTO audit_events (id,actor_user_id,action,aggregate_type,aggregate_id) VALUES ($1,$2,'PRODUCT_ARCHIVED','PRODUCT',$3)",
      [randomUUID(), admin.id, id],
    );
  });
  return NextResponse.json({ ok: true });
}
function title(value: string) {
  return value.toLowerCase().replace(/^./, (letter) => letter.toUpperCase());
}
function normalizeKey(value: string) {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
function isHttpsUrl(value: string) {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function formatField(path: PropertyKey[]) {
  if (path[0] === "variants" && typeof path[1] === "number")
    return `Shopper option ${path[1] + 1} ${String(path[2] ?? "field")}`;
  return String(path[0] ?? "Product field")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (letter) => letter.toUpperCase());
}
