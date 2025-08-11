"use client";

import React, { useEffect, useMemo, useState } from "react";
import { fetchProducts } from "@/lib/api";
import { useDebounce } from "@/hooks/useDebounce";
import SearchBar from "@/components/SearchBar";
import FilterSidebar, { FacetOption } from "@/components/FilterSidebar";
import Pagination from "@/components/Pagination";
import ProductCard from "@/components/ProductCard";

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

  // build a single filters object (excluding page)
  const rawFilters = useMemo(() => ({
    search,
    categories: categories.join(","),
    brands: brands.join(","),
    price_min: price.includes("-") ? price.split("-")[0] : price === "500+" ? "500" : undefined,
    price_max: price.includes("-") ? price.split("-")[1] : undefined,
    color: color.join(","),
    size: size.join(","),
    material: material.join(","),
    memory: memory.join(","),
  }), [search, categories, brands, price, color, size, material, memory]);

  // debounce only the filters/search
  const debouncedFilters = useDebounce(rawFilters, 1000);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchProducts(
      { ...debouncedFilters, page, pageSize },
      controller.signal
    )
      .then(setData)
      .catch((e) => {
        if (e.name !== "CanceledError" && e.name !== "AbortError") {
          setError(e.message || "Failed to load products.");
        }
      })
      .finally(() => setLoading(false));

    return () => controller.abort(); // cancel in-flight if inputs change
  }, [debouncedFilters, page, pageSize]);

  // …render SearchBar, FilterSidebar, grid, Pagination…
  return (
    <div className="flex p-6 space-x-6">
      <FilterSidebar
        // facet options (from data?.facets)
        categories={data?.facets.categories || []}
        brands={data?.facets.brands || []}
        priceRanges={data?.facets.priceRanges || []}
        color={data?.facets.color || []}
        size={data?.facets.size || []}
        material={data?.facets.material || []}
        memory={data?.facets.memory || []}
        // local selection (controls checked state immediately)
        selectedCategories={categories}
        selectedBrands={brands}
        selectedColor={color}
        selectedSize={size}
        selectedMaterial={material}
        selectedMemory={memory}
        selectedPriceKey={price}
        // handlers (also reset page)
        onCategoryChange={(v) => {
          setCategories(v);
          setPage(1);
        }}
        onBrandChange={(v) => {
          setBrands(v);
          setPage(1);
        }}
        onPriceChange={(v) => {
          setPrice(v);
          setPage(1);
        }}
        onColorChange={(v) => {
          setColor(v);
          setPage(1);
        }}
        onSizeChange={(v) => {
          setSize(v);
          setPage(1);
        }}
        onMaterialChange={(v) => {
          setMaterial(v);
          setPage(1);
        }}
        onMemoryChange={(v) => {
          setMemory(v);
          setPage(1);
        }}
      />

      <main className="flex-1">
        <SearchBar
          value={search}
          onChange={setSearch}     // type freely; debounced in effect
          onSubmit={() => setPage(1)}
        />

        {loading && <p>Loading...</p>}
        {error && <p className="text-red-500">{error}</p>}

        {!loading && data && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {data.products.map((product) => (
                <ProductCard
                  key={product.id}
                  id={product.id}
                  name={product.name}
                  price={product.price}
                  imageUrl={product.imageUrl}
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
      </main>
    </div>
  );
}
