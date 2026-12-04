/**
 * Looks up pasted SKUs in Shopify and, only when a person clicks, sets the
 * vendor and theme template of the matching products. This write needs the
 * write_products scope and changes nothing else on a product (DECISIONS #34).
 */
import prisma from "../../db.server";
import { unauthenticated } from "../../shopify.server";
import { appendAuditMany, EVENT_TYPES, type Actor, type AuditEntry } from "../audit.server";
import {
  changesFor,
  matchSkus,
  parseSkuList,
  skuSearchQuery,
  type DiscontinueOptions,
  type ProductSnapshot,
  type SkuRow,
  type VariantHit,
} from "./discontinue";

type AdminClient = Awaited<ReturnType<typeof unauthenticated.admin>>["admin"];

/** SKUs per search; keeps the query string short. */
const SEARCH_BATCH = 25;

const PRODUCT_FIELDS = `
  id
  title
  vendor
  templateSuffix
  status
  variants(first: 100) { nodes { sku } }`;

const VARIANTS_BY_SKU_QUERY = `#graphql
  query VariantsBySku($first: Int!, $after: String, $query: String!) {
    productVariants(first: $first, after: $after, query: $query) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        sku
        title
        product { ${PRODUCT_FIELDS} }
      }
    }
  }`;

const PRODUCTS_BY_ID_QUERY = `#graphql
  query DiscontinueProducts($ids: [ID!]!) {
    nodes(ids: $ids) { ... on Product { ${PRODUCT_FIELDS} } }
  }`;

const UPDATE_MUTATION = `#graphql
  mutation DiscontinueProduct($product: ProductUpdateInput!) {
    productUpdate(product: $product) {
      product { id vendor templateSuffix }
      userErrors { field message }
    }
  }`;

async function gql<T>(admin: AdminClient, query: string, variables?: Record<string, unknown>): Promise<T> {
  const res = await admin.graphql(query, { variables });
  const json = (await res.json()) as { data?: T; errors?: unknown };
  if (json.errors) throw new Error(`Shopify GraphQL error: ${JSON.stringify(json.errors)}`);
  return json.data as T;
}

interface ProductNode {
  id: string;
  title: string;
  vendor: string;
  templateSuffix: string | null;
  status: string;
  variants: { nodes: Array<{ sku: string | null }> };
}

const snapshot = (p: ProductNode): ProductSnapshot => ({
  id: p.id,
  title: p.title,
  vendor: p.vendor,
  templateSuffix: p.templateSuffix,
  status: p.status,
  skus: p.variants.nodes.map((v) => v.sku ?? ""),
});

/** One row per pasted SKU, with the store's products that have it. */
export async function lookupSkus(admin: AdminClient, skus: string[]): Promise<SkuRow[]> {
  const hits: VariantHit[] = [];
  for (let i = 0; i < skus.length; i += SEARCH_BATCH) {
    const query = skuSearchQuery(skus.slice(i, i + SEARCH_BATCH));
    let after: string | null = null;
    do {
      const data: {
        productVariants: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: Array<{ id: string; sku: string | null; title: string; product: ProductNode }>;
        };
      } = await gql(admin, VARIANTS_BY_SKU_QUERY, { first: 100, after, query });
      for (const n of data.productVariants.nodes) {
        if (!n.sku) continue;
        hits.push({ variantId: n.id, sku: n.sku, variantTitle: n.title, product: snapshot(n.product) });
      }
      after = data.productVariants.pageInfo.hasNextPage ? data.productVariants.pageInfo.endCursor : null;
    } while (after);
  }
  return matchSkus(skus, hits);
}

export interface DiscontinueResult {
  changed: number;
  unchanged: number;
  failed: Array<{ title: string; message: string }>;
}

/**
 * Re-reads each product, then sets only the chosen fields that aren't already
 * set. Keeps going past a failed product and audits every product it changed.
 */
export async function discontinueProducts(
  shop: string,
  actor: Actor,
  admin: AdminClient,
  productIds: string[],
  opts: DiscontinueOptions,
  skus: string[],
): Promise<DiscontinueResult> {
  const products: ProductSnapshot[] = [];
  for (let i = 0; i < productIds.length; i += 100) {
    const data = await gql<{ nodes: Array<ProductNode | null> }>(admin, PRODUCTS_BY_ID_QUERY, {
      ids: productIds.slice(i, i + 100),
    });
    for (const n of data.nodes) if (n?.id) products.push(snapshot(n));
  }

  const result: DiscontinueResult = { changed: 0, unchanged: 0, failed: [] };
  const audits: AuditEntry[] = [];
  try {
    for (const p of products) {
      const changes = changesFor(p, opts);
      if (!changes) {
        result.unchanged++;
        continue;
      }
      try {
        const data = await gql<{
          productUpdate: { userErrors: Array<{ field: string[] | null; message: string }> };
        }>(admin, UPDATE_MUTATION, { product: { id: p.id, ...changes } });
        const errors = data.productUpdate.userErrors;
        if (errors.length) throw new Error(errors.map((e) => e.message).join("; "));
      } catch (e) {
        result.failed.push({ title: p.title, message: e instanceof Error ? e.message : String(e) });
        continue;
      }
      result.changed++;
      audits.push({
        shop,
        actor,
        eventType: EVENT_TYPES.productDiscontinued,
        productId: p.id,
        before: {
          ...("vendor" in changes ? { vendor: p.vendor } : {}),
          ...("templateSuffix" in changes ? { templateSuffix: p.templateSuffix } : {}),
        },
        after: changes,
        inputs: { title: p.title, skus: p.skus.filter(Boolean), pastedSkuCount: skus.length },
      });
    }
  } finally {
    await appendAuditMany(audits);
  }
  return result;
}

/** The shop's saved list of discontinued SKUs, if any. */
export async function savedSkuList(shop: string) {
  const l = await prisma.discontinueList.findUnique({ where: { shop } });
  return l ? { skus: l.skus, savedAt: l.savedAt.toISOString(), savedByName: l.savedByName } : null;
}

/** Replaces the shop's saved list with one SKU per line. */
export async function saveSkuList(shop: string, actor: Actor, skus: string[]) {
  const previous = await prisma.discontinueList.findUnique({ where: { shop } });
  const data = { skus: skus.join("\n"), savedAt: new Date(), savedById: actor.id, savedByName: actor.name };
  await prisma.discontinueList.upsert({ where: { shop }, create: { shop, ...data }, update: data });
  await appendAuditMany([
    {
      shop,
      actor,
      eventType: EVENT_TYPES.discontinueListSaved,
      before: previous ? { count: parseSkuList(previous.skus).length, savedAt: previous.savedAt.toISOString() } : null,
      after: { count: skus.length },
    },
  ]);
}
