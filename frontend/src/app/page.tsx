"use client";

import React, { useEffect, useState } from "react";
import { fetchProducts } from "@/lib/api";
import SearchBar from "@/components/SearchBar";
import FilterSidebar, { FacetOption } from "@/components/FilterSidebar";
import ProductCard from "@/components/ProductCard";
import Pagination from "@/components/Pagination";

interface ProductsResponse {
  products: Array<{
    id: string;
    name: string;
    description: string;
    price: number;
    imageUrl: string;
    brand: string;
    categories: string[];
    attributes: Record<string, any>;
  }>;
  total: number;
  facets: {
    categories: FacetOption[];
    brands: FacetOption[];
    priceRanges: FacetOption[];
    color: FacetOption[];
    size: FacetOption[];
    material: FacetOption[];
    memory: FacetOption[];
  };
  pagination: { page: number; pageSize: number };
}

export default function Page() {
  const [data, setData] = useState<ProductsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // controls
  const [search, setSearch] = useState("");
  const [categories, setCategories] = useState<string[]>([]);
  const [brands, setBrands] = useState<string[]>([]);
  const [price, setPrice] = useState<string>("");
  const [color, setColor] = useState<string[]>([]);
  const [size, setSize] = useState<string[]>([]);
  const [material, setMaterial] = useState<string[]>([]);
  const [memory, setMemory] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const pageSize = 12;

  const load = () => {
    setLoading(true);
    setError(null);
    fetchProducts({
      search,
      categories: categories.join(","),
      brands: brands.join(","),
      price_min: price.split("-")[0],
      price_max: price.split("-")[1],
      color: color.join(","),
      size: size.join(","),
      material: material.join(","),
      memory: memory.join(","),
      page,
      pageSize,
    })
      .then((res) => setData(res))
      .catch((e) => setError(e.message || "Failed to load"))
      .finally(() => setLoading(false));
  };

  useEffect(load, [search, categories, brands, price, color, size, material, memory, page]);

  return (
    <div className="flex p-6 space-x-6">
      <div className="flex-shrink-0">
        <FilterSidebar
          categories={data?.facets.categories || []}
          brands={data?.facets.brands || []}
          priceRanges={data?.facets.priceRanges || []}
          color={data?.facets.color || []}
          size={data?.facets.size || []}
          material={data?.facets.material || []}
          memory={data?.facets.memory || []}

          selectedCategories={categories}
          selectedBrands={brands}
          selectedColor={color}
          selectedSize={size}
          selectedMaterial={material}
          selectedMemory={memory}
          selectedPriceKey={price} // e.g. "150-500" or "500+"

          onCategoryChange={(c) => {
            setCategories(c);
            setPage(1);
          }}
          onBrandChange={(b) => {
            setBrands(b);
            setPage(1);
          }}
          onPriceChange={(p) => {
            setPrice(p);
            setPage(1);
          }}
          onColorChange={(c) => {
            setColor(c);
            setPage(1);
          }}
          onSizeChange={(s) => {
            setSize(s);
            setPage(1);
          }}
          onMaterialChange={(m) => {
            setMaterial(m);
            setPage(1);
          }}
          onMemoryChange={(m) => {
            setMemory(m);
            setPage(1);
          }}
        />

      </div>

      <div className="flex-1">
        <SearchBar value={search} onChange={setSearch} onSubmit={() => setPage(1)}/>

        {loading && <p>Loading...</p>}
        {error && <p className="text-red-500">{error}</p>}

        {!loading && data && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {data.products.map((p) => (
                <ProductCard
                  key={p.id}
                  id={p.id}
                  name={p.name}
                  price={p.price}
                  imageUrl={p.imageUrl}
                />
              ))}
            </div>
            <Pagination
              page={data.pagination.page}
              pageSize={data.pagination.pageSize}
              total={data.total}
              onPageChange={(pg) => setPage(pg)}
            />
          </>
        )}
      </div>
    </div>
  );
}
