/**
 * Discontinue products from a pasted list of SKUs. Pure: no Shopify, no
 * database. Parses the list, matches it against variants read from Shopify,
 * and works out what to change on each product.
 */

/** Vendor given to discontinued products. */
export const DISCONTINUED_VENDOR = "Discontinued";
/**
 * Theme template suffix for discontinued products. The store has a product
 * template named "Default product" (templates/product.Default product.json),
 * which the admin shows as "Default product". It is not the blank default.
 */
export const DISCONTINUED_TEMPLATE = "Default product";

export interface ProductSnapshot {
  id: string;
  title: string;
  vendor: string;
  templateSuffix: string | null;
  status: string;
  /** Every variant SKU on the product. */
  skus: string[];
}

export interface VariantHit {
  variantId: string;
  sku: string;
  variantTitle: string;
  product: ProductSnapshot;
}

export interface SkuMatch extends VariantHit {
  /** SKUs on the same product that weren't in the pasted list. */
  otherSkus: string[];
}

export interface SkuRow {
  sku: string;
  matches: SkuMatch[];
}

export interface DiscontinueOptions {
  vendor: boolean;
  template: boolean;
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * One SKU per line. A row pasted from a spreadsheet keeps only its first cell.
 * Blank lines and repeats (ignoring case) are dropped.
 */
export function parseSkuList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const sku = line.split(/[\t,]/)[0].trim().replace(/^(["'])(.*)\1$/, "$2").trim();
    if (!sku || seen.has(norm(sku))) continue;
    seen.add(norm(sku));
    out.push(sku);
  }
  return out;
}

/** Admin search syntax for variants with any of these SKUs. */
export function skuSearchQuery(skus: string[]): string {
  return skus.map((s) => `sku:"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`).join(" OR ");
}

/**
 * One row per pasted SKU, in the pasted order. Shopify's search can return
 * near misses, so only exact SKU matches (ignoring case) count.
 */
export function matchSkus(skus: string[], hits: VariantHit[]): SkuRow[] {
  const pasted = new Set(skus.map(norm));
  const bySku = new Map<string, SkuMatch[]>();
  const seen = new Set<string>();
  for (const h of hits) {
    if (seen.has(h.variantId)) continue;
    seen.add(h.variantId);
    const key = norm(h.sku);
    if (!pasted.has(key)) continue;
    const otherSkus = h.product.skus.filter((s) => s.trim() && !pasted.has(norm(s)));
    bySku.set(key, [...(bySku.get(key) ?? []), { ...h, otherSkus }]);
  }
  return skus.map((sku) => ({ sku, matches: bySku.get(norm(sku)) ?? [] }));
}

/** The productUpdate fields to change, or null when nothing needs to change. */
export function changesFor(
  p: Pick<ProductSnapshot, "vendor" | "templateSuffix">,
  opts: DiscontinueOptions,
): { vendor?: string; templateSuffix?: string } | null {
  const changes: { vendor?: string; templateSuffix?: string } = {};
  if (opts.vendor && p.vendor !== DISCONTINUED_VENDOR) changes.vendor = DISCONTINUED_VENDOR;
  if (opts.template && p.templateSuffix !== DISCONTINUED_TEMPLATE) changes.templateSuffix = DISCONTINUED_TEMPLATE;
  return Object.keys(changes).length ? changes : null;
}
