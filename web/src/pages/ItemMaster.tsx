import { useEffect, useState } from 'react';
import type { Product } from '../types/api';
import { searchProducts } from '../services/mockApi';
import './ItemMaster.css';

interface ItemMasterProps {
  token: string;
}

function ItemMaster({ token }: ItemMasterProps) {
  const [search, setSearch] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;

    async function loadProducts() {
      setLoading(true);
      setError('');

      try {
        const result = await searchProducts(search, token);

        if (!cancelled) {
          setProducts(result);
        }
      } catch (err) {
        if (!cancelled) {
          setProducts([]);
          setError(
            err instanceof Error
              ? err.message
              : 'Failed to load products'
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadProducts();

    return () => {
      cancelled = true;
    };
  }, [search, token]);

  return (
    <div className="item-master">
      <h1>Item Master</h1>
      <p>View and search inventory products.</p>

      <label htmlFor="product-search">
        Search products
      </label>

      <input
        id="product-search"
        type="text"
        placeholder="Search by name or code..."
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />

      {loading && <p role="status">Loading products...</p>}

      {error && (
        <p role="alert" style={{ color: '#dc2626' }}>
          {error}
        </p>
      )}

      {!loading && !error && (
        <div className="product-table">
          <table>
            <thead>
              <tr>
                <th>Product Code</th>
                <th>Product Name</th>
                <th>Base Unit</th>
              </tr>
            </thead>

            <tbody>
              {products.map((product) => (
                <tr key={product.id}>
                  <td>{product.code}</td>
                  <td>{product.name}</td>
                  <td>{product.baseUnit}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {products.length === 0 && (
            <p>No products found.</p>
          )}

          <p>Showing {products.length} products</p>
        </div>
      )}
    </div>
  );
}

export default ItemMaster;