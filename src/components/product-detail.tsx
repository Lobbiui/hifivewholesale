"use client";

import Image from "next/image";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Box,
  Check,
  FileCheck2,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Truck,
  X,
  ZoomIn,
} from "lucide-react";
import { useState } from "react";
import type { Product } from "@/lib/data";
import { formatSaleEnd } from "@/lib/scheduled-sales";
import { sellingUnitLabel, sellingUnitTitle } from "@/lib/selling-unit";
import { useCart } from "./cart-provider";
import { ProductCard } from "./product-card";

export function ProductDetail({
  product,
  related,
}: {
  product: Product;
  related: Product[];
}) {
  const [requestedQuantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  const [activeImage, setActiveImage] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const [selectedVariantId, setSelectedVariantId] = useState("");
  const { add, items } = useCart();
  const hasOptions = Boolean(product.variants?.length);
  const selectedVariant = product.variants?.find(
    (variant) => variant.id === selectedVariantId,
  );
  const selectedProduct = selectedVariant
    ? {
        ...product,
        flavor: selectedVariant.name,
        price: selectedVariant.price,
        casePrice: selectedVariant.casePrice,
        regularPrice: selectedVariant.regularPrice,
        regularCasePrice: selectedVariant.regularCasePrice,
        saleStartsAt: selectedVariant.saleStartsAt,
        saleEndsAt: selectedVariant.saleEndsAt,
        onSale: selectedVariant.onSale,
        unitsPerCase: selectedVariant.unitsPerCase,
        sellingUnit: selectedVariant.sellingUnit,
        availableQuantity: selectedVariant.availableQuantity,
        hdcpTaxProfile: selectedVariant.hdcpTaxProfile,
        hdcpTaxValue: selectedVariant.hdcpTaxValue,
        images: selectedVariant.images?.length
          ? selectedVariant.images
          : product.images,
        coa: selectedVariant.coa?.length ? selectedVariant.coa : product.coa,
      }
    : product;
  const needsOption = hasOptions && !selectedVariant;
  const available = selectedProduct.availableQuantity ?? 0;
  const inCart = items.find(
    (item) => item.cartKey === `${product.id}:${selectedVariant?.id ?? "default"}`,
  )?.quantity ?? 0;
  const remaining = Math.max(0, Math.min(available, 999) - inCart);
  const quantity = Math.min(requestedQuantity, Math.max(remaining, 1));
  const cannotAdd = needsOption || remaining === 0;
  const unavailableLabel = available === 0 ? "Out of stock" : "Stock limit in cart";
  const addCases = () => {
    if (cannotAdd) return;
    add(selectedProduct, quantity, selectedVariant);
    setAdded(true);
    window.setTimeout(() => setAdded(false), 2200);
  };

  return (
    <main className="product-detail-page">
      <section className="product-detail-shell container">
        <Link href="/shop" className="back-to-shop">
          <ArrowLeft />
          Back to catalog
        </Link>
        <div className="product-detail-grid">
          <div className="detail-visual-wrap">
            <button
              type="button"
              className="detail-visual"
              style={
                {
                  "--product": product.color,
                  "--accent": product.accent,
                } as React.CSSProperties
              }
              onClick={() => setZoomed(true)}
              aria-label={`Zoom ${product.name} product image`}
            >
              {product.badge && (
                <span className="product-badge">{product.badge}</span>
              )}
              <Image
                className="detail-product-photo"
                src={
                  selectedProduct.images[activeImage] ??
                  selectedProduct.images[0]
                }
                alt={`${product.brand} ${product.name}${activeImage > 0 ? ` product view ${activeImage + 1}` : ""}`}
                fill
                sizes="(max-width: 900px) 100vw, 52vw"
                priority
                unoptimized={(
                  selectedProduct.images[activeImage] ??
                  selectedProduct.images[0]
                ).startsWith("https://")}
              />
              <div className="detail-orbit orbit-one" />
              <div className="detail-orbit orbit-two" />
              <span className="detail-zoom">
                <ZoomIn />
                Click or tap to zoom
              </span>
            </button>
            <div className="detail-thumbnails">
              {selectedProduct.images.map((image, index) => (
                <button
                  key={image}
                  className={activeImage === index ? "active" : ""}
                  onClick={() => setActiveImage(index)}
                  aria-label={`View product image ${index + 1}`}
                >
                  <Image
                    src={image}
                    alt=""
                    width={58}
                    height={58}
                    unoptimized={image.startsWith("https://")}
                  />
                </button>
              ))}
            </div>
          </div>
          <div className="detail-copy">
            <div className="detail-kicker">
              <span>{product.brand}</span>
              <span>{product.category}</span>
              <span>
                SKU HF-{product.id.slice(0, 3).toUpperCase()}-
                {product.strength.replace(/\D/g, "") || "STD"}
              </span>
            </div>
            <h1>{product.name}</h1>
            <p className="detail-lead">{product.description}</p>
            {product.tnRegisteredUpc && (
              <div className="tn-registered-upc">
                <small>TN Registered UPC</small>
                <strong>{product.tnRegisteredUpc}</strong>
              </div>
            )}
            {product.variants && product.variants.length > 0 && (
              <label className="product-option-picker">
                <span>Choose flavor / option</span>
                <select
                  value={selectedVariantId}
                  onChange={(event) => {
                    setSelectedVariantId(event.target.value);
                    setActiveImage(0);
                    setQuantity(1);
                    setAdded(false);
                  }}
                >
                  <option value="">Product overview — choose an option</option>
                  {product.variants.map((variant) => (
                    <option key={variant.id} value={variant.id}>
                      {variant.name}{variant.availableQuantity ? "" : " — Out of stock"}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="detail-specs">
              <div>
                <small>Flavor / option</small>
                <strong>{selectedVariant?.name ?? "Product overview"}</strong>
              </div>
              <div>
                <small>Product stats</small>
                <strong>{product.strength}</strong>
              </div>
              <div>
                <small>Format</small>
                <strong>{product.format}</strong>
              </div>
            </div>
            <div className="price-block">
              <div>
                <small>Wholesale {sellingUnitLabel(selectedProduct.sellingUnit)} price</small>
                <strong>
                  {hasOptions && !selectedVariant
                    ? "Select an option"
                    : selectedProduct.casePrice === null
                    ? "Account pricing"
                    : `$${selectedProduct.casePrice.toFixed(2)}`}
                </strong>
                {(!hasOptions || selectedVariant) &&
                  selectedProduct.onSale &&
                  selectedProduct.regularCasePrice !== null &&
                  selectedProduct.regularCasePrice !== undefined && (
                    <span className="sale-price-detail">
                      <s>${selectedProduct.regularCasePrice.toFixed(2)}</s>
                      {selectedProduct.saleEndsAt
                        ? ` Sale ends ${formatSaleEnd(selectedProduct.saleEndsAt)}`
                        : " Limited-time sale"}
                    </span>
                  )}
                <span>
                  {hasOptions && !selectedVariant
                    ? "Pricing and COA appear after selection"
                    : selectedProduct.price === null
                    ? "Visible after wholesale account approval"
                    : `$${selectedProduct.price.toFixed(2)} estimated unit price`}
                </span>
              </div>
              <span className="stock-status">
                {!needsOption && available > 0 ? <Check /> : null}
                {available === 0 ? "Out of stock" : needsOption ? "Choose an option" : "In stock"}
              </span>
            </div>
            <div className="purchase-controls">
              <div className="case-quantity">
                <button
                  onClick={() =>
                    setQuantity(Math.max(1, quantity - 1))
                  }
                  disabled={cannotAdd || quantity === 1}
                  aria-label={`Decrease ${sellingUnitLabel(selectedProduct.sellingUnit)} quantity`}
                >
                  <Minus />
                </button>
                <div>
                  <strong>{quantity}</strong>
                  <small>{sellingUnitLabel(selectedProduct.sellingUnit, quantity)}</small>
                </div>
                <button
                  onClick={() => setQuantity(quantity + 1)}
                  disabled={cannotAdd || quantity >= remaining}
                  aria-label={`Increase ${sellingUnitLabel(selectedProduct.sellingUnit)} quantity`}
                >
                  <Plus />
                </button>
              </div>
              <button
                className={
                  added
                    ? "button primary purchase-button added"
                    : "button primary purchase-button"
                }
                onClick={addCases}
                disabled={cannotAdd}
              >
                {needsOption && available > 0 ? (
                  <>
                    <ShoppingBag />
                    Choose a flavor / option
                  </>
                ) : added ? (
                  <>
                    <Check />
                    Added to cart
                  </>
                ) : cannotAdd ? unavailableLabel : (
                  <>
                    <ShoppingBag />
                    Add {quantity} {sellingUnitLabel(selectedProduct.sellingUnit, quantity)}
                  </>
                )}
              </button>
            </div>
            <div className="volume-note">
              <BadgeCheck />
              <div>
                <b>Need volume pricing?</b>
                <p>
                  Account-specific tiers and mixed-case programs can be
                  configured by the wholesale team.
                </p>
              </div>
              <Link href="/contact">
                Ask wholesale <ArrowRight />
              </Link>
            </div>
            {(!hasOptions || selectedVariant) &&
              selectedProduct.coa.length > 0 && (
              <div className="coa-links">
                <FileCheck2 />
                <div>
                  <b>Certificates of analysis</b>
                  <p>Manufacturer-provided product documentation.</p>
                </div>
                <div>
                  {selectedProduct.coa.map((document, index) => (
                    <a
                      key={document}
                      href={document}
                      target="_blank"
                      rel="noreferrer"
                    >
                      View COA
                      {selectedProduct.coa.length > 1 ? ` ${index + 1}` : ""}
                    </a>
                  ))}
                </div>
              </div>
            )}
            <div className="fulfillment-promises">
              <span>
                <Box />
                Warehouse pickup
              </span>
              <span>
                <Truck />
                Delivery and freight
              </span>
              <span>
                <ShieldCheck />
                Approved buyers only
              </span>
            </div>
          </div>
        </div>
      </section>
      <div className="mobile-purchase-bar">
        <div>
          <small>Wholesale {sellingUnitTitle(selectedProduct.sellingUnit).toLowerCase()}</small>
          <strong>
            {hasOptions && !selectedVariant
              ? "Select an option"
              : selectedProduct.casePrice === null
              ? "Account pricing"
              : `$${selectedProduct.casePrice.toFixed(2)}`}
          </strong>
          {(!hasOptions || selectedVariant) &&
            selectedProduct.onSale &&
            selectedProduct.regularCasePrice !== null &&
            selectedProduct.regularCasePrice !== undefined && (
              <small className="mobile-sale-price">
                <s>${selectedProduct.regularCasePrice.toFixed(2)}</s> sale
              </small>
            )}
        </div>
        <button
          className={added ? "button primary added" : "button primary"}
          onClick={addCases}
          disabled={cannotAdd}
        >
          {needsOption && available > 0 ? (
            <>
              <ShoppingBag />
              Choose option
            </>
          ) : added ? (
            <>
              <Check />
              Added
            </>
          ) : cannotAdd ? unavailableLabel : (
            <>
              <ShoppingBag />
              Add {quantity} {sellingUnitLabel(selectedProduct.sellingUnit, quantity)}
            </>
          )}
        </button>
      </div>
      {zoomed && (
        <div
          className="product-zoom-modal"
          role="dialog"
          aria-modal="true"
          aria-label={`${product.name} enlarged image`}
        >
          <button
            className="zoom-close"
            onClick={() => setZoomed(false)}
            aria-label="Close enlarged image"
          >
            <X />
          </button>
          <div>
            <Image
              src={
                selectedProduct.images[activeImage] ?? selectedProduct.images[0]
              }
              alt={`${product.brand} ${product.name} enlarged`}
              fill
              unoptimized={(
                selectedProduct.images[activeImage] ?? selectedProduct.images[0]
              ).startsWith("https://")}
              sizes="100vw"
            />
          </div>
        </div>
      )}
      <section className="product-story">
        <div className="container">
          <div>
            <span className="eyebrow light">Retail-ready details</span>
            <h2>
              BUILT TO
              <br />
              MOVE CLEANLY.
            </h2>
          </div>
          <div>
            <p>
              Product records in the final system will include complete
              manufacturer media, case packs, variant matrices, compliance
              documents, inventory by location, and account-specific pricing.
            </p>
            <ul>
              <li>
                <Check />
                Clear strength and flavor identification
              </li>
              <li>
                <Check />
                Consistent case-level ordering
              </li>
              <li>
                <Check />
                Inventory and low-stock visibility
              </li>
              <li>
                <Check />
                Territory restriction readiness
              </li>
            </ul>
          </div>
        </div>
      </section>
      {related.length > 0 && (
        <section className="section container">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Related wholesale picks</span>
              <h2>
                KEEP THE
                <br />
                <em>SHELF MOVING.</em>
              </h2>
            </div>
            <Link href="/shop" className="text-link">
              View all products <ArrowRight />
            </Link>
          </div>
          <div className="product-grid related-products">
            {related.map((item) => (
              <ProductCard product={item} key={item.id} />
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
