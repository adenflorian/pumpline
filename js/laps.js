// Finds laps from GPS: pick a spot on the track that you pass through, heading the same way, as often as possible.

const MAX_GPS_ACCURACY_METERS = 20;
const METERS_PER_DEGREE_LAT = 110540;
const METERS_PER_DEGREE_LON_AT_EQUATOR = 111320;
const MIN_HEADING_MOVE_METERS = 1;

const LAP_GATE_RADIUS_METERS = 8;
// You must ride this far from the gate before passing it again counts, so GPS jitter can't split a pass.
const LAP_GATE_REARM_METERS = 18;
const LAP_HEADING_TOLERANCE_DEGREES = 60;
const MIN_LAP_SECONDS = 6;
const MAX_LAP_SECONDS = 300;
const MIN_LAP_RIDING_FRACTION = 0.7;
const MIN_GPS_POINTS_FOR_LAPS = 20;
const MAX_GATE_CANDIDATES = 400;

// Converts raw fixes into flat x/y meters, with speed and heading filled in where the phone left them out.
export function prepareGps(gps) {
  const fixes = gps
    .filter((fix) => Number.isFinite(fix.lat) && Number.isFinite(fix.lon))
    .filter((fix) => !Number.isFinite(fix.accuracyMeters) || fix.accuracyMeters <= MAX_GPS_ACCURACY_METERS)
    .sort((a, b) => a.tMs - b.tMs);
  if (!fixes.length) return [];

  const originLat = fixes[0].lat;
  const originLon = fixes[0].lon;
  const metersPerDegreeLon = METERS_PER_DEGREE_LON_AT_EQUATOR * Math.cos((originLat * Math.PI) / 180);
  const points = fixes.map((fix) => ({
    tMs: fix.tMs,
    xMeters: (fix.lon - originLon) * metersPerDegreeLon,
    yMeters: (fix.lat - originLat) * METERS_PER_DEGREE_LAT,
    speedMps: Number.isFinite(fix.speedMps) && fix.speedMps >= 0 ? fix.speedMps : NaN,
    headingDegrees: NaN,
  }));

  points.forEach((point, i) => {
    const before = points[Math.max(0, i - 1)];
    const after = points[Math.min(points.length - 1, i + 1)];
    const dx = after.xMeters - before.xMeters;
    const dy = after.yMeters - before.yMeters;
    const distanceMeters = Math.hypot(dx, dy);
    const seconds = (after.tMs - before.tMs) / 1000;

    if (distanceMeters >= MIN_HEADING_MOVE_METERS) point.headingDegrees = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (!Number.isFinite(point.speedMps) && seconds > 0) point.speedMps = distanceMeters / seconds;
  });
  return points;
}

export function detectLaps(gpsPoints, riding, indexAtMs, sampleRateHz) {
  const ridingPoints = gpsPoints.filter((point) => {
    const index = indexAtMs(point.tMs);
    return index >= 0 && index < riding.length && riding[index] && Number.isFinite(point.headingDegrees);
  });
  if (ridingPoints.length < MIN_GPS_POINTS_FOR_LAPS) return [];

  const stride = Math.max(1, Math.ceil(ridingPoints.length / MAX_GATE_CANDIDATES));
  let best = null;
  for (let c = 0; c < ridingPoints.length; c += stride) {
    const passTimesMs = findGatePasses(ridingPoints, ridingPoints[c]);
    const laps = lapsFromPasses(passTimesMs, riding, indexAtMs, sampleRateHz);
    if (!laps.length) continue;

    const lapSpreadSeconds = spread(laps.map((lap) => lap.endIndex - lap.startIndex)) / sampleRateHz;
    const isMoreLaps = !best || laps.length > best.laps.length;
    const isSteadierTie = best && laps.length === best.laps.length && lapSpreadSeconds < best.lapSpreadSeconds;
    if (isMoreLaps || isSteadierTie) best = { laps, lapSpreadSeconds };
  }
  return best ? best.laps : [];
}

function findGatePasses(points, gate) {
  const passTimesMs = [];
  let isArmed = true;
  let closest = null;

  for (const point of points) {
    const distanceMeters = Math.hypot(point.xMeters - gate.xMeters, point.yMeters - gate.yMeters);
    const isHeadingSameWay = headingDifference(point.headingDegrees, gate.headingDegrees) <= LAP_HEADING_TOLERANCE_DEGREES;
    const isInsideGate = distanceMeters <= LAP_GATE_RADIUS_METERS && isHeadingSameWay;

    if (isInsideGate && (closest || isArmed)) {
      if (!closest || distanceMeters < closest.distanceMeters) closest = { tMs: point.tMs, distanceMeters };
    } else if (!isInsideGate && closest) {
      passTimesMs.push(closest.tMs);
      closest = null;
      isArmed = false;
    }
    if (distanceMeters >= LAP_GATE_REARM_METERS) isArmed = true;
  }
  if (closest) passTimesMs.push(closest.tMs);
  return passTimesMs;
}

function lapsFromPasses(passTimesMs, riding, indexAtMs, sampleRateHz) {
  const laps = [];
  for (let k = 1; k < passTimesMs.length; k++) {
    const startIndex = indexAtMs(passTimesMs[k - 1]);
    const endIndex = indexAtMs(passTimesMs[k]);
    const durationSeconds = (endIndex - startIndex) / sampleRateHz;
    if (durationSeconds < MIN_LAP_SECONDS || durationSeconds > MAX_LAP_SECONDS) continue;

    let ridingCount = 0;
    for (let i = startIndex; i < endIndex; i++) ridingCount += riding[i];
    if (ridingCount / (endIndex - startIndex) < MIN_LAP_RIDING_FRACTION) continue;

    laps.push({ startIndex, endIndex });
  }
  return laps;
}

function headingDifference(a, b) {
  const difference = Math.abs(a - b) % 360;
  return difference > 180 ? 360 - difference : difference;
}

function spread(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}
