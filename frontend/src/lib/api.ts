import axios from "axios";

const api = axios.create({
  baseURL: process.env.BACKEND_URL || "http://localhost:9001",
  headers: { "Content-Type": "application/json" },
});

// Fetch product listing with arbitrary query params
export async function fetchProducts(params: Record<string, any>, signal?: AbortSignal) {
  const { data } = await api.get("/products", { params, signal });
  return data;
}

// Fetch one product by ID
export async function fetchProductById(id: string, signal?: AbortSignal) {
  const { data } = await api.get(`/products/${id}`, { signal });
  return data;
}

export default api;
