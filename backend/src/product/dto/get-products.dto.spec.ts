import { GetProductsDto } from '@/product/dto/get-products.dto';

describe('GetProductsDto', () => {
  it('should be defined', () => {
    expect(new GetProductsDto()).toBeDefined();
  });
});
