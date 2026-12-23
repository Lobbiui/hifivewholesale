import type { InvoiceLocation } from "@/lib/invoice-location";
import type { Database } from "./database";

export const organizationInvoiceLocationsSql = `(SELECT COALESCE(jsonb_agg(jsonb_build_object(
  'id',l.id,'name',l.name,'line1',l.line1,'line2',l.line2,
  'city',l.city,'region',l.region,'postal_code',l.postal_code
) ORDER BY l.is_primary DESC,lower(l.name),l.id),'[]'::jsonb)
  FROM customer_locations l WHERE l.organization_id=o.id)`;

export async function getInvoiceLocations(database: Database, organizationId: string) {
  const result = await database.query<InvoiceLocation>(
    `SELECT id,name,line1,line2,city,region,postal_code FROM customer_locations
      WHERE organization_id=$1 ORDER BY is_primary DESC,lower(name),id`,
    [organizationId],
  );
  return result.rows;
}

export async function resolveInvoiceLocation(
  database: Database, organizationId: string, locationId: string | undefined, savedLocation?: InvoiceLocation | null,
): Promise<{ location: InvoiceLocation | null; error?: never } | { error: string; location?: never }> {
  if (savedLocation && (locationId === undefined || locationId === savedLocation.id)) {
    return { location: savedLocation };
  }
  const locations = await getInvoiceLocations(database, organizationId);
  if (locationId) {
    const location = locations.find((entry) => entry.id === locationId);
    if (location) return { location };
    return { error: "Choose a store location saved on this account." };
  }
  if (locations.length > 1) return { error: "Choose the store location for this invoice." };
  return { location: locations[0] ?? null };
}
