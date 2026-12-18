import type {
  LoginRequest,
  LoginResponse,
  Product,
  StockResponse,
} from '../types/api'

import { apiRequest } from './apiClient'

// Real authentication
export async function login(
  credentials: LoginRequest,
): Promise<LoginResponse> {
  return apiRequest<LoginResponse>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify(credentials),
  })
}

// Real product search
export async function searchProducts(
  search: string,
  token: string,
): Promise<Product[]> {
  const query = new URLSearchParams({
    search: search.trim(),
  })

  return apiRequest<Product[]>(
    `/api/v1/products?${query.toString()}`,
    { token },
  )
}

// Real stock availability
export async function getStock(
  productId: string,
  token: string,
): Promise<StockResponse> {
  const query = new URLSearchParams({
    productId,
  })

  return apiRequest<StockResponse>(
    `/api/v1/stock?${query.toString()}`,
    { token },
  )
}