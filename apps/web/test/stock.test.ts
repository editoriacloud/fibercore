// Stock and plant rules the UI shows before the server is asked (FC-P10-002). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fiberName, movesFor, needs, parseSerials, whereIs } from '../src/lib/stock.ts';

test('the movements offered follow the item status, as the server rules do (D143)', () => {
  assert.deepEqual(movesFor({ status: 'in_stock', serial_number: 'X', quantity: 1 }), ['issue', 'transfer', 'install', 'rma', 'scrap']);
  assert.deepEqual(movesFor({ status: 'in_stock', serial_number: null, quantity: 5 }), ['issue', 'transfer', 'install', 'scrap'], 'no RMA for quantity stock');
  assert.deepEqual(movesFor({ status: 'issued', serial_number: null, quantity: 2 }), ['install', 'return', 'scrap']);
  assert.deepEqual(movesFor({ status: 'installed', serial_number: 'X', quantity: 1 }), ['return', 'rma', 'scrap']);
  assert.deepEqual(movesFor({ status: 'rma', serial_number: 'X', quantity: 1 }), ['return', 'scrap']);
  assert.deepEqual(movesFor({ status: 'scrapped', serial_number: 'X', quantity: 1 }), []);
  assert.deepEqual(movesFor({ status: 'in_stock', serial_number: null, quantity: 0 }), [], 'an emptied row moves nothing');
  assert.deepEqual(needs('issue'), { warehouse: false, technician: true });
  assert.deepEqual(needs('return'), { warehouse: true, technician: false });
});

test('scanned serial lists: trimmed, upper-cased, duplicates reported', () => {
  assert.deepEqual(parseSerials(' hwtc00000001\nHWTC00000002, HWTC00000001\n\n'), { serials: ['HWTC00000001', 'HWTC00000002'], duplicates: ['HWTC00000001'] });
  assert.deepEqual(parseSerials(''), { serials: [], duplicates: [] });
});

test('where an item is, and fibre names', () => {
  assert.equal(whereIs({ status: 'in_stock', warehouse_name: 'Central', technician_name: null, installed_on: null }), 'Central');
  assert.equal(whereIs({ status: 'issued', warehouse_name: null, technician_name: 'Amina', installed_on: null }), 'Amina');
  assert.equal(whereIs({ status: 'installed', warehouse_name: null, technician_name: null, installed_on: { type: 'onu', id: 'x', serial_number: 'HWTC1', external_ref: 'CUST-9' } }), 'CUST-9');
  assert.equal(fiberName({ cable_code: 'F-1', fiber_no: 3, color: 'green' }), 'F-1 · 3 (green)');
});
