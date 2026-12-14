// The ride screen: scores, laps, colored track map and timeline. Tap a lap to focus everything on it.

import { drawTimeline, drawTrackMap } from './charts.js';
import { PLACEMENTS } from './ride-format.js';
import { escapeHtml, formatDateTime, formatDuration, formatLapTime, formatNumber, rideTitle } from './format.js';

const GOOD_SCORE = 70;
const OKAY_SCORE = 40;
const GOOD_WASTED_PERCENT = 20;
const OKAY_WASTED_PERCENT = 40;

// Renders into root and returns a cleanup function for when the screen goes away.
export function renderRideView(root, { meta, analysis, isDemo, onBack, onExport, onDelete }) {
  const placement = PLACEMENTS[meta.placement] ?? PLACEMENTS.frame;
  const state = { selectedLapNumber: null, mapMode: 'roughness' };

  root.innerHTML = `
    <header class="app-header">
      <button class="icon-button" data-action="back" aria-label="Back">${backIcon()}</button>
      <div class="header-title">
        <h1>${escapeHtml(rideTitle(meta))}</h1>
        <p>${escapeHtml(formatDateTime(meta.startedAtIso))} · ${formatDuration(analysis.durationSeconds ?? 0)} · ${escapeHtml(placement.label)}</p>
      </div>
    </header>
    <main class="page">
      ${isDemo ? '<p class="banner">This is a demo ride made from simulated data.</p>' : ''}
      ${analysis.ok ? rideBodyHtml(analysis) : `<p class="banner warning">${escapeHtml(analysis.reason)}</p>`}
      <div class="actions">
        <button class="secondary-button" data-action="export">Export data</button>
        ${isDemo ? '' : '<button class="danger-button" data-action="delete">Delete ride</button>'}
      </div>
    </main>`;

  root.querySelector('[data-action="back"]').addEventListener('click', onBack);
  root.querySelector('[data-action="export"]').addEventListener('click', onExport);
  root.querySelector('[data-action="delete"]')?.addEventListener('click', onDelete);
  if (!analysis.ok) return () => {};

  const redraw = () => {
    const stats = analysis.laps.find((lap) => lap.number === state.selectedLapNumber) ?? analysis.overall;
    root.querySelector('#scores').innerHTML = scoresHtml(stats);
    root.querySelector('#focus-label').textContent = state.selectedLapNumber ? `Lap ${state.selectedLapNumber}` : 'Whole ride';
    root.querySelector('#show-all').hidden = state.selectedLapNumber == null;
    root.querySelectorAll('[data-lap]').forEach((row) => {
      row.classList.toggle('selected', Number(row.dataset.lap) === state.selectedLapNumber);
    });
    root.querySelectorAll('[data-map-mode]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.mapMode === state.mapMode));
    });
    root.querySelector('#map-legend').innerHTML = mapLegendHtml(state.mapMode);

    const mapCanvas = root.querySelector('#track-map');
    if (mapCanvas) drawTrackMap(mapCanvas, analysis.path, state);
    drawTimeline(root.querySelector('#timeline'), analysis, state);
  };

  root.querySelectorAll('[data-lap]').forEach((row) => {
    row.addEventListener('click', () => {
      const lapNumber = Number(row.dataset.lap);
      state.selectedLapNumber = state.selectedLapNumber === lapNumber ? null : lapNumber;
      redraw();
    });
  });
  root.querySelector('#show-all').addEventListener('click', () => {
    state.selectedLapNumber = null;
    redraw();
  });
  root.querySelectorAll('[data-map-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      state.mapMode = button.dataset.mapMode;
      redraw();
    });
  });

  redraw();
  const resizeObserver = new ResizeObserver(() => redraw());
  resizeObserver.observe(root.querySelector('#timeline'));
  return () => resizeObserver.disconnect();
}

function rideBodyHtml(analysis) {
  return `
    <div class="section-heading">
      <h2 id="focus-label">Whole ride</h2>
      <button class="chip" id="show-all" hidden>Show whole ride</button>
    </div>
    <div id="scores"></div>
    ${analysis.laps.length ? lapsHtml(analysis) : noLapsHtml(analysis)}
    ${analysis.hasGps ? mapSectionHtml() : ''}
    <section class="card">
      <h2>Timeline</h2>
      <canvas id="timeline" class="timeline-canvas" aria-label="Pump strength, chatter and speed over time"></canvas>
      <div class="legend">
        <span><i class="swatch pump"></i>Pump</span>
        <span><i class="swatch chatter"></i>Chatter</span>
        <span><i class="swatch speed"></i>Speed</span>
      </div>
    </section>
    ${explainerHtml()}`;
}

function scoresHtml(stats) {
  const { breakdown } = stats;
  return `
    <div class="score-grid">
      ${scoreCard('Smoothness', formatNumber(stats.smoothnessScore), '/100', scoreTone(stats.smoothnessScore), 'How close your motion was to a clean, flowing wave')}
      ${scoreCard('Rhythm', formatNumber(stats.rhythmScore), '/100', scoreTone(stats.rhythmScore), 'How evenly timed your pumps were')}
      ${scoreCard('Pumps', formatNumber(stats.pumpsPerMinute), '/min', '', `${stats.pumpCount} pumps · ${formatNumber(stats.pumpStrengthG, 2)} g strength`)}
      ${scoreCard('Wasted motion', formatNumber(stats.wastedPercent), '%', wastedTone(stats.wastedPercent), 'Motion lost to chatter and harsh hits')}
    </div>
    <section class="card">
      <h2>Where your motion went</h2>
      <div class="breakdown-bar" role="img" aria-label="Pump ${Math.round(breakdown.pumpPercent)}%, sway ${Math.round(breakdown.swayPercent)}%, chatter ${Math.round(breakdown.chatterPercent)}%">
        <span class="pump" style="width:${breakdown.pumpPercent}%"></span>
        <span class="sway" style="width:${breakdown.swayPercent}%"></span>
        <span class="chatter" style="width:${breakdown.chatterPercent}%"></span>
      </div>
      <div class="legend">
        <span><i class="swatch pump"></i>Pump ${Math.round(breakdown.pumpPercent)}%</span>
        <span><i class="swatch sway"></i>Sway ${Math.round(breakdown.swayPercent)}%</span>
        <span><i class="swatch chatter"></i>Chatter ${Math.round(breakdown.chatterPercent)}%</span>
      </div>
      ${stats.avgSpeedMph != null ? `<p class="hint">Avg ${formatNumber(stats.avgSpeedMph, 1)} mph · top ${formatNumber(stats.maxSpeedMph, 1)} mph</p>` : ''}
    </section>`;
}

function scoreCard(label, value, unit, tone, hint) {
  return `
    <div class="score-card ${tone}">
      <div class="score-label">${label}</div>
      <div class="score-value">${value}<span>${unit}</span></div>
      <div class="score-hint">${hint}</div>
    </div>`;
}

function scoreTone(score) {
  if (score == null) return '';
  if (score >= GOOD_SCORE) return 'good';
  return score >= OKAY_SCORE ? 'okay' : 'bad';
}

function wastedTone(percent) {
  if (percent <= GOOD_WASTED_PERCENT) return 'good';
  return percent <= OKAY_WASTED_PERCENT ? 'okay' : 'bad';
}

function lapsHtml(analysis) {
  const rows = analysis.laps
    .map((lap) => {
      const isBest = lap.number === analysis.bestLapNumber;
      return `
        <tr data-lap="${lap.number}">
          <td>${lap.number}${isBest ? ' <span class="best">Best</span>' : ''}</td>
          <td>${formatLapTime(lap.durationSeconds)}</td>
          <td>${formatNumber(lap.avgSpeedMph, 1)}</td>
          <td class="${scoreTone(lap.smoothnessScore)}">${formatNumber(lap.smoothnessScore)}</td>
          <td class="${wastedTone(lap.wastedPercent)}">${formatNumber(lap.wastedPercent)}%</td>
        </tr>`;
    })
    .join('');
  return `
    <section class="card">
      <h2>Laps <span class="hint-inline">Tap a lap to focus on it</span></h2>
      <table class="lap-table">
        <thead><tr><th>Lap</th><th>Time</th><th>mph</th><th>Smooth</th><th>Wasted</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </section>`;
}

function noLapsHtml(analysis) {
  const reason = analysis.hasGps
    ? 'No repeating loop found in the GPS track, so this ride is shown as one session.'
    : 'No GPS was recorded, so laps can\'t be split. Allow location access to get laps.';
  return `<p class="banner">${reason}</p>`;
}

function mapSectionHtml() {
  return `
    <section class="card">
      <div class="section-heading">
        <h2>Track</h2>
        <div class="segmented small" role="group" aria-label="Color the track by">
          <button data-map-mode="roughness">Roughness</button>
          <button data-map-mode="speed">Speed change</button>
        </div>
      </div>
      <canvas id="track-map" class="map-canvas" aria-label="Track map colored by the chosen measure"></canvas>
      <div id="map-legend" class="legend"></div>
      <p class="hint">GPS is accurate to a few meters, so the line is a sketch of your track, not an exact trace.</p>
    </section>`;
}

function mapLegendHtml(mode) {
  return mode === 'speed'
    ? '<span><i class="swatch bad"></i>Losing speed</span><span><i class="swatch neutral"></i>Holding</span><span><i class="swatch good"></i>Gaining speed</span>'
    : '<span><i class="swatch good"></i>Smooth</span><span><i class="swatch okay"></i>Bumpy</span><span><i class="swatch bad"></i>Rough</span>';
}

function explainerHtml() {
  return `
    <details class="card explainer">
      <summary>How these are measured</summary>
      <ul>
        <li><b>Pump</b> is your up-and-down motion at 0.4–3 swings per second, the rhythm of working the rollers.</li>
        <li><b>Smoothness</b> compares how suddenly your motion changes (jerk) to an ideal smooth wave at your pump rate. Harsh hits and chatter pull it down.</li>
        <li><b>Rhythm</b> is how evenly timed your pumps were. Uneven roller spacing lowers it a little on any track.</li>
        <li><b>Wasted motion</b> is the share of motion above 4 shakes per second: vibration and harsh hits, energy that doesn't drive you forward.</li>
        <li><b>Sway</b> is side-to-side and fore-aft movement at pump speed, including berms, so it isn't counted as waste.</li>
        <li>Compare rides with the phone in the same spot. A pocket or chest soaks up chatter that a bar or frame mount feels.</li>
      </ul>
    </details>`;
}

function backIcon() {
  return '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
