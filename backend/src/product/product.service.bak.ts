import { Injectable } from "@nestjs/common";
import { PrismaService } from "@/prisma/prisma.service";
import { GetProductsDto } from "@/product/dto/get-products.dto";

interface FacetOption {
  key: string;
  label?: string;
  count: number;
  selected: boolean;
}

interface RawProductRow {
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl: string;
  brand: string;
  categories: any; // JSON array coming from json_agg
  attributes: any;
}

interface CountResult {
  total: string;
}

@Injectable()
export class ProductService {
  constructor(private prisma: PrismaService) {
  }

  private buildFilterClauses(dto: GetProductsDto, excludeFacet?: string) {
    const clauses: string[] = [];
    const params: any[] = [];
    let idx = 1;

    if(dto.search) {
      clauses.push(`(p.name ILIKE $${idx} OR p.description ILIKE $${idx})`);
      params.push(`%${dto.search}%`);
      idx++;
    }

    if(dto.brands && excludeFacet !== "brands") {
      const brands = dto.brands.split(",").map((b) => b.trim());
      clauses.push(`b.name IN (${brands.map(() => `$${idx}`).join(",")})`);
      brands.forEach((b) => {
        params.push(b);
        idx++;
      });
    }

    if(dto.categories && excludeFacet !== "categories") {
      const categories = dto.categories.split(",").map((c) => c.trim());
      clauses.push(`c_filtered.name IN (${categories.map(() => `$${idx}`).join(",")})`);
      categories.forEach((c) => {
        params.push(c);
        idx++;
      });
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
        const values = ((dto as any)[attr] as string).split(",").map((v: string) => v.trim());
        clauses.push(`(p.attributes ->> '${attr}') IN (${values.map(() => `$${idx}`).join(",")})`);
        values.forEach((v: string) => {
          params.push(v);
          idx++;
        });
      }
    }

    return {
      whereClause: clauses.length > 0 ? "WHERE " + clauses.join(" AND ") : "",
      params,
    };
  }

  private buildOrderClause(sort_by: string | undefined, sort_order: string | undefined): string {
    if(sort_by === "price") {
      return `ORDER BY p.price ${sort_order?.toUpperCase() || "ASC"}`;
    } else if(sort_by === "name") {
      return `ORDER BY p.name ${sort_order?.toUpperCase() || "ASC"}`;
    } else if(sort_by === "relevance") {
      return sort_order === "asc" ? `ORDER BY p.name ASC` : `ORDER BY p.name DESC`;
    }
    return "";
  }

  async getProducts(dto: GetProductsDto) {
    const page = dto.page || 1;
    const pageSize = dto.pageSize || 24;
    const offset = (page - 1) * pageSize;

    const {whereClause, params} = this.buildFilterClauses(dto);
    const orderClause = this.buildOrderClause(dto.sort_by, dto.sort_order);

    const productQuery = `
        SELECT p.id,
               p.name,
               p.description,
               p.price,
               p."imageUrl",
               b.name                                                                      AS brand,
               COALESCE(json_agg(DISTINCT c.name) FILTER (WHERE c.name IS NOT NULL), '[]') AS categories,
               p.attributes
        FROM "Product" p
                 JOIN "Brand" b ON p."brandId" = b.id
                 LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                 LEFT JOIN "Category" c ON c.id = pc."categoryId"
            ${whereClause ? whereClause.replace(/c_filtered/g, "c") : ""}
        GROUP BY p.id,
                 b.name
                     ${orderClause}
        LIMIT ${pageSize} OFFSET ${offset}
    `;

    const countQuery = `
        SELECT COUNT(DISTINCT p.id) AS total
        FROM "Product" p
                 JOIN "Brand" b ON p."brandId" = b.id
                 LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                 LEFT JOIN "Category" c ON c.id = pc."categoryId"
            ${whereClause ? whereClause.replace(/c_filtered/g, "c") : ""}
    `;

    const [productsRaw, totalRaw] = await Promise.all([
      this.prisma.$queryRawUnsafe<RawProductRow[]>(productQuery, ...params),
      this.prisma.$queryRawUnsafe<CountResult[]>(countQuery, ...params),
    ]);

    // Normalize products: ensure categories is array
    const products = (productsRaw || []).map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      price: p.price,
      imageUrl: p.imageUrl,
      brand: p.brand,
      categories: Array.isArray(p.categories)
        ? p.categories
        : JSON.parse(typeof p.categories === "string" ? p.categories : "[]"),
      attributes: p.attributes,
    }));

    const total = parseInt(totalRaw[0]?.total || "0", 10);

    const categoryFacet = await this.computeCategoryFacet(dto);
    const brandFacet = await this.computeBrandFacet(dto);
    const priceFacet = await this.computePriceFacet(dto);
    const colorFacet = await this.computeAttributeFacet(dto, "color");
    const sizeFacet = await this.computeAttributeFacet(dto, "size");
    const materialFacet = await this.computeAttributeFacet(dto, "material");
    const memoryFacet = await this.computeAttributeFacet(dto, "memory");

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

  private async computeCategoryFacet(dto: GetProductsDto): Promise<FacetOption[]> {
    const {whereClause, params} = this.buildFilterClauses(dto, "categories");
    const query = `
        SELECT c.name, COUNT(DISTINCT p.id) AS count
        FROM "Product" p
                 JOIN "Brand" b ON p."brandId" = b.id
                 LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                 LEFT JOIN "Category" c ON c.id = pc."categoryId"
            ${whereClause ? whereClause.replace(/c_filtered/g, "c") : ""}
        GROUP BY c.name
        ORDER BY count DESC
    `;
    const raw = await this.prisma.$queryRawUnsafe<{ name: string; count: string }[]>(query, ...params);
    const selected = dto.categories ? dto.categories.split(",").map((s) => s.trim()) : [];
    return raw.map((r) => ({
      key: r.name,
      label: r.name,
      count: parseInt(r.count, 10),
      selected: selected.includes(r.name),
    }));
  }

  private async computeBrandFacet(dto: GetProductsDto): Promise<FacetOption[]> {
    const {whereClause, params} = this.buildFilterClauses(dto, "brands");
    const query = `
        SELECT b.name, COUNT(DISTINCT p.id) AS count
        FROM "Product" p
                 JOIN "Brand" b ON p."brandId" = b.id
                 LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                 LEFT JOIN "Category" c ON c.id = pc."categoryId"
            ${whereClause ? whereClause.replace(/c_filtered/g, "c") : ""}
        GROUP BY b.name
        ORDER BY count DESC
    `;
    const raw = await this.prisma.$queryRawUnsafe<{ name: string; count: string }[]>(query, ...params);
    const selected = dto.brands ? dto.brands.split(",").map((s) => s.trim()) : [];
    return raw.map((r) => ({
      key: r.name,
      label: r.name,
      count: parseInt(r.count, 10),
      selected: selected.includes(r.name),
    }));
  }

  private async computePriceFacet(dto: GetProductsDto): Promise<FacetOption[]> {
    const ranges = [
      {key: "0-50", label: "$0 - $50", min: 0, max: 50},
      {key: "50-150", label: "$50 - $150", min: 50, max: 150},
      {key: "150-500", label: "$150 - $500", min: 150, max: 500},
      {key: "500+", label: "Above $500", min: 500, max: null},
    ];

    const facets: FacetOption[] = [];
    for(const r of ranges) {
      const {whereClause, params} = this.buildFilterClauses(dto, "price");
      let extraCond = "";
      const p = [...params];
      if(r.max !== null) {
        extraCond = ` AND p.price >= $${p.length + 1} AND p.price < $${p.length + 2}`;
        p.push(r.min);
        p.push(r.max);
      } else {
        extraCond = ` AND p.price >= $${p.length + 1}`;
        p.push(r.min);
      }

      const query = `
          SELECT COUNT(DISTINCT p.id) AS count
          FROM "Product" p
                   JOIN "Brand" b ON p."brandId" = b.id
                   LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                   LEFT JOIN "Category" c ON c.id = pc."categoryId"
              ${whereClause ? whereClause.replace(/c_filtered/g, "c") : ""}
                  ${extraCond}
      `;
      const raw = await this.prisma.$queryRawUnsafe<{ count: string }[]>(query, ...p);
      const count = parseInt(raw[0]?.count || "0", 10);

      let selected = false;
      const minFilter = dto.price_min ? parseFloat(dto.price_min) : null;
      const maxFilter = dto.price_max ? parseFloat(dto.price_max) : null;
      if(minFilter !== null && maxFilter !== null) {
        if(r.max !== null) {
          if(minFilter === r.min && maxFilter === r.max) selected = true;
        } else {
          if(minFilter >= r.min && (maxFilter === null || maxFilter >= r.min)) selected = true;
        }
      }
      facets.push({
        key: r.key,
        label: r.label,
        count,
        selected,
      });
    }

    return facets;
  }

  private async computeAttributeFacet(dto: GetProductsDto, attribute: string): Promise<FacetOption[]> {
    const {whereClause, params} = this.buildFilterClauses(dto, attribute);
    const query = `
        SELECT DISTINCT (p.attributes ->> '${attribute}') AS value, COUNT(DISTINCT p.id) AS count
        FROM "Product" p
                 JOIN "Brand" b ON p."brandId" = b.id
                 LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                 LEFT JOIN "Category" c ON c.id = pc."categoryId"
            ${whereClause ? whereClause.replace(/c_filtered/g, "c") : ""}
            AND p.attributes ->> '${attribute}' IS NOT NULL
        GROUP BY value
        ORDER BY count DESC
    `;
    const raw = await this.prisma.$queryRawUnsafe<{ value: string; count: string }[]>(query, ...params);
    const selectedVal = (dto as any)[attribute]
      ? ((dto as any)[attribute] as string).split(",").map((s: string) => s.trim())
      : [];
    return raw.map((r) => ({
      key: r.value,
      label: r.value,
      count: parseInt(r.count, 10),
      selected: selectedVal.includes(r.value),
    }));
  }

  async getProductById(id: string) {
    const query = `
        SELECT p.id,
               p.name,
               p.description,
               p.price,
               p."imageUrl",
               b.name                                                                      AS brand,
               COALESCE(json_agg(DISTINCT c.name) FILTER (WHERE c.name IS NOT NULL), '[]') AS categories,
               p.attributes
        FROM "Product" p
                 JOIN "Brand" b ON p."brandId" = b.id
                 LEFT JOIN "ProductCategory" pc ON p.id = pc."productId"
                 LEFT JOIN "Category" c ON c.id = pc."categoryId"
        WHERE p.id = $1
        GROUP BY p.id, b.name
        LIMIT 1
    `;
    const result = await this.prisma.$queryRawUnsafe<RawProductRow[]>(query, id);
    if(!result || result.length === 0) return null;
    const p = result[0];
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      price: p.price,
      imageUrl: p.imageUrl,
      brand: p.brand,
      categories: Array.isArray(p.categories)
        ? p.categories
        : JSON.parse(typeof p.categories === "string" ? p.categories : "[]"),
      attributes: p.attributes,
    };
  }
}
