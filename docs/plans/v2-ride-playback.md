# Ride playback and bike-motion insights

**Emoji:** 🎬
**Summary:** Replay a ride in real time as a 3D line colored by smoothness and g-force, with speed gain/loss, berm lean angle and fore-aft jerk.
**Status:** planned

## Goal

After a ride, watch it play back in real time: a 3D line draws your path, colored green (smooth) to red (rough), so you can spot rough transitions, where you lose or gain speed, how far you lean in berms and whether your pump jerks you forward and back.

## What v1 already records

- Motion at ~60 Hz: acceleration with and without gravity, plus gyro rotation rates (`js/ride-format.js`).
- GPS at ~1 Hz with Doppler speed, accuracy and altitude.
- The phone placement, so analysis can tell bike-mounted from body-mounted rides.

## Decisions

- **3D library:** three.js (well-maintained, pin an exact version at least 7 days old).
- **Lean angle and fore-aft jerk need a bike-fixed phone** (handlebar or top-tube bag), so show them only for those placements.
- **Path smoothing:** GPS alone wobbles 3–5 m on a small track; fuse GPS with integrated motion (complementary or Kalman filter) to draw a believable line.
- **Height of the line:** GPS altitude is too coarse for rollers; integrate high-passed vertical acceleration for roller-scale bumps, exaggerated for visibility.

## Open questions

- How should the phone's "upright" and "forward" be calibrated? Options: average gravity while rolling straight, a 3-second still calibration on start, or estimating forward from acceleration during braking and speeding up.
- Should playback be a free 3D orbit, a chase cam, or both?

## Remaining work

- [ ] **Mount calibration:** find upright and forward axes for handlebar and frame placements.
- [ ] **Lean angle:** roll angle from gravity in the calibrated frame, per berm, with max lean per lap.
- [ ] **Fore-aft jerk:** forward-axis acceleration and jerk, and a "surge" score for how jerky each pump is.
- [ ] **Fused path:** GPS + motion dead reckoning for a smooth track line.
- [ ] **3D playback view:** animated line in real time with play/pause/scrub and speed controls, colored by roughness, g-force or speed change.
- [ ] **Speed gain/loss markers:** call out the sections where you gain or lose the most speed each lap.

## How to verify

- Demo ride (`js/demo.js`) gains a simulated lean in its turns; tests check lean angles recovered within a few degrees.
- Record a real ride with the phone in the top-tube bag and confirm the berms show the largest lean and the rough section shows red.
