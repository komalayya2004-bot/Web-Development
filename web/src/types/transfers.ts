import type { Product } from './api';

export type StockGrade = 'GOOD' | 'SECONDS' | 'SCRAP';

export type TransferStatus =
  | 'DRAFT'
  | 'DISPATCHED'
  | 'RECEIVED';

export type DiscrepancyStatus = 'OPEN' | 'CLOSED';

export interface TransferSite {
  id: string;
  name: string;
  type: 'YARD' | 'SHOWROOM' | 'TRANSIT';
}

export interface TransferItem extends Product {
  category: string;
}

export interface TransferActor {
  id: string;
  name: string;
  role: string;
}

// Discrepancy response

export interface TransferDiscrepancy {
  id: string;
  transferLineId: string;
  status: DiscrepancyStatus;
  quantityDifference: string;
  piecesDifference: number | null;
  weightDifferenceKg: string | null;
  reason: string;
  supervisorNote: string | null;
  raisedAt: string;
  closedAt: string | null;
  closureReason: string | null;
  raisedBy: TransferActor;
  closedBy: TransferActor | null;
}

// Transfer response

export interface TransferLine {
  id: string;
  itemId: string;
  item: TransferItem;
  grade: StockGrade;

  dispatchedQuantity: string;
  receivedQuantity: string | null;

  enteredQuantity: string;
  enteredUnit: string;

  receivedEnteredQuantity: string | null;
  receivedEnteredUnit: string | null;

  dispatchedPieces: number | null;
  receivedPieces: number | null;

  dispatchedWeightKg: string | null;
  receivedWeightKg: string | null;

  inTransitQuantity: string;
  inTransitPieces: number | null;
  inTransitWeightKg: string | null;

  travellingQuantity: string;
  unresolvedQuantity: string;
  confirmedLossQuantity: string;

  transitBalanceConsistent: boolean;
  discrepancy: TransferDiscrepancy | null;
}

export interface Transfer {
  id: string;
  transferNumber: string;
  status: TransferStatus;

  sourceSiteId: string;
  destinationSiteId: string;

  sourceSite: TransferSite;
  destinationSite: TransferSite;

  truckNumber: string | null;
  driverName: string | null;
  weighbridgeSlip: string | null;
  notes: string | null;

  createdAt: string;
  dispatchedAt: string | null;
  receivedAt: string | null;

  createdBy: TransferActor;
  dispatchedBy: TransferActor | null;
  receivedBy: TransferActor | null;

  hasOpenDiscrepancy: boolean;
  lines: TransferLine[];
}

// Dispatch request

export interface DispatchLineInput {
  itemId: string;
  grade: StockGrade;
  quantityBase: number;
  enteredQuantity: number;
  enteredUnit: string;
  pieces?: number;
  weightKg?: number;
}

export interface DispatchTransferInput {
  sourceSiteId: string;
  destinationSiteId: string;
  truckNumber?: string;
  driverName?: string;
  weighbridgeSlip?: string;
  notes?: string;
  lines: DispatchLineInput[];
}

// Receipt request

export interface ReceiveLineInput {
  transferLineId: string;
  receivedQuantity: number;
  receivedEnteredQuantity: number;
  receivedEnteredUnit: string;
  receivedPieces?: number;
  receivedWeightKg?: number;
  discrepancyReason?: string;
  supervisorNote?: string;
}

export interface ReceiveTransferInput {
  lines: ReceiveLineInput[];
}

// Discrepancy closure request

export interface CloseDiscrepancyInput {
  closureReason: string;
}

// Paginated API response

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
}

export interface DiscrepancyListItem
  extends TransferDiscrepancy {
  transferLine: {
    id: string;
    item: TransferItem;
    grade: StockGrade;
    dispatchedQuantity: string;
    receivedQuantity: string | null;
    transfer: Pick<
      Transfer,
      | 'id'
      | 'transferNumber'
      | 'status'
      | 'sourceSite'
      | 'destinationSite'
    >;
  };
}