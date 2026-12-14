// Shown in the app's "What's new" sheet. Newest release first; keep APP_VERSION in sync with sw.js.

export const APP_VERSION = '0.1.0';

export const CHANGELOG = [
  {
    version: '0.1.0',
    dateIso: '2026-12-14',
    changes: [
      {
        category: 'Added',
        title: 'Ride recording',
        description: 'Records motion and GPS while the screen stays on. Hold the stop button so a bump or pocket tap can\'t end your ride.',
      },
      {
        category: 'Added',
        title: 'Pump, smoothness and rhythm scores',
        description: 'Each ride and lap gets a smoothness score, a rhythm score, pumps per minute and how much of your motion went to chatter.',
      },
      {
        category: 'Added',
        title: 'Automatic laps',
        description: 'Laps are split from GPS, with your best lap highlighted and every lap compared side by side.',
      },
      {
        category: 'Added',
        title: 'Track map and timeline',
        description: 'See where the track felt rough or where you lost speed, and how your pumping changed over the session.',
      },
      {
        category: 'Added',
        title: 'Export, import and demo ride',
        description: 'Share a ride\'s raw data as a file, load it back later, or try the app with a demo ride.',
      },
    ],
  },
];
