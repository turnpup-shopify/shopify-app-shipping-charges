import { describe, expect, it } from "vitest";
import {
  changesFor,
  DISCONTINUED_TEMPLATE,
  DISCONTINUED_VENDOR,
  matchSkus,
  parseSkuList,
  skuSearchQuery,
  type ProductSnapshot,
  type VariantHit,
} from "./discontinue";

const product = (over: Partial<ProductSnapshot> = {}): ProductSnapshot => ({
  id: "gid://shopify/Product/1",
  title: "Lamp",
  vendor: "Uttermost",
  templateSuffix: "online",
  status: "ACTIVE",
  skus: ["A1"],
  ...over,
});

const hit = (sku: string, p: ProductSnapshot, variantTitle = "Default Title"): VariantHit => ({
  variantId: `gid://shopify/ProductVariant/${sku}`,
  sku,
  variantTitle,
  product: p,
});

describe("parseSkuList", () => {
  it("takes one SKU per line, trimmed, without blanks or repeats", () => {
    expect(parseSkuList(" A1 \n\nB2\r\na1\nB2\n")).toEqual(["A1", "B2"]);
  });

  it("takes the first cell of a row pasted from a spreadsheet", () => {
    expect(parseSkuList("A1\tLamp\t$20\nB2,Mirror")).toEqual(["A1", "B2"]);
  });

  it("drops surrounding quotes", () => {
    expect(parseSkuList('"A1"\n\'B2\'')).toEqual(["A1", "B2"]);
  });
});

describe("skuSearchQuery", () => {
  it("ORs quoted SKUs and escapes quotes and backslashes", () => {
    expect(skuSearchQuery(["A1", 'B"2', "C\\3"])).toBe('sku:"A1" OR sku:"B\\"2" OR sku:"C\\\\3"');
  });
});

describe("matchSkus", () => {
  it("keeps the pasted order and marks SKUs that aren't in the store", () => {
    const p = product();
    const rows = matchSkus(["ZZ", "A1"], [hit("A1", p)]);
    expect(rows.map((r) => [r.sku, r.matches.length])).toEqual([
      ["ZZ", 0],
      ["A1", 1],
    ]);
  });

  it("matches exactly, ignoring case, not by prefix", () => {
    const rows = matchSkus(["a1"], [hit("A1", product()), hit("A10", product({ id: "p2" }))]);
    expect(rows[0].matches.map((m) => m.sku)).toEqual(["A1"]);
  });

  it("lists the product's other SKUs that weren't pasted", () => {
    const p = product({ skus: ["A1", "A2", "A3", ""] });
    const rows = matchSkus(["A1", "A3"], [hit("A1", p), hit("A3", p)]);
    expect(rows[0].matches[0].otherSkus).toEqual(["A2"]);
  });

  it("ignores the same variant returned twice", () => {
    const p = product();
    const rows = matchSkus(["A1"], [hit("A1", p), hit("A1", p)]);
    expect(rows[0].matches).toHaveLength(1);
  });
});

describe("changesFor", () => {
  it("sets only what's chosen and not already set", () => {
    expect(changesFor(product(), { vendor: true, template: true })).toEqual({
      vendor: DISCONTINUED_VENDOR,
      templateSuffix: DISCONTINUED_TEMPLATE,
    });
    expect(changesFor(product(), { vendor: true, template: false })).toEqual({ vendor: DISCONTINUED_VENDOR });
    expect(changesFor(product({ vendor: "Discontinued" }), { vendor: true, template: false })).toBeNull();
  });

  it("treats the store's template suffix as already set", () => {
    expect(
      changesFor(product({ vendor: "Discontinued", templateSuffix: "Default product" }), { vendor: true, template: true }),
    ).toBeNull();
  });
});
