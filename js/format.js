// Text formatting shared by the screens.

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

export function formatDuration(seconds) {
  const totalSeconds = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

export function formatLapTime(seconds) {
  if (seconds == null) return '–';
  return seconds >= 60 ? formatDuration(seconds) : `${seconds.toFixed(1)}s`;
}

export function formatDateTime(iso) {
  return new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function formatNumber(value, digits = 0) {
  return value == null || !Number.isFinite(value) ? '–' : value.toFixed(digits);
}

export function rideTitle(meta) {
  return meta.name || formatDateTime(meta.startedAtIso);
}
