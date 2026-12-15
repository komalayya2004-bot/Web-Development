import type {
  User,
  Product,
  StockResponse,
} from "../types/api";

// Fictional demo user

export const mockUser: User = {
  id: "demo-user-001",
  name: "Demo Supervisor",
  role: "YARD_SUPERVISOR",
  siteIds: ["site-001", "site-002"],
};

// Fictional products

export const mockProducts: Product[] = [
  {
    id: "product-001",
    code: "DEMO-TMT-12",
    name: "Demo TMT Bar 12mm",
    baseUnit: "KG",
  },
  {
    id: "product-002",
    code: "DEMO-TMT-16",
    name: "Demo TMT Bar 16mm",
    baseUnit: "KG",
  },
  {
    id: "product-003",
    code: "DEMO-PIPE-01",
    name: "Demo Steel Pipe",
    baseUnit: "PCS",
  },
];

// Fictional stock records

export const mockStock: StockResponse[] = [
  {
    productId: "product-001",
    sites: [
      {
        siteId: "site-001",
        siteName: "Stock Yard A",
        good: 1500,
        seconds: 25,
        scrap: 10,
      },
      {
        siteId: "site-002",
        siteName: "Stock Yard B",
        good: 850,
        seconds: 15,
        scrap: 5,
      },
    ],
    inTransit: 100,
  },
  {
    productId: "product-002",
    sites: [
      {
        siteId: "site-001",
        siteName: "Stock Yard A",
        good: 900,
        seconds: 20,
        scrap: 8,
      },
    ],
    inTransit: 50,
  },
  {
    productId: "product-003",
    sites: [
      {
        siteId: "site-002",
        siteName: "Stock Yard B",
        good: 120,
        seconds: 4,
        scrap: 2,
      },
    ],
    inTransit: 10,
  },
];