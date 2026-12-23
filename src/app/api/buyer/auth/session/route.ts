import { NextResponse } from "next/server";
import { getBuyerIdentity } from "@/lib/server/buyer-auth";
import { getDatabase } from "@/lib/server/database";
import { getInvoiceLocations } from "@/lib/server/invoice-location";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const buyer = await getBuyerIdentity();
  if (!buyer) return NextResponse.json({ authenticated: false }, { status: 401 });
  if (new URL(request.url).searchParams.get("include") === "invoice-locations") {
    const invoiceLocations = await getInvoiceLocations(await getDatabase(), buyer.organizationId);
    return NextResponse.json({ authenticated: true, buyer, invoiceLocations });
  }
  return NextResponse.json({ authenticated: true, buyer });
}
