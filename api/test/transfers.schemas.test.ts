
import { describe, expect, it } from 'vitest';

import {
  dispatchTransferSchema,
  receiveTransferSchema,
  closeDiscrepancySchema,
  transferIdSchema,
} from '../src/modules/transfers/transfers.schemas.js';

const SOURCE_ID = '11111111-1111-4111-8111-111111111111';
const DESTINATION_ID = '22222222-2222-4222-8222-222222222222';
const ITEM_ID = '33333333-3333-4333-8333-333333333333';
const LINE_ID = '44444444-4444-4444-8444-444444444444';

function validDispatch() {
  return {
    sourceSiteId: SOURCE_ID,
    destinationSiteId: DESTINATION_ID,
    truckNumber: 'TN-01-AB-1234',
    driverName: 'Test Driver',
    lines: [
      {
        itemId: ITEM_ID,
        grade: 'GOOD',
        quantityBase: 100,
        enteredQuantity: 100,
        enteredUnit: 'KG',
      },
    ],
  };
}

function validReceipt() {
  return {
    lines: [
      {
        transferLineId: LINE_ID,
        receivedQuantity: 100,
        receivedEnteredQuantity: 100,
        receivedEnteredUnit: 'KG',
      },
    ],
  };
}

describe('Transfer dispatch validation', () => {
  it('accepts a valid dispatch request', () => {
    expect(
      dispatchTransferSchema.safeParse(validDispatch()).success,
    ).toBe(true);
  });

  it('rejects identical source and destination', () => {
    const input = validDispatch();
    input.destinationSiteId = SOURCE_ID;

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('rejects zero dispatch quantity', () => {
    const input = validDispatch();
    input.lines[0].quantityBase = 0;

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('rejects negative dispatch quantity', () => {
    const input = validDispatch();
    input.lines[0].quantityBase = -10;

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('accepts quantities with three decimal places', () => {
    const input = validDispatch();
    input.lines[0].quantityBase = 10.125;
    input.lines[0].enteredQuantity = 10.125;

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(true);
  });

  it('rejects quantities exceeding three decimal places', () => {
    const input = validDispatch();
    input.lines[0].quantityBase = 10.1234;

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('rejects an empty transfer', () => {
    const input = validDispatch();
    input.lines = [];

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('rejects invalid item IDs', () => {
    const input = validDispatch();
    input.lines[0].itemId = 'invalid-id';

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('rejects duplicate item and grade combinations', () => {
    const input = validDispatch();
    input.lines.push({ ...input.lines[0] });

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('rejects unexpected companyId fields', () => {
    const input = {
      ...validDispatch(),
      companyId: SOURCE_ID,
    };

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('rejects unexpected status fields', () => {
    const input = {
      ...validDispatch(),
      status: 'RECEIVED',
    };

    expect(
      dispatchTransferSchema.safeParse(input).success,
    ).toBe(false);
  });
});

describe('Transfer receipt validation', () => {
  it('accepts a valid receipt request', () => {
    expect(
      receiveTransferSchema.safeParse(validReceipt()).success,
    ).toBe(true);
  });

  it('accepts a partial receipt with a reason', () => {
    const input = {
      lines: [
        {
          ...validReceipt().lines[0],
          receivedQuantity: 95,
          receivedEnteredQuantity: 95,
          discrepancyReason: 'Five kilograms missing',
        },
      ],
    };

    expect(
      receiveTransferSchema.safeParse(input).success,
    ).toBe(true);
  });

  it('accepts zero received quantity for total loss', () => {
    const input = {
      lines: [
        {
          ...validReceipt().lines[0],
          receivedQuantity: 0,
          receivedEnteredQuantity: 0,
          discrepancyReason: 'Goods lost in transit',
        },
      ],
    };

    expect(
      receiveTransferSchema.safeParse(input).success,
    ).toBe(true);
  });

  it('rejects negative received quantity', () => {
    const input = validReceipt();
    input.lines[0].receivedQuantity = -5;

    expect(
      receiveTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('rejects duplicate transfer lines', () => {
    const input = validReceipt();
    input.lines.push({ ...input.lines[0] });

    expect(
      receiveTransferSchema.safeParse(input).success,
    ).toBe(false);
  });

  it('rejects empty receipt lines', () => {
    expect(
      receiveTransferSchema.safeParse({ lines: [] }).success,
    ).toBe(false);
  });
});

describe('Discrepancy closure validation', () => {
  it('accepts a valid closure reason', () => {
    expect(
      closeDiscrepancySchema.safeParse({
        closureReason: 'Stock loss verified and approved',
      }).success,
    ).toBe(true);
  });

  it('rejects an empty closure reason', () => {
    expect(
      closeDiscrepancySchema.safeParse({
        closureReason: '',
      }).success,
    ).toBe(false);
  });

  it('rejects a whitespace-only closure reason', () => {
    expect(
      closeDiscrepancySchema.safeParse({
        closureReason: '   ',
      }).success,
    ).toBe(false);
  });
});

describe('Transfer ID validation', () => {
  it('accepts a valid UUID', () => {
    expect(
      transferIdSchema.safeParse(LINE_ID).success,
    ).toBe(true);
  });

  it('rejects an invalid UUID', () => {
    expect(
      transferIdSchema.safeParse('invalid-id').success,
    ).toBe(false);
  });
});
