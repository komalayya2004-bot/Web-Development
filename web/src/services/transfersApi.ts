import { apiRequest } from './apiClient';

import type {
  Transfer,
  TransferStatus,
  DiscrepancyStatus,
  DispatchTransferInput,
  ReceiveTransferInput,
  CloseDiscrepancyInput,
  PaginatedResponse,
  DiscrepancyListItem,
} from '../types/transfers';

interface TransferFilters {
  status?: TransferStatus;
  sourceSiteId?: string;
  destinationSiteId?: string;
  itemId?: string;
  limit?: number;
  offset?: number;
}

interface DiscrepancyFilters {
  status?: DiscrepancyStatus;
  transferId?: string;
  itemId?: string;
  limit?: number;
  offset?: number;
}

function buildQuery(filters: object): string {
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') {
      params.set(key, String(value));
    }
  }

  const query = params.toString();

  return query ? `?${query}` : '';
}

// List transfers

export function listTransfers(
  token: string,
  filters: TransferFilters = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<Transfer>> {
  return apiRequest(
    `/api/v1/transfers${buildQuery(filters)}`,
    { token, signal },
  );
}

// Get transfer details

export function getTransfer(
  id: string,
  token: string,
  signal?: AbortSignal,
): Promise<Transfer> {
  return apiRequest(
    `/api/v1/transfers/${encodeURIComponent(id)}`,
    { token, signal },
  );
}

// Create and dispatch transfer

export function dispatchTransfer(
  input: DispatchTransferInput,
  token: string,
): Promise<{ id: string }> {
  return apiRequest('/api/v1/transfers', {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}

// Receive transfer

export function receiveTransfer(
  id: string,
  input: ReceiveTransferInput,
  token: string,
): Promise<{ id: string }> {
  return apiRequest(
    `/api/v1/transfers/${encodeURIComponent(id)}/receive`,
    {
      method: 'POST',
      token,
      body: JSON.stringify(input),
    },
  );
}

// List discrepancies

export function listDiscrepancies(
  token: string,
  filters: DiscrepancyFilters = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<DiscrepancyListItem>> {
  return apiRequest(
    `/api/v1/transfers/discrepancies${buildQuery(filters)}`,
    { token, signal },
  );
}

// Close discrepancy

export function closeDiscrepancy(
  id: string,
  input: CloseDiscrepancyInput,
  token: string,
): Promise<{ id: string }> {
  return apiRequest(
    `/api/v1/transfers/discrepancies/${encodeURIComponent(id)}/close`,
    {
      method: 'POST',
      token,
      body: JSON.stringify(input),
    },
  );
}
export interface ProductUnits {
  productId: string;
  baseUnit: string;
  isSteel: boolean;

  steel: {
    kgPerMetre: number | null;
    standardLengthM: number | null;
    kgPerPiece: number | null;
  } | null;

  units: {
    unit: string;
    factorToBase: number;
    isBase: boolean;
  }[];
}

export function getProductUnits(
  productId: string,
  token: string,
  signal?: AbortSignal,
): Promise<ProductUnits> {
  return apiRequest(
    `/api/v1/products/${encodeURIComponent(productId)}/units`,
    { token, signal },
  );
}