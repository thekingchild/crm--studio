import { describe, expect, it } from 'vitest';
import { formatDocumentNumber } from './numbering.js';

describe('document numbering engine', () => {
  const fixedDate = new Date('2026-12-08T00:00:00Z');
  const stubRand = (len: number, alpha: string) => alpha.slice(0, len);

  it('formats serial numbers with prefix, zero padding, and suffix', () => {
    expect(formatDocumentNumber({ mode: 'serial', prefix: 'INV-', suffix: '-NG', padding: 6 }, { sequenceNumber: 42 })).toBe('INV-000042-NG');
  });

  it('formats date-serial hybrid numbers', () => {
    expect(formatDocumentNumber({ mode: 'date_serial', prefix: 'EST-', padding: 4 }, { sequenceNumber: 7, date: fixedDate })).toBe('EST-202612-0007');
  });

  it('formats random alphanumeric and numeric numbers', () => {
    expect(formatDocumentNumber({ mode: 'random_alnum', prefix: 'CN-', randomLength: 6 }, { randomFn: stubRand })).toBe('CN-234567');
    expect(formatDocumentNumber({ mode: 'random_numeric', prefix: 'PROP-', randomLength: 5 }, { randomFn: stubRand })).toBe('PROP-01234');
  });

  it('formats custom patterns with client code and tokens', () => {
    expect(
      formatDocumentNumber(
        { mode: 'custom', prefix: 'INV/', customPattern: '{PREFIX}{YYYY}/{CLIENT_CODE}-{SEQ:4}' },
        { sequenceNumber: 19, date: fixedDate, clientCode: 'acme' },
      ),
    ).toBe('INV/2026/ACME-0019');
  });
});
