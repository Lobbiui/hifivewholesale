export const sellingUnits = ["CASE", "UNIT"] as const;

export type SellingUnit = (typeof sellingUnits)[number];

export function normalizeSellingUnit(value: unknown): SellingUnit {
  return value === "UNIT" ? "UNIT" : "CASE";
}

export function sellingUnitLabel(value: unknown, quantity = 1) {
  const unit = normalizeSellingUnit(value);
  if (unit === "UNIT") return quantity === 1 ? "unit" : "units";
  return quantity === 1 ? "case" : "cases";
}

export function sellingUnitTitle(value: unknown) {
  return normalizeSellingUnit(value) === "UNIT" ? "Unit" : "Case";
}
