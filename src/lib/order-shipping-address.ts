import { z } from "zod";

export const shippingAddressSchema = z.object({
  line1: z.string().trim().min(1).max(100),
  line2: z.string().trim().max(100),
  city: z.string().trim().min(1).max(100),
  region: z.literal("TN"),
  postalCode: z.string().trim().regex(/^\d{5}(-\d{4})?$/),
}).strict();

export type ShippingAddress = z.infer<typeof shippingAddressSchema>;

export function shippingAddressLines(address: ShippingAddress) {
  return [address.line1, address.line2, `${address.city}, ${address.region} ${address.postalCode}`]
    .filter(Boolean);
}
