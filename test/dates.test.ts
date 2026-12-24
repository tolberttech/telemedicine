import assert from 'node:assert/strict';
import { test } from 'node:test';
import { date } from '../web/src/format.ts';

test('birth dates show the day that was entered, also before Liberia changed its clocks in 1972', () => {
  assert.equal(date('1958-03-01'), '1 Mar 1958');
  assert.equal(date('1971-12-31'), '31 Dec 1971');
  assert.equal(date('2021-03-04'), '4 Mar 2021');
});
