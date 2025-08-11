"use client";

import React, { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { fetchProductById, fetchProducts } from "@/lib/api";
import ProductCard from "@/components/ProductCard";

type Product = {
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl: string;
  brand: string;
  categories: string[];
  attributes: Record<string, any>;
};

const RELATED_PRICE_BAND = 0.5;

export default function ProductDetail() {
  const params = useParams();
  const router = useRouter();

  // Narrow the id (Next's useParams can be string|string[])
  const rawId = (params as any).id as string | string[] | undefined;
  const id = Array.isArray(rawId) ? rawId[0] : rawId;

  const [product, setProduct] = useState<Product | null>(null);
  const [related, setRelated] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the product
  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setError(null);

    fetchProductById(id)
      .then((p) => setProduct(p))
      .catch((e) => setError(e.message || "Failed to load product"))
      .finally(() => setLoading(false));
  }, [id]);

  // Load related after we have the product
  useEffect(() => {
    if (!product) return;
    setRelatedLoading(true);

    const categoriesParam = (product.categories || []).join(",");
    const price = Number(product.price) || 0;
    const spread = Math.max(0, price * RELATED_PRICE_BAND);
    const min = Math.max(0, Math.floor(price - spread));
    const max = Math.ceil(price + spread);

    fetchProducts({
      brands: product.brand,             // same brand
      categories: categoriesParam,       // overlapping categories
      price_min: String(min),            // within price band
      price_max: String(max),
      page: 1,
      pageSize: 8,
      sort_by: "price",
      sort_order: "asc",
    })
      .then((res) => {
        const items: Product[] = (res.products || []).filter(
          (x: Product) => x.id !== product.id
        );
        setRelated(items);
      })
      .catch(() => {
        // ignore related fetch error; keep page usable
      })
      .finally(() => setRelatedLoading(false));
  }, [product]);

  if (!id) {
    return <p className="p-6 text-red-500">Invalid product ID</p>;
  }
  if (loading) return <p className="p-6">Loading...</p>;
  if (error) return <p className="p-6 text-red-500">{error}</p>;
  if (!product) return <p className="p-6">Product not found</p>;

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <button
        onClick={() => router.back()}
        className="mb-4 text-blue-600 hover:underline"
      >
        ← Back
      </button>

      <div className="bg-white rounded shadow p-6 flex flex-col md:flex-row gap-6">
        <img
          src={product.imageUrl}
          alt={product.name}
          className="w-full md:w-1/3 h-auto object-cover rounded"
        />

        <div className="flex-1">
          <h1 className="text-2xl font-bold">{product.name}</h1>
          <p className="text-blue-500 font-semibold mt-2">
            ₹{product.price.toFixed(2)}
          </p>

          <p className="mt-4">{product.description}</p>

          <div className="mt-4 space-y-2">
            <p>
              <strong>Brand:</strong> {product.brand}
            </p>
            <p>
              <strong>Categories:</strong>{" "}
              {product.categories?.length ? product.categories.join(", ") : "—"}
            </p>

            <div>
              <strong>Attributes:</strong>
              <ul className="list-disc list-inside">
                {product.attributes &&
                  Object.entries(product.attributes).map(([k, v]) => (
                    <li key={k}>
                      {k}: {String(v)}
                    </li>
                  ))}
              </ul>
            </div>
          </div>
        </div>
      </div>

      {/* Related products */}
      <div className="mt-8">
        <h2 className="text-xl font-semibold mb-4">Related products</h2>
        {relatedLoading && <p>Loading related products…</p>}
        {!relatedLoading && related.length === 0 && (
          <p className="text-gray-600">No related products found.</p>
        )}
        {!relatedLoading && related.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {related.map((p) => (
              <ProductCard
                key={p.id}
                id={p.id}
                name={p.name}
                price={p.price}
                imageUrl={p.imageUrl}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
