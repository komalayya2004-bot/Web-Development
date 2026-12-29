import { useEffect, useState } from 'react';
import { ApiError } from '../services/apiClient';
import { listTransfers } from '../services/transfersApi';
import type { User } from '../types/api';
import DispatchTransfer from '../components/DispatchTransfer';
import ReceiveTransfer from '../components/ReceiveTransfer';
import TransferDiscrepancies from '../components/TransferDiscrepancies';

import type {
  Transfer,
  TransferStatus,
} from '../types/transfers';

import './Transfers.css';

interface TransfersProps {
  user: User;
  token: string;
  onSessionExpired: () => void;
}

const PAGE_SIZE = 20;

function Transfers({
  user,
  token,
  onSessionExpired,
}: TransfersProps) {
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [status, setStatus] = useState<TransferStatus | ''>('');
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expandedId, setExpandedId] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    setLoading(true);
    setError('');
    setTransfers([]);
    setExpandedId('');

    listTransfers(
      token,
      {
        status: status || undefined,
        limit: PAGE_SIZE,
        offset,
      },
      controller.signal,
    )
      .then((response) => {
        if (controller.signal.aborted) return;

        setTransfers(response.data);
        setTotal(response.pagination.total);
        setHasMore(response.pagination.hasMore);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;

        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired();
          return;
        }

        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load transfers.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [token, status, offset, refresh, onSessionExpired]);

  return (
    <section className="transfers-page">
      <h1>Transfers</h1>
      <p>Track stock movements between locations.</p>
          {(
              user.role === 'YARD_SUPERVISOR' ||
              user.role === 'SHOWROOM_MANAGER'
          ) && (
                  <DispatchTransfer
                      user={user}
                      token={token}
                      onSessionExpired={onSessionExpired}
                      onDispatched={() => {
                          setStatus('');
                          setOffset(0);
                          setRefresh((value) => value + 1);
                      }}
                  />
              )}

      <div className="transfer-toolbar">
        <div>
          <label htmlFor="transfer-status">Status</label>

          <select
            id="transfer-status"
            value={status}
            onChange={(event) => {
              setStatus(
                event.target.value as TransferStatus | '',
              );
              setOffset(0);
            }}
          >
            <option value="">All statuses</option>
            <option value="DRAFT">Draft</option>
            <option value="DISPATCHED">Dispatched</option>
            <option value="RECEIVED">Received</option>
          </select>
        </div>

        <button
          disabled={loading}
          onClick={() => setRefresh((value) => value + 1)}
        >
          Refresh
        </button>
      </div>

      {loading && <p role="status">Loading transfers...</p>}

      {error && (
        <p className="transfer-error" role="alert">
          {error}
        </p>
      )}

      {!loading && !error && transfers.length === 0 && (
        <div className="transfer-card">
          No transfers found.
        </div>
      )}

      {!loading && !error && transfers.map((transfer) => (
        <article
          className="transfer-card"
          key={transfer.id}
        >
          <div className="transfer-card-header">
            <div>
              <h3>{transfer.transferNumber}</h3>

              <p>
                {transfer.sourceSite.name}
                {' → '}
                {transfer.destinationSite.name}
              </p>

              <small>
                {new Date(transfer.createdAt)
                  .toLocaleString('en-IN')}
              </small>
            </div>

            <div>
              <span
                className={
                  `transfer-badge ${transfer.status.toLowerCase()}`
                }
              >
                {transfer.status}
              </span>

              {transfer.hasOpenDiscrepancy && (
                <p className="transfer-warning">
                  Open discrepancy
                </p>
              )}
            </div>
          </div>

          <p>
            Items: {transfer.lines.length}
          </p>

          <button
            aria-expanded={expandedId === transfer.id}
            onClick={() =>
              setExpandedId(
                expandedId === transfer.id
                  ? ''
                  : transfer.id,
              )
            }
          >
            {expandedId === transfer.id
              ? 'Hide details'
              : 'View details'}
          </button>

          {expandedId === transfer.id && (
            <div className="transfer-table-wrapper">
              <table className="transfer-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Grade</th>
                    <th>Dispatched</th>
                    <th>Received</th>
                    <th>In transit</th>
                    <th>Unresolved</th>
                    <th>Confirmed loss</th>
                    <th>Unit</th>
                  </tr>
                </thead>

                <tbody>
                  {transfer.lines.map((line) => (
                    <tr key={line.id}>
                      <td>
                        {line.item.name}

                        {!line.transitBalanceConsistent && (
                          <p className="transfer-error">
                            Ledger balance mismatch
                          </p>
                        )}
                      </td>

                      <td>{line.grade}</td>
                      <td>{line.dispatchedQuantity}</td>
                      <td>{line.receivedQuantity ?? '—'}</td>
                      <td>{line.inTransitQuantity}</td>
                      <td>{line.unresolvedQuantity}</td>
                      <td>{line.confirmedLossQuantity}</td>
                      <td>{line.item.baseUnit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
              {expandedId === transfer.id &&
                  transfer.status === 'DISPATCHED' &&
                  user.siteIds.includes(transfer.destinationSiteId) &&
                  (
                      (
                          user.role === 'YARD_SUPERVISOR' &&
                          transfer.destinationSite.type === 'YARD'
                      ) ||
                      (
                          user.role === 'SHOWROOM_MANAGER' &&
                          transfer.destinationSite.type === 'SHOWROOM'
                      )
                  ) && (
                      <ReceiveTransfer
                          key={transfer.id}
                          transfer={transfer}
                          token={token}
                          onSessionExpired={onSessionExpired}
                          onReceived={() => {
                              setStatus('');
                              setOffset(0);
                              setRefresh((value) => value + 1);
                          }}
                      />
                  )}
        </article>
      ))}

      {!loading && !error && total > 0 && (
        <div className="transfer-pagination">
          <button
            disabled={offset === 0}
            onClick={() =>
              setOffset(Math.max(0, offset - PAGE_SIZE))
            }
          >
            Previous
          </button>

          <span>
            {offset + 1}–{offset + transfers.length} of {total}
          </span>

          <button
            disabled={!hasMore}
            onClick={() => setOffset(offset + PAGE_SIZE)}
          >
            Next
          </button>
        </div>
      )}
          <TransferDiscrepancies
              user={user}
              token={token}
              refresh={refresh}
              onSessionExpired={onSessionExpired}
              onChanged={() => setRefresh((value) => value + 1)}
          />
    </section>
  );
}

export default Transfers;