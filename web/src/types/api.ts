// Authentication API

export interface LoginRequest {
  email: string;
  password: string;
}

export interface User {
  id: string;
  name: string;
  role: string;
  siteIds: string[];
}

export interface LoginResponse {
  token: string;
  user: User;
}

// Product Search API

export interface Product {
  id: string;
  code: string;
  name: string;
  baseUnit: string;
}

// Stock API

export interface SiteStock {
  siteId: string;
  siteName: string;
  good: number;
  seconds: number;
  scrap: number;
}

export interface StockResponse {
  productId: string;
  sites: SiteStock[];
  inTransit: number;
}