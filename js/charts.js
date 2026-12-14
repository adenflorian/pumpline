// Canvas drawings for the ride screen: the colored track map and the session timeline.

const GOOD_RGB = [47, 191, 113];
const OKAY_RGB = [242, 190, 60];
const BAD_RGB = [235, 87, 87];
const NEUTRAL_RGB = [140, 146, 160];
const SPEED_CHANGE_LIMIT_MPH_PER_SECOND = 1.5;
const ROUGHNESS_LOW_PERCENTILE = 0.1;
const ROUGHNESS_HIGH_PERCENTILE = 0.9;
const MAX_PATH_GAP_SECONDS = 3;
const MAP_PADDING_PX = 18;
const TIMELINE_LAP_PADDING_SECONDS = 1;
const TIMELINE_AXIS_HEIGHT_PX = 18;

export function drawTrackMap(canvas, path, { mode, selectedLapNumber }) {
  const { context, widthPx, heightPx } = prepareCanvas(canvas);
  const ridden = path.filter((point) => point.isRiding);
  if (ridden.length < 2) {
    drawMessage(context, widthPx, heightPx, 'No GPS track for this ride');
    return;
  }

  const xs = ridden.map((point) => point.xMeters);
  const ys = ridden.map((point) => point.yMeters);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max(1, Math.max(...xs) - minX);
  const spanY = Math.max(1, Math.max(...ys) - minY);
  const scale = Math.min((widthPx - MAP_PADDING_PX * 2) / spanX, (heightPx - MAP_PADDING_PX * 2) / spanY);
  const offsetX = (widthPx - spanX * scale) / 2;
  const offsetY = (heightPx - spanY * scale) / 2;
  const toScreen = (point) => [offsetX + (point.xMeters - minX) * scale, heightPx - offsetY - (point.yMeters - minY) * scale];

  const roughness = ridden.map((point) => point.roughnessG).sort((a, b) => a - b);
  const roughLow = roughness[Math.floor(roughness.length * ROUGHNESS_LOW_PERCENTILE)];
  const roughHigh = roughness[Math.floor(roughness.length * ROUGHNESS_HIGH_PERCENTILE)];
  const colorFor = (a, b) => {
    if (mode === 'speed') return speedChangeColor((a.speedChangeMphPerSecond + b.speedChangeMphPerSecond) / 2);
    const fraction = (0.5 * (a.roughnessG + b.roughnessG) - roughLow) / Math.max(1e-6, roughHigh - roughLow);
    return roughnessColor(fraction);
  };

  context.lineCap = 'round';
  context.lineJoin = 'round';
  // Draw the other laps faintly first, so the selected lap sits on top.
  for (const isSelectedPass of [false, true]) {
    for (let k = 1; k < path.length; k++) {
      const a = path[k - 1];
      const b = path[k];
      const isConnected = a.isRiding && b.isRiding && b.timeSeconds - a.timeSeconds <= MAX_PATH_GAP_SECONDS;
      const isSelected = selectedLapNumber == null || b.lapNumber === selectedLapNumber;
      if (!isConnected || isSelected !== isSelectedPass) continue;

      context.globalAlpha = isSelected ? 1 : 0.15;
      context.lineWidth = isSelected ? 5 : 3;
      context.strokeStyle = colorFor(a, b);
      context.beginPath();
      context.moveTo(...toScreen(a));
      context.lineTo(...toScreen(b));
      context.stroke();
    }
  }
  context.globalAlpha = 1;
}

function roughnessColor(fraction) {
  const t = clamp(fraction, 0, 1);
  return t < 0.5 ? mixRgb(GOOD_RGB, OKAY_RGB, t * 2) : mixRgb(OKAY_RGB, BAD_RGB, (t - 0.5) * 2);
}

function speedChangeColor(mphPerSecond) {
  const t = clamp(mphPerSecond / SPEED_CHANGE_LIMIT_MPH_PER_SECOND, -1, 1);
  return t < 0 ? mixRgb(NEUTRAL_RGB, BAD_RGB, -t) : mixRgb(NEUTRAL_RGB, GOOD_RGB, t);
}

export function drawTimeline(canvas, analysis, { selectedLapNumber }) {
  const { context, widthPx, heightPx } = prepareCanvas(canvas);
  const { timeline, laps, durationSeconds } = analysis;
  const colors = readColors(canvas);

  const selectedLap = laps.find((lap) => lap.number === selectedLapNumber);
  const startSeconds = selectedLap ? Math.max(0, selectedLap.startSeconds - TIMELINE_LAP_PADDING_SECONDS) : 0;
  const endSeconds = selectedLap
    ? Math.min(durationSeconds, selectedLap.startSeconds + selectedLap.durationSeconds + TIMELINE_LAP_PADDING_SECONDS)
    : durationSeconds;
  const firstBucket = Math.floor(startSeconds / timeline.stepSeconds);
  const lastBucket = Math.min(timeline.pumpG.length - 1, Math.ceil(endSeconds / timeline.stepSeconds));

  const plotHeightPx = heightPx - TIMELINE_AXIS_HEIGHT_PX;
  const xFor = (seconds) => ((seconds - startSeconds) / (endSeconds - startSeconds)) * widthPx;
  let maxG = 0.05;
  let maxSpeedMph = 1;
  for (let k = firstBucket; k <= lastBucket; k++) {
    maxG = Math.max(maxG, timeline.pumpG[k], timeline.chatterG[k]);
    maxSpeedMph = Math.max(maxSpeedMph, timeline.speedMph[k] ?? 0);
  }
  const yForG = (g) => plotHeightPx - (g / (maxG * 1.1)) * plotHeightPx;
  const yForSpeed = (mph) => plotHeightPx - (mph / (maxSpeedMph * 1.15)) * plotHeightPx;

  // Grey bands where you weren't riding.
  context.fillStyle = colors.idle;
  for (let k = firstBucket; k <= lastBucket; k++) {
    if (timeline.riding[k]) continue;
    const x = xFor(k * timeline.stepSeconds);
    context.fillRect(x, 0, xFor((k + 1) * timeline.stepSeconds) - x + 0.5, plotHeightPx);
  }

  traceSeries(context, firstBucket, lastBucket, (k) => [xFor(k * timeline.stepSeconds), yForG(timeline.pumpG[k])]);
  context.lineTo(xFor(lastBucket * timeline.stepSeconds), plotHeightPx);
  context.lineTo(xFor(firstBucket * timeline.stepSeconds), plotHeightPx);
  context.fillStyle = colors.pumpFill;
  context.fill();

  context.lineWidth = 1.5;
  context.strokeStyle = colors.pump;
  traceSeries(context, firstBucket, lastBucket, (k) => [xFor(k * timeline.stepSeconds), yForG(timeline.pumpG[k])]);
  context.stroke();

  context.strokeStyle = colors.chatter;
  traceSeries(context, firstBucket, lastBucket, (k) => [xFor(k * timeline.stepSeconds), yForG(timeline.chatterG[k])]);
  context.stroke();

  context.setLineDash([4, 3]);
  context.strokeStyle = colors.speed;
  traceSeries(context, firstBucket, lastBucket, (k) => {
    const mph = timeline.speedMph[k];
    return mph == null ? null : [xFor(k * timeline.stepSeconds), yForSpeed(mph)];
  });
  context.stroke();
  context.setLineDash([]);

  drawLapMarkers(context, laps, xFor, plotHeightPx, widthPx, colors);
  drawTimeAxis(context, startSeconds, endSeconds, xFor, heightPx, colors);
}

// Builds one path, lifting the pen wherever a point is missing.
function traceSeries(context, firstBucket, lastBucket, pointFor) {
  context.beginPath();
  let isPenDown = false;
  for (let k = firstBucket; k <= lastBucket; k++) {
    const point = pointFor(k);
    if (!point) {
      isPenDown = false;
      continue;
    }
    if (isPenDown) context.lineTo(...point);
    else context.moveTo(...point);
    isPenDown = true;
  }
}

function drawLapMarkers(context, laps, xFor, plotHeightPx, widthPx, colors) {
  context.font = '600 10px system-ui, sans-serif';
  context.fillStyle = colors.muted;
  context.strokeStyle = colors.grid;
  context.lineWidth = 1;
  for (const lap of laps) {
    const x = xFor(lap.startSeconds);
    if (x < 0 || x > widthPx) continue;
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, plotHeightPx);
    context.stroke();
    context.fillText(`L${lap.number}`, x + 3, 11);
  }
}

function drawTimeAxis(context, startSeconds, endSeconds, xFor, heightPx, colors) {
  const spanSeconds = endSeconds - startSeconds;
  const tickSeconds = [5, 10, 15, 30, 60, 120, 300, 600].find((step) => spanSeconds / step <= 6) ?? 1200;
  context.font = '10px system-ui, sans-serif';
  context.fillStyle = colors.muted;
  context.textAlign = 'center';
  for (let t = Math.ceil(startSeconds / tickSeconds) * tickSeconds; t <= endSeconds; t += tickSeconds) {
    context.fillText(formatClock(t), clamp(xFor(t), 14, context.canvas.clientWidth - 14), heightPx - 4);
  }
  context.textAlign = 'start';
}

function formatClock(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
}

function prepareCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const pixelRatio = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * pixelRatio);
  canvas.height = Math.round(rect.height * pixelRatio);
  const context = canvas.getContext('2d');
  context.scale(pixelRatio, pixelRatio);
  return { context, widthPx: rect.width, heightPx: rect.height };
}

function drawMessage(context, widthPx, heightPx, message) {
  context.fillStyle = readColors(context.canvas).muted;
  context.font = '13px system-ui, sans-serif';
  context.textAlign = 'center';
  context.fillText(message, widthPx / 2, heightPx / 2);
  context.textAlign = 'start';
}

function readColors(element) {
  const style = getComputedStyle(element);
  const read = (name) => style.getPropertyValue(name).trim();
  return {
    pump: read('--pump'),
    pumpFill: read('--pump-fill'),
    chatter: read('--chatter'),
    speed: read('--speed'),
    idle: read('--idle'),
    grid: read('--grid'),
    muted: read('--text-muted'),
  };
}

function mixRgb(from, to, t) {
  const channel = (i) => Math.round(from[i] + (to[i] - from[i]) * t);
  return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
