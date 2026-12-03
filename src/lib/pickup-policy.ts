export type BuyerFulfillmentMethod = "pickup" | "delivery";

export function pickupAuthorizationError(
  method: BuyerFulfillmentMethod,
  pickupAllowed: boolean,
) {
  return method === "pickup" && !pickupAllowed
    ? "Warehouse pickup is not approved for this account. Choose delivery or contact HiFive."
    : null;
}
