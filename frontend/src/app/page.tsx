"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { fetchProducts } from "@/lib/api";
import { useDebounce } from "@/hooks/useDebounce";
import SearchBar from "@/components/SearchBar";
import FilterSidebar, { FacetOption } from "@/components/FilterSidebar";
import Pagination from "@/components/Pagination";
import ProductCard from "@/components/ProductCard";

type ProductsResponse = {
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
};

const KNOWN_PRICE_KEYS = ["0-50", "50-150", "150-500", "500+"] as const;
type PriceKey = (typeof KNOWN_PRICE_KEYS)[number] | "";

function csvToArray(v?: string | null) {
  if (!v) return [] as string[];
  return v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function toQuery(params: Record<string, any>) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v === undefined || v === null) return;
    if (typeof v === "string" && v.trim() === "") return;
    q.set(k, String(v));
  });
  return q;
}

function priceKeyFromMinMax(min?: string | null, max?: string | null): PriceKey {
  const a = min ? String(min) : "";
  const b = max ? String(max) : "";
  const key = b ? `${a}-${b}` : a ? `${a}+` : "";
  // ensure it matches our known keys, otherwise empty
  return (KNOWN_PRICE_KEYS as readonly string[]).includes(key) ? (key as PriceKey) : "";
}

function minMaxFromPriceKey(priceKey: PriceKey) {
  if (!priceKey) return { price_min: undefined, price_max: undefined };
  if (priceKey.endsWith("+")) {
    return { price_min: priceKey.replace("+", ""), price_max: undefined };
  }
  const [min, max] = priceKey.split("-");
  return { price_min: min, price_max: max };
}

export default function Page() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [data, setData] = useState<ProductsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // UI state (controlled)
  const [search, setSearch] = useState("");
  const [categories, setCategories] = useState<string[]>([]);
  const [brands, setBrands] = useState<string[]>([]);
  const [price, setPrice] = useState<PriceKey>("");
  const [color, setColor] = useState<string[]>([]);
  const [size, setSize] = useState<string[]>([]);
  const [material, setMaterial] = useState<string[]>([]);
  const [memory, setMemory] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<"price" | "name" | "relevance">("relevance");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const pageSize = 24;

  // 1) Hydrate from URL on mount & on back/forward
  useEffect(() => {
    // read current URL
    const s = searchParams.get("search") || "";
    const cats = csvToArray(searchParams.get("categories"));
    const brs = csvToArray(searchParams.get("brands"));
    const clr = csvToArray(searchParams.get("color"));
    const sz = csvToArray(searchParams.get("size"));
    const mat = csvToArray(searchParams.get("material"));
    const mem = csvToArray(searchParams.get("memory"));
    const pKey = priceKeyFromMinMax(searchParams.get("price_min"), searchParams.get("price_max"));

    const sb = (searchParams.get("sort_by") as "price" | "name" | "relevance") || "relevance";
    const so = (searchParams.get("sort_order") as "asc" | "desc") || "desc";
    const pg = Number(searchParams.get("page") || "1");

    setSearch(s);
    setCategories(cats);
    setBrands(brs);
    setColor(clr);
    setSize(sz);
    setMaterial(mat);
    setMemory(mem);
    setPrice(pKey);
    setSortBy(sb);
    setSortOrder(so);
    setPage(Number.isFinite(pg) && pg > 0 ? pg : 1);
  }, [searchParams]); // this updates when user navigates back/forward

  // build a single filters object (excluding page)
  // 2) Build filters (excluding page) and debounce them
  const filters = useMemo(() => {
    const { price_min, price_max } = minMaxFromPriceKey(price);
    return {
      search,
      categories: categories.join(","),
      brands: brands.join(","),
      price_min,
      price_max,
      color: color.join(","),
      size: size.join(","),
      material: material.join(","),
      memory: memory.join(","),
      sort_by: sortBy,
      sort_order: sortOrder,
    };
  }, [search, categories, brands, price, color, size, material, memory, sortBy, sortOrder]);

  const debouncedFilters = useDebounce(filters, 1000);

  // 3) Fetch with debounced filters + page
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchProducts(
      { ...debouncedFilters, page, pageSize },
      controller.signal
    )
      .then((res) => setData(res))
      .catch((e) => {
        if (e.name !== "CanceledError" && e.name !== "AbortError") {
          setError(e.message || "Failed to load products.");
        }
      })
      .finally(() => setLoading(false));

    return () => controller.abort(); // cancel in-flight if inputs change
  }, [debouncedFilters, page, pageSize]);

  // 4) Push/replace URL when state changes
  useEffect(() => {
    const next = toQuery({
      ...debouncedFilters,
      page,
      pageSize,
    }).toString();

    const current = searchParams.toString();
    if (next === current) return; // no-op if identical

    // Use replace for debounced changes to avoid spamming history.
    router.replace(next ? `/?${next}` : "/", { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedFilters, page, pageSize]);

  // Helpers to change page with history-friendly behavior
  const handlePageChange = (pg: number) => {
    setPage(pg);
    // Create a URL immediately reflecting the new page (push so back/forward works)
    const immediate = toQuery({
      ...filters, // use *non-debounced* filters to reflect current UI instantly
      page: pg,
      pageSize,
    }).toString();
    router.push(immediate ? `/?${immediate}` : "/", { scroll: false });
  };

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
        // callbacks (reset page to 1 on filter changes)
        onCategoryChange={(v) => {
          setCategories(v);
          setPage(1);
        }}
        onBrandChange={(v) => {
          setBrands(v);
          setPage(1);
        }}
        onPriceChange={(v) => {
          setPrice(v as PriceKey);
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
        {/* Top toolbar: search + sort */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-4 gap-3">
          <div className="flex-1">
            <SearchBar value={search} onChange={setSearch} onSubmit={() => setPage(1)}/>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-sm text-gray-600">Sort</label>
            <select
              className="border rounded p-2"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as any);
                setPage(1);
              }}
            >
              <option value="relevance">Relevance</option>
              <option value="price">Price</option>
              <option value="name">Name</option>
            </select>
            <select
              className="border rounded p-2"
              value={sortOrder}
              onChange={(e) => {
                setSortOrder(e.target.value as any);
                setPage(1);
              }}
            >
              <option value="asc">Asc</option>
              <option value="desc">Desc</option>
            </select>
          </div>
        </div>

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
              onPageChange={handlePageChange}
            />
          </>
        )}
      </main>
    </div>
  );
}
