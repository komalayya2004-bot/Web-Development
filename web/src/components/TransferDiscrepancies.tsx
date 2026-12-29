import { useEffect, useState } from 'react';
import { ApiError } from '../services/apiClient';

import {
  listDiscrepancies,
  closeDiscrepancy,
} from '../services/transfersApi';

import type { User } from '../types/api';

import type {
  DiscrepancyListItem,
  DiscrepancyStatus,
} from '../types/transfers';

interface Props {
  user: User;
  token: string;
  refresh: number;
  onSessionExpired: () => void;
  onChanged: () => void;
}

const PAGE_SIZE = 20;

function TransferDiscrepancies({
  user,
  token,
  refresh,
  onSessionExpired,
  onChanged,
}: Props) {
  const [records, setRecords] = useState<DiscrepancyListItem[]>([]);
  const [status, setStatus] = useState<DiscrepancyStatus>('OPEN');

  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [activeId, setActiveId] = useState('');
  const [reason, setReason] = useState('');

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    const controller = new AbortController();

    setLoading(true);
    setError('');
    setRecords([]);

    listDiscrepancies(
      token,
      {
        status,
        limit: PAGE_SIZE,
        offset,
      },
      controller.signal,
    )
      .then((response) => {
        if (controller.signal.aborted) return;

        setRecords(response.data);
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
            : 'Unable to load discrepancies.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [token, status, offset, refresh, onSessionExpired]);

  async function handleClose(id: string) {
    if (
      submitting ||
      user.role !== 'GENERAL_MANAGER' ||
      activeId !== id
    ) {
      return;
    }

    setError('');
    setSuccess('');

    if (!reason.trim()) {
      setError('Enter a closure reason.');
      return;
    }

    if (
      !window.confirm(
        'Confirm this stock loss? An immutable ledger movement will be recorded.',
      )
    ) {
      return;
    }

    setSubmitting(true);

    try {
      await closeDiscrepancy(
        id,
        { closureReason: reason.trim() },
        token,
      );

      setActiveId('');
      setReason('');
      setOffset(0);
      setSuccess('Discrepancy closed successfully.');

      onChanged();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }

      setError(
        err instanceof Error
          ? err.message
          : 'Unable to close discrepancy.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="transfer-card">
      <h2>Transfer Discrepancies</h2>

      <div className="transfer-toolbar">
        <div>
          <label htmlFor="discrepancy-status">Status</label>

          <select
            id="discrepancy-status"
            value={status}
            disabled={submitting}
            onChange={(e) => {
              setStatus(
                e.target.value as DiscrepancyStatus,
              );
              setOffset(0);
              setActiveId('');
              setReason('');
              setSuccess('');
            }}
          >
            <option value="OPEN">Open</option>
            <option value="CLOSED">Closed</option>
          </select>
        </div>

        <button
          type="button"
          disabled={loading || submitting}
          onClick={onChanged}
        >
          Refresh
        </button>
      </div>

      {loading && (
        <p role="status">Loading discrepancies...</p>
      )}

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

      {!loading && !error && records.length === 0 && (
        <p>No {status.toLowerCase()} discrepancies found.</p>
      )}

      {!loading && records.map((record) => (
        <article
          className="receipt-line"
          key={record.id}
        >
          <h3>
            {record.transferLine.transfer.transferNumber}
          </h3>

          <p>
            {record.transferLine.transfer.sourceSite.name}
            {' → '}
            {record.transferLine.transfer.destinationSite.name}
          </p>

          <p>
            <strong>Item:</strong>
            {' '}{record.transferLine.item.name}
          </p>

          <p>
            <strong>Grade:</strong>
            {' '}{record.transferLine.grade}
          </p>

          <p>
            <strong>Dispatched:</strong>
            {' '}{record.transferLine.dispatchedQuantity}
            {' '}{record.transferLine.item.baseUnit}
          </p>

          <p>
            <strong>Received:</strong>
            {' '}{record.transferLine.receivedQuantity ?? '—'}
            {' '}{record.transferLine.item.baseUnit}
          </p>

          <p className="transfer-warning">
            Missing: {record.quantityDifference}
            {' '}{record.transferLine.item.baseUnit}
          </p>

          {record.piecesDifference !== null && (
            <p>Missing pieces: {record.piecesDifference}</p>
          )}

          {record.weightDifferenceKg !== null && (
            <p>
              Weight difference: {record.weightDifferenceKg} KG
            </p>
          )}

          <p>
            <strong>Reason:</strong> {record.reason}
          </p>

          <p>
            <strong>Supervisor note:</strong>
            {' '}{record.supervisorNote ?? 'Not recorded'}
          </p>

          <p>
            <strong>Raised by:</strong>
            {' '}{record.raisedBy.name}
          </p>

          <p>
            <strong>Status:</strong> {record.status}
          </p>

          {record.status === 'CLOSED' && (
            <>
              <p>
                <strong>Approved by:</strong>
                {' '}{record.closedBy?.name ?? '—'}
              </p>

              <p>
                <strong>Closure reason:</strong>
                {' '}{record.closureReason ?? '—'}
              </p>

              {record.closedAt && (
                <p>
                  <strong>Closed at:</strong>
                  {' '}
                  {new Date(record.closedAt)
                    .toLocaleString('en-IN')}
                </p>
              )}
            </>
          )}

          {record.status === 'OPEN' &&
            user.role === 'GENERAL_MANAGER' && (
              <>
                {activeId !== record.id ? (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setActiveId(record.id);
                      setReason('');
                    }}
                  >
                    Review discrepancy
                  </button>
                ) : (
                  <div className="dispatch-field">
                    <label htmlFor={`closure-${record.id}`}>
                      Closure reason
                    </label>

                    <textarea
                      id={`closure-${record.id}`}
                      value={reason}
                      maxLength={500}
                      disabled={submitting}
                      onChange={(e) => setReason(e.target.value)}
                    />

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleClose(record.id)}
                    >
                      {submitting
                        ? 'Closing...'
                        : 'Approve and close'}
                    </button>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setActiveId('');
                        setReason('');
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </>
            )}
        </article>
      ))}

      {!loading && total > 0 && (
        <div className="transfer-pagination">
          <button
            disabled={offset === 0 || submitting}
            onClick={() => {
              setOffset(Math.max(0, offset - PAGE_SIZE));
              setActiveId('');
              setReason('');
            }}
          >
            Previous
          </button>

          <span>
            {offset + 1}–{offset + records.length} of {total}
          </span>

          <button
            disabled={!hasMore || submitting}
            onClick={() => {
              setOffset(offset + PAGE_SIZE);
              setActiveId('');
              setReason('');
            }}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}

export default TransferDiscrepancies;