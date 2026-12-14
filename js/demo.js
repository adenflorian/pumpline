// Builds a fake pump track session so the app can be tried (and tested) without riding.

import { MOTION_FIELD_COUNT, DEFAULT_PLACEMENT } from './ride-format.js';

const DEMO_SEED = 20261214;
const NATIVE_SAMPLE_RATE_HZ = 60;
const GPS_INTERVAL_SECONDS = 1;
const TOTAL_SECONDS = 190;
const RIDE_START_SECONDS = 12;
const RIDE_END_SECONDS = 178;

// An oval track about 135 m around, with a roller every 6 m.
const TRACK_HALF_LENGTH_METERS = 28;
const TRACK_HALF_WIDTH_METERS = 14;
const ROLLER_SPACING_METERS = 6;
const SPEED_SURGE_FRACTION = 0.05;
const SPEED_RAMP_SECONDS = 3;

// Phone in a top-tube bag, tilted 30° nose-up.
const PHONE_TILT_DEGREES = 30;
const GRAVITY_MPS2 = 9.80665;
const GPS_NOISE_METERS = 2;
const GPS_SPEED_NOISE_MPS = 0.25;
const GPS_ACCURACY_METERS = 5;
// A generic spot, not anyone's real track.
const ORIGIN_LAT = 45;
const ORIGIN_LON = -100;

// Each lap is ridden a bit differently, so the lap table has something to compare.
const LAP_PROFILES = [
  { pumpMps2: 3.5, chatterMps2: 0.9, speedMps: 5.2 },
  { pumpMps2: 4.2, chatterMps2: 0.7, speedMps: 5.6 },
  { pumpMps2: 4.6, chatterMps2: 0.6, speedMps: 5.8 },
  { pumpMps2: 3.0, chatterMps2: 1.5, speedMps: 5.0 },
  { pumpMps2: 4.8, chatterMps2: 0.5, speedMps: 6.1 },
  { pumpMps2: 4.4, chatterMps2: 0.6, speedMps: 5.9 },
  { pumpMps2: 4.6, chatterMps2: 0.55, speedMps: 6.0 },
];
const ROUGH_SECTION_CHATTER_MULTIPLIER = 2.5;

export function generateDemoRide({ chatterScale = 1, includeGps = true } = {}) {
  const random = mulberry32(DEMO_SEED);
  const gaussian = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

  const tilt = (PHONE_TILT_DEGREES * Math.PI) / 180;
  const up = [0, Math.sin(tilt), Math.cos(tilt)];
  const forward = [0, Math.cos(tilt), -Math.sin(tilt)];
  const right = [1, 0, 0];

  const sampleCount = TOTAL_SECONDS * NATIVE_SAMPLE_RATE_HZ;
  const motion = new Float32Array(sampleCount * MOTION_FIELD_COUNT);
  const gps = [];
  const dtSeconds = 1 / NATIVE_SAMPLE_RATE_HZ;
  const perimeterMeters = ellipsePerimeter();
  let angle = Math.PI / 2;
  let distanceMeters = 0;
  let previousSpeedMps = 0;

  for (let k = 0; k < sampleCount; k++) {
    const tSeconds = k * dtSeconds;
    const isRiding = tSeconds >= RIDE_START_SECONDS && tSeconds <= RIDE_END_SECONDS;
    const lap = LAP_PROFILES[Math.floor(distanceMeters / perimeterMeters) % LAP_PROFILES.length];
    const rollerPhase = (2 * Math.PI * distanceMeters) / ROLLER_SPACING_METERS;

    const secondsFromRideEdge = Math.min(tSeconds - RIDE_START_SECONDS, RIDE_END_SECONDS - tSeconds);
    const rampFraction = Math.min(1, Math.max(0, secondsFromRideEdge / SPEED_RAMP_SECONDS));
    const speedMps = isRiding ? rampFraction * lap.speedMps * (1 + SPEED_SURGE_FRACTION * Math.sin(rollerPhase)) : 0;
    const isRoughSection = Math.sin(angle) < -0.7;
    const chatterMps2 = isRiding
      ? lap.chatterMps2 * chatterScale * (isRoughSection ? ROUGH_SECTION_CHATTER_MULTIPLIER : 1)
      : tSeconds < 4 ? 1.5 : 0.05;

    const curvature = ellipseCurvature(angle);
    const verticalMps2 = (isRiding ? lap.pumpMps2 * Math.sin(rollerPhase) : 0) + gaussian() * chatterMps2;
    const forwardMps2 = (speedMps - previousSpeedMps) / dtSeconds + gaussian() * chatterMps2 * 0.6;
    const lateralMps2 = speedMps ** 2 * curvature + gaussian() * chatterMps2 * 0.6;
    const user = [0, 1, 2].map((axis) => verticalMps2 * up[axis] + forwardMps2 * forward[axis] + lateralMps2 * right[axis]);

    const base = k * MOTION_FIELD_COUNT;
    motion[base] = tSeconds * 1000;
    motion.set(user, base + 1);
    motion.set(user.map((value, axis) => value + GRAVITY_MPS2 * up[axis]), base + 4);
    motion[base + 7] = (speedMps * curvature * 180) / Math.PI;

    const isGpsTick = k % (GPS_INTERVAL_SECONDS * NATIVE_SAMPLE_RATE_HZ) === 0;
    if (includeGps && isGpsTick) gps.push(gpsFix(tSeconds, angle, speedMps, gaussian));

    previousSpeedMps = speedMps;
    distanceMeters += speedMps * dtSeconds;
    angle += (speedMps * dtSeconds) / ellipseSpeedPerRadian(angle);
  }

  return {
    meta: { name: 'Demo ride', startedAtIso: new Date().toISOString(), placement: DEFAULT_PLACEMENT, isDemo: true },
    data: { motion, gps },
  };
}

function gpsFix(tSeconds, angle, speedMps, gaussian) {
  const xMeters = TRACK_HALF_LENGTH_METERS * Math.cos(angle) + gaussian() * GPS_NOISE_METERS;
  const yMeters = TRACK_HALF_WIDTH_METERS * Math.sin(angle) + gaussian() * GPS_NOISE_METERS;
  const metersPerDegreeLon = 111320 * Math.cos((ORIGIN_LAT * Math.PI) / 180);
  return {
    tMs: tSeconds * 1000,
    lat: ORIGIN_LAT + yMeters / 110540,
    lon: ORIGIN_LON + xMeters / metersPerDegreeLon,
    accuracyMeters: GPS_ACCURACY_METERS,
    speedMps: Math.max(0, speedMps + gaussian() * GPS_SPEED_NOISE_MPS),
  };
}

function ellipseSpeedPerRadian(angle) {
  return Math.hypot(TRACK_HALF_LENGTH_METERS * Math.sin(angle), TRACK_HALF_WIDTH_METERS * Math.cos(angle));
}

function ellipseCurvature(angle) {
  return (TRACK_HALF_LENGTH_METERS * TRACK_HALF_WIDTH_METERS) / ellipseSpeedPerRadian(angle) ** 3;
}

function ellipsePerimeter() {
  const steps = 1000;
  let total = 0;
  for (let i = 0; i < steps; i++) total += (ellipseSpeedPerRadian((i / steps) * 2 * Math.PI) * 2 * Math.PI) / steps;
  return total;
}

// Tiny seeded random generator, so the demo ride is identical every time.
function mulberry32(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
