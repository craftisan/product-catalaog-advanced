import { IsOptional, IsString, IsIn, IsNumberString } from "class-validator";
import { Transform } from "class-transformer";

const EmptyToUndefined = () =>
  Transform(({ value }) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === "string" && value.trim() === "") return undefined;
    return value;
  });

export class GetProductsDto {
  @IsOptional()
  @IsString()
  @EmptyToUndefined()
  search?: string;

  @IsOptional()
  @IsString()
  @EmptyToUndefined()
  categories?: string; // comma separated names

  @IsOptional()
  @IsString()
  @EmptyToUndefined()
  brands?: string; // comma separated

  @IsOptional()
  @IsNumberString()
  @EmptyToUndefined()
  price_min?: string;

  @IsOptional()
  @IsNumberString()
  @EmptyToUndefined()
  price_max?: string;

  // Attribute facets (color, size, material, memory)
  @IsOptional()
  @IsString()
  @EmptyToUndefined()
  color?: string; // comma separated

  @IsOptional()
  @IsString()
  @EmptyToUndefined()
  size?: string;

  @IsOptional()
  @IsString()
  @EmptyToUndefined()
  material?: string;

  @IsOptional()
  @IsString()
  @EmptyToUndefined()
  memory?: string;

  @IsOptional()
  @IsString()
  @IsIn(["price", "name", "relevance"])
  @EmptyToUndefined()
  sort_by?: string = "relevance";

  @IsOptional()
  @IsString()
  @IsIn(["asc", "desc"])
  @EmptyToUndefined()
  sort_order?: string = "desc";

  @IsOptional()
  @Transform(({ value }) => parseInt(value, 10))
  page?: number = 1;

  @IsOptional()
  @Transform(({ value }) => parseInt(value, 10))
  pageSize?: number = 24;
}
