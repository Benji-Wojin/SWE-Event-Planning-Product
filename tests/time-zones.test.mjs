import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

let tz, dp;
before(async () => {
  const [tzRes, dpRes] = await Promise.all([
    build({ entryPoints: ['lib/time-zones.ts'], bundle: true, write: false, format: 'esm', platform: 'node' }),
    build({ entryPoints: ['lib/date-picker-utils.ts'], bundle: true, write: false, format: 'esm', platform: 'node' }),
  ]);
  tz = await import('data:text/javascript;base64,' + Buffer.from(tzRes.outputFiles[0].text).toString('base64'));
  dp = await import('data:text/javascript;base64,' + Buffer.from(dpRes.outputFiles[0].text).toString('base64'));
});

test('buildTimeZoneOptions groups US & Canada first with human-readable labels and dynamic DST offsets', () => {
  const winter = tz.buildTimeZoneOptions('America/Los_Angeles', new Date('2026-01-15T12:00:00Z'));
  const summer = tz.buildTimeZoneOptions('America/Los_Angeles', new Date('2026-07-15T12:00:00Z'));

  assert.equal(winter[0].group, 'US & Canada');
  assert.equal(winter[0].value, 'America/Los_Angeles');
  assert.match(winter[0].label, /Pacific Time.*Los Angeles.*San Francisco.*UTC-8/);
  assert.match(summer[0].label, /Pacific Time.*Los Angeles.*San Francisco.*UTC-7/);

  // No duplicate IANA values across groups.
  const values = winter.map(option => option.value);
  assert.equal(new Set(values).size, values.length);
  assert.ok(values.includes('UTC'));
  assert.ok(values.includes('Europe/London'));
  assert.ok(values.includes('Asia/Tokyo'));
});

test('filterTimeZoneOptions matches friendly cities, abbreviations, and UTC offsets', () => {
  const options = tz.buildTimeZoneOptions('', new Date('2026-01-15T12:00:00Z'));
  assert.equal(tz.filterTimeZoneOptions(options, 'PST')[0]?.value, 'America/Los_Angeles');
  assert.equal(tz.filterTimeZoneOptions(options, 'San Francisco')[0]?.value, 'America/Los_Angeles');
  assert.equal(tz.filterTimeZoneOptions(options, 'EST')[0]?.value, 'America/New_York');
  assert.equal(tz.filterTimeZoneOptions(options, 'Boston')[0]?.value, 'America/New_York');
  assert.equal(tz.filterTimeZoneOptions(options, 'Tokyo')[0]?.value, 'Asia/Tokyo');
  assert.equal(tz.filterTimeZoneOptions(options, 'London')[0]?.value, 'Europe/London');
});

test('buildTimeZoneOptions preserves uncommon or legacy saved zone identifiers without resetting them', () => {
  const options = tz.buildTimeZoneOptions('US/Pacific', new Date('2026-01-15T12:00:00Z'));
  const preserved = options.find(option => option.value === 'US/Pacific');
  assert.ok(preserved);
  assert.equal(preserved.group, 'All time zones');
});

test('date-picker helpers round-trip YYYY-MM-DD with zero timezone drift and respect minDate on presets', () => {
  const parsed = dp.parseIsoDay('2027-01-15');
  assert.ok(parsed instanceof Date);
  assert.equal(dp.formatIsoDay(parsed), '2027-01-15');
  assert.equal(dp.parseIsoDay('2027-02-30'), undefined);
  assert.match(dp.formatDisplayDay('2027-01-15'), /Fri.*Jan 15.*2027/);

  const base = new Date(2027, 0, 11); // Mon, Jan 11, 2027
  assert.equal(dp.relativeDayHint('2027-01-11', base), 'Today');
  assert.equal(dp.relativeDayHint('2027-01-12', base), 'Tomorrow');
  assert.equal(dp.relativeDayHint('2027-01-15', base), 'In 4 days');
  assert.equal(dp.relativeDayHint('2027-01-08', base), '3 days ago');

  const presets = dp.buildDatePresets(base);
  assert.deepEqual(
    presets.map(p => [p.label, p.value]),
    [
      ['Today', '2027-01-11'],
      ['Next Fri', '2027-01-15'],
      ['In 2 wks', '2027-01-25'],
      ['In 1 mo', '2027-02-11'],
    ],
  );
  const clamped = dp.buildDatePresets(base, '2027-01-20');
  assert.deepEqual(clamped.map(p => p.label), ['In 2 wks', 'In 1 mo']);
});
