// Captures motion and GPS while a ride is recording, keeps the screen awake,
// and hands off data in chunks so it can be saved as you go.
// Each motion sample is pushed in MOTION_FIELDS order (see ride-format.js).

const FLUSH_INTERVAL_MS = 10000;
const STATUS_INTERVAL_MS = 1000;
// No motion events for this long means the sensors stopped (usually the app left the foreground).
const MOTION_STALL_MS = 3000;

// iOS only shows the motion permission prompt when this runs directly inside a tap handler,
// before any await, so callers must invoke it first thing.
export function requestMotionPermission() {
  const needsPermission = typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
  if (!needsPermission) return Promise.resolve(typeof DeviceMotionEvent === 'undefined' ? 'unsupported' : 'granted');
  return DeviceMotionEvent.requestPermission();
}

export class RideRecorder {
  constructor({ onChunk, onStatus }) {
    this.onChunk = onChunk;
    this.onStatus = onStatus;
    this.motionBuffer = [];
    this.gpsBuffer = [];
    this.chunkIndex = 0;
    this.pendingSaves = [];
    this.samplesThisSecond = 0;
    this.status = {
      elapsedSeconds: 0,
      motionRateHz: 0,
      lastMotionMagnitudeMps2: 0,
      gpsAccuracyMeters: null,
      gpsError: null,
      isScreenLockHeld: false,
      isMotionStalled: false,
      backgroundGapSeconds: 0,
    };
  }

  async start() {
    this.startPerfMs = performance.now();
    this.startEpochMs = Date.now();
    this.lastMotionPerfMs = this.startPerfMs;

    window.addEventListener('devicemotion', this.handleMotion);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.startGps();
    await this.holdScreenAwake();

    this.flushTimer = setInterval(() => this.flush(), FLUSH_INTERVAL_MS);
    this.statusTimer = setInterval(() => this.reportStatus(), STATUS_INTERVAL_MS);
    this.reportStatus();
  }

  async stop() {
    window.removeEventListener('devicemotion', this.handleMotion);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    if (this.gpsWatchId != null) navigator.geolocation.clearWatch(this.gpsWatchId);
    clearInterval(this.flushTimer);
    clearInterval(this.statusTimer);
    await this.releaseScreen();

    this.flush();
    await Promise.all(this.pendingSaves);
  }

  handleMotion = (event) => {
    const nowMs = performance.now();
    const user = event.acceleration;
    const withGravity = event.accelerationIncludingGravity;
    const rotation = event.rotationRate;
    if (!withGravity) return;

    this.motionBuffer.push(
      nowMs - this.startPerfMs,
      user?.x ?? NaN, user?.y ?? NaN, user?.z ?? NaN,
      withGravity.x ?? NaN, withGravity.y ?? NaN, withGravity.z ?? NaN,
      rotation?.alpha ?? NaN, rotation?.beta ?? NaN, rotation?.gamma ?? NaN,
    );
    this.samplesThisSecond++;
    this.lastMotionPerfMs = nowMs;
    if (user) this.status.lastMotionMagnitudeMps2 = Math.hypot(user.x ?? 0, user.y ?? 0, user.z ?? 0);
  };

  startGps() {
    if (!('geolocation' in navigator)) {
      this.status.gpsError = 'GPS not available';
      return;
    }
    this.gpsWatchId = navigator.geolocation.watchPosition(
      (position) => {
        const { latitude, longitude, accuracy, speed, altitude } = position.coords;
        this.gpsBuffer.push({
          tMs: position.timestamp - this.startEpochMs,
          lat: latitude,
          lon: longitude,
          accuracyMeters: accuracy,
          speedMps: speed,
          altitudeMeters: altitude,
        });
        this.status.gpsAccuracyMeters = accuracy;
        this.status.gpsError = null;
      },
      (error) => {
        this.status.gpsError = error.code === error.PERMISSION_DENIED ? 'Location access denied' : 'Waiting for GPS…';
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  }

  async holdScreenAwake() {
    try {
      this.wakeLock = await navigator.wakeLock?.request('screen');
      this.status.isScreenLockHeld = Boolean(this.wakeLock);
      this.wakeLock?.addEventListener('release', () => {
        this.status.isScreenLockHeld = false;
      });
    } catch {
      this.status.isScreenLockHeld = false;
    }
  }

  async releaseScreen() {
    try {
      await this.wakeLock?.release();
    } catch {
      // Already released by the system.
    }
    this.wakeLock = null;
  }

  // iOS drops the wake lock whenever the app is hidden, so take it again on return.
  handleVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      this.hiddenAtMs = performance.now();
      this.flush();
      return;
    }
    if (this.hiddenAtMs) this.status.backgroundGapSeconds += (performance.now() - this.hiddenAtMs) / 1000;
    this.hiddenAtMs = null;
    this.holdScreenAwake();
  };

  flush() {
    const hasData = this.motionBuffer.length || this.gpsBuffer.length;
    if (!hasData) return;

    const chunk = {
      index: this.chunkIndex++,
      motion: Float32Array.from(this.motionBuffer),
      gps: this.gpsBuffer,
    };
    this.motionBuffer = [];
    this.gpsBuffer = [];
    this.pendingSaves.push(this.onChunk(chunk));
  }

  reportStatus() {
    const nowMs = performance.now();
    this.status.elapsedSeconds = (nowMs - this.startPerfMs) / 1000;
    this.status.motionRateHz = this.samplesThisSecond;
    this.status.isMotionStalled = nowMs - this.lastMotionPerfMs > MOTION_STALL_MS;
    this.samplesThisSecond = 0;
    this.onStatus?.({ ...this.status });
  }
}
