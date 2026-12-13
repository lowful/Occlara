'use strict';

/**
 * ★ SINGLE SOURCE OF TRUTH for every IPC channel name.
 *
 * Imported by the main process, every preload but the Duos page's, and
 * (indirectly) every renderer. The Duos page's is sandboxed and carries a copy
 * that npm run sync:duospreload writes: run it after a change here (test:duos
 * fails until it is). The Coaching page's is sandboxed the same way, its copy
 * written by npm run sync:coachingpreload.
 * No channel string is ever hand-typed anywhere else in the app. This is the
 * fix for the old client's #1 bug: main and preload drifted to different
 * channel names and the overlay silently stopped receiving events.
 *
 * Conventions:
 *   - invoke/handle  → request/response   (renderer asks, main answers)
 *   - send/on        → fire-and-forget    (renderer commands main)
 *   - webContents.send → push             (main → renderer broadcast)
 */
const CHANNELS = {
  // ── request / response (ipcRenderer.invoke ⇄ ipcMain.handle) ──────────────
  LICENSE_ACTIVATE: 'license:activate', // (key) → { ok, valid, plan, status, expiresAt, error? }
  LICENSE_GET:      'license:get',       // () → { licenseKey, plan, status, expiresAt }
  CONFIG_GET:       'config:get',        // () → full config snapshot
  CONFIG_SET:       'config:set',        // (partial) → { ok }
  STATE_GET:        'state:get',         // () → current coaching state snapshot
  // No agent channels since 8.4.4 (agent:set, agent:confirm, push:agent): the
  // engine reads the agent off the player's own HUD and asks nobody for it.
  CHAT_SEND:        'chat:send',         // (messages, { reviewId }) → { ok, reply, honest, match, moved, from } | { ok, which } | { ok, none } | { ok: false, kind, error, resetsAt?, until? }
  // Ask Coach's match (8.5.0, src/main/services/ask-coach.js): the ten newest
  // reviews of the game, none held, and the one the page's chip is on.
  CHAT_MATCHES:     'chat:matches',      // () → { game, list: [{ id, map, agent, mode, result, score, day, at, source }], chosen: { id, how }, current, starters }
  CHAT_MATCH:       'chat:match',        // (reviewId | 'none' | null) → the same, the chip moved: a review, general questions, or the newest
  // Ask Coach's round links, reports and chat ID (Nov 2026, ask-coach.md "The
  // round links", feedback.md "A reported chat"): main decides each, never mid match.
  CHAT_ROUND:       'chat:round',        // (reviewId, round) → { ok, clip: { round, url, death, frames } } | { ok, opened: true } | { ok: false, error }
  CHAT_REPORT:      'chat:report',       // ({ what, text, chatId, replyIds, reported, conversation, reviewId }) → { ok, id, short, said } | { ok: false, error, said }
  CHAT_COPY:        'chat:copy',         // (text: a chat ID or a report's short ID) → { ok } to the clipboard, by main
  STATS_TEST:       'stats:test',        // () → { ok, stats?, error? } tracker connect test
  STATS_DASHBOARD:  'stats:dashboard',   // () → { categories, rank, winRate, sessions, sessionCount, matches, riotConnected }
  STATS_REFRESH:    'stats:refreshMatches', // (mode) → { matches, fetchedAt, mode, refreshBlockedFor? } (3-min manual limit)
  STATS_MATCHES:    'stats:matches',       // (mode) → { matches, fetchedAt, mode } cached fetch for mode switching
  CHAT_SEED:        'chat:seed',         // () → pending session context for Ask Coach, cleared on read
  STATS_RANK_HISTORY: 'stats:rankHistory', // () → { points: [{date, elo, change, tier}], current }
  // What the Stats page was opened to show (8.4.1): 'journey' when Home's
  // Rank journey opened it (OPEN_STATS), else null. Cleared on read, as
  // CHAT_SEED is; the page asks as it loads and each time it is about to show.
  STATS_OPENED_FOR: 'stats:openedFor',   // () → 'journey' | null
  WEEKLY_GET:       'weekly:get',        // () → the week's report (stat movement, strengths, what to fix)
  LEARN_GET:        'learn:get',         // () → { curriculum, progress, champions }
  LEARN_PROGRESS:   'learn:progress',    // ({ lessonId, done }) → { ok, progress }
  // ({ band, role }) → the whole learn payload, recomputed. The rank band and
  // role decide which skills apply and what every target is, so the dashboard
  // edits them in place rather than sending the player to Settings.
  LEARN_PROFILE:    'learn:profile',
  // () the last League review, so the window can paint if it opens late
  LOL_REVIEW_GET:   'lol:review',
  AILOG_GET:        'ailog:get',         // (sessionId?, scope?) → one AI decision-log session, newest by default { session, sessions, records: [{frameData, state, aiTip, shown}] }; with a scope, that one match's frames or { gone: true }, as is a session no longer kept
  AILOG_SESSIONS:   'ailog:sessions',    // () → [{ id, at, frames, deaths, maps, mins, live }] metadata only, no frames
  AILOG_CONFIRM:    'ailog:confirm',     // (sessionId, scope?) → { status, detected, expected, summary, pairs } check the log's deaths against Riot
  AILOG_ASK:        'ailog:ask',         // ({ session, scope?, index, question, history }) → { reply } ask the coach about one logged frame
  APP_VERSION:      'app:version',       // () → { current, state, version } running version + update status
  APP_UPDATE_CHECK: 'app:updateCheck',   // () → same shape, after forcing a fresh feed check
  // THE UPDATER IN THE BAR (9.1, updater.js view): what the bar's green control
  // may show, { state: 'downloading', version, percent } | { state: 'ready' |
  // 'installing', version } | null, null while the player is playing.
  UPDATE_GET:       'update:get',
  // () → { ok: true } | { ok: false, error: 'dev' | 'match' | 'not-ready' | 'installing' }:
  // the bar's "Restart to update", from the bar's own document alone.
  UPDATE_INSTALL:   'update:install',
  // The account (8.7, src/main/services/account-service.js). A page is handed
  // the account's view, finished strings from src/shared/usage.js and flags,
  // never the session token: { signedIn, via: 'session' | 'key' | null,
  // pending, waiting, email, tier, tierLabel, gamesLeft, cap: null | { capped,
  // title, body, upgrade }, capped, accountKey, invites, games (8.8: the
  // Profile page's, profile.js gamesState), urls }.
  ACCOUNT_GET:      'account:get',       // () → the view, refreshed from the server when its 60 s cache is old
  ACCOUNT_SIGNIN:   'account:signIn',    // () → { ok: true, account } | { ok: false, error: 'cancelled' | 'timeout' | 'refused' | 'unreachable' | 'browser' | 'listen' } once the browser flow ends
  ACCOUNT_SIGNOUT:  'account:signOut',   // () → { ok } signed out here and on the server, back to the Sign in window
  ACCOUNT_COPY_KEY: 'account:copyKey',   // () → { ok } the account key to the clipboard, by main
  // The Invite page: GET /api/referral with its line, and the link copied by main.
  REFERRAL_GET:     'referral:get',      // () → { code, link, invited, qualified, earned, max_friends, max_games, line, how: [two lines] } | null
  REFERRAL_COPY:    'referral:copy',     // () → { ok } the invite link to the clipboard
  // The Profile page (8.8): the page as profile.js builds it, and the two
  // links it opens, both by main and both checked there (profile.isBuyUrl).
  PROFILE_GET:      'profile:get',       // () → { hero, signedIn, buy, play, plans } (profile.js build) | null mid match
  PROFILE_BUY:      'profile:buy',       // (n) → { ok } opens occlara.app/buy?games=n in the browser, n a whole 1 to 500, never mid match
  PROFILE_PLANS:    'profile:plans',     // () → { ok } opens occlara.app/#pricing in the browser, never mid match
  // Gifts (8.8, gifts.js): the gift checkout, redeeming a link or code, and copying a bought gift's link, all main's, never mid match.
  PROFILE_GIFT:     'profile:gift',      // (offer) → { ok } opens occlara.app/buy?gift=<offer> in the browser, only gifts.isGiftBuyUrl
  PROFILE_REDEEM:   'profile:redeem',    // (text) → { ok, said } redeems a pasted link or code on the signed in account
  PROFILE_GIFT_COPY: 'profile:giftCopy', // (id) → { ok } copies the link of a gift this account bought, only an occlara.app/gift/ one
  // The community (src/main/ipc/community.js): the Discord invite, opened by
  // main only when the URL is exactly config.js DISCORD_URL, never mid match
  // or sealed, and the What's new page's changelog (src/shared/changelog.js).
  DISCORD_OPEN:     'community:discord', // (url) → { ok } | { ok: false, error: 'url' | 'match' }
  CHANGELOG_REFRESH: 'changelog:refresh', // () → [entries] from GET /api/changelog, checked, or null on any failure (4 s at most)
  CHANGELOG_NOTICE: 'changelog:notice',  // () → { version, text, link } Home's update line, or null (nothing to say, mid match, sealed)
  // Report a problem (docs/claude/feedback.md, services/feedback-service.js):
  // every one refused mid match or sealed.
  FEEDBACK_INFO:    'feedback:info',     // () → { version, os, game, review: { id, line } | null, signedIn, limits, kinds, whatIsSent, neverSent } | null mid match
  FEEDBACK_PREPARE: 'feedback:prepare',  // ({ type, size, bytes }) → { ok, token, width, height, bytes, preview } | { ok: false, error } downscaled and recompressed in main
  FEEDBACK_DROP:    'feedback:drop',     // (token) → { ok } a held picture let go
  FEEDBACK_SEND:    'feedback:send',     // ({ kind, text, tokens, withReview }) → { ok, id, said } | { ok: false, error, said }
  // Public profiles and player search (docs/claude/social.md, services/social-service.js):
  // every one answers null mid match or sealed, and no request is made then.
  SOCIAL_STATE:     'social:state',      // (opts?) → { live, signedIn, problem, profile, rules, words, preview } | null mid match; { only: 'live' } asks the status alone
  SOCIAL_NAME_CHECK: 'social:nameCheck', // (name) → { ok, reason, line } the server's answer for a username as typed
  SOCIAL_NAME_SET:  'social:nameSet',    // (name) → { ok, reason, line, state }
  SOCIAL_FLAGS:     'social:flags',      // ({ public?, showRiotId?, discoverable? }) → { ok, line, state }
  SOCIAL_SEARCH:    'social:search',     // (q) → { ok, results: [model], state } | { ok: false, error }
  SOCIAL_VIEW:      'social:view',       // (username) → { ok, profile: model } | { ok: false, error: 'not-found' | 'offline' | ... }
  SOCIAL_BLOCK:     'social:block',      // ({ name, on }) → { ok, line }
  SOCIAL_REPORT:    'social:report',     // ({ name, reason }) → { ok, line }
  SOCIAL_RIOT_START: 'social:riotStart', // (riotId) → { ok, result, line, state } the proof of control: two agents to play
  SOCIAL_RIOT_CHECK: 'social:riotCheck', // () → { ok, result, line, state } Riot's record read against the open challenge
  SOCIAL_OPEN:      'social:open',       // (username?) → { ok } opens the Players page, at that profile when one is named
  SOCIAL_TAKE:      'social:take',       // () → username | null the profile the Players page was opened at, taken once
  // Occlara Duos (docs/claude/duos.md, services/duos-service.js): every one
  // answers null mid match or sealed, and no request is made then.
  DUOS_STATE:       'duos:state',        // (opts?) → { duos, problem, home, upload } | null mid match; { only: 'live' } asks the status alone
  DUOS_INVITE:      'duos:invite',       // (username) → { ok, reason, line, state }
  DUOS_CODE:        'duos:code',         // () → { ok, reason, line, code, codeLine, state } a new invite code, shown once
  DUOS_ACCEPT:      'duos:accept',       // ({ code } | { from }) → { ok, reason, line, state }
  DUOS_DECLINE:     'duos:decline',      // (from) → { ok, state }
  DUOS_CANCEL:      'duos:cancel',       // (ref) → { ok, state } an invite this account sent
  DUOS_REMOVE:      'duos:remove',       // (username) → { ok, line, state } ends the duo, what it shared deleted
  DUOS_FLAG:        'duos:flag',         // ({ name, reason }) → { ok, line }
  DUOS_UPLOAD:      'duos:upload',       // (on) → { ok, upload } the "Upload my clips to my duo" switch
  DUOS_PLANS:       'duos:plans',        // () → { ok } opens the plans in the browser, as Profile's Plans does
  DUOS_MATCH:       'duos:match',        // (ref) → { ok, match: model, names } | { ok: false, error }
  DUOS_CLIP:        'duos:clip',         // ({ ref, name, match }) → { ok, url } | { ok: false, line } downloaded into the duo cache when opened
  DUOS_PIN:         'duos:pin',          // ({ clip, at, label, reaction }) → { ok, ref } | { ok: false, line }
  DUOS_UNPIN:       'duos:unpin',        // (ref) → { ok }
  // Occlara Coaching (docs/claude/coaching.md, services/coaching-service.js):
  // a real coach the owner gave the role, and the players who linked them.
  // Every one answers null mid match or sealed, and no request is made then.
  // The player:
  COACHING_STATE:   'coaching:state',    // (opts?) → the page's model | null mid match; ({ only: 'live' }) → { coaching, sharingClips }
  COACHING_LINK:    'coaching:link',     // ({ code, share: { matches, clips }, backfill }) → { ok, reason, line, bonusLine, state }
  COACHING_UNLINK:  'coaching:unlink',   // () → { ok, state } what was shared is deleted
  COACHING_SHARE:   'coaching:share',    // ({ matches, clips }) → { ok, state } a switch off deletes what it shared
  COACHING_OPEN:    'coaching:open',     // (assignmentRef) → { ok, line? } Practice at the drill, the Trainer at the scenario, or Fight it again
  COACHING_HOME:    'coaching:home',     // () → Home's "From your coach" model | null (mid match, no link, or off)
  COACHING_OWNCLIP: 'coaching:ownclip',  // ({ rid, name }) → { ok, url } the player's own kept clip a coach pinned
  // The coach:
  COACHING_CODE:    'coaching:code',     // () → { ok, code, codeLine, line } a new roster code, shown once
  COACHING_PLAYERS: 'coaching:players',  // () → { ok, players: [{ link, label, name, linkedAt, lastMatch, matches, open }] }
  COACHING_PLAYER:  'coaching:player',   // ({ link }) → { ok, player, matches, progress, focus, assignments }
  COACHING_MATCH:   'coaching:match',    // ({ link, rid }) → { ok, match: matchView }
  COACHING_CLIP:    'coaching:clip',     // ({ link, rid, name }) → { ok, url } | { ok: false, line } downloaded into the coach cache when opened
  COACHING_WANT:    'coaching:want',     // ({ link, rid, name }) → { ok, line } Ask for this clip
  COACHING_PIN:     'coaching:pin',      // ({ link, rid, name, ms, text }) → { ok, ref } | { ok: false, line }
  COACHING_UNPIN:   'coaching:unpin',    // ({ ref }) → { ok }
  COACHING_FOCUS:   'coaching:focus',    // ({ link, focus: [{ text, key }] }) → { ok, focus } | { ok: false, line }
  COACHING_ASSIGN:  'coaching:assign',   // ({ link, kind, targetRef, target, note }) → { ok, ref, line }
  COACHING_UNASSIGN: 'coaching:unassign', // ({ link, ref }) → { ok }
  COACHING_LABEL:   'coaching:label',    // ({ link, label }) → { ok }
  COACHING_REMOVE:  'coaching:remove',   // ({ link }) → { ok } what the player shared is deleted
  COACHING_CATALOG: 'coaching:catalog',  // () → { drills, scenarios } the assign picker (shared/coaching.js catalogOf)

  // ── renderer → main commands (ipcRenderer.send ⇄ ipcMain.on) ──────────────
  COACH_START:     'coach:start',
  COACH_STOP:      'coach:stop',
  COACH_PAUSE:     'coach:pauseResume',
  OPEN_SETTINGS:   'window:openSettings',
  OPEN_HISTORY:    'window:openHistory',
  OPEN_CHAT:       'window:openChat',    // the Ask Coach chat window
  OPEN_STATS:      'window:openStats',   // (what?) the Stats page; 'journey' opens it with the rank journey open
  OPEN_WEEKLY:     'window:openWeekly',  // the weekly report popup
  OPEN_AILOG:      'window:openAiLog',   // (sessionId?) the AI decision-log viewer
  OPEN_LEARN:      'window:openLearn',   // the League learning surface
  // The match library: every saved review, for every game.
  REVIEWS_LIST:    'reviews:list',       // (game?) -> [{ id, at, game, title, result, score, grade, aiLog: 'kept' | 'gone' | null, work: null | { path, step, ... } }]
  REVIEW_GET:      'reviews:get',        // (id) -> the saved review, for Home, with the one frame and the one clip's frame times its fix card draws (9.2.3)
  REVIEW_OPEN:     'reviews:open',       // (id, round?) open the review page on one saved review, at one of its rounds (8.7, Moments)
  // The eye on a library row and on the review page (8.2): the AI log, opened
  // on that review's match. The page names the review and nothing else; main
  // finds the session and the frames from it. The eye on one death the coach
  // looked at adds when its frame was captured, to open the log at it.
  REVIEW_AILOG:    'reviews:ailog',      // (id, at?) open the AI log on one saved review's match, at the frame captured at `at`
  PATTERNS_GET:    'reviews:patterns',   // (game) -> repeated mistakes, strengths, misses, grade trend, progress
  // One review against the ones before it (8.7, src/shared/progress.js).
  PROGRESS_GET:    'reviews:progress',   // (id) -> matchProgress() of that review, or null
  // What Riot's rank record says of one saved Valorant review (8.7.9,
  // src/shared/riot-rank.js): its RR chip and Riot's accolades for it, by its
  // Riot match id. Null mid match, sealed, for League or with neither known.
  REVIEW_RIOT:     'reviews:riot',       // (id) -> { rr: { text, tone, title } | null, accolades: [{ title, detail }] } | null
  REVIEW_EXPLAIN:  'reviews:explain',    // (id, round) -> { ok, explain } | { error }: Further explain on one death (8.13)
  REVIEW_NARRATIVE: 'reviews:narrative', // (id) -> { ok } | { error }: Try again on a review missing the coach's read (9.4.1)
  FLAG_KEY_TEST:   'flagKey:test',       // (accel) -> { ok, accel } | { ok: false, why }: can this key flag a death (8.13)
  // The RR chip of each rated row in Matches (8.7.9, home-model.js rrForRows).
  REVIEWS_RR:      'reviews:rr',         // (game) -> { [rowId]: { text, tone, title } } ({} for League or with no history)
  // The breakdown in Matches: by map and agent (champion), counted from
  // the saved reviews of one game (src/shared/breakdown.js).
  BREAKDOWN_GET:   'reviews:breakdown',  // (game, { queue }) -> { game, matches, dims, rows, headline, ... }
  // The Moments page (8.7): every death and highlight of the saved reviews of
  // one game, newest first, with the clips kept of them and the compilation
  // by repeated mistake (src/shared/moments.js).
  MOMENTS_GET:     'reviews:moments',    // (game) -> { game, matches: [{ ..., moments }], compilation, counts, clipsNote }
  // The Practice page (docs/claude/ui.md, "The Practice page"): a plan from
  // the player's own repeated mistakes, its drills, the log and whether it is
  // working (src/shared/practice.js, services/practice-store.js). All local,
  // every one quiet mid match: null, or { ok: false, error: 'match' }.
  PRACTICE_GET:    'practice:get',       // (game, asked?) -> { status, focus, asked, general, streak, log, today, ... } | null
  PRACTICE_MARK:   'practice:mark',      // (drillId) -> { ok } | { ok: false, error: 'match' | 'drill' | 'today' }
  PRACTICE_REMOVE: 'practice:remove',    // (entryId) -> { ok } | { ok: false, error }
  PRACTICE_TODAY:  'practice:today',     // () -> Home's line { drill, cause, title, minutes, text } | null
  PRACTICE_OPEN:   'practice:open',      // send (key, title) the page, opened on one mistake (the review's Practice this)
  PUSH_PRACTICE:   'push:practice',      // main -> pages: the plan or the log moved; ask again
  PUSH_SOCIAL:     'push:social',        // main -> Profile, Players: { open?: username } the public profile moved, or open this one
  PUSH_DUOS:       'push:duos',          // main -> Duos, shell: the duos or the uploads moved; ask again
  PUSH_COACHING:   'push:coaching',      // main -> Coaching, shell, Home: the link, the roster or the uploads moved; ask again
  // The Trainer (docs/claude/trainer.md, services/trainer-store.js): the runs
  // kept on this PC and the scenario asked for. All local, no AI and no
  // network, every one quiet mid match: null, or { ok: false, error: 'match' }.
  TRAINER_GET:     'trainer:get',        // () -> { runs, opened, replay } | null
  TRAINER_SAVE:    'trainer:save',       // (run) -> { ok, run, best } | { ok: false, error }
  TRAINER_CLEAR:   'trainer:clear',      // (scenarioId | null) -> { ok } | { ok: false, error }
  TRAINER_OPEN:    'trainer:open',       // send (scenarioId | 'replay:<reviewId>:<round>') the page, opened on that scenario (Practice's Train this) or that death (the review's Fight it again)
  // Fight it again (shared/trainer-replay.js): the player's own deaths from
  // recent saved Valorant reviews, and the ones new since last shown.
  TRAINER_REPLAYS: 'trainer:replays',    // () -> { list, fresh } | null
  TRAINER_REPLAYS_SEEN: 'trainer:replays-seen', // () -> { ok, seenAt } | { ok: false, error: 'match' }
  // The page has the pointer locked (true) or not (false): main holds the
  // Ctrl+Shift keys while it is, so crouch, walk and a letter stay in the
  // Trainer and never open a page.
  TRAINER_PLAYING: 'trainer:playing',    // send (bool)
  PUSH_TRAINER:    'push:trainer',       // main -> pages: the runs moved, or a scenario was asked for; ask again
  // Grading the recent matches of the Riot ID in config from Riot's record
  // (src/main/services/backfill.js). No page starts a run since Matches'
  // button went (the Riot ID's check does); check:clips drives BACKFILL_START.
  BACKFILL_START:  'backfill:start',     // () -> the run's status
  BACKFILL_STATUS: 'backfill:status',    // () -> the run's status
  // Import a recording (8.12). Main holds the file: no path or byte crosses.
  IMPORT_GET:      'import:get',         // (withGate) -> { status, gate, card }, nothing while sealed
  IMPORT_PICK:     'import:pick',        // () -> status, after the native file picker
  IMPORT_START:    'import:start',       // (matchId|null) -> status
  IMPORT_CANCEL:   'import:cancel',      // () -> status
  IMPORT_CLOSE:    'import:close',       // () -> status, the choice put down
  IMPORT_ACTION:   'import:action',      // ('upgrade'|'buy'|'licence'|'open', id?) -> { ok }
  // The clips kept beside the reviews (8.3, src/main/services/review-clips.js),
  // for Settings: what they take against the cap, and Clear clips.
  CLIPS_USAGE:     'clips:usage',        // () -> { bytes, clips, reviews, capGB }
  CLIPS_CLEAR:     'clips:clear',        // () -> the same, once every clip is gone
  // Settings opened AT a row (9.1, Clips' Storage card: "Clear clips or change
  // the limit"): OPEN_SETTINGS carries 'clips', main keeps it a few seconds,
  // and Settings takes it once as it comes on screen (null when none).
  SETTINGS_AT:     'settings:at',        // () -> 'clips' | null, taken once
  // DELETING AND STORAGE (9.1, the owner's item 18; index.js deleteMatch,
  // deleteClip, revealClip, storage; services/storage-usage.js). Each refuses
  // mid match or sealed with { ok: false, error: 'match' } (storage: null).
  // Errors: 'bad' (no such id or clip name), 'gone' (not on disk),
  // 'working' (its review is still being built), 'match'.
  MATCH_DELETE:    'reviews:delete',     // (reviewId) -> { ok, id } | { ok: false, error } ('held' when a file of it would not go: the match stays, 9.2.2): the review, its clips, posters and kept frames, its library row and year record; an import's log too. PUSH_REVIEWS { id, game, removed: true } follows
  CLIP_DELETE:     'clips:delete',       // (reviewId, clipName) -> { ok, id, clip, bytes } | { ok: false, error }: one clip and its poster. PUSH_REVIEWS { id, game, clip, removed: true } follows
  CLIP_REVEAL:     'clips:reveal',       // (reviewId, clipName) -> { ok } | { ok: false, error }: Explorer opened with that clip's file selected; only a clip in a review's own folder
  KEPT_RECORDINGS_OPEN: 'recordings:openKept', // () -> { ok } | { ok: false, error: 'match' | 'folder' }: Explorer opened on main's Kept recordings folder (Settings' Keep full match recordings, kept-recordings.js)
  STORAGE_GET:     'storage:get',        // () -> { clips: { bytes, count, matches }, recordings: { bytes, count }, frames: { bytes, review, log }, other: { bytes }, total, free: { bytes, drive }, capGB, clearable: { clips } } | null
  // The PC check behind onboarding's Record gameplay or Frames only (8.3.1,
  // src/main/services/pc-check.js): what Node can tell of this PC, and the
  // recorder's two encoder asks for the page to put to WebCodecs itself.
  PC_CHECK:        'pc:check',           // () -> { gpu, cpu, threads, ramBytes, display, freeBytes, drive, asks: [{ res, width, height, codec, bitrate }] }
  AILOG_SHOW:      'ailog:show',         // (sessionId | { scope, at? }) jump an OPEN log window to one session, or to one match of one, at one frame of it
  AILOG_SEAL:      'ailog:seal',         // () the seal has come on: an OPEN log window lets go of every coach answer it holds (9.2.3, ailog-window.js setSealed)
  // The one window (8.1, src/main/windows/main-window.js): the sidebar asks
  // for a page by its id in src/shared/shell-nav.js, and the top strip's
  // buttons move the window.
  SHELL_NAV:       'shell:nav',          // (pageId) show that page
  SHELL_WINDOW:    'shell:window',       // ('minimize' | 'maximize' | 'close' | 'drawer-open' | 'drawer-close')
  // THE ACCOUNT MENU (8.9.1): a view of its own over the page (main-window.js
  // openMenu), so the page is never narrowed for it. The shell, the menu's
  // owner, opens, updates and closes it; the view says what was chosen.
  SHELL_MENU:      'shell:menu',         // shell -> main: { open: true, html, rect: { x, y, width, height }, focus? } | { open: false }
  MENU_ACT:        'menu:act',           // menu view -> main: { choose: id } | { close: true, refocus }
  // F6, THE PANE KEY (9.2.3, main-window.js paneKey): the page on screen or the
  // shell asks to hand the keyboard to the other. Main decides: only in a
  // window already in front, and never to a page while sealed.
  SHELL_FOCUS:     'shell:focus',        // page view or shell -> main, nothing carried
  // THE GAMES TOAST (8.9.1): a view of its own over the page at the top
  // right (main-window.js toast), showing one "You got 2 games" at a time,
  // never while sealed. The view says when one is done or was clicked.
  TOAST_ACT:       'toast:act',          // toast view -> main: { done: id } | { open: id }
  // OCCLARA WRAPPED (docs/claude/wrapped.md): the year's story, a view of its
  // own over the whole window (main-window.js openWrapped), closed by the seal.
  // Every one answers null, or opens nothing, mid match or sealed.
  WRAPPED_GET:     'wrapped:get',        // wrapped view -> main: () -> { year, story, sounds, sample } | null
  WRAPPED_ENTRY:   'wrapped:entry',      // Home, Profile: () -> { year, open, enough, count, min, line, button } | null
  WRAPPED_OPEN:    'wrapped:open',       // Home, Profile: (year?) -> { ok, year } | { ok: false, error: 'match' | 'thin' | 'window' }
  WRAPPED_ACT:     'wrapped:act',        // wrapped view -> main: { close: true }
  // The live status as it stands (PUSH_LIVE's shape), for a shell loaded mid match.
  LIVE_GET:        'shell:liveGet',
  // The stream widget's address to the clipboard (the live rating, Settings'
  // Copy): (size: 'standard' | 'compact') -> { ok }. Main copies it, only
  // while the widget is served (both switches on).
  STREAM_WIDGET_COPY: 'settings:streamWidgetCopy',
  // The live rating's one question (the owner, 28 Nov 2026: asked once, no
  // warning or confirm; main/services/live-rating-ask.js): (on: boolean) ->
  // { ok, on }. Taken from onboarding's own window (its "Live rating while
  // you play" step), and from Home's own page only while main is asking
  // there (home/live-rating-ask.js); it sets the switch, Off taking the
  // stream widget's with it, and marks the question answered for good.
  // Settings sets the switch through CONFIG_SET, as before.
  LIVE_RATING_ANSWER: 'liveRating:answer',
  SHELL_GET:       'shell:get',          // () -> PUSH_SHELL's shape, below
  // THE HISTORY (9.1, the owner's item 7; shell-nav.js createHistory,
  // main-window.js, index.js navHistory): back and forward through the pages
  // visited, from the mouse's side buttons (a page's buttons 3 and 4, and
  // Windows' app-command on the window, taken once) and from a page's own
  // back arrow. Never mid match: sealed, a step does nothing.
  HISTORY_GO:      'shell:historyGo',    // ({ dir: 'back' | 'forward', from?: 'mouse' | 'page', fallback?: pageId }) -> the state below, after the step
  HISTORY_GET:     'shell:historyGet',   // () -> { back, forward, backTo, forwardTo, backLabel, forwardLabel, at, length }
  // STILL WHILE RECORDING (9.1, the owner's item 9; preload/still.js): every
  // surface puts html.rec-still on while a match is recorded and takes it off
  // after, and shared/motion.js folds it into its ambient switch.
  STILL_GET:       'app:stillGet',       // () -> { still }
  // A page has painted itself armed (8.2): main-window.js may now hide the
  // page on screen and let this one in (PUSH_PAGE).
  PAGE_READY:      'page:ready',         // (pageId) from that page's own view only
  OPEN_CHAT_SEEDED:'window:openChatSeeded', // (sessionSeed) open Ask Coach preloaded with a session's context
  OPEN_PURCHASE:   'window:openPurchase',
  // The account's pages on occlara.app (8.7): pricing for Upgrade, the
  // account page for Manage plan. Main opens them; a page names no URL.
  OPEN_UPGRADE:    'window:openUpgrade',
  OPEN_ACCOUNT:    'window:openAccount',
  // Cancel the browser sign in that is waiting (ACCOUNT_SIGNIN then resolves cancelled).
  ACCOUNT_SIGNIN_CANCEL: 'account:signInCancel',
  LICENSE_LOGOUT:  'license:logout',      // clear license + return to activation screen
  ONBOARDING_DONE: 'onboarding:done',     // close the welcome card + never show again
  // Home's update line was on screen: that version's What's new has been offered.
  CHANGELOG_SEEN:  'changelog:seen',      // (version) remembered as changelogSeenVersion, only the running version
  APP_QUIT:        'app:quit',

  // ── main → renderer pushes (webContents.send ⇄ ipcRenderer.on) ────────────
  PUSH_STATUS:       'push:status',       // { status: 'coaching'|'paused'|'stopped'|'idle' }
  PUSH_STATE:        'push:state',        // full state snapshot (panel + settings)
  // { id, game } a review was saved or improved, with `removed` one or a clip
  // of one went; the library repaints, reading everything again whichever
  // review it names. Held while a match is in progress (index.js pushLibrary).
  PUSH_REVIEWS:      'push:reviews',
  // EDGE TRIGGERED, not a state snapshot: fired only when the selected game
  // actually changed. PUSH_STATE already carries gameId, but it fires on every
  // config write and every status tick, so a surface that wanted to reload on a
  // game change had to diff it by hand. Stats did not, which is why it kept
  // showing Valorant rank and agents after switching to League.
  PUSH_GAME:         'push:game',         // { id, label } the game changed, reload anything game-scoped
  // The backfill's status on every change: { state, account, total, done, items, message, ... }
  PUSH_BACKFILL:     'push:backfill',
  PUSH_IMPORT:       'push:import',
  // The recorded League game is graded and ready. Fired ONCE per finished game,
  // after it ends, never during it.
  PUSH_LOL_REVIEW:   'push:lolReview',
  // The reasoning behind a tip the player just saw, on demand. A live tip is one
  // sentence because it is read mid fight; this is the same call explained at
  // length, and it only ever fires when the player asks for it.
  // The Valorant post-match review, the round by round one. A SEPARATE CHANNEL
  // from the League one rather than a shared "review" channel, because the two
  // carry different shapes, and the review window branches on review.kind
  // rather than sniffing for fields. It also means the League path is
  // untouched: that surface has a boot check of its own (check:lolreview).
  PUSH_VALORANT_REVIEW: 'push:valorantReview',
  // A review still being built (8.4.1, src/shared/review-work.js): { id, work },
  // work the step it is on or null once it is done, on every change (held
  // while a match is in progress, the last of each review, pushLibrary). The
  // review page shows its loading screen until then, and Home and Matches say
  // it is being checked where its grade would be. The review itself arrives
  // with its work too (index.js present()), and every library row (REVIEWS_LIST).
  PUSH_REVIEW_WORK:  'push:reviewWork',
  // The main window's page and seal, to the shell: { page, shown, sealed, held,
  // words, rec, maximized }. `words`: what the sealed screen says where its
  // ordinary words would be false, 'looking' | 'unread' | 'rest' | 'unkept' | null
  // (index.js sealWords, shell.js SEALED_TEXT).
  PUSH_SHELL:        'push:shell',
  PUSH_HISTORY:      'push:history',      // main -> shell and pages: HISTORY_GET's shape, on every change
  PUSH_STILL:        'push:still',        // main -> every surface: { still } when recording starts or stops
  // Moving between pages (8.2, src/shared/shell-nav.js createMotion), to one
  // page: { phase: 'arm', dir } paint yourself invisible and say PAGE_READY,
  // { phase: 'enter', dir } come in, { phase: 'leave' } another page is coming.
  PUSH_PAGE:         'push:page',
  // The account's view changed (signed in or out, games counted). Held while
  // a match is in progress or the window is sealed, sent once it lifts.
  ACCOUNT_CHANGED:   'push:account',
  // Home's update line (CHANGELOG_NOTICE's shape, or null once What's new
  // opened). Held like the account's pushes: never mid match or sealed.
  PUSH_CHANGELOG:    'push:changelog',
  // The bar's update control (UPDATE_GET's shape), main to the shell alone, on
  // every change: a download starting, its percent, ready, a match hiding it.
  PUSH_UPDATE:       'push:update',
  // THE LIVE STATUS (Progress v3, a deliberate reversal of 8.0's rule, the
  // owner's choice): what the Recording screen shows while a match is
  // recorded, and nothing else. Read only, main to the shell alone:
  // { state: 'waiting' } before the match is under way, then
  // { state: 'live', map, agent, team, enemy, round, tape, mode, startedAt },
  // each of map, agent, the score (team, enemy, tape) and round only when its
  // Settings switch is on (liveMap, liveAgent, liveScore, liveRound), and null
  // when nothing is recorded. Only what the player's own HUD already shows:
  // never HP, positions, economy, the enemy, advice or anything of a review.
  // THE LIVE RATING (the owner's second exception, 2026-11-26): with its own
  // switch on (liveRating, off by default) it also carries `rating`: { value,
  // shown, tier, last: { delta, up, down, label } | null, line } and nothing
  // else (live-rating-service.js pick); with it off there is no such key.
  PUSH_LIVE:         'push:live',
  // The flag key was pressed mid match (8.13): main to the shell, nothing
  // carried, for its one tick. It says nothing about the game.
  PUSH_FLAG_TICK:    'push:flagTick',
  // A saved Further explain answer (8.13): { id, n, explain }, for its row alone.
  PUSH_DEATH_EXPLAIN: 'push:deathExplain',
  // A kept clip's poster made (9.1, services/clip-posters.js): { id, posters:
  // [{ url, poster }] }, to the review page alone, so a clip in its round's
  // row takes its picture where it stands, never by a repaint that would stop
  // a clip being watched.
  PUSH_CLIP_POSTERS: 'push:clipPosters',
  // The account menu (8.9.1): main to the menu view, what to draw
  // ({ html, left, top, focus?, fresh? }, html '' when closed), and main to
  // the shell, what the view did ({ choose: id } | { closed: true, refocus }).
  PUSH_MENU:         'push:menu',
  PUSH_MENU_ACT:     'push:menuAct',
  // F6 handed the keyboard from the page to the bar (9.2.3, SHELL_FOCUS): main
  // to the shell alone, nothing carried; the shell puts it on a link.
  PUSH_SHELL_FOCUS:  'push:shellFocus',
  // The games toast (8.9.1): main to the toast view, one toast to show
  // ({ toast: { id, kind, pre, n, post, line } }) or { clear: true }.
  PUSH_TOAST:        'push:toast',
  // main -> the Wrapped view alone: { pause: true } (the window hidden or
  // minimised). The seal closes the view outright, it is never told to wait.
  PUSH_WRAPPED:      'push:wrapped',

  // ── the match recorder (8.3, src/main/services/recorder.js) ───────────────
  // Between main and the recorder's hidden page (src/renderer/recorder) and
  // nothing else. The page records the screen and shows nothing on it.
  // main -> page: { type: 'start', ... } | { type: 'stop' } | { type: 'grab',
  // id, width, height, quality } | { type: 'compare', id, gdi } | { type:
  // 'gate', id, codec, width, height, bitrate } (the hardware gate's answer)
  PUSH_RECORDER:     'push:recorder',
  // page -> main: { seq, wall, data } one MediaRecorder chunk, in order, with
  // the page's wall clock when it was handed over
  RECORDER_CHUNK:    'recorder:chunk',
  // page -> main: { type: 'ready' | 'started' | 'health' | 'stopped' | 'error', ... }
  RECORDER_STATUS:   'recorder:status',
  // page -> main: { id, ok, ... } the answer to a grab (a JPEG for the read),
  // a compare (the stream's brightness against a GDI frame's) or a gate
  RECORDER_REPLY:    'recorder:reply',

  // ── the frames of a clip (8.3.1, src/main/windows/frames-window.js) ───────
  // Between main and the frames page (src/renderer/frames), a window that is
  // never shown, and nothing else: the stills the look at a death takes from
  // a clip of the match's recording, decoded after the match.
  // main -> page: { id, codec, width, height, chunks: [{ ts, key, data }],
  // picks: [ts | null], outWidth, outHeight, quality }
  PUSH_FRAMES:       'push:frames',
  // page -> main: { type: 'ready' } once, then { id, ok, frames: [JPEG |
  // null], accel, ms, error }
  FRAMES_REPLY:      'frames:reply',
};

// Channels the renderer is allowed to subscribe to (defensive whitelist used
// by preloads so a renderer can never listen on an arbitrary channel).
CHANNELS.PUSH_LIST = [
  CHANNELS.PUSH_STATUS,
  CHANNELS.PUSH_STATE,
  CHANNELS.PUSH_GAME,
  CHANNELS.PUSH_REVIEWS,
  CHANNELS.PUSH_BACKFILL,
  CHANNELS.PUSH_IMPORT,
  CHANNELS.PUSH_LOL_REVIEW,
  CHANNELS.PUSH_VALORANT_REVIEW,
  CHANNELS.PUSH_REVIEW_WORK,
  CHANNELS.PUSH_SHELL,
  CHANNELS.PUSH_HISTORY,
  CHANNELS.PUSH_STILL,
  CHANNELS.PUSH_PAGE,
  CHANNELS.ACCOUNT_CHANGED,
  CHANNELS.PUSH_CHANGELOG,
  CHANNELS.PUSH_UPDATE,
  CHANNELS.PUSH_LIVE,
  CHANNELS.PUSH_FLAG_TICK,
  CHANNELS.PUSH_DEATH_EXPLAIN,
  CHANNELS.PUSH_CLIP_POSTERS,
  CHANNELS.PUSH_MENU,
  CHANNELS.PUSH_MENU_ACT,
  CHANNELS.PUSH_SHELL_FOCUS,
  CHANNELS.PUSH_TOAST,
  CHANNELS.PUSH_WRAPPED,
  CHANNELS.PUSH_RECORDER,
  CHANNELS.PUSH_FRAMES,
  CHANNELS.PUSH_PRACTICE,
  CHANNELS.PUSH_TRAINER,
  CHANNELS.PUSH_SOCIAL,
  CHANNELS.PUSH_DUOS,
  CHANNELS.PUSH_COACHING,
];

module.exports = CHANNELS;
