import test from 'node:test';
import assert from 'node:assert/strict';
import { validateKpiSubrowValue } from '../src/features/kpi/kpiSchema.js';

const item = { id: 'A_1a', calcType: 'ratio_two' };
const check = (value) => validateKpiSubrowValue(item, { key: 'x' }, value);

test('Angka dengan satu titik dan tiga digit ditolak karena ambigu', () => {
  for (const value of ['1.500', '12.750', '2.000']) {
    const result = check(value);
    assert.equal(result.valid, false, value);
    assert.match(result.error, /dua cara/);
  }
  for (const value of ['1500', '1,5', '3,5', '3.5', '0.125', '95.25', '1.500.000', '1.500,5']) {
    assert.equal(check(value).valid, true, value);
  }
});
