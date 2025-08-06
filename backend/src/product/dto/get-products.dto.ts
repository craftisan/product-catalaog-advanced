import { IsOptional, IsString, IsIn, IsNumberString } from "class-validator";
import { Transform } from "class-transformer";

export class GetProductsDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  categories?: string; // comma separated names

  @IsOptional()
  @IsString()
  brands?: string; // comma separated

  @IsOptional()
  @IsNumberString()
  price_min?: string;

  @IsOptional()
  @IsNumberString()
  price_max?: string;

  // Attribute facets (color, size, material, memory)
  @IsOptional()
  @IsString()
  color?: string; // comma separated

  @IsOptional()
  @IsString()
  size?: string;

  @IsOptional()
  @IsString()
  material?: string;

  @IsOptional()
  @IsString()
  memory?: string;

  @IsOptional()
  @IsString()
  @IsIn(["price", "name", "relevance"])
  sort_by?: string = "relevance";

  @IsOptional()
  @IsString()
  @IsIn(["asc", "desc"])
  sort_order?: string = "desc";

  @IsOptional()
  @Transform(({ value }) => parseInt(value, 10))
  page?: number = 1;

  @IsOptional()
  @Transform(({ value }) => parseInt(value, 10))
  pageSize?: number = 24;
}
