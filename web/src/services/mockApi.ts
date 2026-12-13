import type {
  LoginRequest,
  LoginResponse,
  Product,
  StockResponse,
} from "../types/api";

import {
  mockUser,
  mockProducts,
  mockStock,
} from "../mocks/mockData";

const DEMO_TOKEN = "demo-only-token";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) =>
    setTimeout(resolve, ms)
  );
}

// Demo login
export async function login(
  credentials: LoginRequest
): Promise<LoginResponse> {
  await delay(500);

  if (
    credentials.email !== "demo@example.com" ||
    credentials.password !== "demo123"
  ) {
    throw new Error("Invalid demo email or password");
  }

  return {
    token: DEMO_TOKEN,
    user: mockUser,
  };
}

// Validate demo session
function checkToken(token: string): void {
  if (token !== DEMO_TOKEN) {
    throw new Error("Unauthorized demo session");
  }
}

// Product search
export async function searchProducts(
  search: string,
  token: string
): Promise<Product[]> {
  await delay(300);
  checkToken(token);

  const query = search.trim().toLowerCase();

  return mockProducts.filter(
    (product) =>
      product.name.toLowerCase().includes(query) ||
      product.code.toLowerCase().includes(query)
  );
}

// Stock availability
export async function getStock(
  productId: string,
  token: string
): Promise<StockResponse> {
  await delay(300);
  checkToken(token);

  const stock = mockStock.find(
    (item) => item.productId === productId
  );

  if (!stock) {
    throw new Error("Stock record not found");
  }

  return stock;
}