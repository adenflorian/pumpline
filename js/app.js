// App shell: home screen, recording screen, routing, menus and updates.

import { APP_VERSION, CHANGELOG } from './changelog.js';
import { analyzeRide, summarizeForList } from './analysis.js';
import { generateDemoRide } from './demo.js';
import { DEFAULT_PLACEMENT, PLACEMENTS, rideFromFile, rideToFile } from './ride-format.js';
import { RideRecorder, requestMotionPermission } from './recorder.js';
import { renderRideView } from './ride-view.js';
import { escapeHtml, formatDateTime, formatDuration, formatLapTime, formatNumber, rideTitle } from './format.js';
import * as store from './storage.js';

const PLACEMENT_KEY = 'pumpline.placement';
const LAST_SEEN_VERSION_KEY = 'pumpline.lastSeenVersion';
const HOLD_TO_STOP_MS = 1500;
const TOAST_DURATION_MS = 4000;

const appRoot = document.getElementById('app');
const overlayRoot = document.getElementById('overlay-root');
let cleanupScreen = () => {};
let isRecording = false;

start();

async function start() {
  registerServiceWorker();
  store.requestPersistentStorage();

  window.addEventListener('hashchange', renderRoute);
  renderRoute();
  showWhatsNewAfterUpdate();

  const recoveredCount = await store.recoverUnfinishedRides(summarize).catch(() => 0);
  if (recoveredCount) {
    showToast('Recovered a ride that was cut off when the app closed.');
    renderRoute();
  }
}

function summarize(data) {
  return summarizeForList(analyzeRide(data));
}

async function renderRoute() {
  cleanupScreen();
  cleanupScreen = () => {};
  window.scrollTo(0, 0);

  const hash = location.hash;
  if (hash.startsWith('#/ride/')) return showRide(decodeURIComponent(hash.slice('#/ride/'.length)));
  if (hash === '#/demo') return showDemo();
  return showHome();
}

// ---------- Home ----------

async function showHome() {
  const placement = readSetting(PLACEMENT_KEY, DEFAULT_PLACEMENT);
  const rides = await store.listRides().catch(() => []);

  appRoot.innerHTML = `
    <header class="app-header">
      <div class="brand">${logoSvg()}<span>Pumpline</span></div>
      <button class="icon-button" data-action="menu" aria-label="Menu">${menuIcon()}</button>
    </header>
    <main class="page">
      ${installBannerHtml()}
      <section class="card start-card">
        <div class="label">Where's your phone?</div>
        <div class="segmented" role="radiogroup" aria-label="Phone placement">
          ${Object.entries(PLACEMENTS)
            .map(([key, info]) => `<button role="radio" data-placement="${key}" aria-checked="${key === placement}">${info.label}</button>`)
            .join('')}
        </div>
        <p class="hint" id="placement-hint">${PLACEMENTS[placement].hint}</p>
        <button class="start-button" data-action="start">Start ride</button>
        <p class="hint">The screen stays on while recording. Hold Stop to finish.</p>
      </section>
      <h2 class="list-heading">Rides</h2>
      ${rides.length ? rideListHtml(rides) : emptyListHtml()}
    </main>`;

  appRoot.querySelectorAll('[data-placement]').forEach((button) => {
    button.addEventListener('click', () => {
      writeSetting(PLACEMENT_KEY, button.dataset.placement);
      appRoot.querySelectorAll('[data-placement]').forEach((other) => other.setAttribute('aria-checked', String(other === button)));
      appRoot.querySelector('#placement-hint').textContent = PLACEMENTS[button.dataset.placement].hint;
    });
  });
  appRoot.querySelector('[data-action="start"]').addEventListener('click', handleStartTap);
  appRoot.querySelector('[data-action="menu"]').addEventListener('click', showMenu);
  appRoot.querySelector('[data-action="demo"]')?.addEventListener('click', () => (location.hash = '#/demo'));
}

function rideListHtml(rides) {
  const items = rides
    .filter((ride) => ride.status === 'done')
    .map((ride) => {
      const summary = ride.summary ?? {};
      const details = [
        formatDuration(ride.durationSeconds ?? 0),
        summary.lapCount ? `${summary.lapCount} laps · best ${formatLapTime(summary.bestLapSeconds)}` : null,
        PLACEMENTS[ride.placement]?.label,
      ].filter(Boolean);
      return `
        <li>
          <a class="ride-item" href="#/ride/${encodeURIComponent(ride.id)}">
            <div>
              <div class="ride-name">${escapeHtml(rideTitle(ride))}</div>
              <div class="ride-details">${escapeHtml(details.join(' · '))}</div>
            </div>
            <div class="ride-score" title="Smoothness">${formatNumber(summary.smoothnessScore)}<span>smooth</span></div>
          </a>
        </li>`;
    })
    .join('');
  return `<ul class="ride-list">${items}</ul>`;
}

function emptyListHtml() {
  return `
    <div class="empty-state">
      <p>No rides yet. Record one at the pump track, or look around with a demo ride first.</p>
      <button class="secondary-button" data-action="demo">See a demo ride</button>
    </div>`;
}

function installBannerHtml() {
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const isInstalled = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (!isIos || isInstalled) return '';
  return '<p class="banner">For the best recording, add Pumpline to your Home Screen: tap Share, then <b>Add to Home Screen</b>.</p>';
}

// ---------- Recording ----------

function handleStartTap() {
  // Must be the first thing in the tap handler, or iOS won't show the permission prompt.
  const permissionRequest = requestMotionPermission();
  beginRecording(permissionRequest);
}

async function beginRecording(permissionRequest) {
  const permission = await permissionRequest.catch(() => 'denied');
  if (permission === 'unsupported') return showToast('This browser has no motion sensors. Open Pumpline on your phone.');
  if (permission !== 'granted') return showToast('Motion access was denied. Allow it in Settings › Safari › Motion & Orientation Access.');

  const meta = {
    id: crypto.randomUUID(),
    startedAtIso: new Date().toISOString(),
    placement: readSetting(PLACEMENT_KEY, DEFAULT_PLACEMENT),
    appVersion: APP_VERSION,
    status: 'recording',
  };
  await store.createRide(meta);

  const recorder = new RideRecorder({
    onChunk: (chunk) => store.saveChunk(meta.id, chunk),
    onStatus: updateRecordingStatus,
  });
  isRecording = true;
  showRecordingScreen(meta, recorder);
  await recorder.start();
}

function showRecordingScreen(meta, recorder) {
  overlayRoot.innerHTML = `
    <div class="recording" role="dialog" aria-label="Recording">
      <div class="rec-top"><span class="rec-dot"></span>Recording · ${escapeHtml(PLACEMENTS[meta.placement].label)}</div>
      <div class="rec-time" id="rec-time">0:00</div>
      <div class="rec-meter" aria-hidden="true"><div class="rec-meter-fill" id="rec-meter"></div></div>
      <ul class="rec-status">
        <li id="rec-motion">Motion: starting…</li>
        <li id="rec-gps">GPS: waiting…</li>
        <li id="rec-screen">Screen: …</li>
      </ul>
      <p class="rec-warning" id="rec-warning" hidden></p>
      <button class="stop-button" id="stop-button" aria-label="Hold to stop recording">
        <svg viewBox="0 0 120 120" aria-hidden="true"><circle class="stop-track" cx="60" cy="60" r="54"/><circle class="stop-progress" cx="60" cy="60" r="54"/></svg>
        <span>Hold to stop</span>
      </button>
    </div>`;

  const stopButton = overlayRoot.querySelector('#stop-button');
  let holdTimer = null;
  const cancelHold = () => {
    clearTimeout(holdTimer);
    stopButton.classList.remove('holding');
  };
  stopButton.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    stopButton.classList.add('holding');
    holdTimer = setTimeout(() => finishRecording(meta, recorder), HOLD_TO_STOP_MS);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((name) => stopButton.addEventListener(name, cancelHold));
  stopButton.addEventListener('contextmenu', (event) => event.preventDefault());
}

function updateRecordingStatus(status) {
  const byId = (id) => overlayRoot.querySelector(`#${id}`);
  if (!byId('rec-time')) return;

  byId('rec-time').textContent = formatDuration(status.elapsedSeconds);
  byId('rec-meter').style.width = `${Math.min(100, (status.lastMotionMagnitudeMps2 / 15) * 100)}%`;
  byId('rec-motion').textContent = `Motion: ${status.motionRateHz} samples/s ${status.motionRateHz > 30 ? '✓' : ''}`;
  byId('rec-gps').textContent = status.gpsError
    ? `GPS: ${status.gpsError}`
    : status.gpsAccuracyMeters == null ? 'GPS: waiting…' : `GPS: ±${Math.round(status.gpsAccuracyMeters)} m ✓`;
  byId('rec-screen').textContent = status.isScreenLockHeld ? 'Screen: staying awake ✓' : 'Screen: may auto-lock (keep it awake)';

  const warnings = [];
  if (status.isMotionStalled) warnings.push('Motion data stopped. Keep Pumpline open on screen.');
  if (status.backgroundGapSeconds >= 1) warnings.push(`Paused ${Math.round(status.backgroundGapSeconds)}s while the app was hidden.`);
  byId('rec-warning').hidden = !warnings.length;
  byId('rec-warning').textContent = warnings.join(' ');
}

async function finishRecording(meta, recorder) {
  overlayRoot.querySelector('#stop-button').disabled = true;
  overlayRoot.querySelector('#stop-button span').textContent = 'Saving…';
  await recorder.stop();
  const finished = await store.finalizeRide(meta.id, summarize);
  isRecording = false;
  overlayRoot.innerHTML = '';

  if (!finished) {
    showToast('No motion was recorded, so nothing was saved.');
    return renderRoute();
  }
  location.hash = `#/ride/${encodeURIComponent(finished.id)}`;
}

// ---------- Ride screens ----------

async function showRide(id) {
  const ride = await store.getRide(id);
  if (!ride) {
    location.hash = '';
    return;
  }
  const analysis = analyzeRide(ride.data);
  cleanupScreen = renderRideView(appRoot, {
    meta: ride.meta,
    analysis,
    onBack: () => (location.hash = ''),
    onExport: () => exportRide(ride.meta, ride.data),
    onDelete: async () => {
      if (!confirm('Delete this ride? This can\'t be undone.')) return;
      await store.deleteRide(id);
      location.hash = '';
    },
  });
}

function showDemo() {
  const { meta, data } = generateDemoRide();
  cleanupScreen = renderRideView(appRoot, {
    meta,
    analysis: analyzeRide(data),
    isDemo: true,
    onBack: () => (location.hash = ''),
    onExport: () => exportRide(meta, data),
  });
}

async function exportRide(meta, data) {
  const json = JSON.stringify(rideToFile(meta, data));
  const fileName = `pumpline-${meta.startedAtIso.slice(0, 16).replace(/[:T]/g, '-')}.json`;
  const file = new File([json], fileName, { type: 'application/json' });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Pumpline ride' });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

// ---------- Menu ----------

function showMenu() {
  overlayRoot.innerHTML = `
    <div class="sheet-backdrop" data-close>
      <div class="sheet" role="dialog" aria-label="Menu">
        <button class="sheet-item" data-menu="whats-new">What's new</button>
        <button class="sheet-item" data-menu="demo">Add a demo ride to my list</button>
        <button class="sheet-item" data-menu="import">Import a ride file</button>
        <p class="sheet-footer">Pumpline ${APP_VERSION} · rides are stored only on this phone</p>
        <input type="file" accept=".json,application/json" id="import-input" hidden>
      </div>
    </div>`;

  const close = () => (overlayRoot.innerHTML = '');
  overlayRoot.querySelector('[data-close]').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) close();
  });
  overlayRoot.querySelector('[data-menu="whats-new"]').addEventListener('click', showWhatsNew);
  overlayRoot.querySelector('[data-menu="demo"]').addEventListener('click', async () => {
    const { meta, data } = generateDemoRide();
    await store.saveCompleteRide({ ...meta, id: crypto.randomUUID(), appVersion: APP_VERSION }, data, summarize);
    close();
    renderRoute();
  });
  const importInput = overlayRoot.querySelector('#import-input');
  overlayRoot.querySelector('[data-menu="import"]').addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', async () => {
    const [file] = importInput.files;
    close();
    if (file) await importRide(file);
  });
}

async function importRide(file) {
  try {
    const { meta, data } = rideFromFile(JSON.parse(await file.text()));
    const saved = await store.saveCompleteRide({ ...meta, id: crypto.randomUUID() }, data, summarize);
    location.hash = `#/ride/${encodeURIComponent(saved.id)}`;
  } catch (error) {
    showToast(error.message || 'That file couldn\'t be imported.');
  }
}

function showWhatsNew() {
  const releases = CHANGELOG.map((release) => {
    const categories = [...new Set(release.changes.map((change) => change.category))];
    const sections = categories
      .map((category) => {
        const items = release.changes
          .filter((change) => change.category === category)
          .map((change) => `<li><b>${escapeHtml(change.title)}</b><span>${escapeHtml(change.description)}</span></li>`)
          .join('');
        return `<h4>${escapeHtml(category)}</h4><ul class="change-list">${items}</ul>`;
      })
      .join('');
    return `<section><h3>${escapeHtml(release.version)} <span>${escapeHtml(release.dateIso)}</span></h3>${sections}</section>`;
  }).join('');

  overlayRoot.innerHTML = `
    <div class="sheet-backdrop" data-close>
      <div class="sheet tall" role="dialog" aria-label="What's new">
        <div class="sheet-header"><h2>What's new</h2><button class="chip" data-close-button>Done</button></div>
        <div class="changelog">${releases}</div>
      </div>
    </div>`;
  const close = () => (overlayRoot.innerHTML = '');
  overlayRoot.querySelector('[data-close-button]').addEventListener('click', close);
  overlayRoot.querySelector('[data-close]').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) close();
  });
}

function showWhatsNewAfterUpdate() {
  const lastSeen = readSetting(LAST_SEEN_VERSION_KEY, null);
  writeSetting(LAST_SEEN_VERSION_KEY, APP_VERSION);
  const isUpdate = lastSeen && lastSeen !== APP_VERSION;
  if (isUpdate && !isRecording) showWhatsNew();
}

// ---------- Updates and helpers ----------

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').then((registration) => {
    const offerUpdate = (worker) => {
      showToast('A new version of Pumpline is ready.', {
        label: 'Update',
        onClick: () => worker.postMessage('skipWaiting'),
      });
    };
    if (registration.waiting && navigator.serviceWorker.controller) offerUpdate(registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker);
      });
    });
  });

  let isReloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (isReloading || isRecording) return;
    isReloading = true;
    location.reload();
  });
}

function showToast(message, action) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = `<span>${escapeHtml(message)}</span>`;
  if (action) {
    const button = document.createElement('button');
    button.textContent = action.label;
    button.addEventListener('click', () => {
      action.onClick();
      toast.remove();
    });
    toast.append(button);
  }
  document.body.append(toast);
  if (!action) setTimeout(() => toast.remove(), TOAST_DURATION_MS);
}

function readSetting(key, fallback) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or storage blocked; the setting just won't stick.
  }
}

function logoSvg() {
  return '<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="var(--accent)"/><path d="M4 20c3 0 4-8 7-8s4 8 7 8 4-8 7-8 3 4 3 4" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/></svg>';
}

function menuIcon() {
  return '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="5" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="19" cy="12" r="2" fill="currentColor"/></svg>';
}
