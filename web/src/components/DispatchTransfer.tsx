import { useState } from 'react';
import { ApiError } from '../services/apiClient';
import {
  searchProducts,
  getStock,
} from '../services/inventoryApi';

import {
  dispatchTransfer,
  getProductUnits,
} from '../services/transfersApi';

import type { ProductUnits } from '../services/transfersApi';
import type {
  User,
  Product,
  StockResponse,
} from '../types/api';

import type {
  DispatchLineInput,
  StockGrade,
} from '../types/transfers';

interface Props {
  user: User;
  token: string;
  onSessionExpired: () => void;
  onDispatched: () => void;
}

interface PendingLine {
  product: Product;
  input: DispatchLineInput;
}

function DispatchTransfer({
  user,
  token,
  onSessionExpired,
  onDispatched,
}: Props) {
  const [search, setSearch] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [product, setProduct] = useState<Product | null>(null);
  const [units, setUnits] = useState<ProductUnits | null>(null);
  const [stock, setStock] = useState<StockResponse | null>(null);

  const [source, setSource] = useState('');
  const [destination, setDestination] = useState('');

  const [grade, setGrade] = useState<StockGrade>('GOOD');
  const [unit, setUnit] = useState('');
  const [quantity, setQuantity] = useState('');
  const [pieces, setPieces] = useState('');

  const [truckNumber, setTruckNumber] = useState('');
  const [driverName, setDriverName] = useState('');
  const [weighbridgeSlip, setWeighbridgeSlip] = useState('');
  const [notes, setNotes] = useState('');

  const [lines, setLines] = useState<PendingLine[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const busy = loading || submitting;

  const selectedUnit = units?.units.find(
    (entry) => entry.unit === unit,
  );

  const baseQuantity = Number(
    (Number(quantity) * (selectedUnit?.factorToBase ?? 0))
      .toFixed(3),
  );

  const sourceStock = stock?.sites.find(
    (site) => site.siteId === source,
  );

  const available = sourceStock?.[
    grade === 'GOOD'
      ? 'good'
      : grade === 'SECONDS'
        ? 'seconds'
        : 'scrap'
  ] ?? 0;

  function handleError(err: unknown) {
    if (err instanceof ApiError && err.status === 401) {
      onSessionExpired();
      return;
    }

    setError(
      err instanceof Error
        ? err.message
        : 'An unexpected error occurred.',
    );
  }

  async function handleSearch() {
    if (busy) return;

    setLoading(true);
    setError('');

    try {
      setProducts(await searchProducts(search, token));
    } catch (err) {
      setProducts([]);
      handleError(err);
    } finally {
      setLoading(false);
    }
  }

  async function selectProduct(selected: Product) {
    if (busy) return;

    setLoading(true);
    setError('');
    setProduct(null);
    setUnits(null);
    setStock(null);
    setQuantity('');
    setPieces('');

    try {
      const [unitData, stockData] = await Promise.all([
        getProductUnits(selected.id, token),
        getStock(selected.id, token),
      ]);

      setProduct(selected);
      setUnits(unitData);
      setStock(stockData);
      setUnit(unitData.baseUnit);
      setGrade('GOOD');
    } catch (err) {
      handleError(err);
    } finally {
      setLoading(false);
    }
  }

  function addLine() {
    setError('');
    setSuccess('');

    if (!product || !units || !selectedUnit) {
      setError('Select a product and unit.');
      return;
    }

    if (
      !source ||
      !destination ||
      source === destination
    ) {
      setError('Select different source and destination sites.');
      return;
    }

    if (!user.siteIds.includes(source)) {
      setError('You are not assigned to the source site.');
      return;
    }

    const qty = Number(quantity);

    if (
      quantity.trim() === '' ||
      !Number.isFinite(qty) ||
      qty <= 0 ||
      Number(qty.toFixed(3)) !== qty ||
      !Number.isFinite(baseQuantity) ||
      baseQuantity <= 0 ||
      baseQuantity >= 1e15
    ) {
      setError('Enter a valid positive quantity with up to 3 decimals.');
      return;
    }

    if (baseQuantity > available) {
      setError('Insufficient stock at the source site.');
      return;
    }

    if (lines.length >= 100) {
      setError('Maximum 100 lines per transfer.');
      return;
    }

    if (
      lines.some(
        (line) =>
          line.input.itemId === product.id &&
          line.input.grade === grade,
      )
    ) {
      setError('This item and grade are already added.');
      return;
    }

    const input: DispatchLineInput = {
      itemId: product.id,
      grade,
      quantityBase: baseQuantity,
      enteredQuantity: qty,
      enteredUnit: unit,
    };

    if (units.isSteel) {
      const count = Number(pieces);

      if (
        !Number.isInteger(count) ||
        count <= 0 ||
        count > 2147483647
      ) {
        setError('Steel requires a valid whole piece count.');
        return;
      }

      if (units.baseUnit.toUpperCase() !== 'KG') {
        setError('Steel transfers require KG as the base unit.');
        return;
      }

      input.pieces = count;
      input.weightKg = baseQuantity;
    }

    setLines((previous) => [
      ...previous,
      { product, input },
    ]);

    setQuantity('');
    setPieces('');
  }

  async function handleDispatch() {
    if (busy) return;

    setError('');
    setSuccess('');

    if (
      !source ||
      !destination ||
      source === destination ||
      !user.siteIds.includes(source) ||
      lines.length === 0
    ) {
      setError('Complete the transfer details first.');
      return;
    }

    if (
      !window.confirm(
        'Dispatch this transfer? Stock will move into transit.',
      )
    ) {
      return;
    }

    setSubmitting(true);

    try {
      await dispatchTransfer(
        {
          sourceSiteId: source,
          destinationSiteId: destination,
          truckNumber: truckNumber.trim() || undefined,
          driverName: driverName.trim() || undefined,
          weighbridgeSlip: weighbridgeSlip.trim() || undefined,
          notes: notes.trim() || undefined,
          lines: lines.map((line) => line.input),
        },
        token,
      );

      setLines([]);
      setTruckNumber('');
      setDriverName('');
      setWeighbridgeSlip('');
      setNotes('');
      setProduct(null);
      setStock(null);
      setUnits(null);

      setSuccess('Transfer dispatched successfully.');
      onDispatched();
    } catch (err) {
      handleError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="transfer-card">
      <h2>Dispatch Transfer</h2>

      <div className="dispatch-grid">
        <div className="dispatch-field">
          <label htmlFor="dispatch-search">
            Search product
          </label>

          <input
            id="dispatch-search"
            value={search}
            maxLength={100}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Item name or code"
            disabled={busy}
          />

          <button
            type="button"
            disabled={busy}
            onClick={handleSearch}
          >
            Search
          </button>
        </div>

        <div className="dispatch-field">
          <label htmlFor="dispatch-product">Product</label>

          <select
            id="dispatch-product"
            value={product?.id ?? ''}
            disabled={busy}
            onChange={(e) => {
              const selected = products.find(
                (p) => p.id === e.target.value,
              );

              if (selected) void selectProduct(selected);
            }}
          >
            <option value="">Select product</option>

            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
          </select>
        </div>

        <div className="dispatch-field">
          <label htmlFor="dispatch-source">Source site</label>

          <select
            id="dispatch-source"
            value={source}
            disabled={busy || lines.length > 0 || !stock}
            onChange={(e) => {
              setSource(e.target.value);

              if (destination === e.target.value) {
                setDestination('');
              }
            }}
          >
            <option value="">Select source</option>

            {stock?.sites
              .filter((site) =>
                user.siteIds.includes(site.siteId),
              )
              .map((site) => (
                <option key={site.siteId} value={site.siteId}>
                  {site.siteName}
                </option>
              ))}
          </select>
        </div>

        <div className="dispatch-field">
          <label htmlFor="dispatch-destination">
            Destination site
          </label>

          <select
            id="dispatch-destination"
            value={destination}
            disabled={busy || lines.length > 0 || !stock}
            onChange={(e) => setDestination(e.target.value)}
          >
            <option value="">Select destination</option>

            {stock?.sites
              .filter((site) => site.siteId !== source)
              .map((site) => (
                <option key={site.siteId} value={site.siteId}>
                  {site.siteName}
                </option>
              ))}
          </select>
        </div>

        <div className="dispatch-field">
          <label htmlFor="dispatch-grade">Stock grade</label>

          <select
            id="dispatch-grade"
            value={grade}
            disabled={busy}
            onChange={(e) =>
              setGrade(e.target.value as StockGrade)
            }
          >
            <option value="GOOD">Good</option>
            <option value="SECONDS">Seconds</option>
            <option value="SCRAP">Scrap</option>
          </select>
        </div>

        <div className="dispatch-field">
          <label htmlFor="dispatch-unit">Unit</label>

          <select
            id="dispatch-unit"
            value={unit}
            disabled={busy || !units}
            onChange={(e) => setUnit(e.target.value)}
          >
            {units?.units
              .filter((entry) =>
                !units.isSteel || entry.isBase,
              )
              .map((entry) => (
                <option
                  key={entry.unit}
                  value={entry.unit}
                >
                  {entry.unit}
                </option>
              ))}
          </select>
        </div>

        <div className="dispatch-field">
          <label htmlFor="dispatch-quantity">
            {units?.isSteel ? 'Measured weight (KG)' : 'Quantity'}
          </label>

          <input
            id="dispatch-quantity"
            type="number"
            min="0"
            step="0.001"
            value={quantity}
            disabled={busy}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </div>

        {units?.isSteel && (
          <div className="dispatch-field">
            <label htmlFor="dispatch-pieces">Pieces</label>

            <input
              id="dispatch-pieces"
              type="number"
              min="1"
              step="1"
              value={pieces}
              disabled={busy}
              onChange={(e) => setPieces(e.target.value)}
            />
          </div>
        )}
      </div>

      {product && source && (
        <p>
          Available: {available} {product.baseUnit}.
          {' '}Selected: {baseQuantity} {product.baseUnit}.
        </p>
      )}

      <button
        type="button"
        disabled={busy || !product}
        onClick={addLine}
      >
        Add item
      </button>

      {lines.length > 0 && (
        <div className="transfer-table-wrapper">
          <table className="transfer-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Grade</th>
                <th>Entered quantity</th>
                <th>Base quantity</th>
                <th>Pieces</th>
                <th>Action</th>
              </tr>
            </thead>

            <tbody>
              {lines.map((line) => (
                <tr
                  key={`${line.input.itemId}:${line.input.grade}`}
                >
                  <td>{line.product.name}</td>
                  <td>{line.input.grade}</td>

                  <td>
                    {line.input.enteredQuantity}
                    {' '}{line.input.enteredUnit}
                  </td>

                  <td>
                    {line.input.quantityBase}
                    {' '}{line.product.baseUnit}
                  </td>

                  <td>{line.input.pieces ?? '—'}</td>

                  <td>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        setLines((previous) =>
                          previous.filter((item) => item !== line),
                        )
                      }
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3>Transport details</h3>

      <div className="dispatch-grid">
        <div className="dispatch-field">
          <label htmlFor="dispatch-truck">Truck number</label>
          <input
            id="dispatch-truck"
            value={truckNumber}
            maxLength={500}
            disabled={busy}
            onChange={(e) => setTruckNumber(e.target.value)}
          />
        </div>

        <div className="dispatch-field">
          <label htmlFor="dispatch-driver">Driver name</label>
          <input
            id="dispatch-driver"
            value={driverName}
            maxLength={500}
            disabled={busy}
            onChange={(e) => setDriverName(e.target.value)}
          />
        </div>

        <div className="dispatch-field">
          <label htmlFor="dispatch-slip">Weighbridge slip</label>
          <input
            id="dispatch-slip"
            value={weighbridgeSlip}
            maxLength={500}
            disabled={busy}
            onChange={(e) => setWeighbridgeSlip(e.target.value)}
          />
        </div>

        <div className="dispatch-field">
          <label htmlFor="dispatch-notes">Notes</label>
          <input
            id="dispatch-notes"
            value={notes}
            maxLength={500}
            disabled={busy}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
      </div>

      {error && (
        <p className="transfer-error" role="alert">
          {error}
        </p>
      )}

      {success && (
        <p className="transfer-success" role="status">
          {success}
        </p>
      )}

      <button
        type="button"
        disabled={busy || lines.length === 0}
        onClick={handleDispatch}
      >
        {submitting ? 'Dispatching...' : 'Confirm dispatch'}
      </button>
    </section>
  );
}

export default DispatchTransfer;