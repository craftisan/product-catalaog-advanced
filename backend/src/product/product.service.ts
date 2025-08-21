import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "@/prisma/prisma.service";
import { GetProductsDto } from "@/product/dto/get-products.dto";
import Redis from "ioredis";
import { performance } from "perf_hooks";
import { FacetOptionDto, ProductDto } from "@/product/dto/response.dto";

const PRICE_RANGES = [
  { key: "0-50", label: "$0 - $50", min: 0, max: 50 },
  { key: "50-150", label: "$50 - $150", min: 50, max: 150 },
  { key: "150-500", label: "$150 - $500", min: 150, max: 500 },
  { key: "500+", label: "Above $500", min: 500, max: null },
];

type FacetName = "categories" | "brands" | "price" | "color" | "size" | "material" | "memory";

interface CacheEntry {
  value: FacetOptionDto[];
  expiresAt: number;
}

interface AttributeFacets {
  color: FacetOptionDto[];
  size: FacetOptionDto[];
  material: FacetOptionDto[];
  memory: FacetOptionDto[];
}

@Injectable()
export class ProductService {
  private fallbackCache = new Map<string, CacheEntry>();
  private readonly FACET_TTL_SECONDS = 30;
  private readonly logger = new Logger(ProductService.name);
  private redis: Redis;

  constructor(private prisma: PrismaService) {
    this.redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379");
    this.redis.on("error", (err) => {
      this.logger.warn("Redis error, falling back to in-memory caching: " + err.message);
    });
  }

  /**
   * Utility to parse comma separated query parameters
   *
   * @param str
   * @private
   * @returns string[]/[]
   */
  private parseComma(str?: string): string[] | [] {
    if (!str) {
      return [];
    }
    return str
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /**
   * Build Prisma-where for all facets EXCEPT search (search is handled by FTS).
   * Use this everywhere we need the non-search filters: brands, categories, price, attributes.
   * excludeFacet removes that facet from filtering
   *
   * @param dto
   * @param excludeFacet
   * @private
   */
  private buildPrismaWhere(dto: GetProductsDto, excludeFacet?: string): any {
    const andClauses: any[] = [];

    // Note: NO search here; FTS is applied separately via id IN matchedIds

    if (dto.brands && excludeFacet !== "brands") {
      const brands = this.parseComma(dto.brands);
      if (brands.length) {
        andClauses.push({
          brand: {
            name: { in: brands, mode: "insensitive" },
          },
        });
      }
    }

    if (dto.categories && excludeFacet !== "categories") {
      const categories = this.parseComma(dto.categories);
      if (categories.length) {
        andClauses.push({
          productCategories: {
            some: {
              category: {
                name: { in: categories, mode: "insensitive" },
              },
            },
          },
        });
      }
    }

    if (dto.price_min && excludeFacet !== "price") {
      const min = parseFloat(dto.price_min);
      if (!Number.isNaN(min)) {
        andClauses.push({
          price: { gte: min },
        });
      }
    }

    if (dto.price_max && excludeFacet !== "price") {
      const max = parseFloat(dto.price_max);
      if (!Number.isNaN(max)) {
        andClauses.push({
          price: { lte: max },
        });
      }
    }

    const attributeFields = ["color", "size", "material", "memory"] as const;
    for(const attr of attributeFields) {
      if ((dto as any)[attr] && excludeFacet !== attr) {
        const values = this.parseComma((dto as any)[attr]);
        if (values.length) {
          andClauses.push({
            OR: values.map((value: any) => ({
              attributes: {
                path: [attr],
                equals: value,
              },
            })),
          });
        }
      }
    }

    return andClauses.length ? { AND: andClauses } : {};
  }

  /**
   * Build prisma-style sort object
   *
   * @param dto
   * @private
   */
  private buildOrder(dto: GetProductsDto): any[] {
    if (dto.sort_by === "price") {
      return [{ price: dto.sort_order }];
    } else if (dto.sort_by === "name") {
      return [{ name: dto.sort_order }];
    } else if (dto.sort_by === "relevance") { // fallback when no search
      return [{ name: dto.sort_order }];
    }
    return [{ name: "asc" }];
  }

  /**
   * Flatten the product object into ProductDto object
   * @see ProductDto
   *
   * @param product
   * @private
   */
  private flattenProduct(product: any): ProductDto {
    return {
      id: product.id,
      name: product.name,
      description: product.description,
      price: product.price,
      imageUrl: product.imageUrl,
      brand: product.brand?.name || "",
      categories: (product.productCategories || [])
        .map((pc: any) => pc.category?.name)
        .filter(Boolean),
      attributes: product.attributes || {},
    };
  }

  /**
   * Deterministic key for facet cache
   *
   * @param facet
   * @param dto
   * @private
   */
  private facetCacheKey(facet: FacetName, dto: GetProductsDto): string {
    const normalized: any = {
      search: dto.search || "",
      brands: dto.brands || "",
      categories: dto.categories || "",
      price_min: dto.price_min || "",
      price_max: dto.price_max || "",
      color: (dto as any).color || "",
      size: (dto as any).size || "",
      material: (dto as any).material || "",
      memory: (dto as any).memory || "",
    };

    // Exclude the facet being computed
    if (facet === "brands") delete normalized.brands;
    if (facet === "categories") delete normalized.categories;
    if (facet === "price") {
      delete normalized.price_min;
      delete normalized.price_max;
    }
    if (facet === "color") delete normalized.color;
    if (facet === "size") delete normalized.size;
    if (facet === "material") delete normalized.material;
    if (facet === "memory") delete normalized.memory;

    // Sort keys and stringify to stabilize
    const ordered = Object.keys(normalized)
      .sort()
      .reduce((acc, k) => {
        acc[k] = normalized[k];
        return acc;
      }, {} as any);

    return `facet:${facet}:${JSON.stringify(ordered)}`;
  }

  /**
   * Get a key from cache (Redis or fallback)
   *
   * @param key
   * @private
   */
  private async getCached<T>(key: string): Promise<FacetOptionDto[] | null> {
    // try redis
    try {
      const raw = await this.redis.get(key);
      if (raw) {
        return JSON.parse(raw) as FacetOptionDto[];
      }
    } catch {
      // fallback to in-memory
      const entry = this.fallbackCache.get(key);
      if (entry && entry.expiresAt > Date.now()) {
        return entry.value as FacetOptionDto[];
      }
    }
    return null;
  }

  /**
   * Set cache (Redis with TTL, fallback local)
   *
   * @param key
   * @param value FacetOptionDto[]
   * @param ttlSeconds
   * @private
   */
  private async setCached<T>(key: string, value: FacetOptionDto[], ttlSeconds: number) {
    const payload = JSON.stringify(value);
    try {
      await this.redis.set(key, payload, "EX", ttlSeconds);
    } catch {
      this.fallbackCache.set(key, {
        value,
        expiresAt: Date.now() + ttlSeconds * 1000,
      });
    }
  }

  // ------------------------
  // FTS helpers
  // ------------------------

  /**
   * Return ALL product ids that match the FTS search ONLY (no other filters).
   * Use this to inject "search constraint" into Prisma where (id IN …) for facets / non-relevance sorting.
   */
  private async ftsAllIdsForSearch(search: string): Promise<string[]> {
    if (!search) return [];
    const sql = `
      WITH q AS (SELECT websearch_to_tsquery('english', $1) AS query)
      SELECT p.id
      FROM "Product" p,
           q
      WHERE p.tsv @@ q.query
    `;
    await this.prisma.$queryRaw<{ id: string }[]>`${this.prisma.$queryRawUnsafe(sql)}`;
    // NOTE: $queryRaw tagged with template doesn't accept dynamic SQL string; pass parameters explicitly:
    const rowsSafe = await this.prisma.$queryRaw<{ id: string }[]>(sql as any, search);
    return rowsSafe.map((r) => r.id);
  }

  /**
   * Given a set of candidate ids (already filtered by Prisma excluding search),
   * return a page of ids sorted by FTS rank + total count (within candidate set).
   * This is used when sort_by === "relevance".
   */
  private async ftsRankPageWithinSet(
    search: string,
    candidateIds: string[],
    offset: number,
    limit: number,
  ): Promise<{ ids: string[]; total: number }> {
    if (!search || candidateIds.length === 0) return { ids: [], total: 0 };

    const rankSql = `
      WITH q AS (SELECT websearch_to_tsquery('english', $1) AS query)
      SELECT p.id, ts_rank_cd(p.tsv, q.query) AS rank
      FROM "Product" p,
           q
      WHERE p.id = ANY ($2::uuid[])
        AND p.tsv @@ q.query
      ORDER BY rank DESC, p.id ASC
      LIMIT $3 OFFSET $4
    `;
    const pageRows = await this.prisma.$queryRaw<{ id: string; rank: number }[]>(
      rankSql as any,
      search,
      candidateIds,
      limit,
      offset,
    );

    const countSql = `
      WITH q AS (SELECT websearch_to_tsquery('english', $1) AS query)
      SELECT COUNT(*)::int AS total
      FROM "Product" p,
           q
      WHERE p.id = ANY ($2::uuid[])
        AND p.tsv @@ q.query
    `;
    const countRows = await this.prisma.$queryRaw<{ total: number }[]>(countSql as any, search, candidateIds);

    return { ids: pageRows.map((r) => r.id), total: countRows[0]?.total ?? 0 };
  }

  /**
   * Build raw WHERE clause (used by combined attribute facet SQL) but with FTS for search.
   * (This replaces the prior ILIKE clause.)
   *
   * @param dto
   * @param excludeFacet
   * @private
   */
  private buildRawFilterClauses(dto: GetProductsDto, excludeFacet?: string): { whereClause: string; params: any[] } {
    const clauses: string[] = [];
    const params: any[] = [];
    let idx = 1;

    // FTS search
    if (dto.search && excludeFacet !== "search") {
      clauses.push(`(p.tsv @@ websearch_to_tsquery('english', $${idx}))`);
      params.push(dto.search);
      idx++;
    }

    // Brands
    if (dto.brands && excludeFacet !== "brands") {
      const brands = this.parseComma(dto.brands);
      if (brands.length) {
        clauses.push(`b.name IN (${brands.map(() => `$${idx++}`).join(",")})`);
        params.push(...brands);
      }
    }

    // Categories
    if (dto.categories && excludeFacet !== "categories") {
      const categories = this.parseComma(dto.categories);
      if (categories.length) {
        clauses.push(`c_filtered.name IN (${categories.map(() => `$${idx++}`).join(",")})`);
        params.push(...categories);
      }
    }

    // Price
    if (dto.price_min && excludeFacet !== "price") {
      clauses.push(`p.price >= $${idx}`);
      params.push(parseFloat(dto.price_min));
      idx++;
    }
    if (dto.price_max && excludeFacet !== "price") {
      clauses.push(`p.price <= $${idx}`);
      params.push(parseFloat(dto.price_max));
      idx++;
    }

    // Attributes
    const attributeFields = ["color", "size", "material", "memory"];
    for(const attr of attributeFields) {
      if ((dto as any)[attr] && excludeFacet !== attr) {
        const values = this.parseComma((dto as any)[attr]);
        if (values.length) {
          clauses.push(`(p.attributes ->> '${attr}') IN (${values.map(() => `$${idx++}`).join(",")})`);
          params.push(...values);
        }
      }
    }

    return { whereClause: clauses.length ? "WHERE " + clauses.join(" AND ") : "", params };
  }

  // ------------------------
  // Facets (with caching)
  // ------------------------
  /**
   * Category facet
   *
   * @param dto
   * @param searchIds
   */
  async getCategoryFacet(dto: GetProductsDto, searchIds?: string[]): Promise<{ facet: FacetOptionDto[]; timeMs: number }> {
    const start = performance.now();
    const key = this.facetCacheKey("categories", dto);
    let facet = await this.getCached<FacetOptionDto[]>(key);
    if (!facet) {
      const whereExcludingCategories = this.buildPrismaWhere(dto, "categories");
      const where: any = { ...whereExcludingCategories };
      if (dto.search && searchIds && searchIds.length) {
        where.AND = (where.AND || []).concat({ id: { in: searchIds } });
      }

      const grouped = await this.prisma.productCategory.groupBy({
        by: ["categoryId"],
        where: { product: where },
        _count: { productId: true },
        orderBy: { _count: { productId: "desc" } },
      });

      const categoryIds = grouped.map((g) => g.categoryId);
      const categories = await this.prisma.category.findMany({
        where: { id: { in: categoryIds } },
      });
      const idToName = new Map(categories.map((c) => [c.id, c.name]));
      const selected = this.parseComma(dto.categories);
      facet = grouped.map((g) => {
        const name = idToName.get(g.categoryId) || g.categoryId;
        return {
          key: name,
          label: name,
          count: g._count.productId,
          selected: selected.includes(name as never),
        };
      });

      await this.setCached<FacetOptionDto[]>(key, facet, this.FACET_TTL_SECONDS);
    }

    const timeMs = Math.round(performance.now() - start);
    return { facet, timeMs };
  }

  /**
   * Brand facet
   *
   * @param dto
   * @param searchIds
   */
  async getBrandFacet(dto: GetProductsDto, searchIds?: string[]): Promise<{ facet: FacetOptionDto[]; timeMs: number }> {
    const start = performance.now();
    const key = this.facetCacheKey("brands", dto);
    let facet = await this.getCached<FacetOptionDto[]>(key);
    if (!facet) {
      const whereExcludingBrands = this.buildPrismaWhere(dto, "brands");
      const where: any = { ...whereExcludingBrands };
      if (dto.search && searchIds && searchIds.length) {
        where.AND = (where.AND || []).concat({ id: { in: searchIds } });
      }

      const grouped = await this.prisma.product.groupBy({
        by: ["brandId"],
        where,
        _count: { id: true },
        orderBy: { _count: { id: "desc" } },
      });

      const brandIds = grouped.map((g) => g.brandId);
      const brands = await this.prisma.brand.findMany({
        where: { id: { in: brandIds } },
      });
      const idToName = new Map(brands.map((b) => [b.id, b.name]));
      const selected = this.parseComma(dto.brands);
      facet = grouped.map((g) => {
        const name = idToName.get(g.brandId) || g.brandId;
        return {
          key: name,
          label: name,
          count: g._count.id,
          selected: selected.includes(name as never),
        };
      });

      await this.setCached<FacetOptionDto[]>(key, facet, this.FACET_TTL_SECONDS);
    }

    const timeMs = Math.round(performance.now() - start);
    return { facet, timeMs };
  }

  /**
   * Price facet
   *
   * @param dto
   * @param searchIds
   */
  async getPriceFacet(dto: GetProductsDto, searchIds?: string[]): Promise<{ facet: FacetOptionDto[]; timeMs: number }> {
    const start = performance.now();
    const key = this.facetCacheKey("price", dto);
    let facet = await this.getCached<FacetOptionDto[]>(key);
    if (!facet) {
      const whereExcludingPrice = this.buildPrismaWhere(dto, "price");
      const promises = PRICE_RANGES.map(async(r) => {
        const priceFilter: any = r.max !== null ? { gte: r.min, lt: r.max } : { gte: r.min };

        const where: any = { AND: [whereExcludingPrice, { price: priceFilter }] };
        if (dto.search && searchIds && searchIds.length) {
          where.AND.push({ id: { in: searchIds } });
        }

        const count = await this.prisma.product.count({ where });

        // selection marker
        const minFilter = dto.price_min ? parseFloat(dto.price_min) : null;
        const maxFilter = dto.price_max ? parseFloat(dto.price_max) : null;
        let selected = false;
        if (minFilter !== null && maxFilter !== null) {
          if (r.max !== null) {
            if (minFilter === r.min && maxFilter === r.max) selected = true;
          } else {
            if (minFilter >= r.min && (maxFilter >= r.min)) selected = true;
          }
        }

        return {
          key: r.key,
          label: r.label,
          count,
          selected,
        } as FacetOptionDto;
      });

      facet = await Promise.all(promises);
      await this.setCached<FacetOptionDto[]>(key, facet, this.FACET_TTL_SECONDS);
    }

    const timeMs = Math.round(performance.now() - start);
    return { facet, timeMs };
  }

  /**
   * Combined attribute facets (color/size/material/memory) using raw SQL.
   * Now uses FTS (via buildRawFilterClauses which inserts p.tsv @@ websearch_to_tsquery).
   *
   * @param dto
   */
  async getAllAttributeFacets(dto: GetProductsDto): Promise<{ facets: AttributeFacets; times: Record<string, number> }> {
    const start = performance.now();
    // Prepare individual cache keys
    const keys: Record<string, string> = {
      color: this.facetCacheKey("color", dto),
      size: this.facetCacheKey("size", dto),
      material: this.facetCacheKey("material", dto),
      memory: this.facetCacheKey("memory", dto),
    };

    const [cachedColor, cachedSize, cachedMaterial, cachedMemory] = await Promise.all([
      this.getCached<FacetOptionDto[]>(keys.color),
      this.getCached<FacetOptionDto[]>(keys.size),
      this.getCached<FacetOptionDto[]>(keys.material),
      this.getCached<FacetOptionDto[]>(keys.memory),
    ]);

    if (cachedColor && cachedSize && cachedMaterial && cachedMemory) {
      const totalAttributesMs = Math.round(performance.now() - start);
      return {
        facets: {
          color: cachedColor,
          size: cachedSize,
          material: cachedMaterial,
          memory: cachedMemory,
        },
        times: {
          colorMs: 0,
          sizeMs: 0,
          materialMs: 0,
          memoryMs: 0,
          totalAttributesMs,
        },
      };
    }

    // Need to fetch via combined query. Build four exclusion clauses
    const colorClause = this.buildRawFilterClauses(dto, "color");
    const sizeClause = this.buildRawFilterClauses(dto, "size");
    const materialClause = this.buildRawFilterClauses(dto, "material");
    const memoryClause = this.buildRawFilterClauses(dto, "memory");

    // Helper to shift placeholder numbering for combining
    const shiftPlaceholders = (clause: string, offset: number) =>
      clause.replace(/\$(\d+)/g, (_, num) => `$${parseInt(num, 10) + offset}`);

    // concat params with proper shifts
    const colorWhere = shiftPlaceholders(colorClause.whereClause, 0);
    const colorParams = [...colorClause.params];

    const sizeWhere = shiftPlaceholders(sizeClause.whereClause, colorParams.length);
    const sizeParams = [...sizeClause.params];

    const materialWhere = shiftPlaceholders(materialClause.whereClause, colorParams.length + sizeParams.length);
    const materialParams = [...materialClause.params];

    const memoryWhere = shiftPlaceholders(
      memoryClause.whereClause,
      colorParams.length + sizeParams.length + materialParams.length,
    );
    const memoryParams = [...memoryClause.params];

    const combinedParams = [...colorParams, ...sizeParams, ...materialParams, ...memoryParams];

    const combinedQuery = `
      WITH color_base AS (SELECT p.id, p.attributes ->> 'color' AS val
                          FROM "Product" p
                                 JOIN "Brand" b ON p."brandId" = b.id
                                 LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                                 LEFT JOIN "Category" c ON c.id = pc."categoryId"
                            ${colorWhere.replace(/c_filtered/g, "c")}
                            AND p.attributes ->> 'color' IS NOT NULL),
           size_base AS (SELECT p.id, p.attributes ->> 'size' AS val
                         FROM "Product" p
                                JOIN "Brand" b ON p."brandId" = b.id
                                LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                                LEFT JOIN "Category" c ON c.id = pc."categoryId"
                           ${sizeWhere.replace(/c_filtered/g, "c")}
                           AND p.attributes ->> 'size' IS NOT NULL),
           material_base AS (SELECT p.id, p.attributes ->> 'material' AS val
                             FROM "Product" p
                                    JOIN "Brand" b ON p."brandId" = b.id
                                    LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                                    LEFT JOIN "Category" c ON c.id = pc."categoryId"
                               ${materialWhere.replace(/c_filtered/g, "c")}
                               AND p.attributes ->> 'material' IS NOT NULL),
           memory_base AS (SELECT p.id, p.attributes ->> 'memory' AS val
                           FROM "Product" p
                                  JOIN "Brand" b ON p."brandId" = b.id
                                  LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                                  LEFT JOIN "Category" c ON c.id = pc."categoryId"
                             ${memoryWhere.replace(/c_filtered/g, "c")}
                             AND p.attributes ->> 'memory' IS NOT NULL)
      SELECT (SELECT json_agg(json_build_object('value', val, 'count', cnt))
              FROM (SELECT val, COUNT(DISTINCT id) AS cnt FROM color_base GROUP BY val ORDER BY cnt DESC) t)    AS color_facet,
             (SELECT json_agg(json_build_object('value', val, 'count', cnt))
              FROM (SELECT val, COUNT(DISTINCT id) AS cnt FROM size_base GROUP BY val ORDER BY cnt DESC) t)     AS size_facet,
             (SELECT json_agg(json_build_object('value', val, 'count', cnt))
              FROM (SELECT val, COUNT(DISTINCT id) AS cnt FROM material_base GROUP BY val ORDER BY cnt DESC) t) AS material_facet,
             (SELECT json_agg(json_build_object('value', val, 'count', cnt))
              FROM (SELECT val, COUNT(DISTINCT id) AS cnt FROM memory_base GROUP BY val ORDER BY cnt DESC) t)   AS memory_facet
    `;

    const raw = await this.prisma.$queryRawUnsafe<{
      color_facet: Array<{ value: string; count: number }> | null;
      size_facet: Array<{ value: string; count: number }> | null;
      material_facet: Array<{ value: string; count: number }> | null;
      memory_facet: Array<{ value: string; count: number }> | null;
    }[]>(combinedQuery, ...combinedParams);

    const row = raw[0] || {
      color_facet: [],
      size_facet: [],
      material_facet: [],
      memory_facet: [],
    };

    const buildFacet = (arr: Array<{ value: string; count: number }> | null, selectedRaw?: string) => {
      const selected = this.parseComma(selectedRaw);
      if (!arr) return [];
      return arr.map((r) => ({
        key: r.value,
        label: r.value,
        count: r.count,
        selected: selected.includes(r.value as never),
      }));
    };

    const colorFacet = buildFacet(row.color_facet, (dto as any).color);
    const sizeFacet = buildFacet(row.size_facet, (dto as any).size);
    const materialFacet = buildFacet(row.material_facet, (dto as any).material);
    const memoryFacet = buildFacet(row.memory_facet, (dto as any).memory);

    // Cache each individually
    await Promise.all([
      this.setCached(keys.color, colorFacet, this.FACET_TTL_SECONDS),
      this.setCached(keys.size, sizeFacet, this.FACET_TTL_SECONDS),
      this.setCached(keys.material, materialFacet, this.FACET_TTL_SECONDS),
      this.setCached(keys.memory, memoryFacet, this.FACET_TTL_SECONDS),
    ]);

    const totalAttributesMs = Math.round(performance.now() - start);
    return {
      facets: {
        color: colorFacet,
        size: sizeFacet,
        material: materialFacet,
        memory: memoryFacet
      },
      times: {
        colorMs: totalAttributesMs,
        sizeMs: totalAttributesMs,
        materialMs: totalAttributesMs,
        memoryMs: totalAttributesMs,
        totalAttributesMs,
      },
    };
  }

  // ------------------------
  // Public: products + facets
  // ------------------------
  /**
   * Core public method: products + all facets + timings
   * @param dto
   */
  async getProducts(dto: GetProductsDto) {
    const overallStart = performance.now();

    const page = dto.page && dto.page > 0 ? dto.page : 1;
    const pageSize = dto.pageSize && dto.pageSize > 0 ? dto.pageSize : 24;
    const skip = (page - 1) * pageSize;

    const whereNoSearch = this.buildPrismaWhere(dto, "search");
    const orderBy = this.buildOrder(dto);

    let total: number;
    let productsRaw: any[];

    const productStart = performance.now();

    if (dto.sort_by === "relevance" && dto.search) {
      // Relevance sort: rank by FTS within the filtered set
      // 1) Get candidate ids by Prisma (filters only, no search)
      const candidateIdsRows = await this.prisma.product.findMany({
        where: whereNoSearch,
        select: { id: true },
      });
      const candidateIds = candidateIdsRows.map((r) => r.id);

      // 2) Rank & paginate within the candidate ids
      const { ids: pageIds, total: rankTotal } = await this.ftsRankPageWithinSet(
        dto.search,
        candidateIds,
        skip,
        pageSize,
      );
      total = rankTotal;

      // 3) Fetch details for pageIds and preserve order
      if (pageIds.length) {
        const batch = await this.prisma.product.findMany({
          where: { id: { in: pageIds } },
          include: {
            brand: true,
            productCategories: { include: { category: true } },
          },
        });
        // order by rank (pageIds order)
        const byId = new Map(batch.map((b) => [b.id, b]));
        productsRaw = pageIds.map((id) => byId.get(id)).filter(Boolean) as any[];
      } else {
        productsRaw = [];
      }
    } else {
      // Non-relevance sort (or no search): inject search constraint via id IN (FTS ids)
      let whereCombined: any = { ...whereNoSearch };
      if (dto.search) {
        const searchIds = await this.ftsAllIdsForSearch(dto.search);
        if (searchIds.length === 0) {
          // quick exit
          productsRaw = [];
          total = 0;

          // still compute facets w/ empty set path below
          return await this.buildResult(dto, productsRaw, 0, page, pageSize, productStart, overallStart, []);
        }
        whereCombined.AND = (whereCombined.AND || []).concat({ id: { in: searchIds } });
      }

      [total, productsRaw] = await Promise.all([
        this.prisma.product.count({ where: whereCombined }),
        this.prisma.product.findMany({
          where: whereCombined,
          include: {
            brand: true,
            productCategories: {
              include: { category: true },
            },
          },
          orderBy,
          skip,
          take: pageSize,
        }),
      ]);
    }

    const products = productsRaw.map((p) => this.flattenProduct(p));
    const productsMs = Math.round(performance.now() - productStart);

    // Facets: supply FTS ids (search constraint only)
    // so facet counts reflect search + other filters (excluding the facet being computed)
    const searchIdsForFacets = dto.search ? await this.ftsAllIdsForSearch(dto.search) : [];

    const [
      { facet: categoryFacet, timeMs: categoriesMs },
      { facet: brandFacet, timeMs: brandsMs },
      { facet: priceFacet, timeMs: priceMs },
      attributeResult,
    ] = await Promise.all([
      this.getCategoryFacet(dto, searchIdsForFacets),
      this.getBrandFacet(dto, searchIdsForFacets),
      this.getPriceFacet(dto, searchIdsForFacets),
      this.getAllAttributeFacets(dto),
    ]);

    const { facets: attributeFacets, times: attributeTimes } = attributeResult;

    return {
      products,
      total,
      facets: {
        categories: categoryFacet,
        brands: brandFacet,
        priceRanges: priceFacet,
        color: attributeFacets.color,
        size: attributeFacets.size,
        material: attributeFacets.material,
        memory: attributeFacets.memory,
      },
      pagination: {
        page,
        pageSize,
      },
      metadata: {
        timings: {
          productsMs,
          categoriesMs,
          brandsMs,
          priceMs,
          colorMs: attributeTimes.colorMs,
          sizeMs: attributeTimes.sizeMs,
          materialMs: attributeTimes.materialMs,
          memoryMs: attributeTimes.memoryMs,
          totalMs: Math.round(performance.now() - overallStart),
        },
      },
    };
  }

  private async buildResult(
    dto: GetProductsDto,
    productsRaw: any[],
    total: number,
    page: number,
    pageSize: number,
    productStart: number,
    overallStart: number,
    searchIdsForFacets: string[],
  ) {
    const products = productsRaw.map((p) => this.flattenProduct(p));
    const productsMs = Math.round(performance.now() - productStart);

    const [
      { facet: categoryFacet, timeMs: categoriesMs },
      { facet: brandFacet, timeMs: brandsMs },
      { facet: priceFacet, timeMs: priceMs },
      attributeResult,
    ] = await Promise.all([
      this.getCategoryFacet(dto, searchIdsForFacets),
      this.getBrandFacet(dto, searchIdsForFacets),
      this.getPriceFacet(dto, searchIdsForFacets),
      this.getAllAttributeFacets(dto),
    ]);
    const { facets: attributeFacets, times: attributeTimes } = attributeResult;

    return {
      products,
      total,
      facets: {
        categories: categoryFacet,
        brands: brandFacet,
        priceRanges: priceFacet,
        color: attributeFacets.color,
        size: attributeFacets.size,
        material: attributeFacets.material,
        memory: attributeFacets.memory,
      },
      pagination: {
        page,
        pageSize
      },
      metadata: {
        timings: {
          productsMs,
          categoriesMs,
          brandsMs,
          priceMs,
          colorMs: attributeTimes.colorMs,
          sizeMs: attributeTimes.sizeMs,
          materialMs: attributeTimes.materialMs,
          memoryMs: attributeTimes.memoryMs,
          totalMs: Math.round(performance.now() - overallStart),
        },
      },
    };
  }

  // ------------------------
  // Single product
  // ------------------------
  /**
   * Single product fetch by ID
   * @param id
   */
  async getProductById(id: string): Promise<ProductDto | null> {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        brand: true,
        productCategories: {
          include: { category: true },
        },
      },
    });

    if (!product) return null;

    return this.flattenProduct(product);
  }
}
