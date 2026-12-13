'use strict';

/**
 * The grade and the three insight lists, drawn the same way everywhere they
 * appear: the review, the match library and Home. A match graded from Riot's
 * record alone has one list of facts in place of the three. A row that has
 * room for the number alone draws it with scoreBadge(), and Stats takes its
 * colours from here.
 *
 * ONE SCORE, NO LETTERS (9.1, the owner's item 16): a grade is shown as its
 * number out of 100 and nothing else. letterOf() and tone() stay, because the
 * colour of a grade is still its band's, but no function here draws a letter.
 * The name "Grade" and its tooltip are shared/display.js NAMES.grade, mirrored
 * as GRADE_NAME and GRADE_TIP below (test:display holds the two the same).
 *
 * TEXT ONLY, never innerHTML. Detail lines carry agent names, callouts and the
 * coach's sentences about a frame, and none of that is ours to trust as markup.
 *
 * A plain script that sets window.GradeView, because there is no build step and
 * each surface loads it with a <script> tag after i18n-apply.js.
 */
(function () {
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  /*
   * THE ONE GRADE COLOUR RULE, keyed to the letter bands in src/shared/grade.js.
   *
   * There used to be three. Letters went by tone() below, numbers by a
   * scoreTone() with its own cut-offs at 80, 65 and 50, and Stats by a
   * ratingClass() at 85, 70 and 55, so one 58 was a red D in its library row,
   * a yellow bar in the trend above that row and a yellow 58 in Stats, and an
   * 82 A was green everywhere except Stats, where it was white. Every grade the
   * app draws now goes through here: the panel, the library, Stats and the
   * review, the categories included, so a category and an overall reading the
   * same number can never disagree on one card.
   *
   * letterOf() mirrors grade.js letter() because a renderer cannot require
   * src/shared, and npm run test:surfaces asserts the two agree on every score
   * from 0 to 100.
   */

  /** S 90+, A 80+, B 70+, C 60+, D below. The same bands as grade.js. */
  function letterOf(score) {
    if (typeof score !== 'number' || !Number.isFinite(score)) return null;
    return score >= 90 ? 'S' : score >= 80 ? 'A' : score >= 70 ? 'B' : score >= 60 ? 'C' : 'D';
  }

  /** S and A read as good, B as neutral, C as a warning, D as a problem. */
  function tone(letter) {
    return letter === 'S' || letter === 'A' ? 'good' : letter === 'B' ? 'mid' : letter === 'C' ? 'warn' : 'bad';
  }

  /**
   * A bare number, such as a category score, coloured as its letter would be.
   * No number, no colour: tone() reads a missing letter as a D, and a grade
   * that does not exist must not be painted as a bad one.
   */
  function scoreTone(score) {
    const l = letterOf(score);
    return l ? tone(l) : '';
  }

  /**
   * A grade object ({ score }) or a bare score, toned BY ITS SCORE ALONE
   * (9.1, one score, no letters): 80 and up good, 70 to 79 the ink (mid), 60
   * to 69 a warning, below 60 a problem. A letter a review saved is never
   * read, since no letter is shown beside the colour any more, and a saved
   * one could disagree with its number (the sample library's 84 kept a B and
   * drew in the ink while another 84 drew green): the same number always
   * draws in the same colour, on every page.
   */
  function gradeTone(g) {
    return scoreTone(g && typeof g === 'object' ? g.score : g);
  }

  /**
   * WHY A ROW HAS NO GRADE (9.1, the owner's item 11: "rows with no grade say
   * why"): [short, long] for a library row (review-store.js metaOf), the
   * short one standing in the row where its result and grade would read, the
   * long one its tooltip; both say only what the row itself shows. One rule
   * for Matches and Home's recent matches, so the two never word one row two
   * ways. League keeps no result or score, so its row is never "too little
   * read" for want of one (`m.game === 'lol'`), and one stopped while the
   * game was away says so in League's words.
   */
  function whyUngraded(m) {
    const r = m || {};
    if (r.locked) return ['No games left, not graded', 'Saved while your account had no games left, so it was not graded. Open it for what Riot recorded.'];
    // A League game stopped while it was away (a crash, a reconnect: index.js
    // finishLolGameNow marks it), in League's words: its screen is never read.
    // Two facts and no cause between them: a game that had really ended with
    // no GameEnd seen (a player who leaves early) is saved the same, and Stop
    // measured nothing less than waiting out the grace would have.
    if (r.stoppedLive && r.game === 'lol') return ['Stopped early, not graded', 'Stop was pressed while this game was away, and too little of it was measured to grade it. Open it to see what was.'];
    if (r.stoppedLive && !r.result) return ['Stopped early, not graded', 'Stop was pressed before this match ended, so too little of it was read to grade. Open it for what was read.'];
    if (r.game === 'lol') return ['Not enough measured to grade', 'Not enough of this game was measured to grade it. Open it to see what was.'];
    if (!r.result && !r.score) return ['Too little read to grade', 'Too little of this match was read to grade it: its score was never on screen long enough. Open it for what was read.'];
    if (r.imported && !r.matchId && !r.verified) return ["Not matched to Riot's record", "This recording was not matched to Riot's record of a match, and a full grade needs it. Open it for what the screen showed."];
    return ['Not enough measured to grade', 'Not enough of this match was measured to grade it. Open it to see what was.'];
  }

  /** The grade's name and what it measures, wherever it is named (display.js NAMES.grade). */
  const GRADE_NAME = 'Grade';
  const GRADE_TIP = "How well you played this match, out of 100, by the coach's read of your survival, impact, teamplay and decisions.";

  /**
   * THE NUMBER ALONE (9.1, in place of 8.6's letter), for a row or a chip with
   * no room for the card: the grade's number in its tone, in the capsule the
   * letter had. `g` is a score or a grade ({ score, provisional });
   * `opts.size` is 'sm' or 'xs', the card's size without it. No grade is '--'
   * in no colour, never a low number. Its title names it ("Grade 84").
   */
  function scoreBadge(g, opts) {
    const o = opts || {};
    const grade = g && typeof g === 'object' ? g : { score: g };
    const has = typeof grade.score === 'number' && Number.isFinite(grade.score);
    const size = o.size === 'sm' || o.size === 'xs' ? ' ' + o.size : '';
    const b = el('span', 'gv-num ' + (has ? gradeTone(grade) : 'none') + size + (has && grade.provisional ? ' prov' : ''),
      has ? String(Math.round(grade.score)) : '--');
    b.title = has ? `${GRADE_NAME} ${Math.round(grade.score)}${grade.provisional ? ', provisional' : ''}. ${GRADE_TIP}` : 'No grade';
    return b;
  }

  /*
   * A LEADING NUMBER IN BOLD (8.7), for display only: "8 deaths in 13 rounds"
   * draws its 8 in <b>, so a row of chips reads as numbers first. A pattern on
   * the text grade.js wrote, never a sum, the same kind as the review's
   * versus() reading a sign. Text with no number first is drawn as it is.
   */
  const LEAD_NUM = /^(\d+(?:[.,]\d+)?%?)(\s[\s\S]*)$/;

  /** One piece of evidence as a stat chip. */
  function chip(text, cls) {
    const c = el('span', cls || 'gv-chip');
    const m = LEAD_NUM.exec(String(text));
    if (m) c.append(el('b', null, m[1]), document.createTextNode(m[2]));
    else c.textContent = String(text);
    return c;
  }

  /**
   * The grade card: the number, its name, and each category with the facts
   * it was built on. A category that could not be measured says so rather than
   * showing a zero. `opts.compact` leaves out the row of the number and its
   * name, for a page that shows them already (the review, under its
   * Verdict); the categories and their evidence stay. `opts.reveal` gives each
   * bar its place in the order (--i), for the review's reveal to stagger by;
   * the card draws the same without it.
   */
  function gradeCard(grade, opts) {
    const o = opts || {};
    const card = el('section', 'gv-grade' + (o.compact ? ' compact' : ''));
    if (!grade) return card;
    if (!o.compact) {
      const top = el('div', 'gv-top');
      const hasScore = typeof grade.score === 'number';
      const score = el('div', 'gv-score' + (hasScore ? ' ' + gradeTone(grade) : ''), hasScore ? grade.score : '--');
      const meta = el('div', 'gv-meta');
      const label = el('div', 'gv-label', o.label || GRADE_NAME);
      label.title = GRADE_TIP;
      meta.append(label);
      meta.append(el('div', 'gv-sub', !hasScore ? 'Not enough measured to grade this match'
        : grade.provisional ? 'Provisional: some of the record is still missing' : 'Out of 100, from what the record shows'));
      top.append(score, meta);
      card.append(top);
    }

    // NOTHING MEASURED (Progress v3): a match with no Riot record has every
    // category unmeasured, and four "not measured" rows with one sentence read
    // half empty. It is one panel instead: what is missing, why, and the one
    // thing to do (opts.onAddRiot draws "Add your Riot ID").
    const all = grade.categories || [];
    if (all.length && all.every((c) => c.score === null) && !o.keepRows) {
      const box = el('div', 'gv-empty');
      box.append(el('b', 'gv-empty-title', 'The grade needs Riot\'s record'));
      box.append(el('p', 'gv-empty-line', (grade.notes && grade.notes[0]) || 'Survival, impact, teamplay and decisions are counted from Riot\'s record of the match, so there is nothing to grade yet.'));
      if (typeof o.onAddRiot === 'function') {
        const b = el('button', 'btn btn-primary sm', 'Add your Riot ID');
        b.type = 'button';
        b.addEventListener('click', o.onAddRiot);
        box.append(b);
      }
      card.append(box);
      card.classList.add('empty');
      return card;
    }
    const cats = el('div', 'gv-cats');
    all.forEach((c, i) => {
      const row = el('div', 'gv-cat' + (c.score === null ? ' unmeasured' : ''));
      const head = el('div', 'gv-cat-head');
      head.append(el('span', 'gv-cat-name', c.label));
      head.append(el('b', 'gv-cat-score ' + (c.score === null ? '' : scoreTone(c.score)), c.score === null ? 'not measured' : c.score));
      row.append(head);
      const bar = el('div', 'gv-bar');
      const fill = el('i', c.score === null ? '' : scoreTone(c.score));
      fill.style.setProperty('--w', (c.score === null ? 0 : Math.max(2, Math.min(100, c.score))) + '%');
      if (o.reveal) fill.style.setProperty('--i', String(i));
      bar.append(fill);
      row.append(bar);
      // The facts the category was built on, a chip each, where they were one
      // line joined by dots.
      if (c.evidence && c.evidence.length) {
        const chips = el('div', 'gv-chips');
        for (const e of c.evidence) chips.append(chip(e));
        row.append(chips);
      }
      cats.append(row);
    });
    card.append(cats);
    for (const n of grade.notes || []) card.append(el('p', 'gv-note', n));
    return card;
  }

  /** "R2", "R9", ... as chips, clickable when the caller can jump to a round; twelve unless the caller asks for more. */
  function roundChips(rounds, onRound, max = 12) {
    const wrap = el('div', 'gv-rounds');
    for (const n of (rounds || []).slice(0, max)) {
      const chip = el(onRound ? 'button' : 'span', 'gv-rchip', `R${n}`);
      if (onRound) {
        chip.type = 'button';
        chip.addEventListener('click', () => onRound(n));
      }
      wrap.append(chip);
    }
    return wrap;
  }

  /**
   * One entry. `brief` (the review's saidInRound, below) is an entry whose
   * sentences its round's row says on the same page: its title with its round
   * chip beside it, one line, the chip jumping to the round.
   */
  function item(e, kind, onRound, brief) {
    const li = el('li', 'gv-item ' + kind + (brief ? ' brief' : ''));
    const head = el('div', 'gv-item-head');
    head.append(el('span', 'gv-dot'));
    head.append(el('b', 'gv-item-title', e.title));
    if (brief) head.append(roundChips(e.rounds, onRound));
    if (e.judged && kind !== 'fact') head.append(el('span', 'gv-badge', "coach's look"));
    li.append(head);
    if (brief) return li;
    if (e.detail) li.append(el('p', 'gv-item-detail', e.detail));
    // A fact is never a mistake, so it never carries a fix.
    if (e.fix && e.fix !== e.detail && kind !== 'fact') {
      const fix = el('p', 'gv-item-fix');
      fix.append(el('span', 'gv-fix-label', 'Fix'), document.createTextNode(e.fix));
      li.append(fix);
    }
    if (e.rounds && e.rounds.length && onRound !== false) li.append(roundChips(e.rounds, onRound));
    return li;
  }

  /** The fix as the line to act on: an arrow, its label, the sentence, larger than the detail. */
  function action(fix) {
    const p = el('p', 'gv-action');
    const mark = el('span', 'gv-action-mark', '→');
    mark.setAttribute('aria-hidden', 'true');
    p.append(mark, el('span', 'gv-fix-label', 'Fix'), document.createTextNode(fix));
    return p;
  }

  /*
   * THE LISTS RANKED (8.7, `opts.hero`, the review's): the top mistake is a
   * card of its own, its fix the line to act on, and every other entry one
   * line, closed, that opens to its detail and fix. A wall of entries each as
   * loud as the next read as none of them mattering more.
   */
  function hero(e, kind, onRound) {
    const li = el('li', 'gv-item gv-hero ' + kind);
    const head = el('div', 'gv-item-head');
    head.append(el('span', 'gv-dot'), el('b', 'gv-item-title', e.title));
    if (e.judged) head.append(el('span', 'gv-badge', "coach's look"));
    li.append(head);
    if (e.detail) li.append(el('p', 'gv-item-detail', e.detail));
    if (e.fix && e.fix !== e.detail) li.append(action(e.fix));
    if (e.rounds && e.rounds.length && onRound !== false) li.append(roundChips(e.rounds, onRound));
    return li;
  }

  /** One entry, closed: its title and how many rounds, opening to the rest. */
  function closedRow(e, kind, onRound) {
    const li = el('li', 'gv-item gv-rowed ' + kind);
    const row = el('details', 'gv-row');
    const head = el('summary', 'gv-item-head');
    head.append(el('span', 'gv-dot'), el('b', 'gv-item-title', e.title));
    const n = Array.isArray(e.rounds) ? e.rounds.length : 0;
    if (n) head.append(el('span', 'gv-count', `${n} round${n === 1 ? '' : 's'}`));
    if (e.judged) head.append(el('span', 'gv-badge', "coach's look"));
    row.append(head);
    const body = el('div', 'gv-row-body');
    if (e.detail) body.append(el('p', 'gv-item-detail', e.detail));
    if (e.fix && e.fix !== e.detail) {
      const fix = el('p', 'gv-item-fix');
      fix.append(el('span', 'gv-fix-label', 'Fix'), document.createTextNode(e.fix));
      body.append(fix);
    }
    if (n && onRound !== false) body.append(roundChips(e.rounds, onRound));
    if (body.children.length) row.append(body);
    li.append(row);
    return li;
  }

  /**
   * WHAT RIOT'S RECORD SHOWS, for a review graded from it alone: one neutral
   * list in place of the three. Riot records what happened and never why, so
   * each entry is a count with its rounds, under a title that claims nothing
   * more (insights.js asFacts), with no fix and no verdict colour on its dot.
   */
  function factList(facts, opts) {
    const o = opts || {};
    const list = Array.isArray(facts) ? facts : [];
    const wrap = el('div', 'gv-insights');
    if (!list.length) {
      wrap.append(el('p', 'gv-empty', o.factsEmpty || "Nothing in Riot's record of this match cleared the bar to be listed here."));
      return wrap;
    }
    const block = el('section', 'gv-block gv-facts');
    block.append(el('h3', null, o.factsTitle || "What Riot's record shows"));
    const ul = el('ul', 'gv-list');
    for (const e of list.slice(0, o.factsLimit || 12)) ul.append(item(e, 'fact', o.onRound));
    block.append(ul);
    wrap.append(block);
    return wrap;
  }

  /**
   * The three lists. Each is left out when it has nothing, and the whole block
   * says so when all three are empty, because a blank section reads as broken.
   * A review's insights that carry facts are a review graded from Riot's record
   * alone, and are drawn as facts wherever they are drawn.
   *
   * @param opts.saidInRound  (entry) => true when the page says the entry's
   *   sentences in its round's own row: the review page passes it for a death
   *   the coach looked at, so it is said once. Taken only with an onRound to
   *   jump there; the library and Home pass neither.
   * @param opts.hero  the lists ranked (hero() above): the top mistake a card,
   *   the rest closed rows. An entry said in its round stays brief.
   */
  function insightLists(insights, opts) {
    const o = opts || {};
    const ins = insights || {};
    if (Array.isArray(ins.facts)) return factList(ins.facts, o);
    const brief = (e) => typeof o.onRound === 'function' && typeof o.saidInRound === 'function'
      && Array.isArray(e.rounds) && e.rounds.length > 0 && !!o.saidInRound(e);
    const wrap = el('div', 'gv-insights');
    const blocks = [
      ['mistakes', o.mistakesTitle || 'Your repeated mistakes', 'bad'],
      ['strengths', o.strengthsTitle || 'What went well', 'good'],
      ['missed', o.missedTitle || 'What you missed', 'warn'],
    ];
    let any = false;
    for (const [key, title, kind] of blocks) {
      const list = ins[key] || [];
      if (!list.length) continue;
      any = true;
      const block = el('section', 'gv-block');
      block.append(el('h3', null, title));
      const ul = el('ul', 'gv-list');
      list.slice(0, o.limit || 6).forEach((e, i) => {
        const b = brief(e);
        if (!o.hero || b) ul.append(item(e, kind, o.onRound, b));
        else if (key === 'mistakes' && i === 0) ul.append(hero(e, kind, o.onRound));
        else ul.append(closedRow(e, kind, o.onRound));
      });
      block.append(ul);
      wrap.append(block);
    }
    if (!any) wrap.append(el('p', 'gv-empty', o.empty || 'Nothing cleared the bar to be called a pattern in this match. That is usually a good sign.'));
    return wrap;
  }

  /*
   * A REVIEW STILL BEING CHECKED (8.4.1), in its grade's place. Until a review
   * is whole its grade, result and score are the screen's, and Riot's record
   * changes them minutes later (the review page shows a loading screen
   * meanwhile), so its row in Matches and Home's recent matches show this pill
   * where the grade would be, and Home's last match the card (`full`), saying
   * what it waits for. Drawn here, as every grade is, so the three agree.
   *
   * `work` is the review's work from main ({ path: 'riot' | 'screen', step }),
   * and none draws nothing.
   */
  const CHECKING = {
    riot: { pill: 'Checking', title: "Being checked against Riot's record",
      sub: 'Riot publishes a match 90 seconds to four minutes after it ends. Its grade shows here once the review is complete.' },
    screen: { pill: 'Writing', title: 'The review is being written',
      sub: 'Its grade shows here once the review is complete.' },
  };
  function checking(work, opts) {
    const w = work && CHECKING[work.path] ? CHECKING[work.path] : null;
    if (!w) return null;
    const pill = el('span', 'gv-checking');
    pill.append(el('i', 'gv-checking-dot'), document.createTextNode(w.pill));
    pill.title = w.title;
    if (!(opts && opts.full)) return pill;
    const card = el('section', 'gv-checking-card');
    card.setAttribute('role', 'status');
    card.append(pill, el('div', 'gv-checking-title', w.title), el('p', 'gv-sub', w.sub));
    return card;
  }

  /*
   * THIS MATCH AGAINST THE ONES BEFORE IT (8.7): the finished lines
   * shared/progress.js wrote ("Best grade in your last 23 graded matches.",
   * "Up 6 on your last match."), a chip each in its tone. Each line carries its
   * sign and its window in words, so the colour is never the only signal and
   * nothing here counts. `opts.omit` leaves out lines of the kinds named, for a
   * page that says one elsewhere (the review says the focus line above its
   * focus). Null when there is nothing to say.
   */
  const PROG_TONES = new Set(['good', 'bad', 'even']);
  function progressStrip(progress, opts) {
    const omit = new Set((opts && opts.omit) || []);
    const lines = (progress && Array.isArray(progress.lines) ? progress.lines : [])
      .filter((l) => l && typeof l.text === 'string' && l.text && !omit.has(l.kind));
    if (!lines.length) return null;
    const ul = el('ul', 'gv-progs');
    for (const l of lines) {
      const li = el('li', 'gv-prog ' + (PROG_TONES.has(l.tone) ? l.tone : 'even'), l.text);
      if (l.kind) li.dataset.kind = String(l.kind);
      ul.append(li);
    }
    return ul;
  }

  const api = { gradeCard, insightLists, progressStrip, roundChips, chip, LEAD_NUM, scoreBadge, GRADE_NAME, GRADE_TIP, letterOf, tone, scoreTone, gradeTone, whyUngraded, checking, el };
  if (typeof window !== 'undefined') window.GradeView = api;
  // Node, for the test that holds the colour rule to grade.js. Nothing here
  // touches the DOM until a card is drawn, so requiring it is safe.
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
