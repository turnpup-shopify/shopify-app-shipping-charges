import { useEffect, useMemo, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { requireStaff } from "../lib/staff.server";
import { adminProductUrl, formatDateTime } from "../lib/format";
import { discontinueProducts, lookupSkus, saveSkuList, savedSkuList } from "../lib/discontinue/discontinue.server";
import {
  changesFor,
  DISCONTINUED_TEMPLATE,
  DISCONTINUED_VENDOR,
  parseSkuList,
  type SkuRow,
} from "../lib/discontinue/discontinue";

const canEdit = (role: string) => role === "ADMIN" || role === "APPROVER";

/** Most SKUs looked up in one go. */
const MAX_SKUS = 1000;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop, staff } = await requireStaff(request);
  return { canEdit: canEdit(staff.role), saved: await savedSkuList(shop) };
};

type ActionData = { ok: boolean; message: string; rows?: SkuRow[] };

export const action = async ({ request }: ActionFunctionArgs): Promise<ActionData> => {
  const { shop, staff, actor, admin } = await requireStaff(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const skus = parseSkuList(String(form.get("skus") ?? ""));
  if (!skus.length) return { ok: false, message: "Paste at least one SKU." };
  if (skus.length > MAX_SKUS) return { ok: false, message: `Paste at most ${MAX_SKUS} SKUs at a time.` };
  try {
    if (intent === "save") {
      if (!canEdit(staff.role)) return { ok: false, message: "Only Admins and Approvers can save the list." };
      await saveSkuList(shop, actor, skus);
      return { ok: true, message: `Saved ${skus.length} SKUs.` };
    }
    if (intent === "lookup") {
      const rows = await lookupSkus(admin, skus);
      const found = rows.filter((r) => r.matches.length).length;
      return { ok: true, message: `Found ${found} of ${skus.length} SKUs in the store.`, rows };
    }
    if (intent === "discontinue") {
      if (!canEdit(staff.role)) return { ok: false, message: "Only Admins and Approvers can change products." };
      const opts = { vendor: form.get("vendor") === "1", template: form.get("template") === "1" };
      if (!opts.vendor && !opts.template) return { ok: false, message: "Choose at least one change." };
      const productIds = form.getAll("productId").map(String);
      if (!productIds.length) return { ok: false, message: "Tick at least one product." };
      const r = await discontinueProducts(shop, actor, admin, productIds, opts, skus);
      const rows = await lookupSkus(admin, skus);
      const failed = r.failed.length
        ? ` ${r.failed.length} failed: ${r.failed.map((f) => `${f.title} (${f.message})`).join("; ")}`
        : "";
      return { ok: !r.failed.length, message: `Changed ${r.changed} products.${failed}`, rows };
    }
    return { ok: false, message: "Unknown action." };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/access|scope|denied/i.test(message)) {
      return {
        ok: false,
        message: "Shopify refused: the app needs product write access. Open the app from Shopify admin and approve the updated permissions.",
      };
    }
    return { ok: false, message };
  }
};

export default function Discontinue() {
  const { canEdit, saved } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const busy = fetcher.state !== "idle";
  const busyIntent = busy ? String(fetcher.formData?.get("intent") ?? "") : "";

  const [text, setText] = useState(saved?.skus ?? "");
  const [rows, setRows] = useState<SkuRow[] | null>(null);
  const [seenData, setSeenData] = useState(fetcher.data);
  const [onlyFound, setOnlyFound] = useState(true);
  const [setVendor, setSetVendor] = useState(true);
  const [setTemplate, setSetTemplate] = useState(true);
  /** Product IDs left unticked; everything else found is ticked. */
  const [skipped, setSkipped] = useState<Set<string>>(new Set());

  // Keep the last rows when a later action fails without returning any.
  if (fetcher.data !== seenData) {
    setSeenData(fetcher.data);
    if (fetcher.data?.rows) setRows(fetcher.data.rows);
  }

  useEffect(() => {
    if (fetcher.data) shopify.toast.show(fetcher.data.message, { isError: !fetcher.data.ok });
  }, [fetcher.data, shopify]);

  const opts = { vendor: setVendor, template: setTemplate };
  const pasted = useMemo(() => parseSkuList(text), [text]);
  const pastedCount = pasted.length;
  const matchesSaved = saved != null && pasted.join("\n") === saved.skus;
  const foundCount = rows?.filter((r) => r.matches.length).length ?? 0;
  const shown = rows ? (onlyFound ? rows.filter((r) => r.matches.length) : rows) : [];

  // Found products that aren't already set, and those of them still ticked.
  const pending = useMemo(() => {
    const ids = new Set<string>();
    for (const r of rows ?? []) {
      for (const m of r.matches) if (changesFor(m.product, opts)) ids.add(m.product.id);
    }
    return [...ids];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, setVendor, setTemplate]);
  const toChange = useMemo(() => pending.filter((id) => !skipped.has(id)), [pending, skipped]);

  const lookup = () => {
    setSkipped(new Set());
    fetcher.submit({ intent: "lookup", skus: text }, { method: "POST" });
  };
  const discontinue = () => {
    const form = new FormData();
    form.set("intent", "discontinue");
    form.set("skus", text);
    form.set("vendor", setVendor ? "1" : "0");
    form.set("template", setTemplate ? "1" : "0");
    for (const id of toChange) form.append("productId", id);
    fetcher.submit(form, { method: "POST" });
  };
  const toggle = (id: string, on: boolean) =>
    setSkipped((s) => {
      const next = new Set(s);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });
  const checked = (e: Event) => (e.currentTarget as unknown as { checked: boolean }).checked;
  const loading = (intent: string) => (busyIntent === intent ? { loading: true } : {});
  const disabled = (when: boolean) => (when ? { disabled: true } : {});

  return (
    <s-page heading="Discontinue SKUs" inlineSize="large">
      <s-section heading="Paste SKUs">
        <s-stack gap="base">
          <s-text-area
            label="Discontinued SKUs, one per line"
            value={text}
            rows={8}
            details={
              (pastedCount ? `${pastedCount} SKUs. ` : "A row pasted from a spreadsheet uses its first column. ") +
              (saved
                ? `Saved list: ${parseSkuList(saved.skus).length} SKUs, saved ${formatDateTime(saved.savedAt)} by ${saved.savedByName}${matchesSaved ? "." : ". The box no longer matches it."}`
                : "No list saved yet.")
            }
            onInput={(e) => setText((e.currentTarget as unknown as { value: string }).value)}
          />
          <s-stack direction="inline" gap="base">
            <s-button variant="primary" onClick={lookup} {...loading("lookup")} {...disabled(busy || !pastedCount)}>
              Find in store
            </s-button>
            {canEdit ? (
              <s-button
                onClick={() => fetcher.submit({ intent: "save", skus: text }, { method: "POST" })}
                {...loading("save")}
                {...disabled(busy || !pastedCount || matchesSaved)}
              >
                {saved ? "Overwrite saved list" : "Save list"}
              </s-button>
            ) : null}
            {saved && !matchesSaved ? (
              <s-button variant="tertiary" onClick={() => setText(saved.skus)} {...disabled(busy)}>
                Go back to saved list
              </s-button>
            ) : null}
          </s-stack>
        </s-stack>
      </s-section>

      {rows ? (
        <>
          <s-section heading="Changes">
            <s-stack gap="base">
              <s-paragraph>
                Found {foundCount} of {rows.length} SKUs in the store. Changes apply to the whole product, so check
                “Other SKUs” before you click.
              </s-paragraph>
              <s-checkbox label="Show only SKUs found in the store" checked={onlyFound} onChange={(e) => setOnlyFound(checked(e))} />
              <s-checkbox
                label={`Set vendor to “${DISCONTINUED_VENDOR}”`}
                checked={setVendor}
                {...disabled(!canEdit)}
                onChange={(e) => setSetVendor(checked(e))}
              />
              <s-checkbox
                label={`Set theme template to “${DISCONTINUED_TEMPLATE}”`}
                checked={setTemplate}
                {...disabled(!canEdit)}
                onChange={(e) => setSetTemplate(checked(e))}
              />
              {canEdit ? (
                <s-stack direction="inline" gap="base">
                  <s-button
                    variant="primary"
                    tone="critical"
                    onClick={discontinue}
                    {...loading("discontinue")}
                    {...disabled(busy || !toChange.length || (!setVendor && !setTemplate))}
                  >
                    {toChange.length ? `Change ${toChange.length} products` : pending.length ? "Nothing ticked" : "Nothing to change"}
                  </s-button>
                  <s-button onClick={() => setSkipped(new Set())} {...disabled(busy || !pending.length || toChange.length === pending.length)}>
                    Select all
                  </s-button>
                  <s-button onClick={() => setSkipped(new Set(pending))} {...disabled(busy || !toChange.length)}>
                    Deselect all
                  </s-button>
                </s-stack>
              ) : (
                <s-text color="subdued">Only Admins and Approvers can change products.</s-text>
              )}
            </s-stack>
          </s-section>

          <s-section heading={`SKUs (${shown.length})`} padding="none">
            <s-table>
              <s-table-header-row>
                <s-table-header>Change</s-table-header>
                <s-table-header>SKU</s-table-header>
                <s-table-header>Product</s-table-header>
                <s-table-header>Status</s-table-header>
                <s-table-header>Vendor</s-table-header>
                <s-table-header>Template</s-table-header>
                <s-table-header>Other SKUs</s-table-header>
                <s-table-header>Shopify</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {shown.flatMap((r) =>
                  r.matches.length === 0
                    ? [
                        <s-table-row key={r.sku}>
                          <s-table-cell />
                          <s-table-cell>{r.sku}</s-table-cell>
                          <s-table-cell>
                            <s-text color="subdued">Not in the store</s-text>
                          </s-table-cell>
                          <s-table-cell />
                          <s-table-cell />
                          <s-table-cell />
                          <s-table-cell />
                          <s-table-cell />
                        </s-table-row>,
                      ]
                    : r.matches.map((m) => {
                        const p = m.product;
                        const pending = changesFor(p, opts);
                        return (
                          <s-table-row key={m.variantId}>
                            <s-table-cell>
                              {pending ? (
                                <s-checkbox
                                  accessibilityLabel={`Change ${p.title}`}
                                  checked={!skipped.has(p.id)}
                                  {...disabled(!canEdit)}
                                  onChange={(e) => toggle(p.id, checked(e))}
                                />
                              ) : (
                                <s-badge tone="success">Done</s-badge>
                              )}
                            </s-table-cell>
                            <s-table-cell>{m.sku}</s-table-cell>
                            <s-table-cell>
                              {p.title}
                              {m.variantTitle !== "Default Title" ? ` / ${m.variantTitle}` : ""}
                            </s-table-cell>
                            <s-table-cell>{p.status.charAt(0) + p.status.slice(1).toLowerCase()}</s-table-cell>
                            <s-table-cell>{p.vendor}</s-table-cell>
                            <s-table-cell>{p.templateSuffix || "Default"}</s-table-cell>
                            <s-table-cell>
                              {m.otherSkus.length ? <s-badge tone="warning">{m.otherSkus.join(", ")}</s-badge> : ""}
                            </s-table-cell>
                            <s-table-cell>
                              <s-link href={adminProductUrl(p.id)} target="_blank">
                                Open
                              </s-link>
                            </s-table-cell>
                          </s-table-row>
                        );
                      }),
                )}
              </s-table-body>
            </s-table>
          </s-section>
        </>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
