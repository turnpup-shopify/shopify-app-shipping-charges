# Freight Margin Guard

Embedded Shopify app (React Router template, Polaris web components, Prisma/Postgres, Vercel).
Read README.md and DECISIONS.md first.

- Phase 1 is read only, with two exceptions, both only when a person clicks a button:
  - `write_shipping`, to move variants in or out of the "US Motor Freight" shipping profile
    (app/lib/shipping, DECISIONS #32, #33).
  - `write_products`, to set only `vendor` and `templateSuffix` on products from the Discontinue
    SKUs screen (app/lib/discontinue, DECISIONS #34).
  Never add another `write_` scope, use these scopes for anything else, or add any other mutation
  that changes store data.
- The freight math lives in `app/lib/freight/engine.ts` as pure functions. Change it test-first
  (`npm test`).
- `audit_log` is append only. Never add update or delete code for it.
- Use the Shopify AI Toolkit to check Admin GraphQL before changing queries in `app/lib/scan/queries.ts`.
