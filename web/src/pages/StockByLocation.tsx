import { useEffect, useState } from 'react';
import type { Product, StockResponse } from '../types/api';
import { searchProducts, getStock } from '../services/inventoryApi';
import { ApiError } from '../services/apiClient';
import './StockByLocation.css';

interface StockByLocationProps {
  token: string;
  onSessionExpired: () => void;
}

function StockByLocation({
  token,
  onSessionExpired,
}: StockByLocationProps) {
  const [search, setSearch] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedProduct, setSelectedProduct] = useState('');
  const [stock, setStock] = useState<StockResponse | null>(null);

  const [loadingProducts, setLoadingProducts] = useState(true);
  const [loadingStock, setLoadingStock] = useState(false);

  const [productError, setProductError] = useState('');
  const [stockError, setStockError] = useState('');

  // Search available products
  useEffect(() => {
    let cancelled = false;

    async function loadProducts() {
      setLoadingProducts(true);
      setProductError('');
      setStock(null);
      setStockError('');

      try {
        const result = await searchProducts(search, token);

        if (!cancelled) {
          setProducts(result);
          setSelectedProduct(result[0]?.id ?? '');
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof ApiError && err.status === 401) {
            onSessionExpired();
            return;
          }

          setProducts([]);
          setSelectedProduct('');
          setProductError(
            err instanceof Error
              ? err.message
              : 'Failed to load products'
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingProducts(false);
        }
      }
    }

    const timer = setTimeout(() => {
      void loadProducts();
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search, token, onSessionExpired]);

  // Load stock for the selected product
  useEffect(() => {
    if (!selectedProduct || loadingProducts) return;

    let cancelled = false;

    async function loadStock() {
      setLoadingStock(true);
      setStockError('');
      setStock(null);

      try {
        const result = await getStock(
          selectedProduct,
          token
        );

        if (!cancelled) {
          setStock(result);
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof ApiError && err.status === 401) {
            onSessionExpired();
            return;
          }

          setStockError(
            err instanceof Error
              ? err.message
              : 'Failed to load stock'
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingStock(false);
        }
      }
    }

    void loadStock();

    return () => {
      cancelled = true;
    };
  }, [
    selectedProduct,
    token,
    loadingProducts,
    onSessionExpired,
  ]);

  const product = products.find(
    (item) => item.id === selectedProduct
  );

  const totalGood = stock?.sites.reduce(
    (total, site) => total + site.good, 0
  ) ?? 0;

  const totalSeconds = stock?.sites.reduce(
    (total, site) => total + site.seconds, 0
  ) ?? 0;

  const totalScrap = stock?.sites.reduce(
    (total, site) => total + site.scrap, 0
  ) ?? 0;

  const formatQuantity = (quantity: number) =>
    quantity.toLocaleString('en-IN', {
      maximumFractionDigits: 3,
    });

  return (
    <div className="stock-page">
      <h2>Stock by Location</h2>
      <p>View inventory across stock locations.</p>

      <div className="product-selector">
        <label htmlFor="stock-search">
          Search Products
        </label>

        <input
          id="stock-search"
          type="text"
          placeholder="Search by name or code..."
          value={search}
          maxLength={100}
          onChange={(e) => {
            setLoadingProducts(true);
            setStock(null);
            setStockError('');
            setLoadingStock(false);
            setSearch(e.target.value);
          }}
          style={{
            padding: '10px',
            border: '1px solid #cbd5e1',
            borderRadius: '6px',
            marginBottom: '15px',
            width: '100%',
            boxSizing: 'border-box',
          }}
        />
      </div>

      {loadingProducts && (
        <p role="status">Loading products...</p>
      )}

      {productError && (
        <p role="alert" style={{ color: '#dc2626' }}>
          {productError}
        </p>
      )}

      {!loadingProducts && !productError && (
        <div className="product-selector">
          <label htmlFor="stock-product">
            Select Product
          </label>

          <select
            id="stock-product"
            value={selectedProduct}
            onChange={(e) => {
              setStock(null);
              setStockError('');
              setSelectedProduct(e.target.value);
            }}
            disabled={products.length === 0}
          >
            {products.length === 0 && (
              <option value="">No products available</option>
            )}

            {products.map((item) => (
              <option key={item.id} value={item.id}>
                {item.code} - {item.name}
              </option>
            ))}
          </select>

          {products.length === 50 && (
            <p>
              Showing up to 50 products.
              Refine your search to find more items.
            </p>
          )}
        </div>
      )}

      {loadingStock && !loadingProducts && (
        <p role="status">Loading stock...</p>
      )}

      {stockError && !loadingProducts && (
        <p role="alert" style={{ color: '#dc2626' }}>
          {stockError}
        </p>
      )}

      {!loadingProducts &&
        !productError &&
        !loadingStock &&
        !stockError &&
        stock &&
        product &&
        stock.productId === selectedProduct && (
          <>
            <div className="stats-grid">

              <div className="stat-card">
                <h3>Good Stock</h3>
                <h2 style={{ color: '#16a34a' }}>
                  {formatQuantity(totalGood)} {product.baseUnit}
                </h2>
              </div>

              <div className="stat-card">
                <h3>Seconds Stock</h3>
                <h2 style={{ color: '#d97706' }}>
                  {formatQuantity(totalSeconds)} {product.baseUnit}
                </h2>
              </div>

              <div className="stat-card">
                <h3>Scrap Stock</h3>
                <h2 style={{ color: '#dc2626' }}>
                  {formatQuantity(totalScrap)} {product.baseUnit}
                </h2>
              </div>

            <div className="stat-card">
              <h3>In Transit (Good Stock)</h3>
              <h2 style={{ color: '#2563eb' }}>
                {formatQuantity(stock.inTransit)} {product.baseUnit}
              </h2>
              <p>Includes unresolved transfer shortages</p>
            </div>

            </div>

            <div
              style={{
                overflowX: 'auto',
                marginTop: '25px',
              }}
            >
              <table className="stock-table">
                <thead>
                  <tr>
                    <th>Location</th>
                    <th>Good</th>
                    <th>Seconds</th>
                    <th>Scrap</th>
                    <th>Unit</th>
                  </tr>
                </thead>

                <tbody>
                  {stock.sites.map((site) => (
                    <tr key={site.siteId}>
                      <td>{site.siteName}</td>
                      <td className="stock-quantity">
                        {formatQuantity(site.good)}
                      </td>
                      <td>{formatQuantity(site.seconds)}</td>
                      <td>{formatQuantity(site.scrap)}</td>
                      <td>{product.baseUnit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {stock.sites.length === 0 && (
                <p>No stock locations found.</p>
              )}
            </div>
          </>
        )}
    </div>
  );
}

export default StockByLocation;