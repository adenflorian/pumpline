# Pumpline

A phone web app (PWA) for pump track riding. It records your phone's motion sensors and GPS, then scores how smooth, rhythmic and efficient your pumping was, lap by lap.

## Use it

1. Open the app on your iPhone in Safari and tap **Share → Add to Home Screen**.
2. Pick where the phone rides (handlebar, top-tube bag, pocket or chest) and tap **Start ride**.
3. Allow motion and location access. Ride, then hold **Stop** for 1.5 seconds.

The screen must stay on while recording: web apps can't record in the background. Rides are stored only on the phone. Use **Export data** to share a ride's raw file.

## Develop

No build step and no dependencies: plain ES modules.

- `npm test` runs the analysis tests (Node 20+).
- Serve the folder over any static server and open `#/demo` for a simulated ride.
- Motion sensors need HTTPS on a real phone; GitHub Pages provides it.

## Layout

- `js/analysis.js`, `js/dsp.js`, `js/laps.js`: pure analysis code (also runs in Node).
- `js/recorder.js`, `js/storage.js`: sensor capture and IndexedDB storage.
- `js/app.js`, `js/ride-view.js`, `js/charts.js`: screens and drawings.
- `js/changelog.js`: release notes shown in the app. Bump `APP_VERSION` and `CACHE_NAME` in `sw.js` together.
- `docs/plans/`: planned features.
