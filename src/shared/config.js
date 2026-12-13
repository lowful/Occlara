'use strict';

/**
 * App-wide constants and store defaults. Plain values only (required by both
 * main and renderer-side code), no Electron imports here.
 */

// ── Backend (documented contract, do not change) ───────────────────────────
const SERVER_BASE_URL = 'https://ghostcoach-production.up.railway.app';

const API = {
  ACTIVATE:     '/api/license/activate',
  ANALYZE:      '/api/coach/analyze',   // older clients only; this one reads
  READ:         '/api/coach/read',      // facts only, one frame, every one to five seconds
  DETECT_AGENT: '/api/coach/detect-agent', // the agent, off a read's own frame of the player's HUD
  MATCH_REVIEW: '/api/coach/match-review',
  DEATH_FORENSICS: '/api/coach/death-forensics',   // the frame before each teachable death
  DEATH_EXPLAIN:   '/api/coach/death-explain',     // Further explain on one death (8.13)
  // Help improve the coach turned off: every review sample kept for the
  // account is deleted (docs/claude/improve-coach.md, services/improve-coach.js).
  SAMPLES_FORGET:  '/api/coach/samples/forget',
  // The changelog (server/routes/changelog.js): public, no auth, the What's
  // new page's background refresh of the copy bundled in src/shared.
  CHANGELOG:    '/api/changelog',
};

// THE ACCOUNT PAGE, where a key is shown, renewed and its subscription managed
// (8.3.2). Settings' Manage subscription opens it (OPEN_PURCHASE), and it was
// the home page, so a subscriber looking for their plan landed on the
// marketing page. The licence window's "Get one" opens the sign up page
// instead (OPEN_PURCHASE with 'signup'): the account page sends anyone signed
// out to its Log in tab, where a new buyer had to find "Create account".
const PURCHASE_URL = 'https://occlara.app/account';
const SIGNUP_URL = 'https://occlara.app/signup';

// THE COMMUNITY: the one Discord invite the app opens (the sidebar's Discord
// button, Settings' Community row). Main opens it only when the URL asked for
// is exactly this one (src/main/ipc/community.js), never mid match.
const DISCORD_URL = 'https://discord.gg/JYmXhvDkG9';

// ── Capture ─────────────────────────────────────────────────────────────────
// Two quality profiles: standard is plenty for HUD reading and uploads fast;
// high sends a sharper frame (bigger upload + more image tokens per call, so
// slightly slower replies, but zero effect on game FPS since capture runs in
// a worker thread).
// THE COACH READS SMALL TEXT, so the frame has to carry it. Health, the round
// timer, the scoreline and the printed location label are only a few pixels tall
// at 480p, and those four fields are what every guard in the engine is built on.
// 720p is the point where they are comfortably legible; going beyond that buys
// nothing a HUD reader needs and costs upload time and image tokens on every
// frame, so "standard" stops there rather than chasing resolution.
//
// "performance" is the old 480p profile, kept as an explicit choice for players
// on weaker machines or thin connections. It is a real trade: the coach reads
// the HUD less reliably, and the setting says so.
const CAPTURE = {
  targetW: 1280,
  targetH: 720,
  jpegQuality: 70,
  timeoutMs: 6000,
  profiles: {
    standard:    { targetW: 1280, targetH: 720, jpegQuality: 70 },
    performance: { targetW: 854,  targetH: 480, jpegQuality: 50 },
    // Kept so an explicit 'high' request still resolves; same as standard now.
    high:        { targetW: 1280, targetH: 720, jpegQuality: 70 },
  },
};

// ── Engine timing (ms) ──────────────────────────────────────────────────────
// No timer looks for the agent any more (8.4.4): it is read off the read's own
// frames of the player's HUD (coaching-engine.js lookForAgent).
const TIMING = {
  serverTimeout:       8000,
};

// How often the game can be read, fastest first. 'auto' starts at the first and
// steps down with the model's measured latency (coaching-engine adaptCadence),
// because a read that lands after the next one is due only piles up. A player
// can pin one in Settings.
const CAPTURE_TIERS = [1000, 2000, 3000, 5000];

// ── electron-store schema defaults ──────────────────────────────────────────
const STORE_DEFAULTS = {
  // license
  licenseKey:    '',
  licensePlan:   '',
  licenseStatus: '',
  licenseExpiry: '',
  deviceId:      '',
  // The server's last answer for this key was no: never valid on this PC
  // until it says yes again (license-service.js isLocallyValid).
  licenseRefused: false,
  // preferences
  // How often the game is read during a match: 'auto', or one of CAPTURE_TIERS
  // pinned. Faster means more of the match reaches the review.
  captureSpeed:    'auto',
  riotId:          '',           // Name#TAG, the account Riot's record is looked up for
  playerStats:     null,         // last good tracker profile (persists = always connected)
  lastMatchStats:  null,         // stats snapshot from the previous match (delta arrows)
  // Completed League lesson ids. An array rather than a count, so a curriculum
  // that gains or loses a lesson cannot strand someone at a total they can
  // never reach; summarise() ignores ids it does not recognise.
  lolProgress:     [],
  // Per-game League records, newest last, for the personal baseline the grader
  // judges against. Capped at BASELINE_GAMES in lol-targets.js. Records for
  // metrics that no longer exist are ignored on read, the same way summarise()
  // ignores lesson ids it does not recognise, so changing the skill set can
  // never strand a player on a baseline they cannot move.
  lolHistory:      [],
  // The last 10 Valorant matches the tracker could verify, one row each, from
  // Riot's numbers only. The review compares against these in the same ROLE,
  // because the baseline is scoped rather than global: a controller's ACS and
  // a duelist's are different quantities.
  valorantHistory: [],
  // When the last late link started (ms): the check at launch of the recent
  // recordings Riot's record never reached, at most once in six hours
  // (src/main/services/backfill.js late()).
  lateLinkAt:      0,
  // Rank band 1 to 5, NOT one of eight ranks. The underlying data does not
  // support eight-way granularity, and unset means the default band rather
  // than a guess.
  lolBand:         null,
  // Top | Jungle | Mid | Bot | Support. Unset means every skill is shown,
  // because hiding one on a guess is worse than showing one that does not apply.
  lolRole:         '',
  // Screenshot quality. 'standard' is 720p, chosen because health, the round
  // timer, the scoreline and the printed location label are what the guards run
  // on and they are only a few pixels tall below it. 'performance' is the older
  // 480p frame for weaker machines, and it genuinely costs read accuracy.
  captureQuality:  'standard',   // standard | performance
  // Which game is being coached. See src/shared/games.js. Only games with
  // coaching:true are offered to a player; devGames reveals the rest for
  // development, so an unfinished game can be previewed without being sold.
  game:            'valorant',
  devGames:        false,
  // Interface and review language. The review is written in this language by
  // the model, which costs nothing extra; the UI follows for languages that
  // have a catalogue in src/shared/i18n.js and stays English otherwise.
  language:        'en',         // see LANGUAGES in src/shared/i18n.js
  // Bias the review's playbook toward advanced notes: damage breakpoints,
  // utility timings, reads across rounds. ON by default since 8.8, because the
  // notes are sized to the player's rank (knowledge.js rankAdjust), so a Gold
  // player is never handed Radiant only advice. Every reader treats a missing
  // key as on (src/main/services/advanced-coaching.js), and existing installs,
  // which hold the old default false on disk, are turned on once at the
  // update, keyed by advancedTipsOnAt, after which the player's toggle sticks.
  //
  // It is a BIAS, never a replacement. A floor of core notes always survives,
  // and on a deathstreak core takes the majority back, because a player dying
  // on repeat needs fundamentals rather than theory. See retrieve() in
  // server/services/knowledge.js.
  advancedTips:    true,
  // When Advanced coaching was turned on for this install, once (ms). 0 means
  // not yet: the next launch turns it on and stamps this (turnOnOnce).
  advancedTipsOnAt: 0,
  // THE LIVE STATUS (Progress v3): what the Recording screen may show while
  // a match is recorded, one switch each, all on by default (the owner's
  // choice). Main leaves out what is off before anything leaves it.
  liveMap:         true,
  liveAgent:       true,
  liveScore:       true,
  liveRound:       true,
  // THE LIVE RATING (the owner's second exception, 2026-11-26): the rating on
  // the Recording screen while a match is played, and its stream widget. OFF
  // until the player turns it on. Since 28 Nov 2026 (the owner) no warning
  // and no confirm: the player is asked once, in onboarding or, onboarded
  // before that, on Home between matches (liveRatingAsked, main's alone,
  // services/live-rating-ask.js). The widget's token (made once per install)
  // and its port are main's.
  liveRating:        false,
  liveRatingStream:  false,
  liveRatingAsked:   false,
  ratingWidgetToken: '',
  ratingWidgetPort:  0,
  // HELP IMPROVE THE COACH (docs/claude/improve-coach.md): OFF until the
  // player turns it on in Settings. On, each Valorant review asks the server
  // to keep its facts (X-Occlara-Improve, api-client.js), only while the
  // account it was turned on for is signed in (improveCoachAccount, a hash of
  // it). Turned off, every sample kept is deleted: improveCoachForget, main's
  // alone, lists the accounts a forget is owed for until the server says it
  // is done for each (services/improve-coach.js).
  improveCoach:        false,
  improveCoachAccount: '',
  improveCoachForget:  [],
  sounds:          true,         // the interface sounds: recording armed, stood down, the flag key heard
  flagKey:         'F8',         // the key that flags a death mid match (8.13, flag-key.js), '' for none
  // The Trainer's settings (docs/claude/trainer.md): sens, DPI, the scoped
  // multiplier, crosshair, binds, graphics, volume and the fps counter, one
  // object kept whole by trainer-math.js normaliseSettings. null until the
  // player first saves one: the page then shows the defaults.
  trainerSettings: null,
  panelBounds:     null,         // { x, y } remembered position of the control panel
  panelMinimized:  false,
  onboardingCompleted: false,
  coachStartCount: 0,            // how many sessions started; the minimize hint rides on this
  // Weekly report: the baseline the current stats are compared against, and
  // which week the popup was last shown for (so it opens once a week, not on
  // every launch).
  weeklySnapshot:   null,        // { at, riotId, stats } captured at the start of the week
  weeklyReportWeek: '',          // "2026-W30", the last week whose report was shown
  aiLog:            true,         // save each read frame + STATE for the AI log, and for the review's key moments
  // The match recorded on this PC (8.3, src/main/services/recorder.js). 'auto'
  // records and measures what it costs while a match is played, and stops for
  // the session when the PC cannot afford it; 'off' never records. 720p is
  // the default, 1080p and 480p choices: the display's own shape fitted to
  // each. 480p (8.7) is the light one, asked for 30 frames a second and
  // recorded at 15 (recorder.js RES).
  recordingMode:    'auto',       // auto | off
  recordingRes:     '720',        // 480 | 720 | 1080
  // When the sessions given up as busy were, the last week's. Two turn Auto
  // off, and recordingAutoOff says so to Settings, which offers to try again.
  recordingStrikes: [],
  recordingAutoOff: null,         // { at, reason: 'busy', sessions } while Auto is off by itself
  recordingLast:    null,         // { outcome, at } of the last session, for Settings
  // The newest session's counts until the server has them ({ at, n, block },
  // index.js): a quit ends a session with app.quit() right after, so its post
  // can lose the race, and the next launch sends what is kept here, once.
  recordingReportPending: null,
  // What the clips kept beside the reviews may take together, in GB: 5, 10,
  // 20 or 50 (src/shared/clips.js CAPS_GB). Past it the oldest reviews lose
  // their clips first and keep their frames and facts.
  clipCapGB:        10,
  // Keep full match recordings (Settings, off by default): a finished
  // Valorant match's whole recording moved into userData/Kept recordings
  // rather than deleted once its clips are cut (main/services/kept-recordings.js).
  // Never uploaded, never under the clip cap, never past the disk guard.
  keepRecordings:   false,
  // How many times the log window has shown its keyboard hint. It appears for
  // the first few opens and then stops, the same way coachStartCount drives the
  // minimize nudge: a shortcut nobody is told about is a shortcut nobody uses,
  // and a hint that never goes away is furniture.
  ailogHintSeen:    0,
  // The newest version whose What's new the player has been offered
  // (src/shared/changelog.js noticeFor). Empty on a first launch, which seeds
  // it with the version installed and says nothing.
  changelogSeenVersion: '',
};

module.exports = {
  CAPTURE_TIERS,
  SERVER_BASE_URL,
  API,
  PURCHASE_URL,
  SIGNUP_URL,
  DISCORD_URL,
  CAPTURE,
  TIMING,
  STORE_DEFAULTS,
};
