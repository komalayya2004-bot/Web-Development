import { useState } from 'react';
import { ApiError } from '../services/apiClient';
import { receiveTransfer } from '../services/transfersApi';

import type {
  Transfer,
  ReceiveLineInput,
} from '../types/transfers';

interface Props {
  transfer: Transfer;
  token: string;
  onSessionExpired: () => void;
  onReceived: () => void;
}

interface ReceiptDraft {
  quantity: string;
  pieces: string;
  weight: string;
  reason: string;
  note: string;
}

const emptyDraft: ReceiptDraft = {
  quantity: '',
  pieces: '',
  weight: '',
  reason: '',
  note: '',
};

function ReceiveTransfer({
  transfer,
  token,
  onSessionExpired,
  onReceived,
}: Props) {
  const [drafts, setDrafts] = useState<
    Record<string, ReceiptDraft>
  >({});

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  function update(
    id: string,
    field: keyof ReceiptDraft,
    value: string,
  ) {
    setDrafts((previous) => ({
      ...previous,
      [id]: {
        ...(previous[id] ?? emptyDraft),
        [field]: value,
      },
    }));
  }

  function validQuantity(value: string, maximum: number) {
    const number = Number(value);

    return (
      value.trim() !== '' &&
      Number.isFinite(number) &&
      number >= 0 &&
      number <= maximum &&
      Number(number.toFixed(3)) === number
    );
  }

  async function handleReceive() {
    if (submitting) return;

    setError('');

    const receiptLines: ReceiveLineInput[] = [];

    for (const line of transfer.lines) {
      const draft = drafts[line.id] ?? emptyDraft;

      const dispatched = Number(line.dispatchedQuantity);
      const actual = Number(draft.quantity);

      if (!validQuantity(draft.quantity, dispatched)) {
        setError(
          `Enter a valid received quantity for ${line.item.name}.`,
        );
        return;
      }

      const input: ReceiveLineInput = {
        transferLineId: line.id,
        receivedQuantity: actual,
        receivedEnteredQuantity: actual,
        receivedEnteredUnit: line.item.baseUnit,
      };

      let hasDiscrepancy = actual < dispatched;
      let independentDiscrepancy = false;

      if (line.dispatchedPieces !== null) {
        const receivedPieces = Number(draft.pieces);

        if (
          draft.pieces.trim() === '' ||
          !Number.isInteger(receivedPieces) ||
          receivedPieces < 0 ||
          receivedPieces > line.dispatchedPieces ||
          (actual === 0 && receivedPieces !== 0)
        ) {
          setError(
            `Enter valid received pieces for ${line.item.name}.`,
          );
          return;
        }

        input.receivedPieces = receivedPieces;

        if (receivedPieces < line.dispatchedPieces) {
          hasDiscrepancy = true;
          independentDiscrepancy = true;
        }
      }

      if (line.dispatchedWeightKg !== null) {
        const expectedWeight = Number(
          line.dispatchedWeightKg,
        );

        const weightValue =
          line.item.baseUnit.toUpperCase() === 'KG'
            ? draft.quantity
            : draft.weight;

        const receivedWeight = Number(weightValue);

        if (
          !validQuantity(weightValue, expectedWeight) ||
          (actual === 0 && receivedWeight !== 0)
        ) {
          setError(
            `Enter valid received weight for ${line.item.name}.`,
          );
          return;
        }

        input.receivedWeightKg = receivedWeight;

        if (receivedWeight < expectedWeight) {
          hasDiscrepancy = true;
          independentDiscrepancy = true;
        }

        const difference =
          Math.round(expectedWeight * 1000) -
          Math.round(receivedWeight * 1000);

        if (
          expectedWeight > 0 &&
          difference * 200 >
            Math.round(expectedWeight * 1000) &&
          !draft.note.trim()
        ) {
          setError(
            `Weight difference exceeds 0.5% for ${line.item.name}. Enter a supervisor note.`,
          );
          return;
        }
      }

      if (actual === dispatched && independentDiscrepancy) {
        setError(
          'Independent piece or weight discrepancies require reconciliation. Contact your supervisor.',
        );
        return;
      }

      if (hasDiscrepancy && !draft.reason.trim()) {
        setError(
          `Enter a discrepancy reason for ${line.item.name}.`,
        );
        return;
      }

      if (draft.reason.trim()) {
        input.discrepancyReason = draft.reason.trim();
      }

      if (draft.note.trim()) {
        input.supervisorNote = draft.note.trim();
      }

      receiptLines.push(input);
    }

    if (receiptLines.length === 0) {
      setError('There are no dispatched lines to receive.');
      return;
    }

    if (
      !window.confirm(
        'Confirm receipt? This transfer cannot be received twice.',
      )
    ) {
      return;
    }

    setSubmitting(true);

    try {
      await receiveTransfer(
        transfer.id,
        { lines: receiptLines },
        token,
      );

      onReceived();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }

      setError(
        err instanceof Error
          ? err.message
          : 'Unable to receive transfer.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="transfer-card">
      <h3>Receive Transfer</h3>

      <p>
        Enter the actual received quantities for every item.
      </p>

      {transfer.lines.map((line) => {
        const draft = drafts[line.id] ?? emptyDraft;

        return (
          <section
            className="receipt-line"
            key={line.id}
          >
            <h4>{line.item.name} — {line.grade}</h4>

            <p>
              Dispatched: {line.dispatchedQuantity}
              {' '}{line.item.baseUnit}
            </p>

            {line.dispatchedPieces !== null && (
              <p>
                Dispatched pieces: {line.dispatchedPieces}
              </p>
            )}

            {line.dispatchedWeightKg !== null && (
              <p>
                Dispatched weight: {line.dispatchedWeightKg} KG
              </p>
            )}

            <div className="dispatch-grid">
              <div className="dispatch-field">
                <label htmlFor={`quantity-${line.id}`}>
                  Received quantity ({line.item.baseUnit})
                </label>

                <input
                  id={`quantity-${line.id}`}
                  type="number"
                  min="0"
                  step="0.001"
                  max={line.dispatchedQuantity}
                  value={draft.quantity}
                  disabled={submitting}
                  onChange={(e) =>
                    update(
                      line.id,
                      'quantity',
                      e.target.value,
                    )
                  }
                />
              </div>

              {line.dispatchedPieces !== null && (
                <div className="dispatch-field">
                  <label htmlFor={`pieces-${line.id}`}>
                    Received pieces
                  </label>

                  <input
                    id={`pieces-${line.id}`}
                    type="number"
                    min="0"
                    step="1"
                    max={line.dispatchedPieces}
                    value={draft.pieces}
                    disabled={submitting}
                    onChange={(e) =>
                      update(
                        line.id,
                        'pieces',
                        e.target.value,
                      )
                    }
                  />
                </div>
              )}

              {line.dispatchedWeightKg !== null &&
                line.item.baseUnit.toUpperCase() !== 'KG' && (
                  <div className="dispatch-field">
                    <label htmlFor={`weight-${line.id}`}>
                      Received weight (KG)
                    </label>

                    <input
                      id={`weight-${line.id}`}
                      type="number"
                      min="0"
                      step="0.001"
                      value={draft.weight}
                      disabled={submitting}
                      onChange={(e) =>
                        update(
                          line.id,
                          'weight',
                          e.target.value,
                        )
                      }
                    />
                  </div>
                )}

              <div className="dispatch-field">
                <label htmlFor={`reason-${line.id}`}>
                  Discrepancy reason
                </label>

                <input
                  id={`reason-${line.id}`}
                  placeholder="Required if stock is missing"
                  maxLength={500}
                  value={draft.reason}
                  disabled={submitting}
                  onChange={(e) =>
                    update(
                      line.id,
                      'reason',
                      e.target.value,
                    )
                  }
                />
              </div>

              {line.dispatchedWeightKg !== null && (
                <div className="dispatch-field">
                  <label htmlFor={`note-${line.id}`}>
                    Supervisor note
                  </label>

                  <input
                    id={`note-${line.id}`}
                    placeholder="Required above 0.5% weight difference"
                    maxLength={500}
                    value={draft.note}
                    disabled={submitting}
                    onChange={(e) =>
                      update(
                        line.id,
                        'note',
                        e.target.value,
                      )
                    }
                  />
                </div>
              )}
            </div>
          </section>
        );
      })}

      {error && (
        <p className="transfer-error" role="alert">
          {error}
        </p>
      )}

      <button
        type="button"
        disabled={submitting}
        onClick={handleReceive}
      >
        {submitting ? 'Receiving...' : 'Confirm receipt'}
      </button>
    </section>
  );
}

export default ReceiveTransfer;