/** One option in any facet (categories, brands, priceRanges, attributes) */
export class FacetOptionDto {
  key: string;
  label?: string;
  count: number;
  selected: boolean;
}

/** The shape of a single product in listing */
export class ProductDto {
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl: string;
  brand: string;
  categories: string[];
  attributes: Record<string, any>;
}

/** Pagination info */
export class PaginationDto {
  page: number;
  pageSize: number;
}

/** Timing metrics for each step */
export class TimingsDto {
  productsMs: number;
  categoriesMs: number;
  brandsMs: number;
  priceMs: number;
  colorMs: number;
  sizeMs: number;
  materialMs: number;
  memoryMs: number;
  totalMs: number;
}

/** Metadata wrapper */
export class MetadataDto {
  timings: TimingsDto;
}

/** Full response for GET /products */
export class ProductsResponseDto {
  products: ProductDto[];
  total: number;
  facets: {
    categories: FacetOptionDto[];
    brands: FacetOptionDto[];
    priceRanges: FacetOptionDto[];
    color: FacetOptionDto[];
    size: FacetOptionDto[];
    material: FacetOptionDto[];
    memory: FacetOptionDto[];
  };
  pagination: PaginationDto;
  metadata: MetadataDto;
}

/** Response for GET /products/:id */
export class ProductDetailResponseDto extends ProductDto {
}
