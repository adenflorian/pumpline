import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzeRide, summarizeForList } from '../js/analysis.js';
import { generateDemoRide } from '../js/demo.js';
import { rideFromFile, rideToFile } from '../js/ride-format.js';
import { APP_VERSION, CHANGELOG } from '../js/changelog.js';

test('demo ride finds its laps, pumps and best lap', () => {
  const analysis = analyzeRide(generateDemoRide().data);

  assert.ok(analysis.ok);
  assert.ok(analysis.laps.length >= 5 && analysis.laps.length <= 7, `laps: ${analysis.laps.length}`);
  assert.ok(analysis.overall.pumpsPerMinute > 45 && analysis.overall.pumpsPerMinute < 65);
  assert.ok(analysis.overall.rhythmScore > 80);
  assert.ok(analysis.overall.avgSpeedMph > 11 && analysis.overall.avgSpeedMph < 14);

  const fastestLap = Math.min(...analysis.laps.map((lap) => lap.durationSeconds));
  const bestLap = analysis.laps.find((lap) => lap.number === analysis.bestLapNumber);
  assert.equal(bestLap.durationSeconds, fastestLap);
});

test('rougher riding scores less smooth and wastes more motion', () => {
  const smooth = analyzeRide(generateDemoRide().data).overall;
  const rough = analyzeRide(generateDemoRide({ chatterScale: 3 }).data).overall;

  assert.ok(rough.smoothnessScore < smooth.smoothnessScore);
  assert.ok(rough.wastedPercent > smooth.wastedPercent);
});

test('rides without GPS still get motion metrics, just no laps', () => {
  const analysis = analyzeRide(generateDemoRide({ includeGps: false }).data);

  assert.ok(analysis.ok);
  assert.equal(analysis.laps.length, 0);
  assert.equal(analysis.hasGps, false);
  assert.ok(analysis.overall.ridingSeconds > 120);
  assert.ok(analysis.overall.smoothnessScore > 0);
});

test('too-short recordings are rejected politely', () => {
  const analysis = analyzeRide({ motion: new Float32Array(20), gps: [] });
  assert.equal(analysis.ok, false);
  assert.equal(summarizeForList(analysis).ok, false);
});

test('ride files round-trip through export and import', () => {
  const { meta, data } = generateDemoRide();
  const file = JSON.parse(JSON.stringify(rideToFile(meta, data)));
  const restored = rideFromFile(file);

  assert.equal(restored.data.motion.length, data.motion.length);
  assert.equal(restored.data.gps.length, data.gps.length);
  assert.throws(() => rideFromFile({ format: 'something-else' }));
});

test('service worker cache name matches the app version', () => {
  const serviceWorker = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(serviceWorker.includes(`pumpline-v${APP_VERSION}`), 'bump CACHE_NAME in sw.js with each release');
  assert.equal(CHANGELOG[0].version, APP_VERSION);
});
