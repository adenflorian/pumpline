// Shared shape of a recorded ride, used by the recorder, storage, analysis and file export.

export const RIDE_FILE_FORMAT = 'pumpline-ride';
export const RIDE_FILE_VERSION = 1;

// One motion sample is this many floats, packed back to back in a Float32Array.
// a* = acceleration without gravity (m/s²), i* = acceleration including gravity (m/s²),
// rot* = rotation rate (deg/s). tMs is milliseconds since recording started.
export const MOTION_FIELDS = ['tMs', 'ax', 'ay', 'az', 'ix', 'iy', 'iz', 'rotAlpha', 'rotBeta', 'rotGamma'];
export const MOTION_FIELD_COUNT = MOTION_FIELDS.length;

export const PLACEMENTS = {
  handlebar: { label: 'Handlebar', hint: 'Measures the bike. Best for smoothness and chatter.' },
  frame: { label: 'Top tube', hint: 'Measures the bike. Steady, and great for smoothness.' },
  pocket: { label: 'Pocket', hint: 'Measures your legs and hips. Your body soaks up some chatter.' },
  chest: { label: 'Chest', hint: 'Measures your upper body. Your arms and legs soak up chatter.' },
};
export const DEFAULT_PLACEMENT = 'frame';

export function rideToFile(meta, data) {
  return {
    format: RIDE_FILE_FORMAT,
    version: RIDE_FILE_VERSION,
    name: meta.name,
    startedAtIso: meta.startedAtIso,
    placement: meta.placement,
    appVersion: meta.appVersion,
    motionFields: MOTION_FIELDS,
    motion: Array.from(data.motion, roundForExport),
    gps: data.gps,
  };
}

function roundForExport(value) {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : null;
}

export function rideFromFile(file) {
  const isRideFile = file && file.format === RIDE_FILE_FORMAT && Array.isArray(file.motion);
  if (!isRideFile) throw new Error('This file is not a Pumpline ride.');
  if (file.version > RIDE_FILE_VERSION) throw new Error('This ride was saved by a newer Pumpline. Update the app first.');

  const motion = Float32Array.from(file.motion, (value) => (value == null ? NaN : value));
  const meta = {
    name: String(file.name || 'Imported ride').slice(0, 80),
    startedAtIso: file.startedAtIso || new Date().toISOString(),
    placement: PLACEMENTS[file.placement] ? file.placement : DEFAULT_PLACEMENT,
    appVersion: file.appVersion,
  };
  return { meta, data: { motion, gps: Array.isArray(file.gps) ? file.gps : [] } };
}

export function motionDurationSeconds(motion) {
  const sampleCount = Math.floor(motion.length / MOTION_FIELD_COUNT);
  if (sampleCount < 2) return 0;
  return (motion[(sampleCount - 1) * MOTION_FIELD_COUNT] - motion[0]) / 1000;
}
