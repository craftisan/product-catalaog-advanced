# Advanced Product Catalog with Faceted Search & Filtering
## A SpecsCart App

A full-stack demo of an advanced e-commerce product catalog featuring **faceted search**, **dynamic filters with live counts**, **full-text search (FTS)**, **URL deep-linking**, **sorting**, and **pagination**.  
Backend: **NestJS + Prisma + PostgreSQL**. Frontend: **Next.js (App Router) + Tailwind + Axios**.

---

## 1) Project Overview

SpecsCart App demonstrates how to design a flexible product model (brands, categories, arbitrary attributes via JSON), pair it with efficient search/filter queries, and deliver a smooth, debounced, shareable browsing experience in the UI. It aims to show senior-level decisions around **data modeling, performance, and UX**.

---

## 2) Setup Instructions

### Prerequisites
- Node.js 18+ (tested with Node 22)
- PostgreSQL 13+ (local or remote)
- (Optional) Redis if you enable server caching

### Clone
```bash
git clone <your-repo-url>
cd specscart-app
```

### Backend (NestJS)

1) **Env vars** (create `backend/.env`)
```env
# PostgreSQL
DATABASE_URL="postgresql://postgres:<PASSWORD>@localhost:5432/specscart_app_db?schema=public"

# If you run the API on a different port, update frontend .env accordingly
PORT=9000
```

2) **Install & generate Prisma client**
```bash
cd backend
npm install
npx prisma generate
```

3) **Create DB & run migrations**
```bash
npx prisma migrate dev --name init
```

4) **(Recommended) Add indexes for performance**  
Create a migration or apply manually (see “Indexing Strategy” below). If you add via Prisma migrate:
```bash
npx prisma migrate dev --name add_indexes
```

5) **Seed mock data (500–1000 products)**
```bash
npm run seed
```

6) **Start the API**
```bash
npm run start:dev
# listens on http://localhost:9000 (or the PORT you configured)
```

> **CORS**: The API allows `http://localhost:3000` & `http://127.0.0.1:3000`. If you change frontend origin, update backend CORS.

### Frontend (Next.js App Router)

1) **Env** (create `frontend/.env.local`)
```env
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:9000
```

2) **Install & run**
```bash
cd ../frontend
npm install
npm run dev
# http://localhost:3000
```

> If you see “CORS request did not succeed”, ensure:
> - Backend really runs and is reachable at the configured URL.
> - You used `127.0.0.1` consistently if IPv6/localhost clashes occur.
> - Axios GET requests don’t force a `Content-Type` header (prevents preflight).

---

## 3) Technology Stack

**Backend**
- NestJS 11, TypeScript
- Prisma 6 (ORM)
- PostgreSQL (JSONB & FTS)
- (Optional) Redis for response caching

**Frontend**
- Next.js (App Router)
- React 18
- Tailwind CSS
- Axios (API client)

**Tooling**
- ESLint, Prettier, ts-node, Jest (optional tests)

---

## 4) Data Model Design

### Prisma schema (abridged)
```prisma
model Brand {
  id        String   @id @default(uuid())
  name      String   @unique
  products  Product[]
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
}

model Category {
  id                String            @id @default(uuid())
  name              String            @unique
  productCategories ProductCategory[]
  createdAt         DateTime          @default(now())
  updatedAt         DateTime          @updatedAt
}

model Product {
  id                String            @id @default(uuid())
  name              String
  description       String
  price             Float
  imageUrl          String
  brand             Brand             @relation(fields: [brandId], references: [id])
  brandId           String
  productCategories ProductCategory[]
  attributes        Json              // flexible JSONB for arbitrary attributes
  createdAt         DateTime          @default(now())
  updatedAt         DateTime          @updatedAt

  @@index([name], map: "idx_product_name")
  @@index([price], map: "idx_product_price")
  @@index([brandId], map: "idx_product_brandId")
}

model ProductCategory {
  product   Product  @relation(fields: [productId], references: [id])
  productId String
  category  Category @relation(fields: [categoryId], references: [id])
  categoryId String

  @@id([productId, categoryId])
  @@index([productId], map: "idx_pc_product")
  @@index([categoryId], map: "idx_pc_category")
}
```

### Modeling choices
- **Many-to-many** between Products and Categories via `ProductCategory`.
- **Arbitrary attributes** (color, size, material, memory, …) stored in **JSONB** (`attributes`) to avoid schema churn and support new facets without migrations.
- **Brand** is a simple one-to-many (Product → Brand).

**Why JSONB?**  
JSONB allows storing diverse attribute key/values and querying them with **expression indexes**. It supports new facets with only code changes, not DB migrations.

---

## 5) Search & Filtering Logic

### Query semantics
- **Search**: Full-Text Search (FTS) on `name + description` using:
  - `websearch_to_tsquery('english', :query)`
  - `to_tsvector('english', unaccent(name)) || to_tsvector('english', unaccent(description))`
  - Sorted by `ts_rank(...) DESC` for `sort_by=relevance`
- **Facets**:
  - **AND** logic across facets (brand *and* category *and* color…)
  - **OR** inside each facet (e.g., multiple categories selected → `IN (...)`)
- **Price range**: `price >= :min AND price < :max` (predefined bands & freeform min/max)
- **Attributes**: equality on JSONB fields: `(attributes ->> 'color') IN (...)`
- **Pagination**: `LIMIT :pageSize OFFSET :offset`
- **Sorting**: `ORDER BY price|name|ts_rank` with `asc|desc`

### Dynamic facet counts
For each facet (categories, brands, price bands, attributes), we compute counts by **reusing the current filter set** but **excluding the facet being counted**. Example for “Brand” facet:
- Build `WHERE` with all active filters **except** `brands`.
- `SELECT b.name, COUNT(DISTINCT p.id)` from the filtered set.

This keeps counts accurate and reactive (e.g., selecting a category shrinks brand options to only relevant ones).

### Performance & Query Optimization

**Indexes (basic, in Prisma):**
- `@@index([brandId])`, `@@index([price])`, `@@index([name])`
- `ProductCategory` indexes on `productId` and `categoryId`

**Advanced indexes (SQL migration):**
```sql
-- Enable useful extensions
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;            -- optional (ILIKE fallback)

-- FTS functional GIN index (no extra column needed)
CREATE INDEX IF NOT EXISTS idx_product_fts
ON "Product" USING gin (
  to_tsvector('english', unaccent(coalesce(name, ''))) ||
  to_tsvector('english', unaccent(coalesce(description, '')))
);

-- If you keep ILIKE fallback for very short queries
CREATE INDEX IF NOT EXISTS idx_product_name_trgm
  ON "Product" USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_product_desc_trgm
  ON "Product" USING gin (description gin_trgm_ops);

-- JSONB attribute expression indexes (equality filters)
CREATE INDEX IF NOT EXISTS idx_product_attr_color
  ON "Product" ((attributes ->> 'color'));
CREATE INDEX IF NOT EXISTS idx_product_attr_size
  ON "Product" ((attributes ->> 'size'));
CREATE INDEX IF NOT EXISTS idx_product_attr_material
  ON "Product" ((attributes ->> 'material'));
CREATE INDEX IF NOT EXISTS idx_product_attr_memory
  ON "Product" ((attributes ->> 'memory'));
```

**Why this strategy?**
- **FTS GIN** gives fast, ranked, linguistic search (stemming, stop words).
- **Expression indexes** on JSONB keys directly support the equality filters you use.
- **BTREE** on `price`, `brandId`, join tables, and `name` cover range scans, joins, and sorts.
- Optional **trigram** helps if you keep `ILIKE '%term%'` for 1–2 char queries.

**Validation**: Use `EXPLAIN (ANALYZE, BUFFERS)` on hot queries to verify index usage (look for `Bitmap Index Scan`/`Index Scan` rather than `Seq Scan`).

**Caching** (optional):  
- **Server**: cache popular filter combinations (e.g., 30–60s) keyed by normalized query params (`search|brands|categories|...`) in Redis.  
- **Client**: debounce inputs (search 300ms, filters 200–300ms) + abort inflight requests to avoid thrash.

---

## 6) Frontend Architecture (App Router)

- **State**: Local React state for search/filters/sort/page. Debounced (300ms) for query execution.
- **URL Deep-linking**: The page both **hydrates from** and **pushes/replace** query params (`/?:search&categories=...&brands=...&price_min=...&sort_by=...&page=...`). Back/forward works and URLs are shareable.
- **FilterSidebar**: Controlled checkboxes/radios using parent’s selected arrays so UI updates instantly on click.
- **Product Detail**: `/products/[id]` fetches item + **Related products** (same brand, overlapping categories, and within ±20% price band).

---

## 7) Design Choices & Trade-offs

**Why PostgreSQL + Prisma?**  
- Strong relational + JSONB hybrid makes categories (M:N) and flexible attributes easy.
- Prisma gives type-safe queries and safe raw SQL branches for FTS/facets.

**FTS vs ILIKE**  
- FTS provides better relevance and scaling. We retained trigram ILIKE as optional fallback for very short queries where FTS scoring is noisy.

**Dynamic facet counts**  
- Computed via SQL with selective exclusion. It’s accurate but adds queries; we parallelize them and consider caching.

**Deep-linking on client**  
- Done fully in the client with App Router; no SSR assumed. For SEO, one could add server components that pre-fetch initial state.

**Known limitations / Future work**
- Advanced relevance (boosting brand/category matches).
- Caching for facet metadata (e.g., cache per normalized filter set for 30s).
- Server-side rendering for first page to improve TTFB.
- More attribute types (ranges, numeric facets) & UI sliders.
- Add Elasticsearch/OpenSearch for enterprise-grade relevance and aggregations if product counts grow massively.

---

## 8) Demonstration Steps

1) **Seeded data present?**  
   - Open `http://localhost:3000/` → products should render.

2) **Search**  
   - Type “laptop” → after ~300ms debounce, results update and **Brand/Category** counts adjust.

3) **Facets (multi-select)**  
   - Select **Categories: Electronics, Computers** and **Brand: Dell**.  
   - URL should reflect:  
     ```
     /?search=laptop&categories=Electronics,Computers&brands=Dell
     ```
   - Counts adapt to the currently filtered result set.

4) **Price**  
   - Choose “$150–$500” (radio).  
   - URL updates with `price_min=150&price_max=500`.

5) **Sorting**  
   - Sort by **price asc** → URL adds `sort_by=price&sort_order=asc`.

6) **Pagination**  
   - Click Next Page → `page=2`. Back/forward works thanks to history entries.

7) **Share a deep link**  
   - Copy URL, open in a new tab. The page rehydrates the exact state from the query string.

8) **Product Detail & Related**  
   - Click a product → `/products/<id>` shows details and **Related products** (same brand/categories, ±20% price band).

### Example URLs

- Basic:
```
http://localhost:3000/?search=mouse&categories=Electronics&brands=Logitech&page=1&pageSize=12
```

- Price band & sort:
```
http://localhost:3000/?search=keyboard&categories=Electronics,Computers&price_min=150&price_max=500&sort_by=price&sort_order=asc&page=2
```

---

## 9) Useful Commands

```bash
# Backend
cd backend
npx prisma generate
npx prisma migrate dev --name init
npm run seed
npm run start:dev

# Frontend
cd frontend
npm run dev
```

---

## 10) Troubleshooting

- **CORS request did not succeed**:  
  Ensure API is reachable from the browser. Use `NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:9000`, whitelist both `http://localhost:3000` and `http://127.0.0.1:3000` in `enableCors`, and don’t set `Content-Type` on GETs in Axios.
- **Port 9000 conflicts (php-fpm)**:  
  Either change API to 3001 or bind to `127.0.0.1` explicitly and/or stop php-fpm.
- **Prisma client not generated**:  
  Run `npx prisma generate`.
- **Empty query params**:  
  DTO uses `@Transform` to convert empty strings to `undefined` so validation treats them as optional.
