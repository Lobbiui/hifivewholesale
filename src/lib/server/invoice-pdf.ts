import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import sharp from "sharp";

type InvoiceItem = {
  name: string;
  quantityCases: number;
  casePriceCents: number | null;
  hdcpTaxCents: number;
  sellingUnit: string;
};

export type InvoicePdfData = {
  orderNumber: string;
  submittedAt: Date;
  expiresAt: Date;
  dueAt: Date;
  companyName: string;
  storeName?: string;
  contactName: string;
  contactEmail: string;
  purchaseOrderNumber: string | null;
  fulfillmentMethod: string;
  paymentStatus: string;
  paymentReference: string | null;
  estimatedTotalCents: number | null;
  subtotalCents: number;
  hdcpTaxCents: number;
  salesTaxCents: number;
  shippingCents: number;
  invoiceFee?: { name: string; cents: number };
  amountPaidCents: number;
  amountRefundedCents: number;
  cardFeePaidCents: number;
  accountCreditCents?: number;
  cardFeeRateBps: number;
  paymentTerms: string;
  address: string[];
  shippingAddress?: string[];
  customerNotes?: string | null;
  items: InvoiceItem[];
};

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const ORIGINAL_LOGO_PATH = join(process.cwd(), "public", "images", "hifive-logo.png");

async function loadOriginalLogo() {
  const source = await readFile(ORIGINAL_LOGO_PATH);
  const { data, info } = await sharp(source)
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, bytes: deflateSync(data) };
}

let originalLogo: ReturnType<typeof loadOriginalLogo> | undefined;

function safeText(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function money(cents: number | null) {
  if (cents === null) return "Pending";
  return `$${(cents / 100).toFixed(2)}`;
}

function date(value: Date) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(value);
}

function wrap(value: string, maxCharacters: number) {
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (word.length > maxCharacters) {
      if (line) lines.push(line);
      for (let index = 0; index < word.length; index += maxCharacters) {
        lines.push(word.slice(index, index + maxCharacters));
      }
      line = "";
      continue;
    }
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length > maxCharacters) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function textCommand(
  value: string,
  x: number,
  y: number,
  size = 10,
  bold = false,
  color = "0.12 0.08 0.16",
) {
  return `${color} rg BT /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${safeText(value)}) Tj ET`;
}

function pageHeader(commands: string[], orderNumber: string, section?: string) {
  const invoiceLabel = `Invoice #${orderNumber}`;
  const rightSide = 570 - invoiceLabel.length * 10.4;
  commands.push("q 76 0 0 76 42 704 cm /Logo Do Q");
  commands.push(textCommand(invoiceLabel, rightSide, 738, 20, true));
  if (section) commands.push(textCommand(section, rightSide, 719, 9));
  commands.push("0.82 G 42 698 m 570 698 l S");
}

function tableHeader(commands: string[], y: number) {
  commands.push(`0.94 0.92 0.96 rg 42 ${y - 7} 528 23 re f`);
  commands.push(textCommand("ITEM", 50, y, 8, true));
  commands.push(textCommand("QUANTITY", 355, y, 8, true));
  commands.push(textCommand("PRICE", 435, y, 8, true));
  commands.push(textCommand("LINE TOTAL", 502, y, 8, true));
  return y - 28;
}

function buildPageObjects(pageStreams: string[], logo: Awaited<ReturnType<typeof loadOriginalLogo>>) {
  const fontNormalId = 3;
  const fontBoldId = 4;
  const logoId = 5;
  const firstPageId = 6;
  const pageIds = pageStreams.map((_, index) => firstPageId + index * 2);
  const objects: string[] = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  objects[fontNormalId] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  objects[fontBoldId] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>";
  objects[logoId] = `<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${logo.bytes.length} >>\nstream\n${logo.bytes.toString("latin1")}\nendstream`;
  pageStreams.forEach((stream, index) => {
    const pageId = pageIds[index];
    const contentId = pageId + 1;
    const streamLength = Buffer.byteLength(stream, "ascii");
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 ${fontNormalId} 0 R /F2 ${fontBoldId} 0 R >> /XObject << /Logo ${logoId} 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${streamLength} >>\nstream\n${stream}\nendstream`;
  });

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(pdf, "binary");
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf, "binary");
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, "binary");
}

export async function generateInvoicePdf(invoice: InvoicePdfData) {
  const pages: string[][] = [[]];
  let commands = pages[0];
  pageHeader(commands, invoice.orderNumber);
  const addPage = (section: string) => {
    commands = [];
    pages.push(commands);
    pageHeader(commands, invoice.orderNumber, section);
  };

  commands.push(textCommand("BILL TO", 42, 670, 8, true, "0.45 0.22 0.70"));
  let addressY = 650;
  for (const line of wrap(invoice.storeName || invoice.companyName, 36)) {
    commands.push(textCommand(line, 42, addressY, 13, true));
    addressY -= 16;
  }
  const billingLines = [
    invoice.storeName !== invoice.companyName && invoice.storeName ? invoice.companyName : "",
    invoice.contactName,
    invoice.contactEmail,
    ...invoice.address,
  ].filter(Boolean).flatMap((line) => wrap(line, 53));
  for (const line of billingLines) {
    commands.push(textCommand(line, 42, addressY, 9));
    addressY -= 14;
  }

  const details = [
    ["Invoice date", date(invoice.submittedAt)],
    ["Internal copy expires", date(invoice.expiresAt)],
    ["Payment due", date(invoice.dueAt)],
    ["PO number", invoice.purchaseOrderNumber || "-"],
    ["Fulfillment", invoice.fulfillmentMethod.replaceAll("_", " ")],
    ["Terms", invoice.paymentTerms === "NET_15" ? "Net 15 | 50% down | 25% minimum" : "Due in full"],
    ["Payment", invoice.paymentStatus.replaceAll("_", " ")],
  ];
  details.forEach(([label, value], index) => {
    const y = 670 - index * 24;
    commands.push(textCommand(label.toUpperCase(), 360, y, 7, true, "0.45 0.22 0.70"));
    commands.push(textCommand(value, 478, y, 9, true));
  });

  let tableTop = Math.min(498, addressY - 10);
  if (invoice.shippingAddress?.length) {
    const shippingY = Math.min(558, addressY - 8);
    commands.push(textCommand("SHIP TO", 42, shippingY, 8, true, "0.45 0.22 0.70"));
    const lines = invoice.shippingAddress.flatMap((line) => wrap(line, 36));
    lines.forEach((line, index) => {
      commands.push(textCommand(line, 42, shippingY - 13 - index * 11, 9));
    });
    tableTop = Math.min(tableTop, shippingY - 24 - lines.length * 11);
  }
  let y = tableHeader(commands, tableTop);
  for (const item of invoice.items) {
    const nameLines = wrap(
      `${item.name}${item.hdcpTaxCents > 0 ? ` | TN HDCP tax ${money(item.hdcpTaxCents)}` : ""}`,
      49,
    );
    const rowHeight = Math.max(30, nameLines.length * 12 + 12);
    if (y - rowHeight < 92) {
      addPage("Items continued");
      y = tableHeader(commands, 670);
    }
    nameLines.forEach((line, index) => {
      commands.push(textCommand(line, 50, y - index * 12, 9, index === 0));
    });
    const unitLabel = item.sellingUnit === "UNIT"
      ? item.quantityCases === 1 ? "unit" : "units"
      : item.quantityCases === 1 ? "case" : "cases";
    commands.push(textCommand(`${item.quantityCases} ${unitLabel}`, 360, y, 9));
    commands.push(textCommand(money(item.casePriceCents), 430, y, 9));
    commands.push(
      textCommand(
        item.casePriceCents === null
          ? "Pending"
          : money(
              item.casePriceCents * item.quantityCases + item.hdcpTaxCents,
            ),
        512,
        y,
        9,
        true,
      ),
    );
    y -= rowHeight;
    commands.push(`0.87 0.84 0.89 RG 42 ${y + 15} m 570 ${y + 15} l S`);
  }

  const totals = [
    ["Merchandise subtotal", money(invoice.subtotalCents)],
    ["TN HDCP tax", money(invoice.hdcpTaxCents)],
    ...(invoice.salesTaxCents
      ? [["Sales tax", money(invoice.salesTaxCents)]]
      : []),
    ...(invoice.shippingCents
      ? [["Shipping", money(invoice.shippingCents)]]
      : []),
    ...(invoice.invoiceFee ? [[invoice.invoiceFee.name, money(invoice.invoiceFee.cents)]] : []),
    ["Order total", money(invoice.estimatedTotalCents)],
    ["Amount paid", money(invoice.amountPaidCents)],
    ...(invoice.accountCreditCents ? [["Account credit included", money(invoice.accountCreditCents)]] : []),
    ["Amount refunded", money(invoice.amountRefundedCents)],
    ...(invoice.cardFeePaidCents ? [["Card fees paid", money(invoice.cardFeePaidCents)]] : []),
    ["Remaining balance", money(Math.max(0,(invoice.estimatedTotalCents ?? 0)-invoice.amountPaidCents))],
  ];
  const totalRows = totals.map(([label, value]) => ({ lines: wrap(label, 23), value }));
  const totalsHeight = totalRows.reduce((height, row) => height + 22 + (row.lines.length - 1) * 11, 0);
  if (y < 94 + totalsHeight) {
    addPage("Invoice totals");
    y = 650;
  }
  let totalY = y - 18;
  totalRows.forEach(({ lines, value }, index) => {
    lines.forEach((line, lineIndex) =>
      commands.push(textCommand(line, 390, totalY - lineIndex * 11, 9, index === 0)),
    );
    commands.push(textCommand(value, 510, totalY, 10, true));
    totalY -= 22 + (lines.length - 1) * 11;
  });
  if (invoice.paymentReference) {
    commands.push(
      textCommand(
        `Payment transaction: ${invoice.paymentReference}`,
        42,
        y - 18,
        8,
        false,
        "0.35 0.31 0.39",
      ),
    );
  }
  if (invoice.cardFeeRateBps > 0) {
    commands.push(textCommand(
      `Eligible credit-card payments may include a fee of up to ${(invoice.cardFeeRateBps / 100).toFixed(2)}%.`,
      42,totalY - 2,8,false,"0.35 0.31 0.39",
    ));
    totalY -= 16;
  }

  const notes = invoice.customerNotes?.trim();
  if (notes) {
    let notesY = totalY - 8;
    if (notesY < 92) {
      addPage("Invoice notes");
      notesY = 670;
    }
    commands.push(textCommand("Notes to customer", 42, notesY, 11, true));
    notesY -= 18;
    const lines = notes.split(/\r\n|\r|\n/).flatMap((paragraph) => wrap(paragraph, 60));
    for (const line of lines) {
      if (notesY < 62) {
        addPage("Invoice notes");
        notesY = 670;
        commands.push(textCommand("Notes to customer (continued)", 42, notesY, 11, true));
        notesY -= 18;
      }
      if (line) commands.push(textCommand(line, 42, notesY, 9));
      notesY -= 13;
    }
  }

  pages.forEach((page, index) => {
    page.push(textCommand("Zervas and Zervas, LLC dba HiFive Supply", 42, 42, 8, true));
    page.push(textCommand("4710 Old Hickory Blvd, Old Hickory, TN 37138 | (615) 840-8105", 42, 29, 7));
    page.push(
      textCommand(
        `Invoice copy retention: 30 days | Page ${index + 1} of ${pages.length}`,
        370,
        29,
        7,
        false,
        "0.35 0.31 0.39",
      ),
    );
  });

  originalLogo ??= loadOriginalLogo();
  return buildPageObjects(pages.map((page) => page.join("\n")), await originalLogo);
}
