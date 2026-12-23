export type InvoiceLocation = {
  id: string;
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postal_code: string;
};

export function invoiceLocationAddress(location: InvoiceLocation) {
  return [location.line1, location.line2, `${location.city}, ${location.region} ${location.postal_code}`]
    .filter((line): line is string => Boolean(line));
}

export function selectedInvoiceLocationId(locations: InvoiceLocation[], selectedId: string) {
  return selectedId || (locations.length === 1 ? locations[0].id : "");
}

export function invoiceLocationOptions(locations: InvoiceLocation[], savedLocation?: InvoiceLocation | null) {
  return savedLocation
    ? [savedLocation, ...locations.filter((location) => location.id !== savedLocation.id)]
    : locations;
}
