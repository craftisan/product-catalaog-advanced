import { Injectable } from "@nestjs/common";
import { PrismaService } from "@/prisma/prisma.service";
import { GetProductsDto } from "@/product/dto/get-products.dto";

interface FacetOption {
  key: string;
  label?: string;
  count: number;
  selected: boolean;
}

interface ProductOutput {
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl: string;
  brand: string;
  categories: string[];
  attributes: Record<string, any>;
}

const PRICE_RANGES = [
  { key: "0-50", label: "$0 - $50", min: 0, max: 50 },
  { key: "50-150", label: "$50 - $150", min: 50, max: 150 },
  { key: "150-500", label: "$150 - $500", min: 150, max: 500 },
  { key: "500+", label: "Above $500", min: 500, max: null },
];

type FacetName = "categories" | "brands" | "price" | "color" | "size" | "material" | "memory";

interface CacheEntry {
  value: FacetOption[];
  expiresAt: number;
}

@Injectable()
export class ProductService {
  private facetCache = new Map<string, CacheEntry>();
  private readonly FACET_CACHE_TTL_MS = 30 * 1000; // 30 seconds

  constructor(private prisma: PrismaService) {}

  /** Utility to parse comma separated query parameters */
  private parseComma(str?: string): string[] {
    if (!str) return [];
    return str
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  /** Build Prisma-style filter object; excludeFacet removes that facet from filtering */
  private buildPrismaWhere(dto: GetProductsDto, excludeFacet?: string): any {
    const andClauses: any[] = [];

    if (dto.search && excludeFacet !== "search") {
      andClauses.push({
        OR: [
          { name: { contains: dto.search, mode: "insensitive" } },
          { description: { contains: dto.search, mode: "insensitive" } },
        ],
      });
    }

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
      if (!isNaN(min)) {
        andClauses.push({
          price: { gte: min },
        });
      }
    }
    if (dto.price_max && excludeFacet !== "price") {
      const max = parseFloat(dto.price_max);
      if (!isNaN(max)) {
        andClauses.push({
          price: { lte: max },
        });
      }
    }

    const attributeFields = ["color", "size", "material", "memory"];
    for (const attr of attributeFields) {
      if ((dto as any)[attr] && excludeFacet !== attr) {
        const values = this.parseComma((dto as any)[attr]);
        if (values.length) {
          andClauses.push({
            OR: values.map((v) => ({
              attributes: {
                path: [attr],
                equals: v,
              },
            })),
          });
        }
      }
    }

    if (andClauses.length) {
      return { AND: andClauses };
    }
    return {};
  }

  /** Build sorting array for Prisma */
  private buildOrder(dto: GetProductsDto): any[] {
    if (dto.sort_by === "price") {
      return [{ price: dto.sort_order }];
    } else if (dto.sort_by === "name") {
      return [{ name: dto.sort_order }];
    } else if (dto.sort_by === "relevance") {
      // Fallback to name sorting; true relevance would need full-text ranking
      return [{ name: dto.sort_order }];
    }
    return [{ name: "asc" }];
  }

  /** Flatten Prisma product including relations into output shape */
  private flattenProduct(p: any): ProductOutput {
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      price: p.price,
      imageUrl: p.imageUrl,
      brand: p.brand?.name || "",
      categories: (p.productCategories || [])
        .map((pc: any) => pc.category?.name)
        .filter(Boolean),
      attributes: p.attributes || {},
    };
  }

  /** Compose a cache key for a facet; excludes the facet itself from filter context */
  private facetCacheKey(facet: FacetName, dto: GetProductsDto): string {
    // Clone relevant fields
    const base: any = {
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
    // Remove the facet being computed so the key reflects the exclusion logic
    if (facet === "brands") delete base.brands;
    if (facet === "categories") delete base.categories;
    if (facet === "price") {
      delete base.price_min;
      delete base.price_max;
    }
    if (facet === "color") delete base.color;
    if (facet === "size") delete base.size;
    if (facet === "material") delete base.material;
    if (facet === "memory") delete base.memory;

    // Selected values remain for marking selected later
    const selectedPart: any = {
      selected: {
        brands: this.parseComma(dto.brands),
        categories: this.parseComma(dto.categories),
        color: this.parseComma((dto as any).color),
        size: this.parseComma((dto as any).size),
        material: this.parseComma((dto as any).material),
        memory: this.parseComma((dto as any).memory),
        price_min: dto.price_min,
        price_max: dto.price_max,
      },
    };

    return `${facet}|${JSON.stringify(base)}|${JSON.stringify(selectedPart)}`;
  }

  /** Retrieve category facet with caching */
  private async getCategoryFacet(dto: GetProductsDto): Promise<FacetOption[]> {
    const cacheKey = this.facetCacheKey("categories", dto);
    const now = Date.now();
    const cached = this.facetCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    // Build filter excluding categories
    const whereExcludingCategories = this.buildPrismaWhere(dto, "categories");

    // Group by categoryId via explicit join model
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
      where: { id: { in: categoryIds } },
    });
    const idToName = new Map(categories.map((c) => [c.id, c.name]));

    const selected = this.parseComma(dto.categories);
    const facet: FacetOption[] = grouped.map((g) => {
      const name = idToName.get(g.categoryId) || g.categoryId;
      return {
        key: name,
        label: name,
        count: g._count.productId,
        selected: selected.includes(name),
      };
    });

    this.facetCache.set(cacheKey, {
      value: facet,
      expiresAt: now + this.FACET_CACHE_TTL_MS,
    });

    return facet;
  }

  /** Retrieve brand facet with caching */
  private async getBrandFacet(dto: GetProductsDto): Promise<FacetOption[]> {
    const cacheKey = this.facetCacheKey("brands", dto);
    const now = Date.now();
    const cached = this.facetCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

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
    // fetch brand names
    const brands = await this.prisma.brand.findMany({
      where: { id: { in: brandIds } },
    });
    const idToName = new Map(brands.map((b) => [b.id, b.name]));

    const selected = this.parseComma(dto.brands);
    const facet: FacetOption[] = grouped.map((g) => {
      const name = idToName.get(g.brandId) || g.brandId;
      return {
        key: name,
        label: name,
        count: g._count.id,
        selected: selected.includes(name),
      };
    });

    this.facetCache.set(cacheKey, {
      value: facet,
      expiresAt: now + this.FACET_CACHE_TTL_MS,
    });

    return facet;
  }

  /** Retrieve price facet with caching */
  private async getPriceFacet(dto: GetProductsDto): Promise<FacetOption[]> {
    const cacheKey = this.facetCacheKey("price", dto);
    const now = Date.now();
    const cached = this.facetCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const whereExcludingPrice = this.buildPrismaWhere(dto, "price");
    const promises = PRICE_RANGES.map(async (r) => {
      const priceFilter: any = {};
      if (r.max !== null) {
        priceFilter.gte = r.min;
        priceFilter.lt = r.max;
      } else {
        priceFilter.gte = r.min;
      }

      const count = await this.prisma.product.count({
        where: {
          AND: [
            whereExcludingPrice,
            {
              price: priceFilter,
            },
          ],
        },
      });

      // determine selected
      const minFilter = dto.price_min ? parseFloat(dto.price_min) : null;
      const maxFilter = dto.price_max ? parseFloat(dto.price_max) : null;
      let selected = false;
      if (minFilter !== null && maxFilter !== null) {
        if (r.max !== null) {
          if (minFilter === r.min && maxFilter === r.max) selected = true;
        } else {
          if (minFilter >= r.min && (maxFilter === null || maxFilter >= r.min))
            selected = true;
        }
      }

      return {
        key: r.key,
        label: r.label,
        count,
        selected,
      } as FacetOption;
    });

    const facets = await Promise.all(promises);

    this.facetCache.set(cacheKey, {
      value: facets,
      expiresAt: now + this.FACET_CACHE_TTL_MS,
    });

    return facets;
  }

  /** Helper to build raw SQL filter clauses (for attribute facets) */
  private buildRawFilterClauses(dto: GetProductsDto, excludeFacet?: string) {
    const clauses: string[] = [];
    const params: any[] = [];
    let idx = 1;

    if (dto.search && excludeFacet !== "search") {
      clauses.push(`(p.name ILIKE $${idx} OR p.description ILIKE $${idx})`);
      params.push(`%${dto.search}%`);
      idx++;
    }

    if (dto.brands && excludeFacet !== "brands") {
      const brands = this.parseComma(dto.brands);
      if (brands.length) {
        clauses.push(`b.name IN (${brands.map(() => `$${idx}`).join(",")})`);
        brands.forEach((b) => {
          params.push(b);
          idx++;
        });
      }
    }

    if (dto.categories && excludeFacet !== "categories") {
      const categories = this.parseComma(dto.categories);
      if (categories.length) {
        clauses.push(`c_filtered.name IN (${categories.map(() => `$${idx}`).join(",")})`);
        categories.forEach((c) => {
          params.push(c);
          idx++;
        });
      }
    }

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

    const attributeFields = ["color", "size", "material", "memory"];
    for (const attr of attributeFields) {
      if ((dto as any)[attr] && excludeFacet !== attr) {
        const values = this.parseComma((dto as any)[attr]);
        if (values.length) {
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

  /** Retrieve attribute facet (color/size/material/memory) with caching; uses raw SQL for grouping */
  private async getAttributeFacet(dto: GetProductsDto, attribute: string): Promise<FacetOption[]> {
    const facetName = attribute as FacetName;
    const cacheKey = this.facetCacheKey(facetName, dto);
    const now = Date.now();
    const cached = this.facetCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const { whereClause, params } = this.buildRawFilterClauses(dto, attribute);

    /* language=PostgreSQL */
    const query = `
      SELECT (p.attributes ->> '${attribute}') AS value, COUNT(DISTINCT p.id) AS count
      FROM "Product" p
      JOIN "Brand" b ON p."brandId" = b.id
      LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
      LEFT JOIN "Category" c ON c.id = pc."categoryId"
      ${whereClause ? whereClause.replace(/c_filtered/g, "c") : ""}
      AND p.attributes ->> '${attribute}' IS NOT NULL
      GROUP BY value
      ORDER BY count DESC
    `;

    const raw: Array<{ value: string; count: string }> = await this.prisma.$queryRawUnsafe(query, ...params);
    const selectedRaw = (dto as any)[attribute];
    const selected = this.parseComma(selectedRaw);

    const facet = raw.map((r) => ({
      key: r.value,
      label: r.value,
      count: parseInt(r.count, 10),
      selected: selected.includes(r.value),
    }));

    this.facetCache.set(cacheKey, {
      value: facet,
      expiresAt: now + this.FACET_CACHE_TTL_MS,
    });

    return facet;
  }

  /** Public method to retrieve products + facets */
  async getProducts(dto: GetProductsDto) {
    const page = dto.page && dto.page > 0 ? dto.page : 1;
    const pageSize = dto.pageSize && dto.pageSize > 0 ? dto.pageSize : 24;
    const skip = (page - 1) * pageSize;

    // Main product filters and ordering
    const mainWhere = this.buildPrismaWhere(dto);
    const orderBy = this.buildOrder(dto);

    // Fetch product list + total
    const [total, productsRaw] = await Promise.all([
      this.prisma.product.count({ where: mainWhere }),
      this.prisma.product.findMany({
        where: mainWhere,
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

    const products = productsRaw.map((p) => this.flattenProduct(p));

    // Compute facets in parallel
    const [
      categoryFacet,
      brandFacet,
      priceFacet,
      colorFacet,
      sizeFacet,
      materialFacet,
      memoryFacet,
    ] = await Promise.all([
      this.getCategoryFacet(dto),
      this.getBrandFacet(dto),
      this.getPriceFacet(dto),
      this.getAttributeFacet(dto, "color"),
      this.getAttributeFacet(dto, "size"),
      this.getAttributeFacet(dto, "material"),
      this.getAttributeFacet(dto, "memory"),
    ]);

    return {
      products,
      total,
      facets: {
        categories: categoryFacet,
        brands: brandFacet,
        priceRanges: priceFacet,
        color: colorFacet,
        size: sizeFacet,
        material: materialFacet,
        memory: memoryFacet,
      },
      pagination: {
        page,
        pageSize,
      },
    };
  }

  /** Fetch a single product by ID */
  async getProductById(id: string) {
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
