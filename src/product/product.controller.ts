import { Controller, Get, HttpException, HttpStatus, Logger, Param, ParseUUIDPipe, Query, Req, Res, } from "@nestjs/common";
import { ProductService } from "./product.service";
import { GetProductsDto } from "./dto/get-products.dto";
import { plainToInstance } from "class-transformer";
import { validateOrReject } from "class-validator";
import crypto from "crypto";
import type { Request, Response } from "express";
import Redis from "ioredis";
import { ProductDetailResponseDto, ProductsResponseDto } from "@/product/dto/response.dto";

@Controller("products")
export class ProductController {
  private readonly logger = new Logger(ProductController.name);
  private redis: Redis;

  /**
   * @param productService
   */
  constructor(private readonly productService: ProductService) {
    // initialize Redis (point at your REDIS_URL or default localhost)
    this.redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379");
    this.redis.on("error", (err) => {
      this.logger.warn("Redis connection error, request cache disabled: " + err.message);
    });
  }

  /**
   * Stringify the payload
   * @param obj
   * @private
   */
  private stableStringify(obj: any): string {
    if(obj === null || typeof obj !== "object") {
      return JSON.stringify(obj);
    }
    if(Array.isArray(obj)) {
      return `[${obj.map((o) => this.stableStringify(o)).join(",")}]`;
    }
    const keys = Object.keys(obj).sort();
    const parts = keys.map((k) => `"${k}":${this.stableStringify(obj[k])}`);
    return `{${parts.join(",")}}`;
  }

  /**
   * Generate ETag
   * @param payload
   * @private
   */
  private generateETag(payload: any): string {
    const hash = crypto.createHash("sha1");
    hash.update(this.stableStringify(payload));
    return `"${hash.digest("hex")}"`; // quoted as per ETag spec
  }

  /**
   * API - GET /products
   * @param query
   * @param req
   * @param res
   */
  @Get()
  async getProducts(@Query() query: any, @Req() req: Request, @Res() res: Response) {
    // 1. Validate & build DTO
    const dto = plainToInstance(GetProductsDto, query, {
      enableImplicitConversion: true,
    });
    try {
      await validateOrReject(dto);
    } catch(errs) {
      throw new HttpException(
        {message: "Validation failed", details: errs},
        HttpStatus.BAD_REQUEST
      );
    }

    // 2. Compute fingerprint for ETag & cache key
    const fingerprint = {
      search: dto.search,
      categories: dto.categories,
      brands: dto.brands,
      price_min: dto.price_min,
      price_max: dto.price_max,
      color: (dto as any).color,
      size: (dto as any).size,
      material: (dto as any).material,
      memory: (dto as any).memory,
      sort_by: dto.sort_by,
      sort_order: dto.sort_order,
      page: dto.page,
      pageSize: dto.pageSize,
    };
    const etag = this.generateETag(fingerprint);
    const cacheKey = `products:${etag}`;

    // 3. Check If-None-Match first: if matches, return 304
    if(req.headers["if-none-match"] === etag) {
      res.status(304).end();
      return;
    }

    // 4. Try Redis cache
    let payload: any = null;
    try {
      const cached = await this.redis.get(cacheKey);
      if(cached) {
        payload = JSON.parse(cached);
        this.logger.debug(`Cache hit for ${cacheKey}`);
      }
    } catch(err) {
      this.logger.debug("Redis GET failed, skipping request cache: " + err.message);
    }

    // 5. If cache miss, compute
    if(!payload) {
      this.logger.debug(`Cache miss for ${cacheKey}, computing...`);
      payload = await this.productService.getProducts(dto);
      // store in Redis with TTL = 30s
      try {
        await this.redis.set(cacheKey, JSON.stringify(payload), "EX", 30);
      } catch(err) {
        this.logger.debug("Redis SET failed, skipping request cache write: " + err.message);
      }
    }

    // 6. Send response with ETag & Cache-Control
    res.setHeader("ETag", etag);
    // allow clients to revalidate within 5s
    res.setHeader("Cache-Control", "private, max-age=30, must-revalidate");
    res.json(payload as ProductsResponseDto);
  }

  /**
   * API - GET /products/:id
   * @param id
   */
  @Get(":id")
  async getProduct(@Param("id", new ParseUUIDPipe()) id: string): Promise<ProductDetailResponseDto> {
    const product = await this.productService.getProductById(id);
    if(!product) {
      throw new HttpException("Product not found", HttpStatus.NOT_FOUND);
    }
    return product as ProductDetailResponseDto;
  }
}
