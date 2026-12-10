"use client";
/* eslint-disable @next/next/no-img-element -- administrator-supplied product URLs cannot be known at build time */

import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  FileSpreadsheet,
  GripVertical,
  ImagePlus,
  Pencil,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  UploadCloud,
  LayoutGrid,
  List,
  X,
  BadgeDollarSign,
  CalendarClock,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminTaxonomyManager } from "@/components/admin-taxonomy-manager";
import {
  hdcpTaxProfileLabels,
  hdcpTaxProfiles,
  hdcpTaxValueLabels,
  type HdcpTaxProfile,
  type HdcpTaxSelection,
} from "@/lib/hdcp-tax";
import {
  defaultScheduledSale,
  scheduledSaleStatus,
  type ScheduledSale,
} from "@/lib/scheduled-sales";

type ProductOption = {
  id?: string;
  name: string;
  upc: string;
  unitsPerCase: number;
  sellingUnit: "CASE" | "UNIT";
  price: number | null;
  cost: number | null;
  hdcpTaxProfile: HdcpTaxSelection;
  hdcpTaxValue: number;
  stock: number;
  lowAt: number;
  active: boolean;
  sale: ScheduledSale | null;
  imageUrls?: string[];
  coaUrls?: string[];
};

type CatalogProduct = {
  id: string;
  name: string;
  alternateName: string;
  productType: string;
  brand: string;
  productLine: string;
  category: string;
  description: string;
  tnRegisteredUpc: string;
  defaultCost: number | null;
  hdcpTaxProfile: HdcpTaxProfile;
  hdcpTaxValue: number;
  variants: ProductOption[];
  status: string;
  productStats: string;
  flavor: string;
  format: string;
  imageUrls: string[];
  coaUrls: string[];
  color: string;
  accent: string;
};
type ImportRecord = {
  id: string;
  filename: string;
  type: string;
  rows: number;
  units: number;
  drafts: number;
  createdAt: string;
};
type ArchivedProduct={id:string;name:string;brand:string;category:string;archived_at:string|null;archive_delete_after:string|null;deletion_eligible:boolean};
type Preview = {
  importType: "CLOVER_INVENTORY" | "FULL_CATALOG";
  filename: string;
  rowCount: number;
  totalUnits: number;
  zeroQuantityRows: number;
  readyToPublish: number;
  drafts: number;
  warnings: string[];
  rows: {
    rowNumber: number;
    product: string;
    brand: string;
    quantity: number;
    status: string;
  }[];
};

type ImageManagerProps = {
  title: string;
  urls: string[];
  busy: boolean;
  onUpload: (file: File) => void;
  onReplace: (url: string, file: File) => void;
  onRemove: (url: string) => void;
  onReorder: (urls: string[]) => void;
};
type StoredAsset={id:string;asset_type:"IMAGE"|"COA";filename:string;display_name:string;mime_type:string;hidden:boolean;url:string};

function productCoaStatus(product: CatalogProduct) {
  if (product.coaUrls.length > 0) return "Complete";
  const activeOptions = product.variants.filter((option) => option.active);
  const relevantOptions = activeOptions.length ? activeOptions : product.variants;
  const linkedOptions = relevantOptions.filter(
    (option) => (option.coaUrls?.length ?? 0) > 0,
  ).length;
  if (linkedOptions === 0) return "Missing";
  return linkedOptions === relevantOptions.length ? "Complete" : "Partial";
}

type CoaListProps = {
  urls: string[];
  busy: boolean;
  onRemove: (url: string) => void;
};

function CoaList({ urls, busy, onRemove }: CoaListProps) {
  if (urls.length === 0)
    return <small className="coa-admin-empty">No COA documents uploaded.</small>;

  return (
    <div className="coa-admin-list">
      {urls.map((url, index) => (
        <div key={`${url}-${index}`}>
          <a href={url} target="_blank" rel="noreferrer">
            <FileText />
            COA document {index + 1}
          </a>
          <button
            type="button"
            disabled={busy}
            onClick={() => onRemove(url)}
            aria-label={`Remove COA document ${index + 1}`}
          >
            <Trash2 />
            Remove
          </button>
        </div>
      ))}
    </div>
  );
}

function ImageManager({
  title,
  urls,
  busy,
  onUpload,
  onReplace,
  onRemove,
  onReorder,
}: ImageManagerProps) {
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= urls.length) return;
    const next = [...urls];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onReorder(next);
  };

  return (
    <section className="product-image-manager">
      <header>
        <div>
          <h4>{title}</h4>
          <p>Drag to reorder. The first image is the storefront primary.</p>
        </div>
        <label className="admin-button image-upload-button">
          <ImagePlus />
          Add image
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={busy}
            onChange={(event) => {
              const selected = event.target.files?.[0];
              if (selected) onUpload(selected);
              event.currentTarget.value = "";
            }}
          />
        </label>
      </header>
      {urls.length === 0 ? (
        <div className="product-image-empty">No product shots uploaded.</div>
      ) : (
        <div className="product-image-list">
          {urls.map((url, index) => (
            <article
              key={`${url}-${index}`}
              draggable={!busy}
              onDragStart={(event) =>
                event.dataTransfer.setData("text/plain", String(index))
              }
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const from = Number(event.dataTransfer.getData("text/plain"));
                if (Number.isInteger(from)) move(from, index);
              }}
            >
              <div className="product-image-preview">
                <img src={url} alt={`${title} image ${index + 1}`} />
                {index === 0 && (
                  <span>
                    <Star /> Primary
                  </span>
                )}
              </div>
              <div className="product-image-order">
                <GripVertical aria-hidden="true" />
                <span>{index + 1}</span>
                <button
                  type="button"
                  onClick={() => move(index, 0)}
                  disabled={busy || index === 0}
                  title="Make primary"
                  aria-label={`Make ${title} image ${index + 1} primary`}
                >
                  <Star />
                </button>
                <button
                  type="button"
                  onClick={() => move(index, index - 1)}
                  disabled={busy || index === 0}
                  title="Move earlier"
                  aria-label={`Move ${title} image ${index + 1} earlier`}
                >
                  <ChevronLeft />
                </button>
                <button
                  type="button"
                  onClick={() => move(index, index + 1)}
                  disabled={busy || index === urls.length - 1}
                  title="Move later"
                  aria-label={`Move ${title} image ${index + 1} later`}
                >
                  <ChevronRight />
                </button>
              </div>
              <div className="product-image-actions">
                <label>
                  <Pencil /> Replace
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={busy}
                    onChange={(event) => {
                      const selected = event.target.files?.[0];
                      if (selected) onReplace(url, selected);
                      event.currentTarget.value = "";
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => onRemove(url)}
                  disabled={busy}
                >
                  <Trash2 /> Remove
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function StoredMediaLibrary({productId,variantId,onChanged}:{productId:string;variantId?:string;onChanged:()=>Promise<void>}){const [assets,setAssets]=useState<StoredAsset[]>([]),[open,setOpen]=useState(false),[notice,setNotice]=useState("");const load=useCallback(async()=>{const query=new URLSearchParams({productId});if(variantId)query.set("variantId",variantId);const response=await fetch(`/api/admin/product-assets?${query}`,{cache:"no-store"}),result=await response.json() as {assets?:StoredAsset[]};if(response.ok)setAssets(result.assets??[])},[productId,variantId]);const toggle=async()=>{const next=!open;setOpen(next);if(next)await load()};const mutate=async(asset:StoredAsset,operation:"RENAME"|"HIDE"|"SHOW")=>{const displayName=operation==="RENAME"?window.prompt("Media name",asset.display_name):undefined;if(operation==="RENAME"&&!displayName)return;const response=await fetch("/api/admin/product-assets",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,productId,variantId,assetType:asset.asset_type,url:asset.url,displayName})}),result=await response.json() as {message?:string};setNotice(response.ok?"Media updated.":result.message||"Media could not be updated.");if(response.ok){await load();await onChanged()}};const remove=async(asset:StoredAsset)=>{if(!window.confirm(`Delete ${asset.display_name}?`))return;const response=await fetch(`/api/admin/product-assets?id=${encodeURIComponent(asset.id)}`,{method:"DELETE"});setNotice(response.ok?"Media deleted.":"Media could not be deleted.");if(response.ok){await load();await onChanged()}};return <section className="stored-media-library"><button type="button" className="link-button" onClick={()=>void toggle()}>{open?"Close":"Open"} uploaded media library ({assets.length||"…"})</button>{open?<><p>Rename files or hide them from buyers without deleting the upload.</p>{notice?<small>{notice}</small>:null}<div>{assets.map(asset=><article key={asset.id}><a href={asset.url} target="_blank" rel="noreferrer">{asset.mime_type.startsWith("image/")?<img src={asset.url} alt=""/>:<FileText/>}</a><span><b>{asset.display_name}</b><small>{asset.asset_type} · {asset.hidden?"Hidden":"Visible"}</small></span><button type="button" onClick={()=>void mutate(asset,"RENAME")}><Pencil/>Rename</button><button type="button" onClick={()=>void mutate(asset,asset.hidden?"SHOW":"HIDE")}>{asset.hidden?"Show":"Hide"}</button><button type="button" onClick={()=>void remove(asset)}><Trash2/>Delete</button></article>)}</div></>:null}</section>}

export function AdminCatalogManager() {
  const input = useRef<HTMLInputElement>(null);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [imports, setImports] = useState<ImportRecord[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("Loading the persistent catalog…");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [editor, setEditor] = useState<CatalogProduct | "new" | null>(null);
  const [editorName, setEditorName] = useState("");
  const [options, setOptions] = useState<ProductOption[]>([]);
  const [mainImages, setMainImages] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [productTypes, setProductTypes] = useState<string[]>([]);
  const [editorCategory, setEditorCategory] = useState("Uncategorized");
  const [editorProductType, setEditorProductType] = useState("Uncategorized");
  const [section, setSection] = useState<
    "products" | "category" | "productType" | "archive"
  >("products");
  const [view, setView] = useState<"detail" | "list">("detail");
  const [archived,setArchived]=useState<ArchivedProduct[]>([]);

  const loadArchive=useCallback(async()=>{const response=await fetch("/api/admin/products/archive",{cache:"no-store"}),result=await response.json() as {products?:ArchivedProduct[];message?:string};if(!response.ok)throw new Error(result.message||"Archive could not be loaded.");setArchived(result.products??[])},[]);
  const archiveAction=async(id:string,action:"RESTORE"|"PERMANENT_DELETE")=>{if(action==="PERMANENT_DELETE"&&!window.confirm("Permanently delete this archived product? This cannot be undone."))return;const response=await fetch("/api/admin/products/archive",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id,action})}),result=await response.json() as {message?:string};setMessage(response.ok?action==="RESTORE"?"Product restored as a draft.":"Product permanently deleted.":result.message||"Archive action failed.");if(response.ok){await loadArchive();await load()}};

  const load = useCallback(async () => {
    const response = await fetch("/api/admin/products", { cache: "no-store" });
    const result = (await response.json()) as {
      products?: CatalogProduct[];
      imports?: ImportRecord[];
      message?: string;
    };
    if (!response.ok)
      throw new Error(result.message || "Catalog records could not be loaded.");
    const catalogProducts = result.products ?? [];
    setProducts(catalogProducts);
    setImports(result.imports ?? []);
    const taxonomyResponse = await fetch("/api/admin/catalog-taxonomy", {
      cache: "no-store",
    });
    if (taxonomyResponse.ok) {
      const taxonomy = (await taxonomyResponse.json()) as {
        categories: string[];
        productTypes: string[];
      };
      setCategories(
        [...new Set([
          ...taxonomy.categories,
          ...catalogProducts.map((product) => product.category),
        ])].sort((a, b) => a.localeCompare(b)),
      );
      setProductTypes(
        [...new Set([
          ...taxonomy.productTypes,
          ...catalogProducts.map((product) => product.productType),
        ])].sort((a, b) => a.localeCompare(b)),
      );
    }
    setMessage(
      (result.products?.length ?? 0)
        ? ""
        : "No products have been imported yet.",
    );
    return catalogProducts;
  }, []);

  useEffect(() => {
    void load().catch((error: Error) => setMessage(error.message));
  }, [load]);

  const choose = async (next: File | null) => {
    setFile(next);
    setPreview(null);
    if (!next) return;
    setBusy(true);
    setMessage("Validating every row without changing the catalog…");
    const form = new FormData();
    form.set("file", next);
    try {
      const response = await fetch("/api/admin/catalog-imports/preview", {
        method: "POST",
        body: form,
      });
      const result = (await response.json()) as {
        preview?: Preview;
        message?: string;
      };
      if (!response.ok || !result.preview)
        throw new Error(result.message || "The CSV could not be previewed.");
      setPreview(result.preview);
      setMessage("");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "The CSV could not be previewed.",
      );
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!file || !preview) return;
    setBusy(true);
    setMessage("Importing the validated catalog in one protected transaction…");
    const form = new FormData();
    form.set("file", file);
    try {
      const response = await fetch("/api/admin/catalog-imports/commit", {
        method: "POST",
        body: form,
      });
      const result = (await response.json()) as {
        result?: { rowCount: number; totalUnits: number; drafts: number };
        message?: string;
      };
      if (!response.ok || !result.result)
        throw new Error(result.message || "The import could not be completed.");
      setMessage(
        `Import complete: ${result.result.rowCount} products and ${result.result.totalUnits} inventory units processed. ${result.result.drafts} product${result.result.drafts === 1 ? " remains" : "s remain"} in Draft.`,
      );
      setFile(null);
      setPreview(null);
      if (input.current) input.current.value = "";
      await load();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "The import could not be completed.",
      );
    } finally {
      setBusy(false);
    }
  };

  const updateOption = <Key extends keyof ProductOption>(
    index: number,
    key: Key,
    value: ProductOption[Key],
  ) => {
    setOptions((current) =>
      current.map((option, position) =>
        position === index ? { ...option, [key]: value } : option,
      ),
    );
  };

  const saveProduct = async (form: FormData) => {
    setBusy(true);
    setMessage("Saving product…");
    const editing = editor !== "new" && editor !== null;
    const payload = {
      id: editing ? editor.id : undefined,
      name: editorName.trim(),
      alternateName: String(form.get("alternateName") || ""),
      productType: editorProductType,
      brand: String(form.get("brand") || ""),
      productLine: String(form.get("productLine") || ""),
      category: editorCategory,
      description: String(form.get("description") || ""),
      tnRegisteredUpc: String(form.get("tnRegisteredUpc") || ""),
      defaultCost:
        String(form.get("defaultCost") || "") === ""
          ? null
          : Number(form.get("defaultCost")),
      hdcpTaxProfile: String(form.get("hdcpTaxProfile") || "NONE"),
      hdcpTaxValue: Number(form.get("hdcpTaxValue") || 0),
      status: String(form.get("status") || "DRAFT"),
      variants: options.map((option) => ({
        id: option.id,
        name: option.name,
        upc: option.upc,
        unitsPerCase: option.unitsPerCase,
        sellingUnit: option.sellingUnit,
        price: option.price,
        cost: option.cost,
        hdcpTaxProfile: option.hdcpTaxProfile,
        hdcpTaxValue: option.hdcpTaxValue,
        stock: option.stock,
        lowAt: option.lowAt,
        active: option.active,
        sale: option.sale,
      })),
      productStats: String(form.get("productStats") || ""),
      flavor: String(form.get("flavor") || ""),
      format: String(form.get("format") || ""),
      imageUrl: mainImages[0] ?? String(form.get("imageUrl") || ""),
      coaUrl: String(form.get("coaUrl") || ""),
      color: String(form.get("color") || "#39244d"),
      accent: String(form.get("accent") || "#b67cff"),
    };
    try {
      const response = await fetch("/api/admin/products", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await response.json()) as {
        id?: string;
        message?: string;
      };
      if (!response.ok || !result.id) {
        setMessage(result.message || "The product could not be saved.");
        return;
      }
      const refreshed = await load();
      const saved = refreshed.find((product) => product.id === result.id);
      if (saved) openEditor(saved);
      else setEditor(null);
      setMessage(
        editing
          ? "Product and shopper options updated."
          : "Product created. You may now upload option images and COAs.",
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "The product could not be saved.",
      );
    } finally {
      setBusy(false);
    }
  };
  const archiveProduct = async (product: CatalogProduct) => {
    if (
      !window.confirm(`Archive ${product.name}? It will no longer be sellable.`)
    )
      return;
    setBusy(true);
    const response = await fetch(
      `/api/admin/products?id=${encodeURIComponent(product.id)}`,
      { method: "DELETE" },
    );
    setMessage(
      response.ok ? "Product archived." : "The product could not be archived.",
    );
    if (response.ok) await load();
    setBusy(false);
  };

  const openEditor = (product: CatalogProduct | "new") => {
    setEditorName(product === "new" ? "" : product.name);
    setEditorProductType(
      product === "new" ? "Uncategorized" : product.productType,
    );
    setEditorCategory(product === "new" ? "Uncategorized" : product.category);
    setMainImages(product === "new" ? [] : product.imageUrls);
    setOptions(
      product === "new"
        ? [
            {
              name: "Standard",
              upc: "",
              unitsPerCase: 1,
              sellingUnit: "CASE",
              price: null,
              cost: null,
              hdcpTaxProfile: "INHERIT",
              hdcpTaxValue: 0,
              stock: 0,
              lowAt: 0,
              active: true,
              sale: null,
            },
          ]
        : product.variants,
    );
    setEditor(product);
  };
  const refreshEditor=async(productId:string)=>{const refreshed=await load();const saved=refreshed.find(product=>product.id===productId);if(saved)openEditor(saved)};

  const applySaleToAllOptions = (sourceIndex: number) => {
    const source = options[sourceIndex]?.sale;
    if (!source) return;
    setOptions((current) =>
      current.map((option, index) =>
        index === sourceIndex
          ? option
          : {
              ...option,
              sale: {
                id: option.sale?.id,
                price: source.price,
                startsAt: source.startsAt,
                endsAt: source.endsAt,
              },
            },
      ),
    );
  };

  const setTargetImages = (urls: string[], variantId?: string) => {
    if (!variantId) {
      setMainImages(urls);
      setEditor((current) =>
        current && current !== "new" ? { ...current, imageUrls: urls } : current,
      );
      return;
    }
    setOptions((current) =>
      current.map((option) =>
        option.id === variantId ? { ...option, imageUrls: urls } : option,
      ),
    );
  };

  const setTargetCoas = (urls: string[], variantId?: string) => {
    if (!variantId) {
      setEditor((current) =>
        current && current !== "new" ? { ...current, coaUrls: urls } : current,
      );
      return;
    }
    setOptions((current) =>
      current.map((option) =>
        option.id === variantId ? { ...option, coaUrls: urls } : option,
      ),
    );
  };

  const uploadAsset = async (
    productId: string,
    assetType: "IMAGE" | "COA",
    asset: File | null,
    variantId?: string,
  ) => {
    if (!asset) return null;
    setBusy(true);
    try {
      const form = new FormData();
      form.set("productId", productId);
      form.set("assetType", assetType);
      if (variantId) form.set("variantId", variantId);
      form.set("file", asset);
      const response = await fetch("/api/admin/product-assets", {
        method: "POST",
        body: form,
      });
      const result = (await response.json()) as {
        message?: string;
        url?: string;
      };
      if (!response.ok || !result.url)
        throw new Error(result.message || "Upload failed.");

      if (assetType === "IMAGE") {
        const current = variantId
          ? (options.find((option) => option.id === variantId)?.imageUrls ?? [])
          : mainImages;
        setTargetImages([result.url, ...current], variantId);
      } else if (variantId) {
        setOptions((current) =>
          current.map((option) =>
            option.id === variantId
              ? {
                  ...option,
                  coaUrls: [...(option.coaUrls ?? []), result.url!],
                }
              : option,
          ),
        );
      } else {
        setEditor((current) =>
          current && current !== "new"
            ? { ...current, coaUrls: [...current.coaUrls, result.url!] }
            : current,
        );
      }
      await load();
      setMessage(`${assetType === "IMAGE" ? "Image" : "COA"} uploaded.`);
      return result.url;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Upload failed.");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const mutateImages = async (
    productId: string,
    operation: "REORDER" | "REMOVE",
    value: string[] | string,
    variantId?: string,
  ) => {
    setBusy(true);
    try {
      const response = await fetch("/api/admin/product-assets", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation,
          productId,
          variantId,
          assetType: "IMAGE",
          ...(operation === "REORDER" ? { urls: value } : { url: value }),
        }),
      });
      const result = (await response.json()) as {
        message?: string;
        urls?: string[];
      };
      if (!response.ok || !result.urls)
        throw new Error(result.message || "The image change could not be saved.");
      setTargetImages(result.urls, variantId);
      await load();
      setMessage(
        operation === "REMOVE" ? "Image removed." : "Image order updated.",
      );
      return true;
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "The image change could not be saved.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  const removeImage = async (
    productId: string,
    url: string,
    variantId?: string,
    skipConfirmation = false,
  ) => {
    if (
      !skipConfirmation &&
      !window.confirm("Remove this image from the product gallery?")
    )
      return false;
    return mutateImages(productId, "REMOVE", url, variantId);
  };

  const removeCoa = async (
    productId: string,
    url: string,
    variantId?: string,
  ) => {
    if (!window.confirm("Remove this COA document?")) return false;
    setBusy(true);
    try {
      const response = await fetch("/api/admin/product-assets", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "REMOVE",
          productId,
          variantId,
          assetType: "COA",
          url,
        }),
      });
      const result = (await response.json()) as {
        message?: string;
        urls?: string[];
      };
      if (!response.ok || !result.urls)
        throw new Error(result.message || "The COA could not be removed.");
      setTargetCoas(result.urls, variantId);
      await load();
      setMessage("COA removed.");
      return true;
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "The COA could not be removed.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  const replaceImage = async (
    productId: string,
    oldUrl: string,
    file: File,
    variantId?: string,
  ) => {
    const uploaded = await uploadAsset(
      productId,
      "IMAGE",
      file,
      variantId,
    );
    if (!uploaded) return;
    const removed = await removeImage(productId, oldUrl, variantId, true);
    if (removed) setMessage("Image replaced and set as primary.");
  };

  if(section==="archive")return <><div className="catalog-section-tabs"><button onClick={()=>setSection("products")}>Products</button><button onClick={()=>setSection("category")}>Categories</button><button onClick={()=>setSection("productType")}>Product types</button><button className="active">Archive</button></div><div className="admin-section-head"><div><span className="eyebrow">30-day recovery</span><h2>PRODUCT ARCHIVE.</h2><p>Restore products during the recovery period. Permanent deletion unlocks after 30 days and never removes protected order history.</p></div><button className="admin-button" onClick={()=>void loadArchive()}>Refresh archive</button></div>{message&&<div className="gate-message">{message}</div>}<div className="admin-table-wrap"><table><thead><tr><th>Product</th><th>Archived</th><th>Permanent deletion available</th><th>Controls</th></tr></thead><tbody>{archived.map(item=><tr key={item.id}><td><b>{item.name}</b><small>{item.brand} · {item.category}</small></td><td>{item.archived_at?new Date(item.archived_at).toLocaleString():"—"}</td><td>{item.archive_delete_after?new Date(item.archive_delete_after).toLocaleDateString():"—"}</td><td><div className="decision-actions"><button onClick={()=>void archiveAction(item.id,"RESTORE")}>Restore</button><button disabled={!item.deletion_eligible} title={item.deletion_eligible?"Permanently delete":"Available after the 30-day recovery period"} onClick={()=>void archiveAction(item.id,"PERMANENT_DELETE")}><Trash2/>Delete permanently</button></div></td></tr>)}</tbody></table></div></>;

  if (section !== "products")
    return (
      <>
        <div className="catalog-section-tabs">
          <button onClick={() => setSection("products")}>Products</button>
          <button
            className={section === "category" ? "active" : ""}
            onClick={() => setSection("category")}
          >
            Categories
          </button>
          <button onClick={()=>{setSection("archive");void loadArchive()}}>Archive</button>
          <button
            className={section === "productType" ? "active" : ""}
            onClick={() => setSection("productType")}
          >
            Product types
          </button>
        </div>
        <AdminTaxonomyManager kind={section} onChanged={() => void load()} />
      </>
    );

  return (
    <>
      <div className="catalog-section-tabs">
        <button className="active">Products</button>
        <button onClick={() => setSection("category")}>Categories</button>
        <button onClick={() => setSection("productType")}>Product types</button>
        <button onClick={()=>{setSection("archive");void loadArchive()}}>Archive</button>
        <span />
        <button
          className={view === "detail" ? "active" : ""}
          onClick={() => setView("detail")}
        >
          <LayoutGrid />
          Detail
        </button>
        <button
          className={view === "list" ? "active" : ""}
          onClick={() => setView("list")}
        >
          <List />
          List
        </button>
      </div>
      <div className="admin-section-head catalog-admin-head">
        <div>
          <span className="eyebrow">Catalog & inventory</span>
          <h2>PRODUCT CONTROL.</h2>
          <p>
            Create or edit products directly, or preview a CSV inventory export
            before committing it.
          </p>
        </div>
        <div className="decision-actions">
          <button
            className="admin-button primary"
            onClick={() => openEditor("new")}
          >
            <Plus />
            New product
          </button>
          <a
            className="admin-button"
            href="/api/admin/catalog-imports/template"
          >
            <Download />
            Catalog template
          </a>
        </div>
      </div>
      {message && (
        <div className="gate-message" aria-live="polite">
          {message}
        </div>
      )}
      {editor && (
        <div
          className="product-editor-overlay"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setEditor(null);
          }}
        >
          <form
            className="admin-card operations-form product-editor"
            onSubmit={(event) => {
              event.preventDefault();
              void saveProduct(new FormData(event.currentTarget));
            }}
            key={editor === "new" ? "new" : editor.id}
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-editor-title"
          >
            <div className="admin-section-head">
              <div>
                <span className="eyebrow">
                  {editor === "new"
                    ? "Create catalog item"
                    : "Edit catalog item"}
                </span>
                <h3 id="product-editor-title">
                  {editor === "new" ? "NEW PRODUCT" : editorName || editor.name}
                </h3>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => setEditor(null)}
                aria-label="Close product editor"
              >
                <X />
              </button>
            </div>
            <label>
              Product name
              <input
                name="name"
                value={editorName}
                onChange={(event) => setEditorName(event.target.value)}
                required
                autoFocus
              />
            </label>
            <label>
              Alternate name
              <input
                name="alternateName"
                defaultValue={editor === "new" ? "" : editor.alternateName}
                placeholder="Exact Clover product name"
              />
              <small>
                Admin-only. Used to match this product in Clover and never
                displayed to buyers.
              </small>
            </label>
            <label>
              Product type
              <select
                name="productType"
                value={editorProductType}
                onChange={(event) => setEditorProductType(event.target.value)}
                required
              >
                {productTypes.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label>
              Brand
              <input
                name="brand"
                defaultValue={editor === "new" ? "" : editor.brand}
                required
              />
            </label>
            <label>
              Product line
              <input
                name="productLine"
                defaultValue={editor === "new" ? "" : editor.productLine}
                placeholder="Collection or product family"
              />
            </label>
            <label>
              Category
              <select
                name="category"
                value={editorCategory}
                onChange={(event) => setEditorCategory(event.target.value)}
                required
              >
                {categories.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select
                name="status"
                defaultValue={
                  editor === "new" ? "DRAFT" : editor.status.toUpperCase()
                }
              >
                <option>DRAFT</option>
                <option>SCHEDULED</option>
                <option>PUBLISHED</option>
                <option>ARCHIVED</option>
              </select>
            </label>
            <fieldset className="product-options full-field">
              <legend>Shopper options / flavors</legend>
              <p>
                Each option is grouped under this single product profile and may
                have its own selling unit, price, and inventory. Hidden Clover identifiers
                remain intact.
              </p>
              {options.map((option, index) => (
                <div
                  className={`product-option-row${option.active ? "" : " is-hidden"}`}
                  key={option.id ?? index}
                >
                  <label>
                    Flavor / option
                    <input
                      name="optionName"
                      value={option.name}
                      onChange={(event) =>
                        updateOption(index, "name", event.target.value)
                      }
                      required
                    />
                  </label>
                  <label>
                    UPC
                    <input
                      name="optionUpc"
                      value={option.upc}
                      onChange={(event) =>
                        updateOption(index, "upc", event.target.value)
                      }
                      inputMode="numeric"
                      autoComplete="off"
                    />
                  </label>
                  <label>
                    Sold as
                    <select
                      value={option.sellingUnit}
                      onChange={(event) => {
                        updateOption(
                          index,
                          "sellingUnit",
                          event.target.value as "CASE" | "UNIT",
                        );
                        if (event.target.value === "UNIT")
                          updateOption(index, "unitsPerCase", 1);
                      }}
                    >
                      <option value="CASE">Case</option>
                      <option value="UNIT">Individual unit</option>
                    </select>
                  </label>
                  <label>
                    {option.sellingUnit === "UNIT" ? "Units per sale" : "Units/case"}
                    <input
                      name="optionUnits"
                      type="number"
                      min="1"
                      value={option.unitsPerCase}
                      disabled={option.sellingUnit === "UNIT"}
                      onChange={(event) =>
                        updateOption(
                          index,
                          "unitsPerCase",
                          Number(event.target.value),
                        )
                      }
                      required
                    />
                  </label>
                  <label>
                    {option.sellingUnit === "UNIT" ? "Unit price" : "Case price"}
                    <input
                      name="optionPrice"
                      type="number"
                      min="0"
                      step=".01"
                      value={option.price ?? ""}
                      onChange={(event) =>
                        updateOption(
                          index,
                          "price",
                          event.target.value === ""
                            ? null
                            : Number(event.target.value),
                        )
                      }
                    />
                  </label>
                  <div className="option-sale-settings">
                    <div className="option-sale-heading">
                      <span>
                        <BadgeDollarSign /> Scheduled sale
                      </span>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() =>
                          updateOption(
                            index,
                            "sale",
                            option.sale ? null : defaultScheduledSale(),
                          )
                        }
                      >
                        {option.sale ? "Clear sale" : "Add sale"}
                      </button>
                    </div>
                    {option.sale ? (
                      <>
                        <label>
                          {option.sellingUnit === "UNIT" ? "Sale unit price" : "Sale case price"}
                          <input
                            type="number"
                            min="0.01"
                            step=".01"
                            value={option.sale.price || ""}
                            onChange={(event) =>
                              updateOption(index, "sale", {
                                ...option.sale!,
                                price: Number(event.target.value),
                              })
                            }
                            required
                          />
                        </label>
                        <label>
                          Starts (Central Time)
                          <input
                            type="datetime-local"
                            value={option.sale.startsAt}
                            onChange={(event) =>
                              updateOption(index, "sale", {
                                ...option.sale!,
                                startsAt: event.target.value,
                              })
                            }
                            required
                          />
                        </label>
                        <label>
                          Ends (Central Time)
                          <input
                            type="datetime-local"
                            value={option.sale.endsAt}
                            onChange={(event) =>
                              updateOption(index, "sale", {
                                ...option.sale!,
                                endsAt: event.target.value,
                              })
                            }
                            required
                          />
                        </label>
                        <div className="option-sale-actions">
                          <span className={`admin-pill sale-${scheduledSaleStatus(option.sale).toLowerCase()}`}>
                            <CalendarClock /> {scheduledSaleStatus(option.sale)}
                          </span>
                          {options.length > 1 ? (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => applySaleToAllOptions(index)}
                            >
                              Apply to all options
                            </button>
                          ) : null}
                        </div>
                      </>
                    ) : (
                      <small>
                        Regular case pricing remains active until a sale is
                        scheduled.
                      </small>
                    )}
                  </div>
                  <label>
                    Case cost
                    <input
                      name="optionCost"
                      type="number"
                      min="0"
                      step=".01"
                      value={option.cost ?? ""}
                      onChange={(event) =>
                        updateOption(
                          index,
                          "cost",
                          event.target.value === ""
                            ? null
                            : Number(event.target.value),
                        )
                      }
                    />
                    <small>Admin only</small>
                  </label>
                  <label>
                    TN HDCP tax
                    <select
                      value={option.hdcpTaxProfile}
                      onChange={(event) =>
                        updateOption(
                          index,
                          "hdcpTaxProfile",
                          event.target.value as HdcpTaxSelection,
                        )
                      }
                    >
                      <option value="INHERIT">Use product default</option>
                      {hdcpTaxProfiles.map((profile) => (
                        <option key={profile} value={profile}>
                          {hdcpTaxProfileLabels[profile]}
                        </option>
                      ))}
                    </select>
                    <small>Admin only; calculated per case ordered.</small>
                  </label>
                  <label>
                    {option.hdcpTaxProfile === "INHERIT"
                      ? "Tax value (inherited)"
                      : hdcpTaxValueLabels[option.hdcpTaxProfile]}
                    <input
                      type="number"
                      min="0"
                      step="0.0001"
                      value={option.hdcpTaxValue}
                      disabled={
                        option.hdcpTaxProfile === "INHERIT" ||
                        option.hdcpTaxProfile === "NONE"
                      }
                      onChange={(event) =>
                        updateOption(
                          index,
                          "hdcpTaxValue",
                          Number(event.target.value),
                        )
                      }
                    />
                  </label>
                  <label>
                    On hand (individual units)
                    <input
                      name="optionStock"
                      type="number"
                      min="0"
                      value={option.stock}
                      onChange={(event) =>
                        updateOption(index, "stock", Number(event.target.value))
                      }
                      required
                    />
                  </label>
                  <label>
                    Low alert
                    <input
                      name="optionLowAt"
                      type="number"
                      min="0"
                      value={option.lowAt}
                      onChange={(event) =>
                        updateOption(index, "lowAt", Number(event.target.value))
                      }
                      required
                    />
                  </label>
                  <label className="option-availability">
                    Buyer availability
                    <select
                      value={option.active ? "AVAILABLE" : "HIDDEN"}
                      onChange={(event) =>
                        updateOption(
                          index,
                          "active",
                          event.target.value === "AVAILABLE",
                        )
                      }
                    >
                      <option value="AVAILABLE">Available</option>
                      <option value="HIDDEN">Hidden</option>
                    </select>
                    <small>
                      {option.active
                        ? "Shown to approved buyers"
                        : "Saved, but hidden from buyers"}
                    </small>
                  </label>
                  {editor !== "new" && option.id ? (
                    <div className="option-media-cell">
                      <label>
                        COA
                        <input
                          type="file"
                          accept="application/pdf,image/jpeg,image/png,image/webp"
                          onChange={(event) => {
                            void uploadAsset(
                              editor.id,
                              "COA",
                              event.target.files?.[0] ?? null,
                              option.id,
                            );
                            event.currentTarget.value = "";
                          }}
                        />
                        <small>{option.coaUrls?.length ?? 0} uploaded</small>
                      </label>
                      <CoaList
                        urls={option.coaUrls ?? []}
                        busy={busy}
                        onRemove={(url) =>
                          void removeCoa(editor.id, url, option.id)
                        }
                      />
                    </div>
                  ) : (
                    <small className="option-save-note">
                      Save the product before uploading this option’s media.
                    </small>
                  )}
                  {!option.id && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Remove unsaved option"
                      disabled={options.length === 1}
                      onClick={() =>
                        setOptions((current) =>
                          current.filter((_, position) => position !== index),
                        )
                      }
                    >
                      <Trash2 />
                    </button>
                  )}
                  {editor !== "new" && option.id && (
                    <div className="option-image-manager">
                      <ImageManager
                        title={`${option.name || `Option ${index + 1}`} product shots`}
                        urls={option.imageUrls ?? []}
                        busy={busy}
                        onUpload={(selected) =>
                          void uploadAsset(
                            editor.id,
                            "IMAGE",
                            selected,
                            option.id,
                          )
                        }
                        onReplace={(url, selected) =>
                          void replaceImage(
                            editor.id,
                            url,
                            selected,
                            option.id,
                          )
                        }
                        onRemove={(url) =>
                          void removeImage(editor.id, url, option.id)
                        }
                        onReorder={(urls) =>
                          void mutateImages(
                            editor.id,
                            "REORDER",
                            urls,
                            option.id,
                          )
                        }
                      />
                      <StoredMediaLibrary productId={editor.id} variantId={option.id} onChanged={()=>refreshEditor(editor.id)}/>
                    </div>
                  )}
                </div>
              ))}
              <button
                type="button"
                className="admin-button"
                onClick={() =>
                  setOptions((current) => [
                    ...current,
                    {
                      name: "",
                      upc: "",
                      unitsPerCase: 1,
                      sellingUnit: "CASE",
                      price: null,
                      cost: null,
                      hdcpTaxProfile: "INHERIT",
                      hdcpTaxValue: 0,
                      stock: 0,
                      lowAt: 0,
                      active: true,
                      sale: null,
                    },
                  ])
                }
              >
                <Plus />
                Add flavor / option
              </button>
            </fieldset>
            <label>
              Product stats
              <input
                name="productStats"
                defaultValue={editor === "new" ? "" : editor.productStats}
              />
              <small>
                Strength, count, size, or other key specifications shown to
                buyers.
              </small>
            </label>
            <label>
              TN Registered UPC
              <input
                name="tnRegisteredUpc"
                defaultValue={editor === "new" ? "" : editor.tnRegisteredUpc}
                inputMode="numeric"
                autoComplete="off"
              />
              <small>Shown to approved buyers in the product details.</small>
            </label>
            <label>
              Default case cost
              <input
                name="defaultCost"
                type="number"
                min="0"
                step=".01"
                defaultValue={
                  editor === "new" ? "" : (editor.defaultCost ?? "")
                }
              />
              <small>
                Admin only. An option-level cost above overrides this value.
              </small>
            </label>
            <fieldset className="full-field product-tax-settings">
              <legend>Tennessee HDCP tax default</legend>
              <p>
                Admin only. Every shopper option inherits this rule unless it
                has an override above. Tax is calculated again by the server at
                checkout and saved with the order.
              </p>
              <label>
                Tax calculation
                <select
                  name="hdcpTaxProfile"
                  defaultValue={
                    editor === "new" ? "NONE" : editor.hdcpTaxProfile
                  }
                >
                  {hdcpTaxProfiles.map((profile) => (
                    <option key={profile} value={profile}>
                      {hdcpTaxProfileLabels[profile]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Tax value
                <input
                  name="hdcpTaxValue"
                  type="number"
                  min="0"
                  step="0.0001"
                  defaultValue={editor === "new" ? 0 : editor.hdcpTaxValue}
                />
                <small>
                  Enter the value required by the selected profile. Choose “No
                  HDCP tax” and 0 until the item has been classified.
                </small>
              </label>
            </fieldset>
            <label>
              Flavor
              <input
                name="flavor"
                defaultValue={editor === "new" ? "" : editor.flavor}
              />
            </label>
            <label>
              Format
              <input
                name="format"
                defaultValue={editor === "new" ? "" : editor.format}
              />
              <small>
                The package or case format shared by this product profile.
              </small>
            </label>
            <label className="full-field">
              Primary image URL
              <input
                name="imageUrl"
                value={mainImages[0] ?? ""}
                onChange={(event) =>
                  setMainImages((current) =>
                    event.target.value
                      ? [event.target.value, ...current.slice(1)]
                      : current.slice(1),
                  )
                }
                placeholder="https://… or /catalog/…"
              />
            </label>
            {editor !== "new" && (
              <div className="full-field">
                <ImageManager
                  title="Main product images"
                  urls={mainImages}
                  busy={busy}
                  onUpload={(selected) =>
                    void uploadAsset(editor.id, "IMAGE", selected)
                  }
                  onReplace={(url, selected) =>
                    void replaceImage(editor.id, url, selected)
                  }
                  onRemove={(url) => void removeImage(editor.id, url)}
                  onReorder={(urls) =>
                    void mutateImages(editor.id, "REORDER", urls)
                  }
                />
                <StoredMediaLibrary productId={editor.id} onChanged={()=>refreshEditor(editor.id)}/>
              </div>
            )}
            <label className="full-field">
              COA URL
              <input
                key={`coa-url-${editor === "new" ? "new" : `${editor.id}-${editor.coaUrls[0] ?? "empty"}`}`}
                name="coaUrl"
                defaultValue={editor === "new" ? "" : (editor.coaUrls[0] ?? "")}
                placeholder="https://… or /api/catalog/assets/…"
              />
            </label>
            {editor !== "new" && (
              <div className="full-field coa-admin-manager">
                <label className="asset-upload">
                  Upload COA document
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,image/webp"
                    onChange={(event) => {
                      void uploadAsset(
                        editor.id,
                        "COA",
                        event.target.files?.[0] ?? null,
                      );
                      event.currentTarget.value = "";
                    }}
                  />
                </label>
                <CoaList
                  urls={editor.coaUrls}
                  busy={busy}
                  onRemove={(url) => void removeCoa(editor.id, url)}
                />
              </div>
            )}
            <label>
              Shopping-view background
              <input
                name="color"
                type="color"
                defaultValue={editor === "new" ? "#39244d" : editor.color}
              />
              <small>Controls the product display background.</small>
            </label>
            <label>
              Shopping-view accent
              <input
                name="accent"
                type="color"
                defaultValue={editor === "new" ? "#b67cff" : editor.accent}
              />
            </label>
            <label className="full-field">
              Description
              <textarea
                name="description"
                rows={5}
                defaultValue={editor === "new" ? "" : editor.description}
              />
            </label>
            <div className="product-editor-actions full">
              <button
                type="button"
                className="admin-button"
                onClick={() => setEditor(null)}
                disabled={busy}
              >
                Cancel
              </button>
              <button className="admin-button primary" disabled={busy}>
                {busy ? "Saving…" : "Save product"}
              </button>
            </div>
          </form>
        </div>
      )}
      <section className="catalog-import-panel">
        <div
          className={
            dragging ? "catalog-dropzone dragging" : "catalog-dropzone"
          }
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void choose(event.dataTransfer.files[0] ?? null);
          }}
        >
          <UploadCloud />
          <div>
            <strong>Drop a Clover or HiFive CSV here</strong>
            <span>
              Nothing changes until the preview is reviewed and confirmed.
            </span>
          </div>
          <button
            className="admin-button primary"
            onClick={() => input.current?.click()}
            disabled={busy}
          >
            Choose CSV
          </button>
          <input
            ref={input}
            hidden
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => void choose(event.target.files?.[0] ?? null)}
          />
        </div>
        {preview && (
          <div className="catalog-preview">
            <header>
              <div>
                <FileSpreadsheet />
                <div>
                  <strong>{preview.filename}</strong>
                  <span>
                    {preview.importType === "CLOVER_INVENTORY"
                      ? "Clover inventory update"
                      : "Full catalog update"}
                  </span>
                </div>
              </div>
              <button
                aria-label="Close import preview"
                onClick={() => {
                  setFile(null);
                  setPreview(null);
                }}
              >
                <X />
              </button>
            </header>
            <div className="catalog-preview-stats">
              <span>
                <b>{preview.rowCount}</b> rows
              </span>
              <span>
                <b>{preview.totalUnits}</b> units
              </span>
              <span>
                <b>{preview.zeroQuantityRows}</b> zero quantity
              </span>
              <span>
                <b>{preview.readyToPublish}</b> publish-ready
              </span>
              <span>
                <b>{preview.drafts}</b> drafts
              </span>
            </div>
            {preview.warnings.map((warning) => (
              <p className="catalog-warning" key={warning}>
                {warning}
              </p>
            ))}
            <div className="catalog-preview-table">
              <table>
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Product</th>
                    <th>Brand</th>
                    <th>Qty</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.rowNumber}>
                      <td>{row.rowNumber}</td>
                      <td>{row.product}</td>
                      <td>{row.brand}</td>
                      <td>{row.quantity}</td>
                      <td>
                        <span
                          className={`catalog-status ${row.status.toLowerCase()}`}
                        >
                          {row.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.rowCount > preview.rows.length && (
                <small>
                  Showing the first {preview.rows.length} of {preview.rowCount}{" "}
                  validated rows.
                </small>
              )}
            </div>
            <footer>
              <span>
                <CheckCircle2 />
                The file will be revalidated during import.
              </span>
              <button
                className="admin-button primary"
                onClick={commit}
                disabled={busy}
              >
                {busy ? (
                  <>
                    <RefreshCw className="spin" />
                    Importing…
                  </>
                ) : (
                  <>Import {preview.rowCount} rows</>
                )}
              </button>
            </footer>
          </div>
        )}
      </section>
      {imports.length > 0 && (
        <section className="catalog-import-history">
          <h3>Recent imports</h3>
          {imports.map((item) => (
            <article key={item.id}>
              <FileSpreadsheet />
              <div>
                <b>{item.filename}</b>
                <span>
                  {new Date(item.createdAt).toLocaleString()} · {item.rows} rows
                  · {item.units} units
                </span>
              </div>
              <span>{item.drafts} drafts</span>
            </article>
          ))}
        </section>
      )}
      <div
        className={
          view === "list"
            ? "catalog-product-list"
            : "inventory-grid catalog-inventory-grid"
        }
      >
        {products.map((product) => (
          <article className="inventory-card" key={product.id}>
            <div className="inventory-art">
              {product.imageUrls[0] ? (
                <img src={product.imageUrls[0]} alt="" />
              ) : (
                <span>{product.brand.slice(0, 2).toUpperCase()}</span>
              )}
            </div>
            <span
              className={`admin-pill ${product.status === "Published" ? "good" : "warn"}`}
            >
              {product.status}
            </span>
            <h3>{product.name}</h3>
            <small>
              {product.productType} · {product.brand} ·{" "}
              {product.productLine || product.category} ·{" "}
              {product.variants.length} option
              {product.variants.length === 1 ? "" : "s"}
            </small>
            <div className="admin-option-summary">
              <table>
                <colgroup>
                  <col className="option-name-column" />
                  <col className="option-upc-column" />
                  <col className="option-shot-column" />
                  <col className="option-coa-column" />
                  <col className="option-stock-column" />
                  <col className="option-price-column" />
                  <col className="option-cost-column" />
                  <col className="option-status-column" />
                </colgroup>
                <thead>
                  <tr>
                    <th>Flavor / option</th>
                    <th>UPC</th>
                    <th>Product shot</th>
                    <th>COA</th>
                    <th>On hand</th>
                    <th>Selling price</th>
                    <th>Case cost</th>
                    <th>Availability</th>
                  </tr>
                </thead>
                <tbody>
                  {product.variants.map((option) => (
                    <tr key={option.id ?? option.name}>
                      <td>{option.name}</td>
                      <td>{option.upc || "—"}</td>
                      <td>
                        {option.imageUrls?.[0] ? (
                          <a
                            href={option.imageUrls[0]}
                            target="_blank"
                            rel="noreferrer"
                            className="option-asset-link"
                          >
                            <img src={option.imageUrls[0]} alt="" />
                            View
                          </a>
                        ) : (
                          "Missing"
                        )}
                      </td>
                      <td>
                        {option.coaUrls?.[0] ? (
                          <a
                            href={option.coaUrls[0]}
                            target="_blank"
                            rel="noreferrer"
                            className="option-asset-link"
                          >
                            View COA
                          </a>
                        ) : (
                          "Missing"
                        )}
                      </td>
                      <td>{option.stock}</td>
                      <td>
                        {option.sale ? (
                          <span className="admin-sale-price">
                            <b>
                              {new Intl.NumberFormat("en-US", {
                                style: "currency",
                                currency: "USD",
                              }).format(option.sale.price)}
                            </b>
                            <small>
                              {scheduledSaleStatus(option.sale)} · regular{" "}
                              {option.price === null
                                ? "pending"
                                : new Intl.NumberFormat("en-US", {
                                    style: "currency",
                                    currency: "USD",
                                  }).format(option.price)}
                            </small>
                          </span>
                        ) : option.price === null ? (
                          "Pending"
                        ) : (
                          new Intl.NumberFormat("en-US", {
                            style: "currency",
                            currency: "USD",
                          }).format(option.price)
                        )}
                      </td>
                      <td>
                        {option.cost === null
                          ? product.defaultCost === null
                            ? "—"
                            : `${new Intl.NumberFormat("en-US", {
                                style: "currency",
                                currency: "USD",
                              }).format(product.defaultCost)} default`
                          : new Intl.NumberFormat("en-US", {
                              style: "currency",
                              currency: "USD",
                            }).format(option.cost)}
                      </td>
                      <td>
                        <span
                          className={`admin-pill ${option.active ? "good" : "warn"}`}
                        >
                          {option.active ? "Available" : "Hidden"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <span>
                <small>Selling price</small>
                <b>
                  {product.variants[0]?.price === null || !product.variants[0]
                    ? "Pending"
                    : new Intl.NumberFormat("en-US", {
                        style: "currency",
                        currency: "USD",
                      }).format(product.variants[0].price!)}
                </b>
              </span>
              <span>
                <small>On hand</small>
                <b
                  className={
                    (product.variants[0]?.stock ?? 0) <=
                    (product.variants[0]?.lowAt ?? 0)
                      ? "danger"
                      : ""
                  }
                >
                  {product.variants.reduce(
                    (sum, option) => sum + option.stock,
                    0,
                  )}
                </b>
              </span>
              <span>
                <small>COA</small>
                <b>{productCoaStatus(product)}</b>
              </span>
            </div>
            <div className="decision-actions">
              <button onClick={() => openEditor(product)}>
                <Pencil />
                Edit
              </button>
              <button onClick={() => void archiveProduct(product)}>
                <Trash2 />
                Archive
              </button>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
