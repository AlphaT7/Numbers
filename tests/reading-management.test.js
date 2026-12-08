import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMergeableStore } from 'tinybase';
import { addReading, deleteReading, importReadings, listReadings, serializeReadings, updateReading } from '../public/js/data.js';

test('editing and deleting readings preserve their identity and merge across stores', () => {
  const first = createMergeableStore();
  const second = createMergeableStore();
  addReading(first, { value: 100, measuredAt: '2026-01-01T10:00:00.000Z', context: 'Fasting' });
  const [{ id }] = listReadings(first);
  first.setCell('readings', id, 'extra', 'preserved');
  second.merge(first);

  assert.equal(updateReading(first, id, { value: 125, measuredAt: '2026-01-01T11:00:00.000Z', context: '' }), true);
  assert.deepEqual({ ...first.getRow('readings', id) }, {
    value: 125, measuredAt: '2026-01-01T11:00:00.000Z', extra: 'preserved'
  });

  second.merge(first);
  assert.deepEqual(second.getRow('readings', id), first.getRow('readings', id));

  deleteReading(first, id);
  second.merge(first);
  assert.equal(second.hasRow('readings', id), false);
  assert.equal(updateReading(first, id, { value: 90, measuredAt: '2026-01-01T12:00:00.000Z' }), false);
  assert.equal(first.hasRow('readings', id), false);
});

test('notes can be added, edited, preserved, cleared and merged with legacy readings', () => {
  const first = createMergeableStore();
  const second = createMergeableStore();
  addReading(first, { value: 100, measuredAt: '2026-01-01T10:00:00.000Z', notes: 'Breakfast\n<not markup>' });
  addReading(first, { value: 110, measuredAt: '2026-01-02T10:00:00.000Z', context: 'Fasting' });
  const readings = listReadings(first);
  const withNotes = readings.find((reading) => reading.value === 100);
  const legacy = readings.find((reading) => reading.value === 110);
  assert.equal(withNotes.notes, 'Breakfast\n<not markup>');
  assert.equal(legacy.notes, undefined);
  second.merge(first);
  assert.equal(listReadings(second).find(({ id }) => id === withNotes.id).notes, withNotes.notes);

  assert.equal(updateReading(first, legacy.id, { value: 110, measuredAt: legacy.measuredAt, context: legacy.context, notes: 'Added later' }), true);
  assert.equal(updateReading(first, withNotes.id, { value: 101, measuredAt: withNotes.measuredAt }), true);
  assert.equal(first.getCell('readings', withNotes.id, 'notes'), withNotes.notes);
  second.merge(first);
  assert.equal(second.getCell('readings', legacy.id, 'notes'), 'Added later');

  assert.equal(updateReading(second, legacy.id, { value: 110, measuredAt: legacy.measuredAt, context: legacy.context, notes: '' }), true);
  first.merge(second);
  assert.equal(first.hasCell('readings', legacy.id, 'notes'), false);
  assert.equal(first.getCell('readings', legacy.id, 'context'), 'Fasting');
});

test('reading exports round-trip and repeated imports skip existing records', () => {
  const source = createMergeableStore();
  addReading(source, { value: 100, measuredAt: '2026-01-01T10:00:00.000Z', context: 'Fasting', notes: 'Before breakfast' });
  addReading(source, { value: 125, measuredAt: '2026-01-02T10:00:00.000Z' });
  const backup = serializeReadings(source);
  const destination = createMergeableStore();

  assert.deepEqual(importReadings(destination, backup), { imported: 2, skipped: 0 });
  assert.deepEqual(listReadings(destination), listReadings(source));
  assert.deepEqual(importReadings(destination, backup), { imported: 0, skipped: 2 });
  assert.equal(listReadings(destination).length, 2);
});

test('invalid reading imports do not modify the store', () => {
  const store = createMergeableStore();
  addReading(store, { value: 100, measuredAt: '2026-01-01T10:00:00.000Z' });
  const original = listReadings(store);
  const invalid = JSON.stringify({
    format: 'meridian-tally-readings',
    version: 1,
    readings: [
      { id: 'valid', value: 120, measuredAt: '2026-01-02T10:00:00.000Z' },
      { id: 'invalid', value: 'not a number', measuredAt: '2026-01-03T10:00:00.000Z' }
    ]
  });

  assert.throws(() => importReadings(store, invalid), /invalid reading/);
  assert.deepEqual(listReadings(store), original);
  assert.throws(() => importReadings(store, '{"format":"other","version":1,"readings":[]}'), /not a supported/);
  assert.throws(() => importReadings(store, JSON.stringify({
    format: 'meridian-tally-readings', version: 1,
    readings: [{ id: '__proto__', value: 120, measuredAt: '2026-01-02T10:00:00.000Z' }]
  })), /invalid reading/);
  assert.deepEqual(listReadings(store), original);
});

test('imports preserve distinct identical readings and do not overwrite ID conflicts', () => {
  const store = createMergeableStore();
  store.setRow('readings', 'existing', { value: 100, measuredAt: '2026-01-01T10:00:00.000Z' });
  const backup = JSON.stringify({
    format: 'meridian-tally-readings',
    version: 1,
    readings: [
      { id: 'existing', value: 120, measuredAt: '2026-01-02T10:00:00.000Z' },
      { id: 'same-a', value: 110, measuredAt: '2026-01-03T10:00:00.000Z' },
      { id: 'same-b', value: 110, measuredAt: '2026-01-03T10:00:00.000Z' }
    ]
  });

  assert.deepEqual(importReadings(store, backup), { imported: 3, skipped: 0 });
  assert.equal(store.getCell('readings', 'existing', 'value'), 100);
  assert.equal(listReadings(store).filter(({ value }) => value === 110).length, 2);
  assert.deepEqual(importReadings(store, backup), { imported: 0, skipped: 3 });
  assert.equal(listReadings(store).length, 4);
});
