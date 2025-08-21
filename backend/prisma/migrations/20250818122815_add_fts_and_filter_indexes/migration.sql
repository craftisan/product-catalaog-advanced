CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;

-- 1) Plain tsvector column (NOT generated)
ALTER TABLE "Product"
    ADD COLUMN IF NOT EXISTS tsv tsvector;

-- 2) Trigger function to maintain tsv (uses unaccent)
CREATE OR REPLACE FUNCTION product_tsv_update()
    RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    NEW.tsv :=
            setweight(to_tsvector('english', unaccent(coalesce(NEW.name, ''))), 'A')
                || setweight(to_tsvector('english', unaccent(coalesce(NEW.description, ''))), 'B');
    RETURN NEW;
END
$$;

-- 3) Trigger on insert/update of fields that affect tsv
DROP TRIGGER IF EXISTS product_tsv_update_trg ON "Product";
CREATE TRIGGER product_tsv_update_trg
    BEFORE INSERT OR UPDATE OF name, description
    ON "Product"
    FOR EACH ROW
EXECUTE FUNCTION product_tsv_update();

-- 4) Backfill existing rows (populate tsv)
UPDATE "Product"
SET name = name;

-- 5) Index for FTS
CREATE INDEX IF NOT EXISTS idx_product_tsv
    ON "Product" USING GIN (tsv);



-- ===== Filter/Facet performance (recommended) =====

-- Price range scans
CREATE INDEX IF NOT EXISTS idx_product_price
    ON "Product" (price);

-- Brand filter
CREATE INDEX IF NOT EXISTS idx_product_brandid
    ON "Product" ("brandId");

-- Category joins
CREATE INDEX IF NOT EXISTS idx_productcategory_product
    ON "ProductCategory" ("productId");

CREATE INDEX IF NOT EXISTS idx_productcategory_category
    ON "ProductCategory" ("categoryId");

-- Attribute equality filters (matches (attributes ->> 'color') IN (...))
CREATE INDEX IF NOT EXISTS idx_product_attr_color
    ON "Product" ((attributes ->> 'color'));

CREATE INDEX IF NOT EXISTS idx_product_attr_size
    ON "Product" ((attributes ->> 'size'));

CREATE INDEX IF NOT EXISTS idx_product_attr_material
    ON "Product" ((attributes ->> 'material'));

CREATE INDEX IF NOT EXISTS idx_product_attr_memory
    ON "Product" ((attributes ->> 'memory'));

-- Optional (only if we keep ILIKE searches)
-- CREATE INDEX IF NOT EXISTS idx_product_name_trgm
--   ON "Product" USING GIN (name gin_trgm_ops);
-- CREATE INDEX IF NOT EXISTS idx_product_description_trgm
--   ON "Product" USING GIN (description gin_trgm_ops);

-- Optional helper for ORDER BY name
-- CREATE INDEX IF NOT EXISTS idx_product_name
--   ON "Product" (name);

