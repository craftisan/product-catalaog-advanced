import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "@/prisma/prisma.service";
import { GetProductsDto } from "@/product/dto/get-products.dto";
import Redis from "ioredis";
import { performance } from "perf_hooks";
import { FacetOptionDto, ProductDto } from "@/product/dto/response.dto";

const PRICE_RANGES = [
  {key: "0-50", label: "$0 - $50", min: 0, max: 50},
  {key: "50-150", label: "$50 - $150", min: 50, max: 150},
  {key: "150-500", label: "$150 - $500", min: 150, max: 500},
  {key: "500+", label: "Above $500", min: 500, max: null},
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
  // fallback in-memory cache if Redis fails (structure: key -> { value, expiresAt })
  private fallbackCache = new Map<string, CacheEntry>();
  private readonly FACET_TTL_SECONDS = 30;
  private readonly logger = new Logger(ProductService.name);
  private redis: Redis;

  /**
   * @param prisma
   */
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
    if(!str) return [];
    return str
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  /**
   * Build Prisma-style filter object;
   * excludeFacet removes that facet from filtering
   *
   * @param dto
   * @param excludeFacet
   * @private
   */
  private buildPrismaWhere(dto: GetProductsDto, excludeFacet?: string): any {
    const andClauses: any[] = [];

    if(dto.search && excludeFacet !== "search") {
      andClauses.push({
        OR: [
          {name: {contains: dto.search, mode: "insensitive"}},
          {description: {contains: dto.search, mode: "insensitive"}},
        ],
      });
    }

    if(dto.brands && excludeFacet !== "brands") {
      const brands = this.parseComma(dto.brands);
      if(brands.length) {
        andClauses.push({
          brand: {
            name: {in: brands, mode: "insensitive"},
          },
        });
      }
    }

    if(dto.categories && excludeFacet !== "categories") {
      const categories = this.parseComma(dto.categories);
      if(categories.length) {
        andClauses.push({
          productCategories: {
            some: {
              category: {
                name: {in: categories, mode: "insensitive"},
              },
            },
          },
        });
      }
    }

    if(dto.price_min && excludeFacet !== "price") {
      const min = parseFloat(dto.price_min);
      if(!Number.isNaN(min)) {
        andClauses.push({
          price: {gte: min},
        });
      }
    }

    if(dto.price_max && excludeFacet !== "price") {
      const max = parseFloat(dto.price_max);
      if(!Number.isNaN(max)) {
        andClauses.push({
          price: {lte: max},
        });
      }
    }

    const attributeFields = ["color", "size", "material", "memory"];
    for(const attr of attributeFields) {
      if((dto as any)[attr] && excludeFacet !== attr) {
        const values = this.parseComma((dto as any)[attr]);
        if(values.length) {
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

    if(andClauses.length) {
      return {AND: andClauses};
    }
    return {};
  }

  /**
   * Build prisma-style sort object
   *
   * @param dto
   * @private
   */
  private buildOrder(dto: GetProductsDto): any[] {
    if(dto.sort_by === "price") {
      return [{price: dto.sort_order}];
    } else if(dto.sort_by === "name") {
      return [{name: dto.sort_order}];
    } else if(dto.sort_by === "relevance") {
      return [{name: dto.sort_order}];
    }
    return [{name: "asc"}];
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
    if(facet === "brands") delete normalized.brands;
    if(facet === "categories") delete normalized.categories;
    if(facet === "price") {
      delete normalized.price_min;
      delete normalized.price_max;
    }
    if(facet === "color") delete normalized.color;
    if(facet === "size") delete normalized.size;
    if(facet === "material") delete normalized.material;
    if(facet === "memory") delete normalized.memory;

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
      if(raw) {
        return JSON.parse(raw) as FacetOptionDto[];
      }
    } catch(e) {
      // fallback to in-memory
      const entry = this.fallbackCache.get(key);
      if(entry && entry.expiresAt > Date.now()) {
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
    } catch(e) {
      this.fallbackCache.set(key, {
        value,
        expiresAt: Date.now() + ttlSeconds * 1000,
      });
    }
  }

  /**
   * Category facet (with caching and instrumentation)
   * @param dto
   */
  async getCategoryFacet(dto: GetProductsDto): Promise<{ facet: FacetOptionDto[]; timeMs: number }> {
    const start = performance.now();
    const key = this.facetCacheKey("categories", dto);
    let facet = await this.getCached<FacetOptionDto[]>(key);
    if(!facet) {
      const whereExcludingCategories = this.buildPrismaWhere(dto, "categories");

      const grouped = await this.prisma.productCategory.groupBy({
        by: ["categoryId"],
        where: {
          product: whereExcludingCategories,
        },
        _count: {
          productId: true,
        },
        orderBy: {
          _count: {
            productId: "desc",
          },
        },
      });

      const categoryIds = grouped.map((g) => g.categoryId);
      const categories = await this.prisma.category.findMany({
        where: {id: {in: categoryIds}},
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
    return {facet, timeMs};
  }

  /**
   * Brand facet
   * @param dto
   */
  async getBrandFacet(dto: GetProductsDto): Promise<{ facet: FacetOptionDto[]; timeMs: number }> {
    const start = performance.now();
    const key = this.facetCacheKey("brands", dto);
    let facet = await this.getCached<FacetOptionDto[]>(key);
    if(!facet) {
      const whereExcludingBrands = this.buildPrismaWhere(dto, "brands");

      const grouped = await this.prisma.product.groupBy({
        by: ["brandId"],
        where: whereExcludingBrands,
        _count: {
          id: true,
        },
        orderBy: {
          _count: {
            id: "desc",
          },
        },
      });

      const brandIds = grouped.map((g) => g.brandId);
      const brands = await this.prisma.brand.findMany({
        where: {id: {in: brandIds}},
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
    return {facet, timeMs};
  }

  /**
   * Price facet
   * @param dto
   */
  async getPriceFacet(dto: GetProductsDto): Promise<{ facet: FacetOptionDto[]; timeMs: number }> {
    const start = performance.now();
    const key = this.facetCacheKey("price", dto);
    let facet = await this.getCached<FacetOptionDto[]>(key);
    if(!facet) {
      const whereExcludingPrice = this.buildPrismaWhere(dto, "price");
      const promises = PRICE_RANGES.map(async(r) => {
        const priceFilter: any = {};
        if(r.max !== null) {
          priceFilter.gte = r.min;
          priceFilter.lt = r.max;
        } else {
          priceFilter.gte = r.min;
        }

        const count = await this.prisma.product.count({
          where: {
            AND: [whereExcludingPrice, {price: priceFilter}],
          },
        });

        const minFilter = dto.price_min ? parseFloat(dto.price_min) : null;
        const maxFilter = dto.price_max ? parseFloat(dto.price_max) : null;
        let selected = false;
        if(minFilter !== null && maxFilter !== null) {
          if(r.max !== null) {
            if(minFilter === r.min && maxFilter === r.max) selected = true;
          } else {
            if(minFilter >= r.min && (maxFilter === null || maxFilter >= r.min)) selected = true;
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
    return {facet, timeMs};
  }

  /**
   * Helper to build the raw filter clause for an attribute facet with exclusion
   * @param dto
   * @param excludeFacet
   * @private
   */
  private buildRawFilterClauses(dto: GetProductsDto, excludeFacet?: string): { whereClause: string; params: any[] } {
    const clauses: string[] = [];
    const params: any[] = [];
    let idx = 1;

    if(dto.search && excludeFacet !== "search") {
      clauses.push(`(p.name ILIKE $${idx} OR p.description ILIKE $${idx})`);
      params.push(`%${dto.search}%`);
      idx++;
    }

    if(dto.brands && excludeFacet !== "brands") {
      const brands = this.parseComma(dto.brands);
      if(brands.length) {
        clauses.push(`b.name IN (${brands.map(() => `$${idx}`).join(",")})`);
        brands.forEach((b) => {
          params.push(b);
          idx++;
        });
      }
    }

    if(dto.categories && excludeFacet !== "categories") {
      const categories = this.parseComma(dto.categories);
      if(categories.length) {
        clauses.push(`c_filtered.name IN (${categories.map(() => `$${idx}`).join(",")})`);
        categories.forEach((c) => {
          params.push(c);
          idx++;
        });
      }
    }

    if(dto.price_min && excludeFacet !== "price") {
      clauses.push(`p.price >= $${idx}`);
      params.push(parseFloat(dto.price_min));
      idx++;
    }
    if(dto.price_max && excludeFacet !== "price") {
      clauses.push(`p.price <= $${idx}`);
      params.push(parseFloat(dto.price_max));
      idx++;
    }

    const attributeFields = ["color", "size", "material", "memory"];
    for(const attr of attributeFields) {
      if((dto as any)[attr] && excludeFacet !== attr) {
        const values = this.parseComma((dto as any)[attr]);
        if(values.length) {
          clauses.push(`(p.attributes ->> '${attr}') IN (${values.map(() => `$${idx}`).join(",")})`);
          values.forEach((v) => {
            params.push(v);
            idx++;
          });
        }
      }
    }

    return {
      whereClause: clauses.length ? "WHERE " + clauses.join(" AND ") : "",
      params,
    };
  }

  /**
   * Batched attribute facets (color, size, material, memory) in one combined SQL call, with caching and timings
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

    // Attempt to get all four from cache
    const cachedColor = await this.getCached<FacetOptionDto[]>(keys.color);
    const cachedSize = await this.getCached<FacetOptionDto[]>(keys.size);
    const cachedMaterial = await this.getCached<FacetOptionDto[]>(keys.material);
    const cachedMemory = await this.getCached<FacetOptionDto[]>(keys.memory);

    if(cachedColor && cachedSize && cachedMaterial && cachedMemory) {
      const times = {
        colorMs: 0,
        sizeMs: 0,
        materialMs: 0,
        memoryMs: 0,
        totalAttributesMs: Math.round(performance.now() - start),
      };
      return {
        facets: {
          color: cachedColor,
          size: cachedSize,
          material: cachedMaterial,
          memory: cachedMemory,
        },
        times,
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

    // Build combined SQL with CTEs
    let paramCursor = 0;
    const colorWhere = shiftPlaceholders(colorClause.whereClause, 0);
    const colorParams = [...colorClause.params];
    paramCursor += colorParams.length;

    const sizeWhere = shiftPlaceholders(sizeClause.whereClause, colorParams.length);
    const sizeParams = [...sizeClause.params];
    paramCursor += sizeParams.length;

    const materialWhere = shiftPlaceholders(materialClause.whereClause, colorParams.length + sizeParams.length);
    const materialParams = [...materialClause.params];
    paramCursor += materialParams.length;

    const memoryWhere = shiftPlaceholders(memoryClause.whereClause, colorParams.length + sizeParams.length + materialParams.length);
    const memoryParams = [...memoryClause.params];

    const combinedParams = [...colorParams, ...sizeParams, ...materialParams, ...memoryParams];

    /* language=PostgreSQL */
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

    const raw: Array<{
      color_facet: Array<{ value: string; count: number }> | null;
      size_facet: Array<{ value: string; count: number }> | null;
      material_facet: Array<{ value: string; count: number }> | null;
      memory_facet: Array<{ value: string; count: number }> | null;
    }> = await this.prisma.$queryRawUnsafe(combinedQuery, ...combinedParams);

    const row = raw[0] || {
      color_facet: [],
      size_facet: [],
      material_facet: [],
      memory_facet: [],
    };

    // Build each facet, marking selections
    const buildFacetFromRaw = (rawArr: Array<{ value: string; count: number }> | null, selectedRaw?: string) => {
      const selected = this.parseComma(selectedRaw);
      if(!rawArr) return [];
      return rawArr.map((r) => ({
        key: r.value,
        label: r.value,
        count: r.count,
        selected: selected.includes(r.value as never),
      }));
    };

    const colorFacet = buildFacetFromRaw(row.color_facet, (dto as any).color);
    const sizeFacet = buildFacetFromRaw(row.size_facet, (dto as any).size);
    const materialFacet = buildFacetFromRaw(row.material_facet, (dto as any).material);
    const memoryFacet = buildFacetFromRaw(row.memory_facet, (dto as any).memory);

    // Cache each individually
    await Promise.all([
      this.setCached(keys.color, colorFacet, this.FACET_TTL_SECONDS),
      this.setCached(keys.size, sizeFacet, this.FACET_TTL_SECONDS),
      this.setCached(keys.material, materialFacet, this.FACET_TTL_SECONDS),
      this.setCached(keys.memory, memoryFacet, this.FACET_TTL_SECONDS),
    ]);

    const totalAttributesMs = Math.round(performance.now() - start);
    const times = {
      colorMs: totalAttributesMs,
      sizeMs: totalAttributesMs,
      materialMs: totalAttributesMs,
      memoryMs: totalAttributesMs,
      totalAttributesMs,
    };

    return {
      facets: {
        color: colorFacet,
        size: sizeFacet,
        material: materialFacet,
        memory: memoryFacet,
      },
      times,
    };
  }

  /**
   * Core public method: products + all facets + timings
   * @param dto
   */
  async getProducts(dto: GetProductsDto) {
    const overallStart = performance.now();

    const page = dto.page && dto.page > 0 ? dto.page : 1;
    const pageSize = dto.pageSize && dto.pageSize > 0 ? dto.pageSize : 24;
    const skip = (page - 1) * pageSize;

    const mainWhere = this.buildPrismaWhere(dto);
    const orderBy = this.buildOrder(dto);

    const productStart = performance.now();
    const [total, productsRaw] = await Promise.all([
      this.prisma.product.count({where: mainWhere}),
      this.prisma.product.findMany({
        where: mainWhere,
        include: {
          brand: true,
          productCategories: {
            include: {category: true},
          },
        },
        orderBy,
        skip,
        take: pageSize,
      }),
    ]);
    const products = productsRaw.map((p) => this.flattenProduct(p));
    const productsMs = Math.round(performance.now() - productStart);

    // Facets with timing
    const [
      {facet: categoryFacet, timeMs: categoriesMs},
      {facet: brandFacet, timeMs: brandsMs},
      {facet: priceFacet, timeMs: priceMs},
      attributeResult,
    ] = await Promise.all([
      this.getCategoryFacet(dto),
      this.getBrandFacet(dto),
      this.getPriceFacet(dto),
      this.getAllAttributeFacets(dto),
    ]);

    const {facets: attributeFacets, times: attributeTimes} = attributeResult;

    const result = {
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

    return result;
  }

  /**
   * Single product fetch by ID
   * @param id
   */
  async getProductById(id: string): Promise<ProductDto | null> {
    const product = await this.prisma.product.findUnique({
      where: {id},
      include: {
        brand: true,
        productCategories: {
          include: {category: true},
        },
      },
    });
    if(!product) return null;
    return this.flattenProduct(product);
  }
}
