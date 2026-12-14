// Turns a raw recording into pump track metrics.
// Pure functions only, so the same code runs in the browser, in Node tests and later in a native wrapper.

import { MOTION_FIELD_COUNT } from './ride-format.js';
import { bandpass, derivative, highpass, lowpass, meanAndStdDev, median, rollingRmsOfPower } from './dsp.js';
import { detectLaps, prepareGps } from './laps.js';

export const ANALYSIS_SAMPLE_RATE_HZ = 50;
export const GRAVITY_MPS2 = 9.80665;
export const MPS_TO_MPH = 2.23694;

// Phones deliver samples unevenly; a longer hole means the app was in the background.
const MAX_SAMPLE_GAP_MS = 500;
// Ignore the first and last seconds, when you're tapping the phone and stowing it.
const EDGE_TRIM_SECONDS = 4;
const MIN_RECORDING_SECONDS = 10;

// Pumping happens at roughly 0.5–2 times a second; vibration and harsh hits are much faster.
const PUMP_BAND_LOW_HZ = 0.4;
const PUMP_BAND_HIGH_HZ = 3;
const CHATTER_CUTOFF_HZ = 4;
const SMOOTH_MOTION_CUTOFF_HZ = 12;
const FALLBACK_GRAVITY_CUTOFF_HZ = 0.3;

const RIDING_SPEED_THRESHOLD_MPS = 1.5;
const RIDING_MOTION_RMS_THRESHOLD_MPS2 = 1.2;
const RIDING_MOTION_WINDOW_SECONDS = 2;
const RIDING_GAP_FILL_SECONDS = 2;
const MIN_RIDING_SEGMENT_SECONDS = 5;
const MAX_GPS_GAP_MS = 4000;

const PUMP_HYSTERESIS_FRACTION = 0.3;
const MIN_PUMP_CYCLE_SECONDS = 0.33;
const MAX_PUMP_CYCLE_SECONDS = 2.5;
const MIN_PUMPS_FOR_SCORES = 4;

const TIMELINE_STEP_SECONDS = 0.25;
const PATH_ROUGHNESS_WINDOW_SECONDS = 1;

export function analyzeRide({ motion, gps = [] }) {
  const sampleRateHz = ANALYSIS_SAMPLE_RATE_HZ;
  const signals = resampleMotion(motion, sampleRateHz);
  if (!signals || signals.length < MIN_RECORDING_SECONDS * sampleRateHz) {
    return { ok: false, reason: 'This recording is too short to analyze.' };
  }

  const components = splitGravity(signals, sampleRateHz);
  const gpsPoints = prepareGps(gps);
  const speedMps = buildSpeedTrack(gpsPoints, signals, sampleRateHz);
  const riding = detectRiding(signals, components, speedMps, sampleRateHz);

  const bands = filterBands(components, sampleRateHz);
  const pumpCycles = detectPumpCycles(bands.pump, riding, sampleRateHz);
  const context = { sampleRateHz, signals, riding, bands, pumpCycles, speedMps };
  const indexAtMs = (tMs) => Math.round(((tMs - signals.t0Ms) * sampleRateHz) / 1000);

  const laps = detectLaps(gpsPoints, riding, indexAtMs, sampleRateHz).map((lap, index) => ({
    number: index + 1,
    startSeconds: lap.startIndex / sampleRateHz,
    durationSeconds: (lap.endIndex - lap.startIndex) / sampleRateHz,
    startIndex: lap.startIndex,
    endIndex: lap.endIndex,
    ...summarizeRange(lap.startIndex, lap.endIndex, context),
  }));
  const bestLap = laps.reduce((best, lap) => (!best || lap.durationSeconds < best.durationSeconds ? lap : best), null);

  return {
    ok: true,
    durationSeconds: signals.length / sampleRateHz,
    hasGps: gpsPoints.length > 0,
    overall: summarizeRange(0, signals.length, context),
    laps,
    bestLapNumber: bestLap ? bestLap.number : null,
    timeline: buildTimeline(context),
    path: buildPath(gpsPoints, context, laps, indexAtMs),
  };
}

// A short, storable digest for the ride list.
export function summarizeForList(analysis) {
  if (!analysis.ok) return { ok: false };
  const bestLap = analysis.laps.find((lap) => lap.number === analysis.bestLapNumber);
  return {
    ok: true,
    ridingSeconds: analysis.overall.ridingSeconds,
    lapCount: analysis.laps.length,
    bestLapSeconds: bestLap ? bestLap.durationSeconds : null,
    smoothnessScore: analysis.overall.smoothnessScore,
    pumpsPerMinute: analysis.overall.pumpsPerMinute,
  };
}

function resampleMotion(motion, sampleRateHz) {
  const sourceCount = Math.floor(motion.length / MOTION_FIELD_COUNT);
  if (sourceCount < 2) return null;

  const t0Ms = motion[0];
  const endMs = motion[(sourceCount - 1) * MOTION_FIELD_COUNT];
  const stepMs = 1000 / sampleRateHz;
  const length = Math.floor((endMs - t0Ms) / stepMs) + 1;

  const channelOffsets = { ax: 1, ay: 2, az: 3, ix: 4, iy: 5, iz: 6 };
  const output = { length, t0Ms, valid: new Uint8Array(length) };
  for (const name of Object.keys(channelOffsets)) output[name] = new Float64Array(length);

  let source = 0;
  for (let i = 0; i < length; i++) {
    const tMs = t0Ms + i * stepMs;
    while (source < sourceCount - 2 && motion[(source + 1) * MOTION_FIELD_COUNT] <= tMs) source++;

    const baseA = source * MOTION_FIELD_COUNT;
    const baseB = baseA + MOTION_FIELD_COUNT;
    const tA = motion[baseA];
    const tB = motion[baseB];
    const fraction = tB > tA ? Math.min(1, Math.max(0, (tMs - tA) / (tB - tA))) : 0;

    output.valid[i] = tB - tA <= MAX_SAMPLE_GAP_MS ? 1 : 0;
    for (const [name, offset] of Object.entries(channelOffsets)) {
      output[name][i] = motion[baseA + offset] + (motion[baseB + offset] - motion[baseA + offset]) * fraction;
    }
  }
  return output;
}

// Splits motion into "up/down" (along gravity) and "sideways" parts, whatever way the phone is held.
function splitGravity(signals, sampleRateHz) {
  const { length } = signals;
  const finiteUserSamples = signals.ax.reduce((count, value) => count + (Number.isFinite(value) ? 1 : 0), 0);
  const hasUserAcceleration = finiteUserSamples > 0.9 * length;

  let userX, userY, userZ, gravityX, gravityY, gravityZ;
  if (hasUserAcceleration) {
    userX = fillMissing(signals.ax);
    userY = fillMissing(signals.ay);
    userZ = fillMissing(signals.az);
    gravityX = signals.ix.map((value, i) => value - userX[i]);
    gravityY = signals.iy.map((value, i) => value - userY[i]);
    gravityZ = signals.iz.map((value, i) => value - userZ[i]);
  } else {
    // Some browsers only report acceleration with gravity mixed in, so estimate gravity as its slow part.
    gravityX = lowpass(signals.ix, FALLBACK_GRAVITY_CUTOFF_HZ, sampleRateHz);
    gravityY = lowpass(signals.iy, FALLBACK_GRAVITY_CUTOFF_HZ, sampleRateHz);
    gravityZ = lowpass(signals.iz, FALLBACK_GRAVITY_CUTOFF_HZ, sampleRateHz);
    userX = signals.ix.map((value, i) => value - gravityX[i]);
    userY = signals.iy.map((value, i) => value - gravityY[i]);
    userZ = signals.iz.map((value, i) => value - gravityZ[i]);
  }

  const vertical = new Float64Array(length);
  const sideX = new Float64Array(length);
  const sideY = new Float64Array(length);
  const sideZ = new Float64Array(length);
  let upX = 0;
  let upY = 0;
  let upZ = 1;

  for (let i = 0; i < length; i++) {
    const gravityMagnitude = Math.hypot(gravityX[i], gravityY[i], gravityZ[i]);
    if (gravityMagnitude > 1) {
      upX = gravityX[i] / gravityMagnitude;
      upY = gravityY[i] / gravityMagnitude;
      upZ = gravityZ[i] / gravityMagnitude;
    }

    // "Including gravity" reads +9.8 pointing up at rest, so positive values here mean upward.
    // If a browser flips both readings, the dot product's sign still comes out the same.
    const up = userX[i] * upX + userY[i] * upY + userZ[i] * upZ;
    vertical[i] = up;
    sideX[i] = userX[i] - up * upX;
    sideY[i] = userY[i] - up * upY;
    sideZ[i] = userZ[i] - up * upZ;
  }

  return { userX, userY, userZ, vertical, sideX, sideY, sideZ };
}

function fillMissing(values) {
  const output = new Float64Array(values.length);
  let last = 0;
  for (let i = 0; i < values.length; i++) {
    if (Number.isFinite(values[i])) last = values[i];
    output[i] = last;
  }
  return output;
}

function buildSpeedTrack(gpsPoints, signals, sampleRateHz) {
  const speedMps = new Float64Array(signals.length).fill(NaN);
  if (gpsPoints.length < 2) return speedMps;

  let k = 0;
  for (let i = 0; i < signals.length; i++) {
    const tMs = signals.t0Ms + (i * 1000) / sampleRateHz;
    while (k < gpsPoints.length - 2 && gpsPoints[k + 1].tMs <= tMs) k++;

    const a = gpsPoints[k];
    const b = gpsPoints[k + 1];
    const isBetweenFixes = tMs >= a.tMs && tMs <= b.tMs;
    const isGapShort = b.tMs - a.tMs <= MAX_GPS_GAP_MS;
    const haveSpeeds = Number.isFinite(a.speedMps) && Number.isFinite(b.speedMps);
    if (!isBetweenFixes || !isGapShort || !haveSpeeds) continue;

    const fraction = b.tMs > a.tMs ? (tMs - a.tMs) / (b.tMs - a.tMs) : 0;
    speedMps[i] = a.speedMps + (b.speedMps - a.speedMps) * fraction;
  }
  return speedMps;
}

// Riding = moving faster than walking pace (GPS) or, without GPS, moving the phone around a lot.
function detectRiding(signals, components, speedMps, sampleRateHz) {
  const { length } = signals;
  const motionPower = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    motionPower[i] = components.userX[i] ** 2 + components.userY[i] ** 2 + components.userZ[i] ** 2;
  }
  const motionRms = rollingRmsOfPower(motionPower, RIDING_MOTION_WINDOW_SECONDS * sampleRateHz);

  const edgeSamples = Math.round(EDGE_TRIM_SECONDS * sampleRateHz);
  const riding = new Uint8Array(length);
  for (let i = edgeSamples; i < length - edgeSamples; i++) {
    if (!signals.valid[i]) continue;
    const speed = speedMps[i];
    riding[i] = Number.isFinite(speed)
      ? speed >= RIDING_SPEED_THRESHOLD_MPS
      : motionRms[i] >= RIDING_MOTION_RMS_THRESHOLD_MPS2;
  }

  setShortRuns(riding, 0, RIDING_GAP_FILL_SECONDS * sampleRateHz, 1, signals.valid);
  setShortRuns(riding, 1, MIN_RIDING_SEGMENT_SECONDS * sampleRateHz, 0);
  return riding;
}

// Flips runs of `value` shorter than maxLength to `replacement` (only interior runs for gap filling).
function setShortRuns(mask, value, maxLength, replacement, valid) {
  let runStart = -1;
  for (let i = 0; i <= mask.length; i++) {
    const isInRun = i < mask.length && mask[i] === value;
    if (isInRun && runStart < 0) runStart = i;
    if (isInRun || runStart < 0) continue;

    const isShort = i - runStart < maxLength;
    const isInterior = runStart > 0 && i < mask.length;
    const isFillingGaps = value === 0;
    if (isShort && (!isFillingGaps || isInterior)) {
      for (let k = runStart; k < i; k++) {
        if (!valid || valid[k]) mask[k] = replacement;
      }
    }
    runStart = -1;
  }
}

function filterBands(components, sampleRateHz) {
  const band = (signal) => bandpass(signal, PUMP_BAND_LOW_HZ, PUMP_BAND_HIGH_HZ, sampleRateHz);
  const fast = (signal) => highpass(signal, CHATTER_CUTOFF_HZ, sampleRateHz);

  const pump = band(components.vertical);
  const sway = sumOfSquares([band(components.sideX), band(components.sideY), band(components.sideZ)]);
  const chatter = sumOfSquares([fast(components.userX), fast(components.userY), fast(components.userZ)]);

  const smoothVertical = lowpass(highpass(components.vertical, PUMP_BAND_LOW_HZ, sampleRateHz), SMOOTH_MOTION_CUTOFF_HZ, sampleRateHz);
  const verticalJerk = derivative(smoothVertical, sampleRateHz);

  return { pump, swayPower: sway, chatterPower: chatter, smoothVertical, verticalJerk };
}

function sumOfSquares(signals) {
  const output = new Float64Array(signals[0].length);
  for (const signal of signals) {
    for (let i = 0; i < signal.length; i++) output[i] += signal[i] ** 2;
  }
  return output;
}

// One pump = one full up-and-down swing of the pump-band signal, with hysteresis so noise can't double count.
function detectPumpCycles(pump, riding, sampleRateHz) {
  let powerSum = 0;
  let ridingCount = 0;
  for (let i = 0; i < pump.length; i++) {
    if (!riding[i]) continue;
    powerSum += pump[i] ** 2;
    ridingCount++;
  }
  if (!ridingCount) return [];

  const threshold = PUMP_HYSTERESIS_FRACTION * Math.sqrt(powerSum / ridingCount);
  const cycles = [];
  let isArmed = false;
  let lastCrossing = -1;

  for (let i = 0; i < pump.length; i++) {
    if (!riding[i]) {
      isArmed = false;
      lastCrossing = -1;
      continue;
    }
    if (pump[i] < -threshold) {
      isArmed = true;
      continue;
    }
    if (!isArmed || pump[i] <= threshold) continue;

    if (lastCrossing >= 0) {
      const durationSeconds = (i - lastCrossing) / sampleRateHz;
      const isPlausiblePump = durationSeconds >= MIN_PUMP_CYCLE_SECONDS && durationSeconds <= MAX_PUMP_CYCLE_SECONDS;
      if (isPlausiblePump) cycles.push({ startIndex: lastCrossing, endIndex: i });
    }
    lastCrossing = i;
    isArmed = false;
  }
  return cycles;
}

function summarizeRange(startIndex, endIndex, context) {
  const { sampleRateHz, riding, bands, pumpCycles, speedMps } = context;
  let ridingSamples = 0;
  let pumpEnergy = 0;
  let swayEnergy = 0;
  let chatterEnergy = 0;
  let jerkEnergy = 0;
  let smoothEnergy = 0;
  let speedSum = 0;
  let speedCount = 0;
  let maxSpeedMps = 0;

  for (let i = startIndex; i < endIndex; i++) {
    if (!riding[i]) continue;
    ridingSamples++;
    pumpEnergy += bands.pump[i] ** 2;
    swayEnergy += bands.swayPower[i];
    chatterEnergy += bands.chatterPower[i];
    jerkEnergy += bands.verticalJerk[i] ** 2;
    smoothEnergy += bands.smoothVertical[i] ** 2;
    if (Number.isFinite(speedMps[i])) {
      speedSum += speedMps[i];
      speedCount++;
      maxSpeedMps = Math.max(maxSpeedMps, speedMps[i]);
    }
  }

  const ridingSeconds = ridingSamples / sampleRateHz;
  const cycleSeconds = pumpCycles
    .filter((cycle) => cycle.startIndex >= startIndex && cycle.endIndex <= endIndex)
    .map((cycle) => (cycle.endIndex - cycle.startIndex) / sampleRateHz);
  const hasEnoughPumps = cycleSeconds.length >= MIN_PUMPS_FOR_SCORES;

  const pumpRms = ridingSamples ? Math.sqrt(pumpEnergy / ridingSamples) : 0;
  const pumpFrequencyHz = hasEnoughPumps ? 1 / median(cycleSeconds) : null;
  const totalEnergy = pumpEnergy + swayEnergy + chatterEnergy;
  const percentOf = (energy) => (totalEnergy > 0 ? (100 * energy) / totalEnergy : 0);

  return {
    ridingSeconds,
    pumpCount: cycleSeconds.length,
    pumpsPerMinute: ridingSeconds > 0 ? (cycleSeconds.length * 60) / ridingSeconds : 0,
    pumpFrequencyHz,
    pumpStrengthG: pumpRms / GRAVITY_MPS2,
    smoothnessScore: hasEnoughPumps ? smoothnessScore(jerkEnergy, smoothEnergy, pumpFrequencyHz) : null,
    rhythmScore: hasEnoughPumps ? rhythmScore(cycleSeconds) : null,
    breakdown: {
      pumpPercent: percentOf(pumpEnergy),
      swayPercent: percentOf(swayEnergy),
      chatterPercent: percentOf(chatterEnergy),
    },
    wastedPercent: percentOf(chatterEnergy),
    avgSpeedMph: speedCount ? (speedSum / speedCount) * MPS_TO_MPH : null,
    maxSpeedMph: speedCount ? maxSpeedMps * MPS_TO_MPH : null,
  };
}

// A perfectly smooth wave at your pump rate scores 100. Jolts and chatter add jerk
// (sudden changes in acceleration) without adding useful motion, which pulls the score down.
function smoothnessScore(jerkEnergy, smoothEnergy, pumpFrequencyHz) {
  if (smoothEnergy <= 0 || jerkEnergy <= 0) return null;
  const idealJerkPerAccel = 2 * Math.PI * pumpFrequencyHz;
  const jerkRatio = Math.sqrt(jerkEnergy / smoothEnergy) / idealJerkPerAccel;
  return clampScore(100 / Math.max(1, jerkRatio));
}

// 100 = every pump took exactly as long as the others.
function rhythmScore(cycleSeconds) {
  const { mean, stdDev } = meanAndStdDev(cycleSeconds);
  return clampScore(100 * (1 - stdDev / mean));
}

function clampScore(value) {
  return Math.round(Math.min(100, Math.max(0, value)));
}

function buildTimeline({ sampleRateHz, riding, bands, speedMps, signals }) {
  const step = Math.round(TIMELINE_STEP_SECONDS * sampleRateHz);
  const timeline = { stepSeconds: TIMELINE_STEP_SECONDS, pumpG: [], chatterG: [], speedMph: [], riding: [] };

  for (let start = 0; start < signals.length; start += step) {
    const end = Math.min(signals.length, start + step);
    let pumpEnergy = 0;
    let chatterEnergy = 0;
    let ridingCount = 0;
    let speedSum = 0;
    let speedCount = 0;

    for (let i = start; i < end; i++) {
      pumpEnergy += bands.pump[i] ** 2;
      chatterEnergy += bands.chatterPower[i];
      ridingCount += riding[i];
      if (Number.isFinite(speedMps[i])) {
        speedSum += speedMps[i];
        speedCount++;
      }
    }

    const count = end - start;
    timeline.pumpG.push(Math.sqrt(pumpEnergy / count) / GRAVITY_MPS2);
    timeline.chatterG.push(Math.sqrt(chatterEnergy / count) / GRAVITY_MPS2);
    timeline.speedMph.push(speedCount ? (speedSum / speedCount) * MPS_TO_MPH : null);
    timeline.riding.push(ridingCount > count / 2);
  }
  return timeline;
}

// GPS points tagged with how rough the ride was there and whether you were speeding up or slowing down.
function buildPath(gpsPoints, context, laps, indexAtMs) {
  const { sampleRateHz, riding, bands, signals } = context;
  const halfWindow = Math.round((PATH_ROUGHNESS_WINDOW_SECONDS * sampleRateHz) / 2);
  const path = [];

  gpsPoints.forEach((point, k) => {
    const index = indexAtMs(point.tMs);
    if (index < 0 || index >= signals.length) return;

    let chatterEnergy = 0;
    let count = 0;
    for (let i = Math.max(0, index - halfWindow); i < Math.min(signals.length, index + halfWindow + 1); i++) {
      chatterEnergy += bands.chatterPower[i];
      count++;
    }

    const before = gpsPoints[k - 1];
    const after = gpsPoints[k + 1];
    const canMeasureSpeedChange = before && after && Number.isFinite(before.speedMps) && Number.isFinite(after.speedMps);
    const speedChangeMphPerSecond = canMeasureSpeedChange
      ? ((after.speedMps - before.speedMps) * MPS_TO_MPH * 1000) / (after.tMs - before.tMs)
      : 0;
    const lap = laps.find((candidate) => index >= candidate.startIndex && index < candidate.endIndex);

    path.push({
      xMeters: point.xMeters,
      yMeters: point.yMeters,
      timeSeconds: index / sampleRateHz,
      isRiding: riding[index] === 1,
      roughnessG: Math.sqrt(chatterEnergy / count) / GRAVITY_MPS2,
      speedChangeMphPerSecond,
      lapNumber: lap ? lap.number : null,
    });
  });
  return path;
}
