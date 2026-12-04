export const buyerFulfillmentMethods = ["pickup", "delivery", "ship"] as const;
export type BuyerFulfillmentMethod = (typeof buyerFulfillmentMethods)[number];

export function pickupAuthorizationError(
  method: BuyerFulfillmentMethod,
  pickupAllowed: boolean,
) {
  return method === "pickup" && !pickupAllowed
    ? "Warehouse pickup is not approved for this account. Choose delivery or shipping, or contact HiFive."
    : null;
}
