// Small signal-processing helpers: zero-phase Butterworth filters and rolling statistics.

// Mirror this much signal onto each end before filtering, so filters don't ring at the edges.
const FILTER_PAD_SECONDS = 3;

export function lowpass(signal, cutoffHz, sampleRateHz) {
  return zeroPhaseFilter(designBiquad('lowpass', cutoffHz, sampleRateHz), signal, sampleRateHz);
}

export function highpass(signal, cutoffHz, sampleRateHz) {
  return zeroPhaseFilter(designBiquad('highpass', cutoffHz, sampleRateHz), signal, sampleRateHz);
}

export function bandpass(signal, lowHz, highHz, sampleRateHz) {
  return lowpass(highpass(signal, lowHz, sampleRateHz), highHz, sampleRateHz);
}

// Runs the filter forward then backward, which cancels its time delay. Pump timing has to line up
// with the GPS track, so a lagging filter would put every rough spot in the wrong place.
function zeroPhaseFilter(coefficients, signal, sampleRateHz) {
  const length = signal.length;
  if (length < 3) return Float64Array.from(signal);

  const padLength = Math.min(length - 1, Math.round(sampleRateHz * FILTER_PAD_SECONDS));
  const padded = new Float64Array(length + padLength * 2);
  for (let k = 0; k < padLength; k++) {
    padded[k] = 2 * signal[0] - signal[padLength - k];
    padded[padLength + length + k] = 2 * signal[length - 1] - signal[length - 2 - k];
  }
  padded.set(signal, padLength);

  const forward = runBiquad(coefficients, padded).reverse();
  const backward = runBiquad(coefficients, forward).reverse();
  return backward.slice(padLength, padLength + length);
}

// Second-order Butterworth section, from the RBJ audio EQ cookbook.
function designBiquad(type, cutoffHz, sampleRateHz) {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRateHz;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  const isLowpass = type === 'lowpass';

  const b0 = (isLowpass ? 1 - cosW0 : 1 + cosW0) / 2;
  const b1 = isLowpass ? 1 - cosW0 : -(1 + cosW0);
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b0 / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
    dcGain: isLowpass ? 1 : 0,
  };
}

function runBiquad(c, input) {
  const output = new Float64Array(input.length);

  // Start as if the first value had been there forever, so there's no startup jolt.
  const first = input[0];
  let x1 = first;
  let x2 = first;
  let y1 = c.dcGain * first;
  let y2 = y1;

  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    output[i] = y0;
  }
  return output;
}

export function derivative(signal, sampleRateHz) {
  const length = signal.length;
  const output = new Float64Array(length);
  if (length < 2) return output;

  for (let i = 1; i < length - 1; i++) output[i] = ((signal[i + 1] - signal[i - 1]) * sampleRateHz) / 2;
  output[0] = (signal[1] - signal[0]) * sampleRateHz;
  output[length - 1] = (signal[length - 1] - signal[length - 2]) * sampleRateHz;
  return output;
}

// Centered rolling root-mean-square of a power signal (values already squared).
export function rollingRmsOfPower(power, windowSamples) {
  const length = power.length;
  const prefix = new Float64Array(length + 1);
  for (let i = 0; i < length; i++) prefix[i + 1] = prefix[i] + power[i];

  const half = Math.floor(windowSamples / 2);
  const output = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    const start = Math.max(0, i - half);
    const end = Math.min(length, i + half + 1);
    output[i] = Math.sqrt((prefix[end] - prefix[start]) / (end - start));
  }
  return output;
}

export function median(values) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function meanAndStdDev(values) {
  if (!values.length) return { mean: NaN, stdDev: NaN };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return { mean, stdDev: Math.sqrt(variance) };
}
