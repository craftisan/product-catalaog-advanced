import axios from "axios";

const api = axios.create({
  baseURL: process.env.BACKEND_URL  || "http://localhost:9001",
  headers: { "Content-Type": "application/json" },
});

// Fetch product listing with arbitrary query params
export async function fetchProducts(params: Record<string, any>) {
  const { data } = await api.get("/products", { params });
  return data;
}

// Fetch one product by ID
export async function fetchProductById(id: string) {
  const { data } = await api.get(`/products/${id}`);
  return data;
}

export default api;
