/**
 * End-to-end browser test: drives the real tile-input UI in the system Firefox,
 * builds a hand tile by tile, scores it, and asserts the numbers.
 *
 * This exercises the browser swipl-wasm bundle, which loads its assets over HTTP
 * and is therefore a different path from the Node bundle used by vitest.
 *
 * Uses puppeteer-core against the installed Firefox -- no browser download.
 * Firefox here is a snap, and snap confinement cannot read a profile under /tmp,
 * so the profile lives inside the snap's own writable area.
 */
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SHOT_DIR = process.env.SHOT_DIR ?? null;

// The reference hand, verified against the swipl CLI: pinfu + tanyao + sanshoku.
const HAND = 'm2 m2 m3 m4 p3 p4 p5 s3 s4 s5 m6 m7 m8 m5'.split(' ');
const EXPECT = { points: '7,700', han: /4 han/, fu: /30 fu/, yakus: ['Pinfu', 'Tanyao', 'Sanshoku Doujun'] };

const server = await createServer({ server: { port: 5199, strictPort: true } });
await server.listen();

let browser, profileDir, failed = false;
let lastPage = null;
const check = (ok, msg) => { if (ok) { console.log(`  ok   ${msg}`); } else { failed = true; console.error(`  FAIL ${msg}`); } };

try {
  profileDir = mkdtempSync(join(homedir(), 'snap', 'firefox', 'common', 'chuncito-ff-'));
  browser = await puppeteer.launch({
    browser: 'firefox', executablePath: '/usr/bin/firefox',
    headless: true, userDataDir: profileDir,
  });
  const page = await browser.newPage();
  lastPage = page;
  await page.setViewport({ width: 390, height: 844 });
  page.on('pageerror', (e) => { failed = true; console.error('  [pageerror]', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') console.error('  [console]', m.text()); });

  // A stand-in for the backend, so the run stays hermetic: it starts locked,
  // takes the PIN, and keeps what it is sent. The real server's rules are the
  // backend's own tests; this only has to be the right shape. Until the server
  // section, asking whether the device is unlocked fails as if offline, so the
  // PIN gate lets the tracker in, as it does at a table with no signal.
  const api = {
    pin: '2468', unlocked: false, matches: new Map(), players: new Map(), requests: [],
    sessionOffline: true,
  };
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) { void req.continue(); return; }
    const path = url.pathname.slice('/api'.length);
    const method = req.method();
    api.requests.push(`${method} ${path}`);
    const reply = (status, body) => req.respond({
      status, contentType: 'application/json',
      body: body === undefined ? '' : JSON.stringify(body),
    });
    // Firefox (BiDi) only hands the body over asynchronously.
    const raw = req.hasPostData() ? await req.fetchPostData() : undefined;
    const body = raw ? JSON.parse(raw) : undefined;
    if (path === '/session') {
      if (method === 'GET' && api.sessionOffline) { void req.abort(); return; }
      if (method === 'GET') return reply(200, { unlocked: api.unlocked, configured: true });
      api.unlocked = body?.pin === api.pin;
      return api.unlocked ? reply(204) : reply(401, { detail: 'wrong PIN' });
    }
    if (!api.unlocked) return reply(401, { detail: 'enter the PIN' });
    const slug = (n) => n.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (path === '/players' && method === 'GET') return reply(200, [...api.players.values()]);
    if (/^\/players\/[^/]+\/stats$/.test(path)) {
      // The UI's half only: the arithmetic is the backend's tests' business.
      const who = [...api.players.values()].find((p) => p.slug === path.split('/')[2]);
      if (!who) return reply(404, { detail: 'no such player' });
      const kind = Number(url.searchParams.get('players') ?? 4);
      const sat = [...api.matches.entries()].filter(([, { rows: r }]) => r.match.status === 'finished'
        && r.matchPlayers.some((p) => p.playerId === who.id));
      const mine = sat.filter(([, { rows: r }]) => r.match.players === kind);
      const seatOf = (r) => r.matchPlayers.find((p) => p.playerId === who.id);
      const tiles = mine.flatMap(([, { rows: r }]) => r.handWins).find((w) => w.handTiles);
      return reply(200, {
        player: who, players: kind,
        matchesFour: sat.filter(([, m]) => m.rows.match.players === 4).length,
        matchesSanma: sat.filter(([, m]) => m.rows.match.players === 3).length,
        matches: mine.map(([id, { rows: r }]) => ({
          matchId: id, name: r.match.name, startedAt: r.match.startedAt, endedAt: r.match.endedAt,
          placement: seatOf(r).placement, finalScore: seatOf(r).finalScore, umaPoints: seatOf(r).umaPoints,
          table: r.matchPlayers.map((p) => ({
            name: p.guestName ?? api.players.get(p.playerId)?.displayName ?? '',
            playerId: p.playerId, placement: p.placement, finalScore: p.finalScore,
          })),
        })),
        placementCounts: Array.from({ length: kind }, (_, i) =>
          mine.filter(([, { rows: r }]) => seatOf(r).placement === i + 1).length),
        umaTotal: mine.reduce((a, [, { rows: r }]) => a + (seatOf(r).umaPoints ?? 0), 0),
        hands: 20, wins: 4, tsumoWins: 1, pointsWonTotal: 25800, dealIns: 3, riichis: 5,
        mpPoints: 12500, mpMatches: 2,
        winMethods: { riichi: 2, dama: 1, open: 1, unknown: 0 },
        bestHand: mine.length && tiles ? (() => {
          const [matchId, { rows: r }] = mine.find(([, m]) => m.rows.handWins.includes(tiles));
          return {
            matchId, matchName: r.match.name, roundWind: 'este', roundNumber: 2,
            level: 'haneman', han: 6, fu: 30, pointsWon: 12000, handTiles: tiles.handTiles,
            handSeq: tiles.handSeq, winnerSeat: tiles.winnerSeat,
          };
        })() : null,
        winValues: mine.length ? [{ level: 'sinNombre', basePoints: 240, count: 2 },
                                  { level: 'mangan', basePoints: 2000, count: 1 },
                                  { level: 'haneman', basePoints: 3000, count: 1 }] : [],
        // Over both kinds of match, as the server counts them.
        yakus: sat.length ? [{ yaku: 'riichi', count: 3 }, { yaku: 'dora', count: 3 },
                              { yaku: 'tanyao', count: 2 }, { yaku: 'pinfu', count: 1 }] : [],
      });
    }
    if (path.startsWith('/players')) {
      const name = body.displayName.trim();
      const id = method === 'POST' ? `p-${api.players.size + 1}` : path.split('/')[2];
      const taken = [...api.players.values()]
        .find((p) => p.slug === slug(name) && p.id !== id);
      if (taken) return reply(409, { detail: 'exists', existing: taken });
      const player = { id, displayName: name, slug: slug(name) };
      api.players.set(id, player);
      return reply(method === 'POST' ? 201 : 200, player);
    }
    if (path === '/matches' && method === 'GET') {
      const q = url.searchParams;
      const RANKS = { sinNombre: 0, mangan: 1, haneman: 2, baiman: 3, sanbaiman: 4, kazoeYakuman: 5 };
      const rank = (level) => (level === null ? null : RANKS[level] ?? 6);
      const seatName = (p) => p.guestName ?? api.players.get(p.playerId)?.displayName ?? '?';
      return reply(200, [...api.matches.entries()]
        .filter(([, { rows: r }]) => !q.get('status') || r.match.status === q.get('status'))
        .filter(([, { rows: r }]) => !q.get('players') || String(r.match.players) === q.get('players'))
        .filter(([, { rows: r }]) => !q.get('ranked') || String(r.match.ranked) === q.get('ranked'))
        .filter(([, { rows: r }]) => !q.get('tiktok') || String(r.match.tiktok ?? false) === q.get('tiktok'))
        .filter(([, { rows: r }]) => !q.get('min_level')
          || (rank(r.match.maxLevel) ?? -1) >= Number(q.get('min_level')))
        .filter(([, { rows: r }]) => q.getAll('player')
          .every((id) => r.matchPlayers.some((p) => p.playerId === id)))
        .filter(([, { rows: r }]) => !q.get('yaku') || r.handYakus.some((y) => y.yaku === q.get('yaku')))
        .filter(([, { rows: r }]) => !q.get('q') || [r.match.name, ...r.matchPlayers.map(seatName)]
          .some((n) => n.toLowerCase().includes(q.get('q').toLowerCase())))
        .sort(([, a], [, b]) => b.rows.match.startedAt.localeCompare(a.rows.match.startedAt))
        .map(([id, m]) => ({
          id, name: m.rows.match.name, players: m.rows.match.players,
          status: m.rows.match.status, startedAt: m.rows.match.startedAt,
          endedAt: m.rows.match.endedAt, hands: m.rows.hands.length,
          seats: m.rows.matchPlayers.map(seatName),
          playerIds: m.rows.matchPlayers.map((p) => p.playerId),
          scores: m.rows.matchPlayers.map((p) => p.finalScore),
          placements: m.rows.matchPlayers.map((p) => p.placement),
          maxLevel: m.rows.match.maxLevel, ranked: m.rows.match.ranked,
          imported: m.rows.match.imported ?? false, tiktok: m.rows.match.tiktok ?? false,
          revision: m.revision,
        })));
    }
    const id = decodeURIComponent(path.replace('/matches/', ''));
    if (method === 'DELETE') {
      // As the real server: only the revision the phone names, if it is still the latest.
      const revision = Number(url.searchParams.get('revision'));
      if (!revision) return reply(422, { detail: 'revision is required' });
      const held = api.matches.get(id);
      if (held && held.revision !== revision) return reply(409, { revision: held.revision });
      api.matches.delete(id);
      return reply(204);
    }
    if (method === 'PUT') {
      if (body.players !== undefined) return reply(422, { detail: 'players are not sent' });
      if (body.rows.matchPlayers.some((p) => p.playerId && !api.players.has(p.playerId))) {
        return reply(422, { detail: 'unknown player' });
      }
      const revision = (api.matches.get(id)?.revision ?? 0) + 1;
      api.matches.set(id, { revision, rows: body.rows });
      return reply(200, { revision });
    }
    if (method === 'GET' && api.matches.has(id)) {
      const { revision, rows } = api.matches.get(id);
      const players = rows.matchPlayers.filter((p) => p.playerId)
        .map((p) => ({ id: p.playerId, displayName: api.players.get(p.playerId).displayName }));
      return reply(200, { revision, rows, players });
    }
    return reply(404, { detail: 'not in the fake' });
  });

  await page.goto('http://localhost:5199/', { waitUntil: 'domcontentloaded' });

  const byText = async (text) => page.evaluate((t) => {
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent.trim().startsWith(t));
    if (!button) throw new Error(`no button labelled ${t}`);
    button.click();
  }, text);

  // How far below its hand a score's yaku start, as drawn (transform and all).
  const yakusGap = () => page.$eval('.score', (s) => Math.round(
    s.querySelector('.score__yakus').getBoundingClientRect().top
    - s.querySelector('.handsummary').getBoundingClientRect().bottom));

  // A player box: a tap is a riichi, a hold (a press past HOLD_MS, 500 ms)
  // opens the win screen.
  const hold = (seat) => page.click(`${seat} .playerbox__main`, { delay: 800 });

  // Seats the table with guests, through the seat picker: type, then take the
  // guest option. (Registered players are covered in the server section.)
  const seatGuests = async (list) => {
    for (const name of list) {
      const input = await page.$('.setup__name');
      await input.type(name);
      await byText(`Seat “${name}”`);
    }
  };

  // The match's look (theme.css): what MatchScreen has marked <html> with.
  const look = () => page.evaluate(() => ['tiktok', 'sanma', 'all-last']
    .filter((a) => document.documentElement.hasAttribute(`data-${a}`)).join('+') || 'plain');

  const shot = async (name, opts = {}) => {
    if (SHOT_DIR) { mkdirSync(SHOT_DIR, { recursive: true }); await page.screenshot({ path: join(SHOT_DIR, name), ...opts }); }
  };

  // The tracker owns the root now; the calculator is one tap in.
  await page.waitForSelector('.home');
  await page.waitForSelector('.brand__logo');
  check((await page.$eval('.app__title--home', (el) => getComputedStyle(el).color)) === 'rgb(74, 158, 255)',
        'the home title is the accent blue, with the chun mark');
  const homeCards = await page.$$eval('.home__card', (els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    return { label: e.textContent, left: Math.round(r.left), top: Math.round(r.top),
             tall: r.height > r.width, bottom: r.bottom };
  }));
  check(JSON.stringify(homeCards.map((c) => c.label))
        === JSON.stringify(['New match', 'Hand calculator', 'History', 'Players']),
        `home has the four cards (got ${JSON.stringify(homeCards.map((c) => c.label))})`);
  check(homeCards.every((c) => c.tall) && homeCards[0].top === homeCards[1].top && homeCards[2].top > homeCards[0].top
        && homeCards[0].left === homeCards[2].left,
        'as tall cards, two across');
  check(homeCards.every((c) => c.bottom <= 844), 'all four fit on a phone screen without scrolling');
  const winds = await page.$$eval('.home__art[data-art="players"] .home__glyph', (els) => els.map((e) => {
    const r = e.getBoundingClientRect(); return [r.left, r.top];
  }));
  check(winds.length === 4 && winds[0][0] < winds[1][0] && winds[0][1] === winds[1][1]
        && winds[2][1] > winds[0][1] && winds[2][0] === winds[0][0],
        'the winds sit in the corners, East top left to North bottom right');
  await shot('00-home.png');
  await byText('Hand calculator');
  await page.waitForSelector('.keyboard');

  // Wait for the scorer to finish booting before asserting on the button state.
  await page.waitForFunction(
    () => !document.querySelector('.status')?.textContent?.includes('Loading'),
    { timeout: 90_000 },
  );

  // --- disable logic is live in the DOM ---
  await page.click('.modebar__btn[aria-pressed="false"]'); // arm chii (first button)
  const honourDisabled = await page.$eval('.keyboard [data-key="e"]', (el) => el.disabled);
  check(honourDisabled, 'honours disable while chii is armed');
  await page.click('.modebar__btn[aria-pressed="true"]');  // disarm

  // --- build the hand ---
  for (const tile of HAND) await page.click(`.keyboard [data-key="${tile}"]`);

  const handCount = await page.$$eval('.handdisplay__tiles .tile', (els) => els.length);
  check(handCount === 14, `hand shows 14 tiles (got ${handCount})`);

  const winning = await page.$eval('.handdisplay__tiles .tile--winning', (el) => el.dataset.face);
  check(winning === 'm5', `last tile added is marked as the winning tile (got ${winning})`);
  await shot('01-hand.png');

  // --- details flap: set a non-dealer seat, matching the CLI reference ---
  await page.click('.flaps__tab:nth-child(2)');
  await page.waitForSelector('.context');
  // A dealer's ron has no first-round yakuman, so the tick is refused there
  // rather than silently ignored -- and the screen says why.
  const firstRound = () => page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')]
      .find((f) => f.querySelector('.field__label')?.textContent === 'Situational yakuman');
    return [field.querySelector('.check').disabled, field.querySelector('.field__hint').textContent];
  });
  const [dealerOff, dealerWhy] = await firstRound();
  check(dealerOff && dealerWhy.includes('tenhou'),
        `a dealer ron cannot claim a first-round win (got ${dealerOff}, "${dealerWhy}")`);
  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')]
      .find((f) => f.querySelector('.field__label')?.textContent === 'Seat wind');
    field.querySelectorAll('.segmented__btn')[1].click();   // South
  });
  const [southOff, southWhat] = await firstRound();
  check(!southOff && southWhat === 'Scores as Renhou.',
        `a non-dealer ron's first-round win is renhou (got ${southOff}, "${southWhat}")`);
  const seatWind = await page.$$eval('.field', (fs) => {
    const f = fs.find((x) => x.querySelector('.field__label')?.textContent === 'Seat wind');
    return f.querySelector('.segmented__btn--on')?.textContent;
  });
  check(seatWind === '\u5357', `seat wind switches to South (got ${seatWind})`);
  await shot('02-details.png');
  await page.click('.flaps__tab:nth-child(1)');

  // --- score ---
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Score hand');
    return b && !b.disabled;
  }, { timeout: 90_000 });
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find((x) => x.textContent === 'Score hand').click();
  });
  await page.waitForSelector('.score', { timeout: 90_000 });
  await shot('03-score.png');
  const scoreOrder = await page.$$eval('.score > *', (els) => els.map((e) => e.className.split(' ')[0]));
  check(scoreOrder.indexOf('handsummary') < scoreOrder.indexOf('score__result')
        && scoreOrder.indexOf('score__result') < scoreOrder.indexOf('score__yakus'),
        `the score reads hand, then result, then yaku (got ${JSON.stringify(scoreOrder)})`);

  const summaryTiles = await page.$$eval('.handsummary__tiles .tile', (els) => els.length);
  check(summaryTiles === 14, `score screen shows the hand (got ${summaryTiles} tiles)`);

  const yakus = await page.$$eval('.score__yaku span:first-child', (els) => els.map((e) => e.textContent));
  const points = await page.$eval('.score__points', (e) => e.textContent);
  const hanfu = await page.$eval('.score__hanfu', (e) => e.textContent);

  check(JSON.stringify(yakus) === JSON.stringify(EXPECT.yakus), `yaku list is ${JSON.stringify(EXPECT.yakus)} (got ${JSON.stringify(yakus)})`);
  check(points === EXPECT.points, `points are ${EXPECT.points} (got ${points})`);
  check(EXPECT.han.test(hanfu) && EXPECT.fu.test(hanfu), `han/fu line is "4 han · 30 fu" (got "${hanfu}")`);

  const seat = await page.$eval('.score__seat', (e) => e.textContent);
  check(seat === 'Non-dealer ron', `seat/win line reads "Non-dealer ron" (got "${seat}")`);
  check(await page.$('.score__who') === null, 'the plain calculator names nobody');
  check(await page.$('.score__honba') === null, 'and has no honba to add');
  const fuLines = await page.$$eval('.score__fuline', (els) => els.map((e) => e.textContent));
  check(JSON.stringify(fuLines) === JSON.stringify(['Base20 fu', 'Closed ron10 fu']),
        `the fu are broken down under the han (got ${JSON.stringify(fuLines)})`);
  const tier = await page.$eval('.score', (e) => e.dataset.tier);
  check(tier === 'none', `a 4 han hand uses the plain tier (got "${tier}")`);
  check(await page.$('.score[data-reveal]') === null, 'the plain calculator shows its score at once');
  check(await page.$('.score__yaku[data-yakuman]') === null, 'and no yaku of a 4 han hand is a yakuman');
  const hanLabels = await page.$$eval('.score__han', (els) => els.map((e) => e.textContent));
  check(hanLabels.every((t) => /^\d+ han$/.test(t)),
        `each yaku line is labelled in han (got ${JSON.stringify(hanLabels)})`);

  // --- open riichi: 2 han, or a yakuman on a ron under the house rule ---
  const backToHand = () => page.evaluate(() => {
    [...document.querySelectorAll('button')].find((x) => x.textContent === 'Back to the hand').click();
  });
  const setRiichi = async (label) => {
    await page.click('.flaps__tab:nth-child(2)');
    await page.waitForSelector('.context');
    await page.evaluate((l) => [...document.querySelector('[aria-label="Riichi"]').querySelectorAll('button')]
      .find((b) => b.textContent === l).click(), label);
  };
  const scoreIt = async () => {
    await page.evaluate(() => [...document.querySelectorAll('button')]
      .find((x) => x.textContent === 'Score hand').click());
    await page.waitForSelector('.score');
    return page.$$eval('.score__yaku span:first-child', (els) => els.map((e) => e.textContent));
  };
  await backToHand();
  await page.waitForSelector('.flaps__tab');
  await setRiichi('Open');
  const ruleToggle = await page.$('[aria-label="Ron on an open riichi"]');
  check(ruleToggle !== null, 'the calculator offers the open riichi ron rule once it applies');
  const openYakus = await scoreIt();
  const openPoints = await page.$eval('.score__points', (e) => e.textContent);
  check(openYakus[0] === 'Open Riichi' && openPoints === '12,000',
        `open riichi is 2 han: a haneman here (got ${JSON.stringify(openYakus)}, ${openPoints})`);
  await backToHand();
  await page.waitForSelector('.flaps__tab');
  await page.click('.flaps__tab:nth-child(2)');
  await page.evaluate(() => [...document.querySelector('[aria-label="Ron on an open riichi"]')
    .querySelectorAll('button')].find((b) => b.textContent === 'Yakuman').click());
  const ronYakus = await scoreIt();
  const ronLevel = await page.$eval('.score__title', (e) => e.textContent);
  check(JSON.stringify(ronYakus) === JSON.stringify(['Open Riichi Ron']) && ronLevel === 'Yakuman',
        `under the rule the ron is a yakuman (got ${JSON.stringify(ronYakus)}, ${ronLevel})`);
  const yakumanLine = await page.$eval('.score__yaku', (e) => ({
    marked: e.hasAttribute('data-yakuman'), color: getComputedStyle(e).color }));
  check(yakumanLine.marked && yakumanLine.color === 'rgb(255, 210, 74)',
        `a yakuman's line is in the yakuman gold (got ${JSON.stringify(yakumanLine)})`);
  await shot('03-open-riichi.png');
  await backToHand();
  await page.waitForSelector('.flaps__tab');
  await setRiichi('None');
  await page.click('.flaps__tab:nth-child(1)');

  // --- melds render as they sit on a real table ---
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find((x) => x.textContent === 'Clear').click();
  });

  const arm = async (label) => page.evaluate((l) => {
    [...document.querySelectorAll('.modebar__btn')].find((b) => b.textContent === l).click();
  }, label);

  await arm('Chii'); await page.click('.keyboard [data-key="s3"]');
  await arm('Pon');  await page.click('.keyboard [data-key="p7"]');
  await arm('Closed kan'); await page.click('.keyboard [data-key="m1"]');
  for (const t of ['e', 'e', 'p2', 'p3', 'p4']) await page.click(`.keyboard [data-key="${t}"]`);

  const melds = await page.$$eval('.meld', (els) => els.map((el) => ({
    tiles: el.querySelectorAll('.tile').length,
    rotated: el.querySelectorAll('.tile--rotated').length,
    backs: [...el.querySelectorAll('.tile')].filter((t) => t.dataset.face === 'back').length,
  })));
  check(melds.length === 3, `three melds shown (got ${melds.length})`);
  check(melds[0]?.rotated === 1 && melds[1]?.rotated === 1,
        'called melds turn exactly one tile sideways');
  check(melds[2]?.backs === 2 && melds[2]?.rotated === 0,
        'a closed kan shows two face-down tiles and none rotated');
  await shot('04-melds.png');

  // --- the red modifier puts a red five anywhere in a run ---
  // Clear first: the previous hand is complete, so no further call is allowed.
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find((x) => x.textContent === 'Clear').click();
  });
  await arm('Chii'); await arm('Red Five');
  await page.click('.keyboard [data-key="m3"]');
  const chiiFaces = await page.$$eval('.meld .tile', (els) => els.map((e) => e.dataset.face));
  check(JSON.stringify(chiiFaces) === JSON.stringify(['m3', 'm4', 'm5R']),
        `a 3-4-5 run can hold the red five (got ${JSON.stringify(chiiFaces)})`);

  await arm('Red Five');
  const nonFiveOff = await page.$eval('.keyboard [data-key="m4"]', (el) => el.disabled);
  check(nonFiveOff, 'the red modifier disables tiles that would produce no five');
  // The red 5m is already inside that run, so only another suit is available.
  const redManUsed = await page.$eval('.keyboard [data-key="m5"]', (el) => el.disabled);
  check(redManUsed, 'the red five disables once its single copy is in the hand');

  await page.click('.keyboard [data-key="p5"]');
  const heldRed = await page.$$eval('.handdisplay__tiles .tile', (els) => els.map((e) => e.dataset.face));
  check(heldRed.includes('p5R'), `the modifier adds the red copy (got ${JSON.stringify(heldRed)})`);

  // A hold on a key is the shortcut: the red five, without arming anything,
  // and only the one tile (the release's click is not a second press).
  const holdKey = async (key) => {
    const box = await (await page.$(`.keyboard [data-key="${key}"]`)).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await new Promise((r) => setTimeout(r, 700));
    await page.mouse.up();
  };
  await holdKey('s5');
  const afterHold = await page.$$eval('.handdisplay__tiles .tile', (els) => els.map((e) => e.dataset.face));
  check(afterHold.filter((f) => f.startsWith('s5')).join() === 's5R',
        `holding a five adds its red copy, once (got ${JSON.stringify(afterHold)})`);
  await shot('07-red.png');

  // --- an open hand blocks riichi ---
  await page.click('.flaps__tab:nth-child(2)');
  await page.waitForSelector('.context');
  const riichiBlocked = await page.$$eval('.field', (fs) => {
    const f = fs.find((x) => x.querySelector('.field__label')?.textContent === 'Riichi');
    return [...f.querySelectorAll('.segmented__btn')].slice(1).every((b) => b.disabled);
  });
  check(riichiBlocked, 'riichi is unavailable while the hand is open');
  await shot('05-open-hand.png');
  await page.click('.flaps__tab:nth-child(1)');

  // --- dora input takes indicators and shows what they point at ---
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find((x) => x.textContent === 'Clear').click();
  });
  await arm('Dora indicator'); await page.click('.keyboard [data-key="m9"]');
  const indicators = await page.$$eval('.dorarow .tile', (els) => els.map((e) => e.dataset.face));
  check(JSON.stringify(indicators) === JSON.stringify(['m9']),
        `the dora row shows the indicator itself (got ${JSON.stringify(indicators)})`);

  // Ura dora and the open calls both follow the riichi, picked on the other flap.
  const modes = () => page.$$eval('.modebar__btn',
    (els) => Object.fromEntries(els.map((e) => [e.textContent, e.disabled])));
  const noRiichi = await modes();
  check(noRiichi['Ura Dora indicator'] && !noRiichi.Pon, `ura dora needs a riichi (got ${JSON.stringify(noRiichi)})`);
  await page.click('.flaps__tab:nth-child(2)');
  await page.waitForSelector('.context');
  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')]
      .find((f) => f.querySelector('.field__label')?.textContent === 'Riichi');
    [...field.querySelectorAll('.segmented__btn')].find((b) => b.textContent === 'Riichi').click();
  });
  await page.click('.flaps__tab:nth-child(1)');
  const inRiichi = await modes();
  check(inRiichi.Chii && inRiichi.Pon && inRiichi.Kan && !inRiichi['Closed kan'] && !inRiichi['Ura Dora indicator'],
        `a riichi rules out the open calls and allows ura (got ${JSON.stringify(inRiichi)})`);
  await arm('Ura Dora indicator'); await page.click('.keyboard [data-key="s1"]');
  const uraCount = await page.$$eval('.dorarow', (rows) => rows.length);
  check(uraCount === 2, `ura accepted in riichi (got ${uraCount} indicator rows)`);

  // A kan of fives necessarily contains the red one, and it must be visible.
  await arm('Closed kan'); await page.click('.keyboard [data-key="p5"]');
  const ankan = await page.$$eval('.meld .tile', (els) => els.map((e) => e.dataset.face));
  check(JSON.stringify(ankan) === JSON.stringify(['back', 'p5R', 'p5', 'back']),
        `a closed kan of fives shows its red five (got ${JSON.stringify(ankan)})`);
  const plainSpent = await page.$eval('.keyboard [data-key="p5"]', (el) => el.disabled);
  check(plainSpent, 'the plain five disables once a kan has taken every copy');
  await shot('06-dora.png');

  // --- the keys never move: a hand too big for its box scrolls inside it ---
  // A phone's height under the browser's own bars.
  await page.setViewport({ width: 390, height: 740 });
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find((x) => x.textContent === 'Clear').click();
  });
  const armOn = async (label) => page.evaluate((l) => {
    const b = [...document.querySelectorAll('.modebar__btn')].find((x) => x.textContent === l);
    if (b.getAttribute('aria-pressed') !== 'true') b.click();
  }, label);
  const keysAt = () => page.$eval('.keyboard', (el) => Math.round(el.getBoundingClientRect().top));
  const keysBefore = await keysAt();
  const moved = [];
  for (const t of ['m1', 'm9', 'p1', 'p9']) {
    await armOn('Closed kan'); await page.click(`.keyboard [data-key="${t}"]`);
    moved.push(await keysAt());
  }
  for (const t of ['e', 'e']) { await page.click(`.keyboard [data-key="${t}"]`); moved.push(await keysAt()); }
  await armOn('Dora indicator');
  for (const t of ['s1', 's2', 's3', 's4']) { await page.click(`.keyboard [data-key="${t}"]`); moved.push(await keysAt()); }
  const big = await page.evaluate(() => {
    const box = document.querySelector('.handdisplay');
    const dora = box.querySelector('[data-part="dora"]').getBoundingClientRect();
    const seen = box.getBoundingClientRect();
    return {
      overflows: box.scrollHeight > box.clientHeight + 1,
      doraInSight: dora.bottom <= seen.bottom + 1 && dora.top >= seen.top - 1,
      pageScrolled: window.scrollY + document.querySelector('.app--hand').scrollTop,
    };
  });
  check(moved.every((y) => y === keysBefore) && big.overflows && big.doraInSight && big.pageScrolled === 0,
        `the keys stay put while the hand outgrows its box, which scrolls to what was added (got ${JSON.stringify({ keysBefore, moved, big })})`);
  await shot('06b-big-hand.png');
  await page.setViewport({ width: 390, height: 844 });

  // ==================== match tracker ====================

  await page.goto('http://localhost:5199/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.home');
  await byText('New match');
  await page.waitForSelector('.setup');

  const names = ['Ana', 'Beto', 'Cami', 'Dani'];
  await seatGuests(names);
  // Choose dealer moves East round the table without re-seating anyone.
  const seatedNames = () => page.$$eval('.setup__chosenname', (els) => els.map((e) => e.textContent));
  const rotations = names.map((_, k) => names.map((__, i) => names[(i + k) % 4]).join());
  for (let i = 0; i < 4; i++) {
    await byText('Choose dealer');
    const now = await seatedNames();
    const note = await page.$eval('.setup__dealer', (el) => el.textContent).catch(() => null);
    check(rotations.includes(now.join()) && note === `${now[0]} deals first.`,
          `Choose dealer keeps everyone's neighbours and says who deals (got ${now.join()}, "${note}")`);
  }
  // Back to the drawn order, which the rest of the run counts on.
  while ((await seatedNames()).join() !== names.join()) await byText('Choose dealer');
  const rulesFold = await page.$eval('.setup__rules', (el) => [el.open, el.querySelector('summary').textContent]);
  check(rulesFold[0] === false && rulesFold[1].includes('uma +20/+10/-10/-20') && rulesFold[1].includes('goal 30,000'),
        `the defaulted rules are folded away, summarised (got ${JSON.stringify(rulesFold)})`);
  await page.click('.setup__rules summary');
  await shot('10b-setup-rules.png');
  const umaFields = await page.$$eval('.setup__uma input', (els) => els.map((e) => e.value));
  check(JSON.stringify(umaFields) === JSON.stringify(['20', '10', '-10', '-20']),
        `uma is four editable fields, preloaded (got ${JSON.stringify(umaFields)})`);
  const seatMarks = await page.$$eval('.setup__seatno', (els) => els.map((e) => e.textContent));
  check(JSON.stringify(seatMarks) === JSON.stringify(['東', '南', '西', '北']),
        `seats are marked with winds (got ${JSON.stringify(seatMarks)})`);
  const openRule = await page.$$eval('[aria-label="Ron on an open riichi"] button',
    (els) => els.map((e) => [e.textContent, e.getAttribute('aria-pressed')]));
  check(JSON.stringify(openRule) === JSON.stringify([['Normal (2 han)', 'true'], ['Yakuman', 'false']]),
        `the open riichi ron rule is a setup choice, normal by default (got ${JSON.stringify(openRule)})`);
  await shot('10-setup.png');

  await byText('Start match');
  await page.waitForSelector('.table');

  const centreText = async () => page.$eval('.centre__round', (el) => el.textContent);
  check(await centreText() === 'East 1', `the match opens on East 1 (got ${await centreText()})`);

  const scores = async () =>
    page.$$eval('.seat .playerbox__score', (els) => els.map((e) => e.textContent));
  check(JSON.stringify(await scores()) === JSON.stringify(['25,000', '25,000', '25,000', '25,000']),
        'everyone starts on 25,000');
  const places = async () => page.$$eval('.seat', (els) =>
    els.map((e) => e.querySelector('.playerbox__place')?.textContent ?? null));
  check((await places()).every((p) => p === null), 'nobody is placed while the scores are level');

  const dealerBox = await page.$eval('.playerbox--dealer', (el) => ({
    name: el.querySelector('.playerbox__name').firstChild.textContent.trim(),
    windName: el.querySelector('.playerbox__windname').textContent,
    kanji: el.querySelector('.playerbox__wind').textContent,
  }));
  const dice = await page.$$eval('.seat', (els) => els.map((e) => e.querySelector('.playerbox__dice').textContent.replace(/\s/g, '')));
  check(JSON.stringify(dice) === JSON.stringify(['1·5·9', '2·6·10', '3·7·11', '4·8·12']),
        `each box shows the dice totals that land on it, from the dealer (got ${JSON.stringify(dice)})`);
  check(dealerBox.name === 'Ana', `seat 1 deals East 1 (got ${dealerBox.name})`);
  check(dealerBox.windName === 'East' && dealerBox.kanji === '東',
        `each box names its wind as well as showing the kanji (got ${JSON.stringify(dealerBox)})`);
  check(await look() === 'plain', `a four-player match that is not Tiktok keeps the plain look (got ${await look()})`);
  await shot('11-table.png');

  // --- a riichi takes 1000 and puts a stick on the table ---
  const faces = () => page.$$eval('.seat--right .playerbox__face', (els) => els.map((e) => e.textContent));
  const stripOff = await faces();
  check(JSON.stringify(stripOff) === '["Hold for win"]', `the box's strip says to hold for a win (got ${JSON.stringify(stripOff)})`);
  await page.click('.seat--right .playerbox__main');
  check(await page.$('.winmenu') === null && await page.$('.seat--right .playerbox--riichi') !== null,
        'a tap on a box declares riichi, and opens nothing');
  // Declared, the strip takes turns: the stick and "Riichi", then the hint.
  const stripOn = await faces();
  const turns = await page.$$eval('.seat--right .playerbox__face',
                                  (els) => els.map((e) => getComputedStyle(e).animationName));
  check(JSON.stringify(stripOn) === '["Riichi","Hold for win"]' && turns.every((n) => n.startsWith('playerbox-')),
        `a riichi strip alternates the stick and the hint (got ${JSON.stringify({ stripOn, turns })})`);
  const afterRiichi = await scores();
  check(afterRiichi[1] === '24,000', `riichi takes 1000 (got ${afterRiichi[1]})`);
  check(JSON.stringify(await places()) === JSON.stringify(['1st', '4th', '2nd', '3rd']),
        `each box shows its place, ties by seat (got ${JSON.stringify(await places())})`);
  const counters = await page.$$eval('.centre__counter', (els) => els.map((e) => e.textContent));
  check(counters[0] === 'Riichi1' && counters[1] === 'Honba0',
        `the counters are labelled (got ${JSON.stringify(counters)})`);
  const barOrder = await page.$$eval('.app--table .app__bar .btn',
                                     (els) => els.map((e) => e.textContent.trim()));
  check(JSON.stringify(barOrder) === JSON.stringify(['Manual', 'Timeline']),
        `manual sits left of timeline (got ${JSON.stringify(barOrder)})`);
  const quietBoxed = await page.$eval('.app--table .app__bar .btn--quiet', (el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, border: cs.borderTopColor };
  });
  check(!/rgba\(0, 0, 0, 0\)|transparent/.test(quietBoxed.bg),
        `bar buttons read as buttons (got ${JSON.stringify(quietBoxed)})`);
  const brand = await page.$eval('.centre__brand', (el) => el.textContent.trim());
  check(brand === 'Chuncito', `the centre box carries the app name (got "${brand}")`);
  const stacked = await page.evaluate(() => {
    const [a, b] = document.querySelectorAll('.centre__counter');
    return b.getBoundingClientRect().top >= a.getBoundingClientRect().bottom - 1;
  });
  check(stacked, 'the counters are on their own lines');

  // --- a manual win pays out, sticks included ---
  // Held by hand: nothing opens partway, then the win opens while the finger
  // is still down.
  const betoBox = await (await page.$('.seat--right .playerbox__main')).boundingBox();
  await page.mouse.move(betoBox.x + betoBox.width / 2, betoBox.y + betoBox.height / 2);
  await page.mouse.down();
  await new Promise((r) => setTimeout(r, 250));
  check(await page.$('.winmenu') === null, 'a press under way has opened nothing yet');
  await page.waitForSelector('.winmenu', { timeout: 2000 });
  await page.mouse.up();
  await byText('Ron');
  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Dealt in');
    [...field.querySelectorAll('.segmented__btn')].find((b) => b.textContent === 'Cami').click();
  });
  /** [label, disabled, aria-pressed] for each button of a labelled group. */
  const groupState = (label) => page.evaluate((l) => [...document.querySelector(
    `[aria-label="${l}"]`).querySelectorAll('button')].map(
    (b) => [b.textContent.trim(), b.disabled, b.getAttribute('aria-pressed')]), label);
  /** The review's points table, row by row, as the player reads it. */
  const confirmRows = () => page.$$eval('.confirm__row', (els) => els.map((el) => ({
    wind: el.querySelector('.windmark')?.textContent,
    name: el.querySelector('.confirm__name').lastChild.textContent,
    was: el.querySelector('.confirm__was').textContent,
    delta: el.querySelector('.confirm__delta').textContent,
    place: el.querySelector('.confirm__place').textContent,
  })));
  const pick = async (label, value) => page.evaluate((l, v) => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === l);
    [...field.querySelectorAll('.pill')].find((b) => b.textContent.trim() === v).click();
  }, label, value);
  await pick('Han', '3');
  await pick('Fu', '30');
  await shot('12-winmenu.png');
  const limits = (await groupState('Limit')).map(([label]) => label);
  check(limits.includes('2x Yakuman') && limits.includes('3x Yakuman'),
        `several yakuman can be typed in (got ${JSON.stringify(limits)})`);
  const yakumanRow = await page.$$eval('[aria-label="Limit"] [data-tier="yakuman"]',
    (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.width)]; }));
  check(yakumanRow.length === 3 && new Set(yakumanRow.map(([t]) => t)).size === 1
        && new Set(yakumanRow.map(([, w]) => w)).size === 1,
        `the three yakuman share one row at one width (got ${JSON.stringify(yakumanRow)})`);

  // 20 fu is a pinfu tsumo, so it cannot appear on a ron at all.
  const fuState = await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Fu');
    return Object.fromEntries([...field.querySelectorAll('.pill')].map(
      (b) => [b.textContent.trim(), b.disabled]));
  });
  check(fuState['20'] === true, 'a ron cannot be 20 fu');
  check(fuState['25'] === false, '3 han 25 fu is a legal chiitoitsu');
  check(fuState['40'] === false, '40 fu stays available');

  // The block works from the other side too: 25 fu is chiitoitsu, which is
  // already two han -- three with Beto's riichi -- so fewer become unreachable.
  await pick('Fu', '25');
  const hanState = await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Han');
    return Object.fromEntries([...field.querySelectorAll('.pill')].map(
      (b) => [b.textContent.trim(), b.disabled]));
  });
  check(hanState['1'] === true, 'picking 25 fu rules out 1 han');
  check(hanState['2'] === true && hanState['3'] === false,
        `riichi + chiitoitsu is 3 han at least (got ${JSON.stringify(hanState)})`);
  await pick('Fu', '30');

  // Beto declared riichi, so the hand was closed: said, not asked.
  const openRiichi = await groupState('Hand was');
  check(JSON.stringify(openRiichi) === JSON.stringify([['Closed', true, 'true'], ['Open', true, 'false']]),
        `a riichi hand is shown closed and locked (got ${JSON.stringify(openRiichi)})`);
  // Riichi plus menzen tsumo is two han, so a 1 han tsumo cannot be picked...
  await pick('Han', '1');
  check((await groupState('How'))[1][1] === true, 'a 1 han riichi hand cannot be a tsumo');
  await pick('Han', '3');
  // ...and from the other side, a tsumo rules out 1 han.
  await byText('Tsumo');
  check((await groupState('Han'))[0][1] === true, 'riichi + tsumo rules out 1 han');
  await byText('Ron');

  await byText('Review');
  await page.waitForSelector('.confirm');
  await byText('Back');
  await page.waitForSelector('.winmenu');
  const keptValue = [(await groupState('Han')).find(([, , p]) => p === 'true')?.[0],
                     (await groupState('Fu')).find(([, , p]) => p === 'true')?.[0],
                     (await groupState('Dealt in')).find(([, , p]) => p === 'true')?.[0]];
  check(JSON.stringify(keptValue) === JSON.stringify(['3', '30', 'Cami']),
        `Back from the review keeps the typed value (got ${JSON.stringify(keptValue)})`);
  await byText('Review');
  await page.waitForSelector('.confirm');
  const confirmRound = await page.$$eval('.confirm__round span',
                                         (els) => els.map((e) => e.textContent));
  check(confirmRound[0] === 'East 1 · 0 repeats' && confirmRound[2] === 'East 2 · 0 repeats',
        `the round change is spelled out (got ${JSON.stringify(confirmRound)})`);
  const confirmTable = await confirmRows();
  const deltaOf = (name) => confirmTable.find((r) => r.name === name)?.delta;
  // Beto is on riichi, so he also lifts his own stick: 3,900 + 1,000.
  check(deltaOf('Beto') === '+4,900' && deltaOf('Cami') === '-3,900',
        `the points change is shown before committing (got ${JSON.stringify(confirmTable)})`);
  const confirmHints = await page.$$eval('.confirm .field__hint',
                                         (els) => els.map((e) => e.textContent).join(' '));
  check(confirmHints.includes('already paid 1,000'),
        `the confirmation says the riichi stick was paid already (got "${confirmHints}")`);
  // Listed as the standings will be after the hand, each with the wind it held.
  const confirmOrder = confirmTable.map((r) => `${r.wind}${r.name} ${r.place}`);
  check(JSON.stringify(confirmOrder) === JSON.stringify(
    ['南Beto ▲1st', '東Ana ▼2nd', '北Dani 3rd', '西Cami ▼4th']),
        `the review lists players by place, with winds and movement (got ${JSON.stringify(confirmOrder)})`);
  await shot('19-confirm.png');
  await byText('Record this hand');
  await page.waitForSelector('.table');

  const afterWin = await scores();
  // 25000 - 1000 riichi + 3900 for the hand + the 1000 stick back off the table.
  check(afterWin[1] === '28,900', `the winner takes 3900 and the stick (got ${afterWin[1]})`);
  await shot('20-table-places.png');

  // Every box is the full layout, turned to face its chair. Squeezing four of
  // them round a centre on a phone is where things clip or collide, so check
  // the geometry rather than trusting a screenshot.
  const tableFits = async (label) => {
    const problems = await page.evaluate(() => {
      const out = [];
      const els = [...document.querySelectorAll('.playerbox, .centre')];
      for (const el of els) {
        if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) {
          out.push(`${el.className} overflows its box (${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight})`);
        }
      }
      for (const el of document.querySelectorAll('.playerbox__place, .playerbox__score')) {
        if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.className} is clipped`);
      }
      const rects = els.map((el) => [el.className, el.getBoundingClientRect()]);
      for (const [name, r] of rects) {
        if (r.left < 0 || r.right > window.innerWidth || r.top < 0 || r.bottom > window.innerHeight) {
          out.push(`${name} leaves the screen`);
        }
      }
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const [a, ra] = rects[i]; const [b, rb] = rects[j];
          if (ra.left < rb.right && rb.left < ra.right && ra.top < rb.bottom && rb.top < ra.bottom) {
            out.push(`${a} overlaps ${b}`);
          }
        }
      }
      return out;
    });
    check(problems.length === 0, `${label}: boxes fit without clipping or overlap (${
      problems.length ? problems.join('; ') : 'clean'})`);
  };
  await tableFits('four players');
  // A phone on its side: the table used to run off the top and bottom.
  await page.setViewport({ width: 844, height: 390 });
  await tableFits('four players in landscape');
  check(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight
                                  && document.documentElement.scrollWidth <= innerWidth),
        'the landscape table needs no scrolling');
  await shot('11b-table-landscape.png');
  await page.setViewport({ width: 640, height: 300 });
  await tableFits('four players on a short landscape phone');
  await page.setViewport({ width: 390, height: 844 });
  check(afterWin[2] === '21,100', `the discarder pays 3900 (got ${afterWin[2]})`);
  check(await centreText() === 'East 2', `the deal passes on (got ${await centreText()})`);

  // --- a draw pays noten and keeps the dealer if the dealer was tenpai ---
  await page.click('.centre');
  await page.waitForSelector('.drawmenu');
  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Tenpai');
    [...field.querySelectorAll('.minitable__side')].find((b) => b.textContent.includes('Beto')).click();
  });
  // Tenpai is marked on the table as the match screen draws it, with the
  // winds of this round: Beto deals East 2, from the right.
  const tenpaiTable = await page.$$eval('.drawmenu .minitable__side',
    (els) => els.map((e) => `${e.dataset.side}:${e.textContent}${e.classList.contains('minitable__side--on') ? '*' : ''}`).join(' | '));
  check(tenpaiTable === 'bottom:北Ana | right:東Beto* | top:南Cami | left:西Dani',
        `the tenpai picker is the table, in this round's winds (got ${tenpaiTable})`);
  const drawHasPreview = await page.$$eval('.drawmenu__preview', (els) => els.length);
  check(drawHasPreview === 0, 'the draw menu leaves the points to the review screen');
  await shot('13-drawmenu.png');
  await byText('Review');
  await page.waitForSelector('.confirm');
  await byText('Record this hand');
  await page.waitForSelector('.table');
  const afterDraw = await scores();
  check(afterDraw[1] === '31,900', `the one tenpai player collects 3000 (got ${afterDraw[1]})`);
  // Beto deals East 2, and a tenpai dealer keeps the deal rather than passing it.
  check(await centreText() === 'East 2', `a tenpai dealer keeps the deal (got ${await centreText()})`);
  const honbaText = await page.$eval('.centre__counter:nth-child(2)', (el) => el.textContent);
  void honbaText;
  const honbaLine = await page.$$eval('.centre__counter', (els) => els[1].textContent);
  check(honbaLine === 'Honba1', `the repeat adds a honba (got ${honbaLine})`);

  // --- the engine scores a hand from inside the match ---
  // The integration that matters: the winds come from the match rather than
  // being asked for again, and the seat wind is what tells the engine the
  // winner is dealer.
  await hold('.seat--left');    // Dani wins
  await page.waitForSelector('.winmenu');
  const tilesLocked = await page.$eval('.winmenu__tiles', (el) => el.disabled);
  check(tilesLocked, 'the tile builder is locked until a ron has a discarder');
  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Dealt in');
    [...field.querySelectorAll('.segmented__btn')].find((b) => b.textContent === 'Ana').click();
  });
  await byText('Enter the hand and score it');
  await page.waitForSelector('.keyboard');

  const windFields = await page.evaluate(() => {
    document.querySelector('.flaps__tab:nth-child(2)').click();
    return new Promise((resolve) => setTimeout(() => resolve(
      [...document.querySelectorAll('.field__label')].map((el) => el.textContent)), 50));
  });
  const asked = ['Round wind', 'Seat wind', 'Win'].filter((f) => windFields.includes(f));
  check(asked.length === 0,
        `the match supplies the winds and the win mode, so none are asked for (got ${JSON.stringify(windFields)})`);

  // Dani did not declare riichi on the table, so it cannot be claimed here.
  const riichiRow = await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Riichi');
    return [...field.querySelectorAll('.segmented__btn')].map(
      (b) => [b.textContent.trim(), b.disabled, b.getAttribute('aria-pressed')]);
  });
  check(riichiRow[0][2] === 'true' && riichiRow[1][1] === true && riichiRow[2][1] === true,
        `an undeclared riichi cannot be claimed in the builder (got ${JSON.stringify(riichiRow)})`);
  // Red fives, unlike the winds, are only the match's default: the set on the
  // table may differ, so one hand can be scored without them.
  check(JSON.stringify(await groupState('Red fives')) === '[["With",false,"true"],["Without",false,"false"]]',
        `the builder offers red fives, defaulting to the match's (got ${JSON.stringify(await groupState('Red fives'))})`);
  await byText('Without');
  check((await groupState('Red fives'))[1][2] === 'true', 'and they can be turned off for this hand');
  await byText('With');
  await shot('17-nowinds.png');
  await page.click('.flaps__tab:nth-child(1)');

  for (const t of HAND) await page.click(`.keyboard [data-key="${t}"]`);
  // Leaving the builder for the menu keeps the tiles for when it is reopened.
  const heldTiles = () => page.$$eval('.handdisplay__tiles .tile', (els) => els.length);
  await byText('Back');
  await page.waitForSelector('.winmenu');
  await byText('Enter the hand and score it');
  await page.waitForSelector('.keyboard');
  check(await heldTiles() === 14, `the tiles survive a trip back to the menu (got ${await heldTiles()})`);
  await page.waitForFunction(
    () => !document.querySelector('.btn--primary')?.disabled, { timeout: 30_000 });
  await byText('Score hand');
  await page.waitForSelector('.score');
  // In a match the score is revealed a part at a time: the hand, then a yaku
  // a second, then the fu, the result and the buttons. A tap shows it all.
  const seen = (sel) => page.$$eval(sel, (els) => els.map((e) => getComputedStyle(e).visibility !== 'hidden'
    && getComputedStyle(e).display !== 'none'));
  check(await page.$('.score[data-reveal]') !== null, 'a win in a match is revealed, not shown at once');
  const atStart = { result: await seen('.score__result'), yaku: await seen('.score__yaku'),
    actions: await seen('.score__actions'), tiles: await seen('.handsummary') };
  check(atStart.tiles[0] && !atStart.result[0] && !atStart.actions[0] && atStart.yaku.every((v) => !v),
        `the reveal starts with the hand alone (got ${JSON.stringify(atStart)})`);
  // ...with the yaku coming straight under it: the result's room opens later.
  const liftedGap = await yakusGap();
  const resultRoom = await page.$eval('.score__result', (el) => Math.round(el.getBoundingClientRect().height) + 16);
  check(liftedGap === 16, `the yaku start straight under the hand (got ${liftedGap}px below it)`);
  await shot('18a-reveal-start.png');
  await new Promise((r) => setTimeout(r, 1080));
  await shot('18b-reveal-glow.png');
  await new Promise((r) => setTimeout(r, 300));
  const atOne = { result: await seen('.score__result'), yaku: await seen('.score__yaku') };
  check(!atOne.result[0] && atOne.yaku[0] && atOne.yaku.slice(1).every((v) => !v),
        `a second in, only the first yaku has come (got ${JSON.stringify(atOne)})`);
  // The skipping tap lands where Record will be: it shows the buttons, but
  // must not press the one that appears under it.
  const recordAt = await page.evaluate(() => {
    const r = [...document.querySelectorAll('.score__actions .btn')]
      .find((b) => b.textContent === 'Record this hand').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(recordAt.x, recordAt.y);
  await page.waitForSelector('.score:not([data-reveal])', { timeout: 2000 });
  await new Promise((r) => setTimeout(r, 300));
  check(await page.$('.confirm') === null && await page.$('.score') !== null,
        'a tap that skips the reveal does not press the button that appears under it');
  const skipped = { result: await seen('.score__result'), yaku: await seen('.score__yaku'),
    actions: await seen('.score__actions'), fu: await seen('.score__fulines') };
  check(skipped.result[0] && skipped.actions[0] && skipped.fu[0] && skipped.yaku.every(Boolean),
        `a tap skips the reveal to the whole score (got ${JSON.stringify(skipped)})`);
  const openGap = await yakusGap();
  check(openGap === liftedGap + resultRoom,
        `skipped, the yaku drop to leave the result its room (got ${openGap}, from ${liftedGap} + ${resultRoom})`);
  const embeddedSeat = await page.$eval('.score__seat', (el) => el.textContent);
  check(embeddedSeat === 'Non-dealer ron',
        `the seat wind came from the seat, not a picker (got ${embeddedSeat})`);
  const who = await page.$eval('.score__who', (el) => el.textContent);
  check(who === 'Dani off Ana’s discard', `the score names the winner and the discarder (got "${who}")`);
  const honbaNote = await page.$eval('.score__honba', (el) => el.textContent).catch(() => null);
  check(honbaNote === '+300 due to 1 honba', `the score says what the honba add (got "${honbaNote}")`);
  const withHonbaPoints = await page.$eval('.score__points', (el) => el.textContent);
  check(withHonbaPoints === '8,000', `the big number includes the honba: 7,700 + 300 (got ${withHonbaPoints})`);
  await shot('18-scored.png');

  await byText('Record this hand');
  await page.waitForSelector('.confirm');
  const scoredValue = await page.$eval('.confirm__points', (el) => el.textContent);
  check(scoredValue === '8,000', `the confirmation shows the score screen's value, honba included (got ${scoredValue})`);
  const confirmTitle = await page.$eval('.app__title', (el) => el.textContent);
  check(confirmTitle === 'Dani ron off Ana', `the confirmation names the discarder (got "${confirmTitle}")`);
  // Back from the review returns to the hand as it was, not an empty form.
  await byText('Back');
  await page.waitForSelector('.keyboard');
  check(await heldTiles() === 14, `Back from the review keeps the hand (got ${await heldTiles()})`);
  await page.waitForFunction(
    () => !document.querySelector('.btn--primary')?.disabled, { timeout: 30_000 });
  await byText('Score hand');
  await page.waitForSelector('.score');
  // Left alone, the reveal runs to its end: three yaku, the fu, the room
  // opening, the result, the buttons -- some six and a half seconds.
  const revealStart = Date.now();
  // The result's room opens first: the yaku are let down over a second.
  await page.waitForSelector('.score__yakus.reveal--lowering', { timeout: 10_000 });
  await new Promise((r) => setTimeout(r, 500));
  const midway = await yakusGap();
  await shot('18c0-reveal-opening.png');
  check(midway > 30 && await page.$('.score__result.reveal--wait') !== null,
        `the yaku are on their way down before the result comes (got ${midway}px below the hand)`);
  // The result's burst, at its height: centred on the total.
  await page.waitForSelector('.score__result.reveal--pop', { timeout: 10_000 });
  await new Promise((r) => setTimeout(r, 110));
  await shot('18c-reveal-result.png');
  const burst = await page.$eval('.score__result', (el) => {
    const glowY = el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).getPropertyValue('--burst-y'));
    const p = el.querySelector('.score__points').getBoundingClientRect();
    return Math.round(glowY - (p.top + p.height / 2));
  });
  check(Math.abs(burst) <= 2, `the result's burst is centred on the total (off by ${burst}px)`);
  await page.waitForSelector('.score:not([data-reveal])', { timeout: 10_000 });
  const revealMs = Date.now() - revealStart;
  check(revealMs > 5500 && revealMs < 8500, `the reveal runs a second a part (took ${revealMs} ms)`);
  check((await seen('.score__actions'))[0], 'and ends with the buttons');
  await byText('Record this hand');
  await page.waitForSelector('.confirm');
  await byText('Record this hand');
  await page.waitForSelector('.table');
  const afterScored = await scores();
  // Ana was on 24,000 after paying noten, and owes 7700 plus 300 for the honba.
  check(afterScored[0] === '16,000', `the discarder pays the scored hand (got ${afterScored[0]})`);
  check(afterScored[3] === '32,000', `the winner takes it (got ${afterScored[3]})`);

  // --- the timeline is the list of hands ---
  await byText('Timeline');
  await page.waitForSelector('.timeline');
  const entries = await page.$$eval('.timeline__hand', (els) => els.length);
  check(entries === 3, `the timeline holds every hand (got ${entries})`);
  const handTimes = await page.$$eval('.timeline__duration', (els) => els.map((e) => e.textContent));
  check(handTimes.length === 3 && handTimes.every((t) => t === '<1 min'),
        `each hand says how long it took (got ${JSON.stringify(handTimes)})`);
  // The standings chart above it: a line per player, a point per hand (the
  // deal-in, where everyone is level, is not drawn).
  const series = () => page.$$eval('.standchart__series', (els) => els.map((e) => ({
    wind: e.dataset.wind, points: e.querySelector('polyline').getAttribute('points').split(' '),
  })));
  const chart = await series();
  check(chart.length === 4 && chart.every((s) => s.points.length === 3)
        && chart.map((s) => s.wind).join() === 'este,sur,oeste,norte',
        `the standings chart has a line per starting wind, a point per hand (got ${JSON.stringify(chart)})`);
  const firstTick = await page.$eval('.standchart__tick', (el) => el.textContent);
  check(firstTick === 'E1', `the chart starts at the first hand (got ${firstTick})`);
  const axisOf = () => page.$$eval('.standchart .linechart__axis:not(.standchart__tick)',
                                   (els) => els.map((e) => e.textContent));
  const pointsAxis = await axisOf();
  check(pointsAxis.length >= 2 && pointsAxis.every((t) => /^-?\d+(\.\d+)?k$/.test(t)),
        `points on a score axis by default (got ${JSON.stringify(pointsAxis)})`);
  const northColour = await page.$eval('.standchart__series[data-wind="norte"] .standchart__line',
                                       (el) => getComputedStyle(el).stroke);
  check(northColour === 'rgb(255, 154, 60)', `North's line is orange (got ${northColour})`);
  await shot('14b-standings-points.png');
  // The legend: one line when the four fit, and when they do not, two and
  // two -- never three and a lone one.
  const legendRows = () => page.$$eval('.standchart__key', (els) => {
    const rows = {};
    for (const e of els) rows[Math.round(e.getBoundingClientRect().top)] = (rows[Math.round(e.getBoundingClientRect().top)] ?? 0) + 1;
    return Object.keys(rows).sort((a, b) => a - b).map((k) => rows[k]);
  });
  const wide = await legendRows();
  await page.setViewport({ width: 280, height: 740 });
  await page.waitForSelector('.standchart__legend[data-paired]');
  const narrow = await legendRows();
  await shot('14c-legend-paired.png');
  await page.setViewport({ width: 390, height: 844 });
  await page.waitForSelector('.standchart__legend:not([data-paired])');
  check(wide.join() === '4' && narrow.join() === '2,2',
        `the legend is one line of four, or two of two (got ${JSON.stringify({ wide, narrow })})`);
  await page.$$eval('.standchart__view .segmented__btn', (els) => els.find((e) => e.textContent === 'Place').click());
  await page.waitForFunction(() => document.querySelector('.standchart .linechart__axis')?.textContent === '1st');
  check((await axisOf()).join() === '1st,2nd,3rd,4th' && JSON.stringify(await series()) !== JSON.stringify(chart),
        `Place redraws the lines by place (got ${await axisOf()})`);
  // Each player after the hand: the name coloured by place, a chevron for
  // points won or lost in it, and the total.
  const newest = await page.$$eval('.timeline__hand:first-child .timeline__delta', (els) => els.map((e) => ({
    place: e.querySelector('.timeline__seatname').dataset.place ?? null,
    move: e.querySelector('.timeline__move')?.textContent ?? null,
    total: e.querySelector('.timeline__total')?.textContent ?? null,
  })));
  check([...newest.map((p) => p.place)].sort().join() === '1,2,3,4',
        `each hand's box colours every name by place after it (got ${JSON.stringify(newest)})`);
  check(newest.filter((p) => p.move === '▲').length === 1 && newest.filter((p) => p.move === '▼').length === 1
        && newest.filter((p) => p.move === null).length === 2,
        `a ron's winner gets ▲, the discarder ▼, the rest nothing (got ${JSON.stringify(newest.map((p) => p.move))})`);
  check(newest.every((p) => /^-?[\d,]+$/.test(p.total ?? '')),
        `each player's total is shown, not the change (got ${JSON.stringify(newest.map((p) => p.total))})`);
  const firstEntry = await page.$eval('.timeline__what', (el) => el.textContent);
  check(firstEntry === 'Dani ron off Ana', `newest hand first (got ${firstEntry})`);
  // A scored hand carries its yaku, which is what makes the Phase 4 filters work.
  const tiers = await page.$$eval('.timeline__hand',
                                  (els) => els.map((e) => e.dataset.tier ?? null));
  check(tiers[1] === 'draw', `a draw is themed as one (got ${JSON.stringify(tiers)})`);
  const loggedYakus = await page.$$eval('.timeline__hand:first-child .timeline__yaku',
                                        (els) => els.map((e) => e.textContent));
  check(JSON.stringify(loggedYakus) === JSON.stringify(['Pinfu', 'Tanyao', 'Sanshoku Doujun']),
        `the yaku are recorded against the hand (got ${JSON.stringify(loggedYakus)})`);
  // The point of storing hand_tiles: the hand can be looked at again.
  const reviewTiles = await page.$$eval('.timeline__hand:first-child .handsummary .tile',
                                        (els) => els.length);
  check(reviewTiles >= 14, `the scored hand is shown back on review (got ${reviewTiles} tiles)`);
  await shot('24-review-hand.png');
  await shot('14-timeline.png');
  // A won hand opens its score, as it was scored; Back returns to the timeline.
  const openable = await page.$$eval('.timeline__hand', (els) =>
    els.map((e) => e.classList.contains('timeline__hand--open')));
  check(openable.includes(true) && openable.includes(false),
        `won hands open, a draw does not (got ${JSON.stringify(openable)})`);
  await page.click('.timeline__hand--open');
  await page.waitForSelector('.handreview .score__points');
  const reviewed = await page.evaluate(() => ({
    points: document.querySelector('.handreview .score__points').textContent,
    who: document.querySelector('.handreview .score__who')?.textContent,
    tiles: document.querySelectorAll('.handreview .handsummary .tile').length,
    yaku: [...document.querySelectorAll('.handreview .score__yaku span:first-child')].map((e) => e.textContent),
  }));
  check(reviewed.points === '8,000' && reviewed.who === 'Dani off Ana’s discard' && reviewed.tiles === 14
        && reviewed.yaku.includes('Pinfu'),
        `the hand is read back with its tiles, yaku and value, honba in (got ${JSON.stringify(reviewed)})`);
  check(await page.$('.handreview .score[data-reveal]') !== null,
        'a hand opened from the timeline is revealed as at the table');
  // The row keeps no fu breakdown: the engine is asked again for it.
  await page.waitForSelector('.handreview .score__fuline', { timeout: 10_000 }).catch(() => {});
  const reviewFu = await page.$$eval('.handreview .score__fuline', (els) => els.map((e) => e.textContent));
  check(JSON.stringify(reviewFu) === JSON.stringify(['Base20 fu', 'Closed ron10 fu']),
        `a reviewed hand shows its fu breakdown, asked of the engine (got ${JSON.stringify(reviewFu)})`);
  await shot('38-hand-review.png');
  // Back, mid-reveal: one tap both skips it and goes back.
  await page.click('.handreview .app__bar .btn');
  await page.waitForSelector('.timeline');
  check(await page.$('.handreview') === null, 'Back closes the hand, even mid-reveal, and leaves the timeline open');
  await byText('Back');

  // --- undo puts the table back, riichi stick included ---
  await page.waitForSelector('.table');
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('Undo hand 3');
  await page.waitForSelector('.confirm');
  await byText('Undo it');
  await page.waitForSelector('.table');
  const afterUndo = await scores();
  check(JSON.stringify(afterUndo) === JSON.stringify(afterDraw),
        `undo restores the scores exactly (got ${JSON.stringify(afterUndo)})`);
  check(await centreText() === 'East 2', `undo restores the round (got ${await centreText()})`);
  await shot('15-undone.png');

  // --- the match survives a reload, which is what the mirror is for ---
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.table', { timeout: 20_000 });
  const afterReload = await scores();
  check(JSON.stringify(afterReload) === JSON.stringify(afterDraw),
        `the match is restored from IndexedDB (got ${JSON.stringify(afterReload)})`);

  // --- a manual correction is an event of its own: a pink box in its place,
  //     and a point on the chart with a pink bar behind it ---
  const correct = async (beto, cami, note) => {
    await byText('Manual');
    await page.waitForSelector('.manual');
    for (const [who, value] of [['Beto', beto], ['Cami', cami]]) {
      await page.click(`input[aria-label="${who} score"]`);
      await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
      await page.keyboard.type(String(value));
    }
    await page.click('input[aria-label="Reason for the adjustment"]');
    await page.keyboard.type(note);
    await byText('Review the correction');
    await page.waitForSelector('.confirm');
    await byText('Apply the correction');
    await page.waitForSelector('.table');
  };
  await correct(30900, 21100, 'Stick paid to the wrong player');
  await byText('Timeline');
  await page.waitForSelector('.timeline');
  const adjustBox = await page.$eval('.timeline__hand:first-child', (el) => ({
    tier: el.dataset.tier, round: el.querySelector('.timeline__round').textContent,
    what: el.querySelector('.timeline__what').textContent,
    totals: [...el.querySelectorAll('.timeline__total')].map((t) => t.textContent),
  }));
  check(adjustBox.tier === 'adjust' && adjustBox.round === 'After East 2'
        && adjustBox.what === 'Stick paid to the wrong player'
        && JSON.stringify(adjustBox.totals) === JSON.stringify(['24,000', '30,900', '21,100', '24,000']),
        `a correction is a box of its own, newest first, with what it followed (got ${JSON.stringify(adjustBox)})`);
  const marks = await page.$$eval('.standchart__mark', (els) => els.map((e) => e.dataset.tier ?? 'hand'));
  check(JSON.stringify(marks) === JSON.stringify(['hand', 'draw', 'adjust']),
        `the chart has a point per event, each barred in its box's colour (got ${JSON.stringify(marks)})`);
  const pink = await page.$eval('.standchart__mark[data-tier="adjust"]', (el) => getComputedStyle(el).fill);
  check(pink === 'rgb(255, 111, 216)', `an adjustment's bar is pink (got ${pink})`);
  await shot('15b-adjustment.png');
  await byText('Back');
  await page.waitForSelector('.table');
  await correct(31900, 20100, 'Put back');

  // --- multiple ron: the winner is chosen, never assumed ---
  await hold('.seat--bottom');   // Ana
  await page.waitForSelector('.winmenu');
  const seatField = async (label) => page.evaluate((l) => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === l);
    return [...field.querySelectorAll('.segmented__btn')].map(
      (b) => [b.textContent.trim(), b.disabled, b.getAttribute('aria-pressed')]);
  }, label);

  const winnerRow = await seatField('Winner');
  check(winnerRow.length === 4 && winnerRow[0][2] === 'true',
        `the tapped seat starts as the winner (got ${JSON.stringify(winnerRow)})`);
  check(winnerRow.every(([, disabled]) => !disabled),
        `nobody is ruled out as winner before a discarder is picked (got ${JSON.stringify(winnerRow)})`);

  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Dealt in');
    [...field.querySelectorAll('.segmented__btn')].find((b) => b.textContent === 'Cami').click();
  });
  const afterDealIn = await seatField('Winner');
  check(afterDealIn[2][1] === true && afterDealIn[1][1] === false,
        `only the discarder is ruled out as winner (got ${JSON.stringify(afterDealIn)})`);

  // Open or closed is optional: nothing is chosen for you, and nothing needs to be.
  check((await groupState('Hand was')).every(([, , pressed]) => pressed === 'false'),
        'open/closed starts unset');
  // An open hand is never chiitoitsu or pinfu tsumo, so 25 fu goes (20 already
  // has, on a ron); and a 25 fu pick rules out Open.
  await byText('Open');
  const openFu = Object.fromEntries((await groupState('Fu')).map(([v, d]) => [v, d]));
  check(openFu['25'] === true && openFu['30'] === false, `open rules out 25 fu (got ${JSON.stringify(openFu)})`);
  await byText('Open');
  await pick('Fu', '25');
  check((await groupState('Hand was'))[1][1] === true, '25 fu rules out an open hand');
  await pick('Han', '2');
  await pick('Fu', '30');
  const reviewable = await page.$$eval('.btn--primary',
    (els) => els.some((b) => b.textContent === 'Review' && !b.disabled));
  check(reviewable, 'a hand records without saying open or closed');
  await byText('Add another winner on this discard');
  const staged = await page.$$eval('.chip--staged', (els) => els.map((e) => e.textContent));
  check(staged.length === 1 && staged[0].includes('Ana'),
        `the first winner is staged (got ${JSON.stringify(staged)})`);
  const waiting = await page.$eval('.app__title', (el) => el.textContent);
  check(waiting === 'Who else won?',
        `the next winner is asked for, not assumed (got "${waiting}")`);

  const lockedDealIn = await seatField('Dealt in');
  check(lockedDealIn.every(([, disabled]) => disabled),
        `the discarder is settled once a winner is staged (got ${JSON.stringify(lockedDealIn)})`);

  const secondRow = await seatField('Winner');
  check(secondRow.every(([name, disabled]) =>
    disabled === (name === 'Ana' || name === 'Cami')),
    `only the staged winner and the discarder are blocked (got ${JSON.stringify(secondRow)})`);

  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Winner');
    [...field.querySelectorAll('.segmented__btn')].find((b) => b.textContent === 'Dani').click();
  });
  await pick('Han', '3');
  await pick('Fu', '30');
  await shot('25-multiron.png');
  await byText('Review');
  await page.waitForSelector('.confirm');
  const bothHands = await page.$$eval('.confirm__value', (els) => els.length);
  check(bothHands === 2, `both hands are shown before committing (got ${bothHands})`);
  await shot('26-multiron-confirm.png');
  const camiRow = (await confirmRows()).find((r) => r.name === 'Cami');
  await byText('Record this hand');
  await page.waitForSelector('.table');
  const afterMulti = await scores();
  // Ana 2 han 30 fu (2000) and Dani 3 han 30 fu (3900), both off Cami, on the
  // honba the exhaustive draw left behind -- paid once, to the nearest winner.
  const camiBefore = Number(camiRow.was.replace(/,/g, ''));
  check(Number(afterMulti[2].replace(/,/g, '')) === camiBefore - 5900 - 300,
        `the discarder pays both hands and one honba (got ${afterMulti[2]} from ${camiRow.was})`);
  // Cami discards, so Dani is next in turn order and takes the honba; Ana,
  // further round, is paid her hand and nothing else.
  check(afterMulti[3] === '28,200',
        `the honba goes to the winner nearest the discarder (got ${afterMulti[3]})`);
  check(afterMulti[0] === '26,000',
        `the further winner is paid her hand alone (got ${afterMulti[0]})`);

  // --- a scored hand can be staged, so a double ron can mix both routes ---
  await hold('.seat--right');    // Beto
  await page.waitForSelector('.winmenu');
  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Dealt in');
    [...field.querySelectorAll('.segmented__btn')].find((b) => b.textContent === 'Cami').click();
  });
  await byText('Enter the hand and score it');
  await page.waitForSelector('.keyboard');
  for (const t of HAND) await page.click(`.keyboard [data-key="${t}"]`);
  await page.waitForFunction(
    () => !document.querySelector('.btn--primary')?.disabled, { timeout: 30_000 });
  await byText('Score hand');
  await page.waitForSelector('.score');
  const scoreActions = await page.$$eval('.score__actions .btn',
                                         (els) => els.map((e) => e.textContent.trim()));
  check(scoreActions.includes('Add another winner on this discard'),
        `a scored hand can be staged rather than recorded (got ${JSON.stringify(scoreActions)})`);
  await shot('34-score-stage.png');
  await byText('Add another winner on this discard');
  await page.waitForSelector('.winmenu');
  const mixedStaged = await page.$$eval('.chip--staged', (els) => els.map((e) => e.textContent));
  check(mixedStaged.length === 1 && mixedStaged[0].includes('Beto'),
        `the scored hand is staged (got ${JSON.stringify(mixedStaged)})`);

  // The second winner's hand is typed in, so one ron carries both routes.
  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.field')].find(
      (f) => f.querySelector('.field__label')?.textContent === 'Winner');
    [...field.querySelectorAll('.segmented__btn')].find((b) => b.textContent === 'Dani').click();
  });
  await pick('Han', '2');
  await pick('Fu', '30');
  // The tiles button is also a wide primary, so take the last one on the page.
  const reviewLabel = await page.$$eval('.btn--primary.btn--wide',
                                        (els) => els[els.length - 1].textContent.trim());
  check(reviewLabel === 'Review 2 hands',
        `the button counts the hands it will record (got "${reviewLabel}")`);
  await shot('35-mixed-multiron.png');
  await byText('Review 2 hands');
  await page.waitForSelector('.confirm');
  const mixedHands = await page.$$eval('.confirm__value', (els) => els.length);
  check(mixedHands === 2, `both hands reach the review (got ${mixedHands})`);
  const mixedTiles = await page.$$eval('.confirm__value .handsummary', (els) => els.length);
  check(mixedTiles === 1, `only the scored hand carries tiles (got ${mixedTiles})`);
  await byText('Record this hand');
  await page.waitForSelector('.table');

  // --- four riichi needs four riichi ---
  await page.click('.centre');
  await page.waitForSelector('.drawmenu');
  await page.evaluate(() => {
    [...document.querySelectorAll('.segmented__btn')].find((b) => b.textContent === 'Abortive').click();
  });
  const fourRiichiOff = await page.$$eval('.stack__btn', (els) => {
    const b = els.find((x) => x.textContent.startsWith('Four riichi'));
    return { disabled: b.disabled, why: b.textContent };
  });
  check(fourRiichiOff.disabled, 'four riichi is refused until four riichi are declared');
  check(fourRiichiOff.why.includes('0 of 4'),
        `it says how many are declared (got "${fourRiichiOff.why}")`);
  await shot('27-fourriichi.png');
  await byText('Cancel');
  await page.waitForSelector('.table');

  // --- a match can be left and thrown away, which is the only way out of one ---
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('Back to the home screen');
  await page.waitForSelector('.home');
  const resumable = await page.$$eval('button', (els) =>
    els.some((b) => b.textContent.includes('Resume match')));
  check(resumable, 'leaving a match offers to resume it');

  await byText('Resume match');
  await page.waitForSelector('.table');
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('Discard this match');
  await byText('Yes, throw it away');
  await page.waitForSelector('.home');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.home', { timeout: 20_000 });
  const stillThere = await page.$$eval('button', (els) =>
    els.some((b) => b.textContent.includes('Resume match')));
  check(!stillThere, 'a discarded match does not come back on the next load');

  // --- ending the match shows placements ---
  await byText('New match');
  await page.waitForSelector('.setup');
  await seatGuests(names);
  await byText('Start match');
  await page.waitForSelector('.table');
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('End early');
  await page.waitForSelector('.confirm');
  await byText('End it now');
  await page.waitForSelector('.standings');
  const standings = await page.$$eval('.standings__row', (els) => els.map((el) => ({
    name: el.querySelector('.standings__name').lastChild.textContent,
    wind: el.querySelector('.windmark').textContent,
    uma: el.querySelector('.standings__uma').textContent,
  })));
  check(standings[0]?.name === 'Ana',
        `a level table places by seat order (got ${standings[0]?.name})`);
  // The wind each started on, however far the deal went.
  check(JSON.stringify(standings.map((r) => r.wind)) === JSON.stringify(['東', '南', '西', '北']),
        `the standings show each player's starting wind (got ${JSON.stringify(standings.map((r) => r.wind))})`);
  // No default: Ranked or Casual has to be chosen before the match can be
  // saved. Casual, the results are plain; ranked, they are MAKApoints.
  const mpChoice = await groupState('MAKApoints');
  check(mpChoice[0][0] === 'Ranked' && mpChoice[1][0] === 'Casual'
        && mpChoice.every(([, , pressed]) => pressed === 'false'),
        `neither Ranked nor Casual is chosen to begin with (got ${JSON.stringify(mpChoice)})`);
  const saveDisabled = () => page.$$eval('.app__footer .btn', (els) =>
    els.filter((e) => e.textContent.startsWith('Save')).map((e) => e.disabled));
  check(JSON.stringify(await saveDisabled()) === '[true,true]',
        `saving waits for the choice (got ${JSON.stringify(await saveDisabled())})`);
  await byText('Casual');
  check(JSON.stringify(await saveDisabled()) === '[false,false]', 'and is open once it is made');
  check(!(await page.$('.mpgain')), 'a casual match lists no MAKApoints changing hands');
  check((await page.$eval('.standings__uma', (e) => e.textContent)) === '+35.0',
        `a casual match's results are plain (got ${await page.$eval('.standings__uma', (e) => e.textContent)})`);
  await byText('Ranked');
  await page.waitForSelector('.mpgain');
  // All level at 25,000 against a 30,000 target: -5 each, then uma, and 1st's
  // oka of 20 -- which is what makes the four sum to zero.
  // A ranked match's results are MAKApoints, and say so, with +5 MP each for playing.
  const results = await page.$$eval('.standings__uma', (els) => els.map((e) => e.textContent));
  check(results[0] === '+40.0 MP', `1st: -5 + 20 uma + 20 oka + 5 bonus (got ${results[0]})`);
  check(results[3] === '−20.0 MP', `4th: -5 - 20 uma + 5 bonus (got ${results[3]})`);
  check(await page.$('.standings__rules') === null, 'the end screen does not spell out how results are worked out');
  await shot('16-endscreen.png');
  const guestRows = await page.$$eval('.mpgain__guest', (els) => els.length);
  check(guestRows === 4, `guests are listed as not counted (got ${guestRows})`);
  const endButtons = () => page.$$eval('.app__footer .btn', (els) => els.map((e) => e.textContent));
  // Beside Discard, so Save and finish keeps the wide row of its own.
  check(JSON.stringify(await endButtons()) === '["Discard","Save as East match","Save and finish"]',
        `a South match ended early in East can be saved as an East match (got ${JSON.stringify(await endButtons())})`);

  // A finished match can be thrown away instead of saved: two taps, then home.
  await byText('Discard');
  check((await page.$$eval('.endscreen__actions .btn', (els) => els.map((e) => e.textContent)))
    .join('|') === 'Yes, throw it away|Keep it', 'discarding asks once more');
  await byText('Yes, throw it away');
  await page.waitForSelector('.home');
  check(await page.$('.home__resume') === null, 'a discarded match is not offered back');

  // An East match, once over, can be carried on as a South match.
  await byText('New match');
  await page.waitForSelector('.setup');
  await seatGuests(names);
  await byText('East match');
  await byText('Start match');
  await page.waitForSelector('.table');
  // Passing the deal three times reaches East 4, an East match's All Last:
  // the page warms to red inside a red frame.
  for (let i = 0; i < 3; i++) {
    check(await look() === 'plain', `${await centreText()} of an East match is not All Last`);
    await byText('Manual');
    await page.waitForSelector('.manual');
    await byText('Pass the deal on');
    await page.waitForSelector('.confirm');
    await byText('Pass the deal');
    await page.waitForSelector('.table');
  }
  check(await centreText() === 'East 4' && await look() === 'all-last',
        `East 4 of an East match is All Last (got ${await centreText()}, ${await look()})`);
  const frame = await page.evaluate(() => getComputedStyle(document.body, '::after').boxShadow);
  check(frame.includes('6px'), `All Last draws a red frame round the screen (got "${frame}")`);
  const allLastCentre = await page.evaluate(() => {
    const brand = document.querySelector('.centre__brand');
    const round = document.querySelector('.centre__round');
    return { text: brand.textContent.trim(), brand: getComputedStyle(brand).color, round: getComputedStyle(round).color };
  });
  // rgb() in 0-255, or color(srgb ...) in 0-1, as a color-mix() comes back.
  const reddish = (c) => {
    const scale = c.startsWith('color(') ? 255 : 1;
    const [r, g, b] = c.match(/[\d.]+/g).map((v) => Number(v) * scale);
    return r > 200 && g < 130 && b < 130;
  };
  check(allLastCentre.text === 'All Last' && reddish(allLastCentre.brand) && reddish(allLastCentre.round),
        `the centre says All Last, and it and the round are red (got ${JSON.stringify(allLastCentre)})`);
  await shot('37-all-last.png');
  await byText('Manual');
  await page.waitForSelector('.manual');
  check(await look() === 'plain', 'All Last is the table\'s alone: a menu over it is plain');
  await byText('End early');
  await page.waitForSelector('.confirm');
  await byText('End it now');
  await page.waitForSelector('.standings');
  check(JSON.stringify(await endButtons()) === '["Discard","Continue as South match","Save and finish"]',
        `an East match's end offers to continue as a South match (got ${JSON.stringify(await endButtons())})`);
  await byText('Continue as South match');
  await page.waitForSelector('.confirm');
  const goOn = await page.$eval('.confirm__what', (el) => el.textContent);
  check(goOn.includes('South match') && goOn.includes('East 4'),
        `the confirmation says where play goes on (got "${goOn}")`);
  await byText('Play on');
  await page.waitForSelector('.table');
  const carriedTitle = await page.$eval('.app__title--match', (el) => el.textContent);
  check(carriedTitle.includes('South match') && await centreText() === 'East 4',
        `the match is back in progress as a South match (got "${carriedTitle}", ${await centreText()})`);
  check(await look() === 'plain', `East 4 of a South match is not All Last (got ${await look()})`);
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('Discard this match');
  await byText('Yes, throw it away');
  await page.waitForSelector('.home');
  check(await look() === 'plain', 'leaving a match takes its look off the page');

  // ==================== sanma ====================

  await page.goto('http://localhost:5199/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.home');
  await byText('New match');
  await page.waitForSelector('.setup');
  await byText('Three (sanma)');

  const sanmaInputs = await page.$$('.setup__name');
  check(sanmaInputs.length === 3, `sanma setup asks for three names (got ${sanmaInputs.length})`);
  await seatGuests(names.slice(0, 3));
  const sanmaUma = await page.$$eval('.setup__uma input', (els) => els.map((e) => e.value));
  check(JSON.stringify(sanmaUma) === JSON.stringify(['15', '0', '-15']),
        `sanma uma is three fields (got ${JSON.stringify(sanmaUma)})`);
  // The empty side: left by default, then the right one, as at a table where
  // nobody sits between East and South.
  const layout = () => page.$$eval('.minitable__side', (els) => els.map((e) => e.textContent).join(' | '));
  check((await layout()) === '東Ana | 南Beto | 西Cami | Empty',
        `sanma leaves the left side empty by default (got ${await layout()})`);
  await page.click('.minitable__side[data-side="right"]');
  check((await layout()) === '東Ana | Empty | 南Beto | 西Cami',
        `tapping a side empties it; the three keep turn order (got ${await layout()})`);
  await shot('30-sanma-setup.png');
  await byText('Start match');
  await page.waitForSelector('.table');

  const boxes = await page.$$eval('.seat', (els) => els.map((e) => `${e.dataset.seat}:${e.className}`));
  check(JSON.stringify(boxes) === JSON.stringify(['0:seat seat--bottom', '1:seat seat--top', '2:seat seat--left']),
        `the table leaves the chosen side empty (got ${JSON.stringify(boxes)})`);
  check(JSON.stringify(await scores()) === JSON.stringify(['35,000', '35,000', '35,000']),
        'everyone starts on 35,000');
  check(await look() === 'sanma', `a sanma table is green-grey (got ${await look()})`);
  await shot('31-sanma-table.png');

  // A 1 han 30 fu non-dealer tsumo: 500 + 300, the third payer is gone.
  await hold('.seat--top');       // Beto
  await page.waitForSelector('.winmenu');
  await byText('Tsumo');
  await byText('1');
  await byText('30');
  const tsumoPreview = await page.$eval('.status', (el) => el.textContent);
  check(tsumoPreview.startsWith('800 points'),
        `a sanma tsumo previews the reduced total (got "${tsumoPreview}")`);
  await byText('Review');
  await page.waitForSelector('.confirm');
  await byText('Record this hand');
  await page.waitForSelector('.table');
  check(JSON.stringify(await scores()) === JSON.stringify(['34,500', '35,800', '34,700']),
        `the dealer pays 500 and the other 300 (got ${JSON.stringify(await scores())})`);

  // The same tanyao as the unit test, with two Norths pulled, entered as tiles.
  await hold('.seat--left');      // Cami
  await page.waitForSelector('.winmenu');
  await byText('Tsumo');
  await byText('Enter the hand and score it');
  await page.waitForSelector('.keyboard');
  const manzuGone = await page.$eval('.keyboard [data-key="m5"]', (el) => el.disabled);
  check(manzuGone, 'the calculator disables 2m-8m in sanma');
  const modeLabels = await page.$$eval('.modebar__btn', (els) => els.map((e) => e.textContent));
  check(!modeLabels.includes('Chii') && modeLabels.includes('Kita'),
        `sanma swaps Chii for Kita (got ${JSON.stringify(modeLabels)})`);
  for (const tile of 'p2 p3 p4 p5 p6 p7 s2 s3 s4 s6 s7 s8 s5 s5'.split(' ')) {
    await page.click(`.keyboard [data-key="${tile}"]`);
  }
  await arm('Kita');
  await page.click('.keyboard [data-key="n"]');
  await page.click('.keyboard [data-key="n"]');
  await shot('32-sanma-hand.png');
  await page.waitForFunction(
    () => !document.querySelector('.btn--primary')?.disabled, { timeout: 90_000 });
  await byText('Score hand');
  await page.waitForSelector('.score__points');
  const sanmaPoints = await page.$eval('.score__points', (el) => el.textContent);
  check(sanmaPoints === '5,900', `2 kita make it 4 han, 5,900 from two payers (got ${sanmaPoints})`);
  const kitaLine = await page.$eval('.score__yaku[data-yaku="nukiDora"]', (el) => el.textContent);
  check(kitaLine.includes('Kita') && kitaLine.includes('2 han'),
        `the kita are listed with the dora (got "${kitaLine}")`);
  const tsumoWho = await page.$eval('.score__who', (el) => el.textContent);
  check(tsumoWho === 'Cami, self-drawn', `a tsumo names only the winner (got "${tsumoWho}")`);
  await shot('33-sanma-score.png');
  await byText('Record this hand');
  await page.waitForSelector('.confirm');
  await byText('Record this hand');
  await page.waitForSelector('.table');
  check(JSON.stringify(await scores()) === JSON.stringify(['32,500', '31,900', '40,600']),
        `the dealer pays 3,900 and the other 2,000 (got ${JSON.stringify(await scores())})`);
  await shot('34-sanma-after.png');
  await tableFits('sanma');
  // The narrowest common phone leaves the centre least room.
  await page.setViewport({ width: 360, height: 740 });
  await tableFits('sanma at 360px');
  // Keyed by wind: the deal has moved on by now, and the count starts at East.
  const sanmaDice = await page.$$eval('.seat', (els) => Object.fromEntries(els.map((e) => [
    e.querySelector('.playerbox__windname').textContent,
    e.querySelector('.playerbox__dice').textContent.replace(/\s/g, '')])));
  check(JSON.stringify(sanmaDice, Object.keys(sanmaDice).sort())
        === JSON.stringify({ East: '1·4·7·10', South: '2·5·8·11', West: '3·6·9·12' }),
        `sanma counts the dice round three seats (got ${JSON.stringify(sanmaDice)})`);
  await page.setViewport({ width: 844, height: 390 });
  await tableFits('sanma in landscape');
  await page.setViewport({ width: 360, height: 740 });
  await shot('35-sanma-narrow.png');
  await page.setViewport({ width: 390, height: 844 });

  // A match in progress reads newest first; a finished one reads as it was
  // played, East 1 at the top.
  const timelineRounds = () => page.$$eval('.timeline__round',
    (els) => els.map((e) => e.firstChild.textContent));
  await byText('Timeline');
  await page.waitForSelector('.timeline');
  check(JSON.stringify(await timelineRounds()) === JSON.stringify(['East 2', 'East 1']),
        `an ongoing match lists its latest hand first (got ${JSON.stringify(await timelineRounds())})`);
  await byText('Back');
  await page.waitForSelector('.table');
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('End early');
  await page.waitForSelector('.confirm');
  await byText('End it now');
  await page.waitForSelector('.standings');
  await byText('Timeline');
  await page.waitForSelector('.timeline');
  check(JSON.stringify(await timelineRounds()) === JSON.stringify(['East 1', 'East 2']),
        `a finished match lists its hands in order (got ${JSON.stringify(await timelineRounds())})`);
  await shot('36-finished-timeline.png');
  await page.goto('http://localhost:5199/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.home');

  // ==================== without red fives ====================

  await byText('Hand calculator');
  await page.waitForSelector('.keyboard');
  await byText('Details');
  await byText('Without');
  await byText('Tiles');
  await page.waitForSelector('.keyboard');
  const noRedModes = await page.$$eval('.modebar__btn', (els) => els.map((e) => e.textContent));
  check(!noRedModes.includes('Red Five'),
        `without red fives there is no Red Five button (got ${JSON.stringify(noRedModes)})`);
  await arm('Closed kan'); await page.click('.keyboard [data-key="p5"]');
  const plainKan = await page.$$eval('.meld .tile', (els) => els.map((e) => e.dataset.face));
  check(JSON.stringify(plainKan) === JSON.stringify(['back', 'p5', 'p5', 'back']),
        `a kan of fives is all plain without red fives (got ${JSON.stringify(plainKan)})`);
  await shot('40-no-red.png');

  // ==================== the server ====================

  // Where the app is, after any redirect.
  const at = () => page.evaluate(() => location.pathname);

  // Everything so far was recorded against a locked server the app could not
  // ask about: the gate let it in and the tracker never noticed. Once the
  // server answers that it is locked, the PIN stands in front of home.
  api.sessionOffline = false;
  await page.goto('http://localhost:5199/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.gate', { timeout: 10_000 });
  check(!(await page.$('.home__grid')), 'a locked device sees the PIN gate, not the menu');
  check(await page.evaluate(() => document.activeElement?.classList.contains('sync__input')),
        'and the PIN field has the focus');
  check(api.matches.size === 0, 'nothing reaches a locked server');
  await shot('50-pin-gate.png');

  await page.goto('http://localhost:5199/calculator', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.gate', { timeout: 10_000 });
  check(!(await page.$('.keyboard')), 'the gate stands in front of every screen, the calculator too');

  await page.type('.sync__input', '1111');
  await byText('Unlock');
  await page.waitForSelector('.sync__error');
  check((await page.$eval('.sync__error', (el) => el.textContent)).includes('not the PIN'),
        'a wrong PIN is refused, in words');

  await page.$eval('.sync__input', (el) => { el.value = ''; });
  await page.click('.sync__input', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('.sync__input', api.pin);
  await byText('Unlock');
  await page.waitForSelector('.keyboard', { timeout: 10_000 });
  check(await at() === '/calculator', `the right PIN opens the screen it stood in front of (got ${await at()})`);
  await page.goto('http://localhost:5199/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.home__grid');
  check(!(await page.$('.gate')), 'and it is not asked for again');
  await page.waitForFunction(() => !document.querySelector('.sync'), { timeout: 10_000 });
  check(true, 'the panel goes quiet once everything is saved');

  const uploaded = [...api.matches.values()].map((m) => m.rows);
  const finished = uploaded.find((r) => r.match.status === 'finished' && r.hands.length === 2);
  check(uploaded.length > 0, `matches played while locked are uploaded (${uploaded.length})`);
  check(finished !== undefined
        && finished.hands.map((h) => `${h.roundWind} ${h.roundNumber}`).join() === 'este 1,este 2'
        && finished.matchPlayers.every((p) => p.placement !== null),
        'the finished match arrives with its hands and its placements');

  // A match kept on the phone that seats a player the server no longer has
  // (players re-created since) is refused, named, and can be removed.
  await page.evaluate(async (rows) => {
    const { fromRows } = await import('/src/features/match/rows.ts');
    const ghost = structuredClone(rows);
    ghost.match = { ...ghost.match, id: 'ghost-match', name: 'from before the reset',
                    startedAt: '2026-09-23T22:12:00.000Z' };
    ghost.hands = ghost.hands.map((h, i) => ({ ...h, clientUuid: `ghost-hand-${i}` }));
    ghost.matchPlayers[0] = { ...ghost.matchPlayers[0], playerId: 'player-long-gone', guestName: null };
    const state = fromRows(ghost, () => 'Gone');
    await new Promise((resolve) => {
      const open = indexedDB.open('chuncito');
      open.onsuccess = () => {
        const tx = open.result.transaction('matches', 'readwrite');
        tx.objectStore('matches').put(state, `done:${state.startedAt}`);
        tx.oncomplete = () => { open.result.close(); resolve(); };
      };
    });
  }, finished);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.sync__problem', { timeout: 10_000 });
  const refusal = await page.$eval('.sync__problem', (el) => el.textContent);
  check(refusal.includes('from before the reset') && refusal.includes('a player the server does not have'),
        `a refused match is named, with the reason (got "${refusal}")`);
  const problemButtons = await page.$$eval('.sync__problem button', (bs) => bs.map((b) => b.textContent));
  check(JSON.stringify(problemButtons) === JSON.stringify(['Remove from this phone', 'Dismiss']),
        `a refused match can be removed or dismissed (got ${JSON.stringify(problemButtons)})`);
  await shot('40-refused.png');
  await byText('Remove from this phone');
  await byText('Yes, remove it');
  await page.waitForFunction(() => !document.querySelector('.sync__problem'), { timeout: 10_000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.home__grid');
  await new Promise((r) => setTimeout(r, 1500));
  check(!(await page.$('.sync__problem')) && !api.matches.has('ghost-match'),
        'once removed it stays gone, and never reached the server');

  // A new match goes up as soon as it starts, and the header says so.
  const before = api.matches.size;
  await byText('New match');
  await page.waitForSelector('.setup');
  await seatGuests(names);
  await byText('Start match');
  await page.waitForSelector('.table');
  await page.waitForSelector('.syncdot[data-state="synced"]', { timeout: 10_000 });
  check(api.matches.size === before + 1, 'a new match is saved when it starts');

  // Discarding it takes it off the server again.
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('Discard this match');
  await byText('Yes, throw it away');
  await page.waitForSelector('.home');
  const deadline = Date.now() + 10_000;
  while (api.matches.size !== before && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  check(api.matches.size === before, 'a discarded match comes off the server');

  // But not one another device has carried on since this phone last saved it.
  const idsBefore = new Set(api.matches.keys());
  await byText('New match');
  await page.waitForSelector('.setup');
  await seatGuests(names);
  await byText('Start match');
  await page.waitForSelector('.table');
  await page.waitForSelector('.syncdot[data-state="synced"]', { timeout: 10_000 });
  const carriedId = [...api.matches.keys()].find((id) => !idsBefore.has(id));
  api.matches.get(carriedId).revision += 1;           // saved from elsewhere
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('Discard this match');
  await byText('Yes, throw it away');
  await page.waitForSelector('.home');
  const refusedBy = Date.now() + 10_000;
  while (!api.requests.some((r) => r.startsWith(`DELETE /matches/${carriedId}`)) && Date.now() < refusedBy) {
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 500));
  check(api.matches.has(carriedId) && !(await page.$('.sync__problem')),
        'a match carried on elsewhere stays on the server when a stale phone discards it, and nothing is asked');
  api.matches.delete(carriedId);

  // ==================== players ====================

  await byText('Players');
  await page.waitForSelector('.players');
  // Firefox ignores a triple-click's select-all here, so clear with the keyboard.
  const replaceText = async (selector, text) => {
    await page.click(selector);
    await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.type(selector, text);
  };
  const addPlayer = async (name) => {
    await replaceText('.players__add .players__input', name);
    await byText('Add');
  };
  for (const name of ['Ana', 'Beto', 'Cami', 'Dain']) {
    await addPlayer(name);
    await page.waitForFunction((n) => [...document.querySelectorAll('.players__name')]
      .some((e) => e.textContent === n), {}, name);
  }
  check(api.players.size === 4, 'players are added on the Players screen, on the server');

  await addPlayer('ANA');
  await page.waitForSelector('.players__message--bad');
  check((await page.$eval('.players__message--bad', (el) => el.textContent)).includes('Ana already exists'),
        'a second player by the same name is refused');

  // A typo is fixed by renaming, not by making someone new.
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.players__row')]
      .find((r) => r.querySelector('.players__name')?.textContent === 'Dain');
    row.querySelector('.players__rename').click();
  });
  await page.waitForSelector('.players__edit');
  await replaceText('.players__edit .players__input', 'Dani');
  await byText('Save');
  await page.waitForFunction(() => [...document.querySelectorAll('.players__name')]
    .some((e) => e.textContent === 'Dani'));
  check([...api.players.values()].some((p) => p.displayName === 'Dani') && api.players.size === 4,
        'renaming fixes the name without adding anyone');
  await shot('52-players.png');
  await byText('Back');
  await page.waitForSelector('.home');

  // Setup chooses from the players; typing only searches.
  await byText('New match');
  await page.waitForSelector('.setup');
  await page.type('.setup__name', 'be');
  const offered = await page.$$eval('.setup__option', (els) => els.map((e) => e.textContent));
  check(JSON.stringify(offered)
          === JSON.stringify(['Beto', 'Add “be” as a new player', 'Seat “be” as a guest']),
        `typing searches the players and offers to add one or a guest (got ${JSON.stringify(offered)})`);
  check(api.players.size === 4, 'typing alone adds nobody');
  await byText('Beto');
  for (const name of ['Ana', 'Cami']) {
    await page.type('.setup__name', name.slice(0, 2));
    await byText(name);
  }
  await seatGuests(['Visitor']);
  await shot('53-setup-picker.png');
  const chosen = await page.$$eval('.setup__chosen', (els) => els.map((e) => e.textContent));
  check(JSON.stringify(chosen) === JSON.stringify(['Beto×', 'Ana×', 'Cami×', 'Visitorguest×']),
        `seats show who sits there, guests marked (got ${JSON.stringify(chosen)})`);
  await byText('Start match');
  await page.waitForSelector('.syncdot[data-state="synced"]', { timeout: 10_000 });
  const seatedRows = [...api.matches.values()].map((m) => m.rows)
    .find((r) => r.matchPlayers.some((p) => p.guestName === 'Visitor'));
  check(seatedRows?.matchPlayers.filter((p) => p.playerId).length === 3
        && seatedRows.matchPlayers[3].playerId === null,
        'three registered players and a guest reach the server as such');

  // A yaku new to the winner is marked on the score. Beto has no finished
  // match yet, so every yaku of the reference hand is a first.
  const scoreBeto = async () => {
    await hold('.seat--bottom');
    await page.waitForSelector('.winmenu');
    await byText('Tsumo');
    await byText('Enter the hand and score it');
    await page.waitForSelector('.keyboard');
    for (const t of HAND) await page.click(`.keyboard [data-key="${t}"]`);
    await page.waitForFunction(
      () => !document.querySelector('.btn--primary')?.disabled, { timeout: 30_000 });
    await byText('Score hand');
    await page.waitForSelector('.score');
  };
  const marked = (row) => page.$$eval(row, (els) => els.map((e) => [
    e.firstChild.textContent.trim(), e.querySelector('.yaku__new') !== null]));
  await scoreBeto();
  // A limit hand's frame comes with the revealed result, flaring up as the
  // total does: four yaku and the fu in, some six seconds.
  check(await page.$('.limitframe') === null, 'a revealed limit hand has no frame before its result');
  await page.waitForSelector('.limitframe', { timeout: 10_000 });
  await new Promise((r) => setTimeout(r, 110));
  await shot('54a-frame-arrives.png');
  check(await page.$('.limitframe.limitframe--arrive') !== null && await page.$('.score__result.reveal--pop') !== null,
        'and it arrives with the result');
  await page.click('.handsummary');   // past the reveal, for the screenshot
  await page.waitForSelector('.yaku__new', { timeout: 10_000 }).catch(() => {});
  const firstTime = await marked('.score__yaku:not(.score__yaku--extra) > span:first-child');
  check(firstTime.length === 4 && firstTime.every(([, isNew]) => isNew),
        `a registered player's first win with a yaku marks it NEW (got ${JSON.stringify(firstTime)})`);
  check((await page.$eval('.yaku__new', (el) => getComputedStyle(el).color)) === 'rgb(255, 210, 74)',
        'NEW is in the yakuman gold');
  await shot('54-new-yaku.png');
  await byText('Record this hand');
  await page.waitForSelector('.confirm');
  const confirmed = await marked('.confirm__yaku');
  check(confirmed.length === 4 && confirmed.every(([, isNew]) => isNew),
        `the confirmation marks them too (got ${JSON.stringify(confirmed)})`);
  await byText('Record this hand');
  await page.waitForSelector('.table');
  // Won with now, in this match: the server does not count it yet, the match does.
  await scoreBeto();
  await new Promise((r) => setTimeout(r, 500));
  check(await page.$('.yaku__new') === null, 'a yaku won earlier in the match is no longer new');
  await byText('Edit the hand');
  await page.waitForSelector('.keyboard');
  await byText('Back');
  await page.waitForSelector('.winmenu');
  await byText('Cancel');
  await page.waitForSelector('.table');
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('Discard this match');
  await byText('Yes, throw it away');
  await page.waitForSelector('.home');

  // ==================== Tiktok Mahjong ====================

  // A wall of yaku beside the dora. The app draws it at random, so the draw
  // is pinned for the moment the match starts only: with Math.random at 0,
  // Riichi is the first yaku on the wall (and none of the ura is in HAND).
  await byText('New match');
  await page.waitForSelector('.setup');
  // Guests by names no player has: a player's name offers no guest seat.
  await seatGuests(['Kai', 'Lia', 'Mo', 'Noa']);
  await byText('Tiktok');
  check((await page.$eval('[aria-label="Game"] button[aria-pressed="true"]', (el) => el.textContent)) === 'Tiktok',
        'Tiktok is chosen at setup');
  await page.evaluate(() => { window.__random = Math.random; Math.random = () => 0; });
  await byText('Start match');
  await page.waitForSelector('.yakuwall');
  await page.evaluate(() => { Math.random = window.__random; });
  check((await page.$eval('.app__title--match', (el) => el.textContent)).startsWith('Tiktok · '),
        'the table says it is a Tiktok match');
  const wallCards = () => page.$$eval('.yakuwall__card', (els) => els.map((e) =>
    (e.classList.contains('yakuwall__card--up') ? e.textContent : '?')));
  check(JSON.stringify(await wallCards()) === JSON.stringify(['Riichi', '?', '?', '?', '?']),
        `the wall shows its first yaku, the rest face down (got ${JSON.stringify(await wallCards())})`);
  const wallBottom = await page.$eval('.yakuwall', (el) => el.getBoundingClientRect().bottom);
  check(wallBottom <= 844, `the wall fits under the table on a phone (bottom at ${wallBottom})`);
  check(await look() === 'tiktok', `a Tiktok table is pink-grey (got ${await look()})`);
  await shot('90-tiktok-table.png');

  // A kan reveals the next yaku, from the wall's own screen; a mistake goes back.
  await page.click('.yakuwall');
  await page.waitForSelector('.wallscreen');
  await byText('A kan: reveal the next yaku');
  check((await page.$$('.wallscreen__slot--up')).length === 2, 'a kan turns the next yaku over');
  await shot('91-tiktok-wall.png');
  await byText('Turn the last one back over');
  check((await page.$$('.wallscreen__slot--up')).length === 1, 'and one turned by mistake goes back');
  await byText('Back');
  await page.waitForSelector('.yakuwall');

  // East declares riichi and wins with HAND: Riichi is on the wall, so its
  // line is worth 3 -- riichi 3, menzen tsumo, pinfu, tanyao, sanshoku 2.
  await page.click('.seat--bottom .playerbox__main');
  await hold('.seat--bottom');
  await page.waitForSelector('.winmenu');
  await byText('Tsumo');
  await byText('Enter the hand and score it');
  await page.waitForSelector('.keyboard');
  for (const t of HAND) await page.click(`.keyboard [data-key="${t}"]`);
  await page.waitForFunction(() => !document.querySelector('.btn--primary')?.disabled, { timeout: 30_000 });
  await byText('Score hand');
  await page.waitForSelector('.score');
  const doraLine = await page.$eval('.score__yaku[data-dora]', (el) => ({
    text: el.textContent, kind: el.dataset.dora,
    color: getComputedStyle(el.querySelector('.score__han')).color,
  }));
  check(doraLine.kind === 'dora' && doraLine.text === 'RiichiDora3 han',
        `the revealed yaku is marked on its line, 2 han up (got ${JSON.stringify(doraLine)})`);
  check(doraLine.color === 'rgb(78, 205, 138)', `its han are in the dora green (got ${doraLine.color})`);
  const tiktokHan = await page.$eval('.score__hanfu', (el) => el.textContent);
  check(tiktokHan.startsWith('8 han'), `the total counts the 2 han (got ${tiktokHan})`);
  check((await page.$eval('.score__wall', (el) => el.textContent)).includes('Ura'),
        'after a riichi the score shows the ura yaku too');
  check(await page.$('.yaku__new') === null, 'a Tiktok win marks nothing NEW: it is never counted');
  await shot('92-tiktok-score.png');
  await byText('Record this hand');
  await page.waitForSelector('.confirm');
  check(await page.$('.confirm__yaku .yaku__dora') !== null, 'the confirmation marks it too');
  await byText('Record this hand');
  await page.waitForSelector('.table');
  check((await page.$$('.yakuwall__card--up')).length === 1, 'the next hand starts a wall of its own');

  await byText('Timeline');
  await page.waitForSelector('.timeline');
  const tlWall = await page.$eval('.timeline__wall', (el) => el.textContent);
  check(tlWall.includes('Riichi') && tlWall.includes('Ura'), `the timeline keeps the hand's wall (got ${tlWall})`);
  await shot('93-tiktok-timeline.png');
  await byText('Back');
  await page.waitForSelector('.table');

  // Never ranked: the end screen offers no MAKApoints, and history says Tiktok.
  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('End early');
  await page.waitForSelector('.confirm');
  await byText('End it now');
  await page.waitForSelector('.standings');
  check(await page.$('[aria-label="MAKApoints"]') === null, 'a Tiktok match cannot be made ranked');
  await shot('94-tiktok-end.png');
  await byText('Save and finish');
  await page.waitForSelector('.home');
  const tiktokRows = [...api.matches.values()].map((m) => m.rows).find((r) => r.match.tiktok);
  check(tiktokRows?.match.ranked === false && tiktokRows.hands[0]?.yakuDora === 'riichi',
        `the server gets the kind and the hand's wall (got ${JSON.stringify(tiktokRows?.hands[0])})`);
  await page.goto('http://localhost:5199/matches', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.history__item', { timeout: 10_000 });
  await byText('Tiktok');
  await page.waitForFunction(() => location.search === '?mp=t');
  const tiktokMetas = await page.$$eval('.history__meta', (els) => els.map((e) => e.textContent));
  check(tiktokMetas.length === 1 && tiktokMetas[0].includes('Tiktok'),
        `the Tiktok filter lists that match alone, labelled (got ${JSON.stringify(tiktokMetas)})`);
  // Out of the fake's store again, so the history checks further on see the
  // same matches they always have.
  api.matches.delete(tiktokRows.match.id);
  await page.goto('http://localhost:5199/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.home');

  // A new name can be added as a player from setup -- on the tap that says so.
  await byText('New match');
  await page.waitForSelector('.setup');
  await page.type('.setup__name', 'Eli');
  await byText('Add “Eli” as a new player');
  await page.waitForFunction(() => document.querySelector('.setup__chosen')?.textContent === 'Eli×',
    { timeout: 10_000 });
  check([...api.players.values()].some((p) => p.displayName === 'Eli') && api.players.size === 5,
        'setup adds a new player on the server and seats them');
  await byText('Back');
  await page.waitForSelector('.home');

  // Another phone's match in progress, offered on the home screen.
  const other = structuredClone(finished);
  other.match = { ...other.match, id: 'from-another-phone', status: 'in_progress',
                  endReason: null, endedAt: null, name: '' };
  other.matchPlayers = other.matchPlayers.map((p) => ({ ...p, placement: null, umaPoints: null }));
  api.matches.set('from-another-phone', { revision: 3, rows: other });
  await page.goto('http://localhost:5199/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.home__elsewhere', { timeout: 10_000 });
  await shot('51-elsewhere.png');
  await byText(other.matchPlayers
    .map((p) => p.guestName ?? api.players.get(p.playerId).displayName).join(', '));
  await page.waitForSelector('.table');
  await byText('Timeline');
  await page.waitForSelector('.timeline');
  check(JSON.stringify(await timelineRounds()) === JSON.stringify(['East 2', 'East 1']),
        `a match carried on from another phone arrives with its hands (got ${JSON.stringify(await timelineRounds())})`);
  await byText('Back');
  await page.waitForSelector('.table');
  const revisionBefore = api.matches.get('from-another-phone').revision;
  await new Promise((r) => setTimeout(r, 500));
  check(api.matches.get('from-another-phone').revision === revisionBefore,
        'carrying a match on does not re-send it unchanged');

  // ==================== routes ====================

  // Firefox fires popstate asynchronously; give the guard a moment to answer.
  const settle = () => new Promise((r) => setTimeout(r, 300));
  // A back gesture, as the phone makes it. Not `page.goBack()`: since Firefox
  // 161 that waits for the history to move and times out when the match's
  // guard (rightly) keeps it where it is.
  const back = () => page.evaluate(() => history.back());
  check(await at() === '/match', `the table is /match (got ${await at()})`);

  // A back gesture steps out of a read-only menu, as its Back button would...
  await byText('Timeline');
  await page.waitForSelector('.timeline');
  await back(); await settle();
  check(await page.$('.table') !== null && await at() === '/match',
        `a back gesture closes the timeline and stays on the table (at ${await at()})`);
  // ...and at the table it does nothing at all.
  await back(); await settle();
  check(await page.$('.table') !== null && await at() === '/match',
        `a back gesture at the table does not leave the match (at ${await at()})`);
  // A half-entered hand survives one too.
  await hold('.seat[data-seat="1"]');
  await page.waitForSelector('.winmenu');
  await back(); await settle();
  check(await page.$('.winmenu') !== null, 'a back gesture does not close the win menu');
  await byText('Cancel');
  await page.waitForSelector('.table');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.table');
  check(await at() === '/match', 'reloading /match comes back to the table');

  await byText('Manual');
  await page.waitForSelector('.manual');
  await byText('Back to the home screen');
  await page.waitForSelector('.home');
  check(await at() === '/', `leaving the match goes to / (got ${await at()})`);
  await back(); await settle();
  check(await page.$('.table') === null,
        'once left, the table is not one back gesture away');
  // Only opening the app at / goes back to a match in progress; a link to
  // anywhere else is followed.
  await page.goto('http://localhost:5199/players', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.players');
  check(await at() === '/players', `a link to /players opens it (got ${await at()})`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.players');
  check(true, 'reloading /players stays on the Players screen');
  // Opened from a link, its Back has nothing behind it, and goes home.
  await byText('Back');
  await page.waitForSelector('.home');
  check(await at() === '/', `Back from a linked screen goes home (got ${await at()})`);
  check(await page.$('.home__resume') !== null, 'and home offers the match back');

  await byText('Players');
  await page.waitForSelector('.players');
  check(await at() === '/players', `the Players button goes to /players (got ${await at()})`);
  await back(); await settle();
  await page.waitForSelector('.home');
  check(await at() === '/', 'a back gesture from Players goes home');

  await page.goto('http://localhost:5199/calculator', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.keyboard');
  check(true, 'a link to /calculator opens the calculator');
  // Let the scorer finish loading first: leaving mid-download aborts it, and
  // Firefox (161 on) reports that as a page error.
  // (The status line only says "Loading" for a complete hand, so watch the
  // engine's two files arrive instead.)
  await page.waitForFunction(() => {
    const done = performance.getEntriesByType('resource').map((e) => e.name);
    return ['swipl-web.data', 'swipl-web.wasm'].every((f) => done.some((n) => n.includes(f)));
  }, { timeout: 90_000 });
  await settle();

  await page.goto('http://localhost:5199/no/such/page', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.home');
  await settle();
  check(await at() === '/' && await page.$('.table') === null,
        `an unknown path goes home, not to the match (at ${await at()})`);

  // ==================== history ====================

  // Two finished matches with known contents, one of them with Beto registered.
  const beto = [...api.players.values()].find((p) => p.displayName === 'Beto');
  const seed = (id, name, maxLevel, startedAt, edit = (r) => r) => {
    const rows = structuredClone(finished);
    // Timed as if played that evening: a hand every 20 minutes, 1 h 12 min in all.
    const at = (minutes) => new Date(Date.parse(startedAt) + minutes * 60_000).toISOString();
    rows.match = { ...rows.match, id, name, maxLevel, startedAt, endedAt: at(72) };
    rows.hands = rows.hands.map((h, i) => ({ ...h, recordedAt: at(20 * (i + 1)) }));
    api.matches.set(id, { revision: 1, rows: edit(rows) });
  };
  // One casual, one ranked.
  seed('hist-kita', 'the kita one', 'haneman', '2026-09-10T20:00:00.000Z', (r) => {
    r.match.ranked = false;
    return r;
  });
  seed('hist-beto', 'with Beto', 'sinNombre', '2026-09-12T20:00:00.000Z', (r) => {
    r.matchPlayers[1] = { ...r.matchPlayers[1], playerId: beto.id, guestName: null };
    r.match.ranked = true;
    return r;
  });
  const listed = () => page.$$eval('.history__name', (els) => els.map((e) => e.textContent));
  const waitListed = (pred) => page.waitForFunction(pred, { timeout: 10_000 });

  await page.goto('http://localhost:5199/matches', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.history__item', { timeout: 10_000 });
  const all = await listed();
  check(all.indexOf('with Beto') >= 0 && all.indexOf('with Beto') < all.indexOf('the kita one'),
        `history lists finished matches, newest first (got ${JSON.stringify(all)})`);
  check(!all.includes(''), 'an unnamed match is labelled as such');
  const listedMeta = await page.evaluate(() => [...document.querySelectorAll('.history__item')]
    .find((el) => el.querySelector('.history__name').textContent === 'with Beto')
    .querySelector('.history__meta').textContent);
  check(listedMeta.includes('1 h 12 min'), `the list says how long a match took (got "${listedMeta}")`);
  const level = await page.$eval('.history__item[data-tier="haneman"] .history__level',
    (el) => el.textContent).catch(() => null);
  check(level === 'Haneman', `a match shows its best hand, themed (got ${level})`);
  const meta = await page.$eval('.history__meta', (el) => el.textContent);
  check(/\d{1,2}:\d{2}/.test(meta), `the history shows when a match started, to the minute (got "${meta}")`);
  await shot('60-history.png');

  // Filtering by a player puts it in the URL.
  const entriesBefore = await page.evaluate(() => history.length);
  await page.evaluate((name) => [...document.querySelectorAll('.history__chips .chip')]
    .find((c) => c.textContent === name).click(), 'Beto');
  await waitListed(() => ![...document.querySelectorAll('.history__name')]
    .some((e) => e.textContent === 'the kita one'));
  check(JSON.stringify(await listed()) === JSON.stringify(['with Beto']),
        `a player filter keeps only their matches (got ${JSON.stringify(await listed())})`);
  check((await page.evaluate(() => location.search)) === `?player=${beto.id}`,
        'the filter is in the URL');

  // Into a match and back again, to the same filtered list.
  await page.click('.history__item');
  await page.waitForSelector('.standings');
  check(await at() === '/matches/hist-beto', `a match has its own URL (got ${await at()})`);
  check((await page.$eval('.app__title', (el) => el.textContent)) === 'with Beto',
        'the review is titled with the match name');
  check((await page.$$('.standings__row')).length === 3, 'the review shows the standings');
  const nameLinks = await page.$$eval('.standings .playerlink', (els) => els.map((e) => e.getAttribute('href')));
  check(JSON.stringify(nameLinks) === JSON.stringify(['/players/beto']),
        `a registered player's name links to their page, a guest's does not (got ${JSON.stringify(nameLinks)})`);
  check(JSON.stringify(await timelineRounds()) === JSON.stringify(['East 1', 'East 2']),
        `the review reads East 1 first (got ${JSON.stringify(await timelineRounds())})`);
  check(await page.$('.review__hands .timeline__delta a') === null,
        'a hand box names its players in plain text, no links: the box itself opens the hand');
  check((await page.$$('.review__hands .standchart__series')).length === 3,
        'the review shows the standings chart above the hands');
  const reviewTimes = await page.$$eval('.review__hands .timeline__duration', (els) => els.map((e) => e.textContent));
  const reviewTook = await page.$eval('.endscreen__duration', (el) => el.textContent).catch(() => null);
  check(JSON.stringify(reviewTimes) === '["20 min","20 min"]' && reviewTook === '1 h 12 min',
        `the review times each hand and the match (got ${JSON.stringify(reviewTimes)}, ${reviewTook})`);
  await shot('61-review.png');
  // A hand opens from the review too, in the address, so the back gesture
  // closes it like Back.
  await page.click('.review__hands .timeline__hand--open');
  await page.waitForSelector('.handreview .score__points');
  check((await page.evaluate(() => location.search)).startsWith('?hand='),
        `the open hand is in the address (got ${await page.evaluate(() => location.search)})`);
  await page.goBack();
  await page.waitForFunction(() => !document.querySelector('.handreview'));
  check(await at() === '/matches/hist-beto', `going back closes the hand, not the match (got ${await at()})`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.standings', { timeout: 10_000 });
  check(true, 'a match review survives a reload');
  await byText('Back');
  await page.waitForSelector('.history__item');
  check((await page.evaluate(() => location.search)) === `?player=${beto.id}`
        && JSON.stringify(await listed()) === JSON.stringify(['with Beto']),
        'Back returns to the list as it was filtered');

  await byText('Clear filters');
  await page.select('select[aria-label="Best hand"]', '2');
  await waitListed(() => ![...document.querySelectorAll('.history__name')]
    .some((e) => e.textContent === 'with Beto'));
  check(JSON.stringify(await listed()) === JSON.stringify(['the kita one']),
        `haneman or better keeps the haneman match (got ${JSON.stringify(await listed())})`);
  await page.select('select[aria-label="Yaku"]', 'chiitoitsu');
  await page.waitForFunction(() => document.querySelector('.home__hint')?.textContent
    .includes('No finished match fits'), { timeout: 10_000 });
  check(true, 'a filter with no match says so');
  await byText('Clear filters');
  await page.type('.history__search', 'KITA');
  await waitListed(() => {
    const n = [...document.querySelectorAll('.history__name')].map((e) => e.textContent);
    return n.length === 1 && n[0] === 'the kita one';
  });
  check(true, 'searching finds a match by name, ignoring case');
  await byText('Clear filters');
  await byText('Sanma');
  await waitListed(() => document.querySelectorAll('.history__item').length > 0);
  check((await page.evaluate(() => location.search)) === '?players=3', 'sanma only is in the URL too');
  await byText('Clear filters');
  await byText('Casual');
  await page.waitForFunction(() => location.search === '?mp=0');
  await new Promise((r) => setTimeout(r, 300));
  const funMetas = await page.$$eval('.history__meta', (els) => els.map((e) => e.textContent));
  check(funMetas.length > 0 && funMetas.every((m) => !m.includes('Ranked')),
        `the list filters to casual matches (got ${JSON.stringify(funMetas)})`);
  await byText('Ranked');
  await page.waitForFunction(() => location.search === '?mp=1');
  await new Promise((r) => setTimeout(r, 300));
  const mpMetas = await page.$$eval('.history__meta', (els) => els.map((e) => e.textContent));
  check(mpMetas.length > 0 && mpMetas.every((m) => m.includes('Ranked')),
        `and to ranked ones (got ${JSON.stringify(mpMetas)})`);
  // Filters replace the history entry, so Back leaves the list rather than
  // stepping back through every filter. (Two entries were added by the
  // review: the match, and the hand opened in it, both still ahead.)
  check(await page.evaluate(() => history.length) === entriesBefore + 2,
        `changing filters adds no history entries (got ${await page.evaluate(() => history.length)}, from ${entriesBefore})`);

  await page.goto('http://localhost:5199/matches/no-such-match', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.home__hint')?.textContent
    .includes('no such match'), { timeout: 10_000 });
  check(true, 'an unknown match says so');
  await byText('Back');
  await page.waitForSelector('.history__filters');
  check(await at() === '/matches', `Back from a linked match goes to the list (got ${await at()})`);

  // --- a match played without the tracker, entered afterwards ---
  await page.click('.history__enter');
  await page.waitForSelector('.setup');
  check(await at() === '/matches/add', `the list leads to entering a played match (at ${await at()})`);
  check(!(await page.$('.setup__shuffles')) && !(await page.$('.setup__layout')),
        'a played match has no dealer to choose and no table to lay out');
  await seatGuests(['Fede', 'Gabi', 'Hugo', 'Iris']);
  const finalInputs = await page.$$('.setup__final');
  check(finalInputs.length === 4, `each seat takes a final score (got ${finalInputs.length})`);
  for (const [i, v] of ['41000', '30000', '21000', '9000'].entries()) await finalInputs[i].type(v);
  const saveEntered = () => page.$eval('.app__footer .btn--primary', (b) => ({ text: b.textContent, disabled: b.disabled }));
  const sumWarn = await page.$eval('.setup__warn', (e) => e.textContent);
  check(sumWarn.includes('101,000') && sumWarn.includes('100,000') && (await saveEntered()).disabled,
        `scores that do not add up are refused (got "${sumWarn}")`);
  await finalInputs[3].focus();
  await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
  await finalInputs[3].type('8,000');
  await page.waitForSelector('.endscreen .standings');
  const enteredStandings = await page.$$eval('.standings__row', (els) => els.map((e) =>
    `${e.querySelector('.standings__place').textContent} ${e.querySelector('.standings__name').textContent}`));
  check(JSON.stringify(enteredStandings) === JSON.stringify(['1st 東Fede', '2nd 南Gabi', '3rd 西Hugo', '4th 北Iris']),
        `the result is worked out before saving (got ${JSON.stringify(enteredStandings)})`);
  check(await page.$eval('.endscreen__meta', (e) => e.textContent) === 'Entered after it was played',
        'with no hands, rounds or duration to show');
  await page.type('input[placeholder="e.g. the one at the club"]', 'at the club');
  // No default here either: an entered match is saved only once it is said
  // whether it was ranked.
  check((await groupState('MAKApoints')).every(([, , pressed]) => pressed === 'false')
        && (await saveEntered()).disabled === true,
        'an entered match has no Ranked/Casual chosen, and cannot be saved until it has');
  await byText('Ranked');
  await shot('55-entered-form.png', { fullPage: true });
  check(JSON.stringify(await saveEntered()) === JSON.stringify({ text: 'Save match', disabled: false }),
        'and can be saved once it adds up');
  await byText('Save match');
  await waitListed(() => [...document.querySelectorAll('.history__name')].some((e) => e.textContent === 'at the club'));
  check(await at() === '/matches', `saving goes back to the list (at ${await at()})`);
  const entered = [...api.matches.values()].find((m) => m.rows.match.name === 'at the club').rows;
  check(entered.match.imported === true && entered.match.status === 'finished' && entered.hands.length === 0
        && entered.match.endedAt === null && entered.match.ranked === true
        && JSON.stringify(entered.matchPlayers.map((p) => [p.finalScore, p.placement]))
          === JSON.stringify([[41000, 1], [30000, 2], [21000, 3], [8000, 4]]),
        `the server gets a finished, hand-less match with its places (got ${JSON.stringify(entered.match)})`);
  const enteredMeta = await page.$$eval('.history__item', (els) => els
    .find((e) => e.querySelector('.history__name').textContent === 'at the club')
    .querySelector('.history__meta').textContent);
  check(enteredMeta.includes('Entered afterwards') && !enteredMeta.includes('hand'),
        `its card says it was entered, not how many hands (got "${enteredMeta}")`);
  const enteredCard = await page.$$eval('.history__item', (els) => {
    const card = els.find((e) => e.querySelector('.history__name').textContent === 'at the club');
    return { tier: card.dataset.tier, badge: card.querySelector('.history__level')?.textContent };
  });
  check(enteredCard.tier === 'manual' && enteredCard.badge === 'Manual',
        `and is marked Manual in red where a limit hand would go (got ${JSON.stringify(enteredCard)})`);
  await shot('55b-entered-card.png');
  await page.$$eval('.history__item', (els) => els
    .find((e) => e.querySelector('.history__name').textContent === 'at the club').click());
  await page.waitForSelector('.review');
  const enteredNote = await page.$eval('.review__hands .timeline__empty', (e) => e.textContent);
  check(enteredNote.includes('only the final scores') && !(await page.$('.standchart')),
        `its review has no timeline or chart (got "${enteredNote}")`);
  await shot('56-entered-review.png', { fullPage: true });
  await byText('Back');
  await page.waitForSelector('.history__filters');

  // Locked after the gate (the PIN changed, say), the history asks for it
  // itself rather than showing nothing.
  api.unlocked = false;
  await byText('Back');
  await byText('History');
  await page.waitForSelector('.history .sync__pin', { timeout: 10_000 });
  check(!(await page.$('.gate')), 'a server locked since the gate asks for the PIN on the history');
  await page.type('.sync__input', api.pin);
  await byText('Unlock');
  await page.waitForSelector('.history__item', { timeout: 10_000 });
  check(true, 'and the list appears once it is in');

  // ==================== player profiles ====================

  // The Players screen is a ranking by MAKApoints: Beto has some, nobody else.
  const betoPlayer = [...api.players.values()].find((p) => p.displayName === 'Beto');
  Object.assign(betoPlayer, { mpPoints: 12500, mpMatches: 1 });
  await page.goto('http://localhost:5199/players', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('a.players__card');
  const ranking = await page.$$eval('.players__row', (els) => els.map((e) => ({
    rank: e.dataset.rank ?? null,
    name: e.querySelector('.players__name')?.textContent,
    mp: e.querySelector('.players__mp')?.textContent,
  })));
  check(ranking[0]?.name === 'Beto' && ranking[0]?.rank === '1' && ranking[0]?.mp === '+12.5MP'
        && ranking.slice(1).every((r) => r.rank === null),
        `players are ranked by MAKApoints, the rest unranked (got ${JSON.stringify(ranking)})`);
  await shot('53-ranking.png');
  await page.evaluate(() => [...document.querySelectorAll('a.players__card')]
    .find((a) => a.querySelector('.players__name').textContent.trim() === 'Beto').click());
  await page.waitForSelector('.profile', { timeout: 10_000 });
  await page.waitForSelector('.linechart', { timeout: 10_000 });
  check(await at() === '/players/beto', `a name on the Players screen opens their page (got ${await at()})`);
  check((await page.evaluate(() => location.search)) === '?players=3',
        'a player with only sanma behind them opens on sanma');
  check((await page.$eval('.app__title', (el) => el.textContent)) === 'Beto', 'the page is titled with the name');
  const tiles = await page.$$eval('.stat__label', (els) => els.map((e) => e.textContent));
  check(['Win rate', 'Tsumo rate', 'Deal-in rate', 'Riichi rate', 'Average place', 'Average win']
    .every((t) => tiles.includes(t)), `the rates are there (got ${JSON.stringify(tiles)})`);
  check(!tiles.includes('Uma'), 'the uma tile is gone');
  await page.waitForSelector('.stat--wide .rankbadge', { timeout: 10_000 });
  const mpTile = await page.$eval('.stat--wide', (el) => ({
    label: el.querySelector('.stat__label').textContent,
    rank: el.querySelector('.rankbadge').dataset.rank,
  }));
  check(mpTile.label === 'MAKApoints' && mpTile.rank === '1',
        `MAKApoints spans the row with the ranking's badge (got ${JSON.stringify(mpTile)})`);
  const avgWin = await page.evaluate(() => [...document.querySelectorAll('.stat')]
    .find((s) => s.querySelector('.stat__label').textContent === 'Average win')
    .querySelector('.stat__value').textContent);
  check(avgWin === '6,450', `25,800 over 4 wins averages 6,450 (got ${avgWin})`);
  const winRate = await page.evaluate(() => [...document.querySelectorAll('.stat')]
    .find((s) => s.querySelector('.stat__label').textContent === 'Win rate')
    .querySelector('.stat__value').textContent);
  check(winRate === '20%', `4 wins in 20 hands is a 20% win rate (got ${winRate})`);
  const avgPlaceDetail = await page.evaluate(() => [...document.querySelectorAll('.stat')]
    .find((s) => s.querySelector('.stat__label').textContent === 'Average place')
    .querySelector('.stat__detail')?.textContent);
  check(/^across \d+ games?$/.test(avgPlaceDetail ?? ''),
        `the average place says how many games it is over (got ${avgPlaceDetail})`);
  const placeRows = await page.$$eval('.profile__section:first-of-type .donut__label',
    (els) => els.map((e) => e.textContent));
  check(JSON.stringify(placeRows) === JSON.stringify(['1st', '2nd', '3rd']),
        `sanma placements have three slices (got ${JSON.stringify(placeRows)})`);
  const bars = await page.$$eval('.bars__name', (els) => els.map((e) => e.textContent));
  check(JSON.stringify(bars) === JSON.stringify(['Riichi', 'Tanyao', 'Pinfu']),
        `the yaku leave dora out (got ${JSON.stringify(bars)})`);
  check(await page.$('.endscreen__best .handsummary') !== null, 'the best hand shows its tiles');
  check(await page.$('.endscreen__best .blaze > canvas.flames + [data-burns]') !== null,
        'a limit best hand burns, as on the score screen');
  check(await page.$('.profile__open') === null && await page.$('button.endscreen__best--link') !== null,
        'the best hand box is itself a button');
  await page.click('button.endscreen__best--link');
  await page.waitForSelector('.handreview .score__points', { timeout: 10_000 });
  check((await page.$$('.handreview .score')).length === 1, 'tapping the best hand opens that one win');
  await byText('Open the match');
  await page.waitForSelector('.standings', { timeout: 10_000 });
  check((await at()).startsWith('/matches/'), `and from there its match (got ${await at()})`);
  await page.goBack();
  await page.waitForSelector('.handreview', { timeout: 10_000 });
  await page.goBack();
  await page.waitForFunction(() => !document.querySelector('.handreview'));
  await page.waitForSelector('button.endscreen__best--link', { timeout: 10_000 });
  const fills = await page.$$eval('.donut__slice', (els) => els.map((e) => getComputedStyle(e).fill));
  check(fills.includes('rgb(255, 210, 74)') && fills.includes('rgb(180, 122, 232)') && fills.includes('rgb(255, 107, 107)'),
        `win method is gold, purple and red (got ${JSON.stringify(fills)})`);
  const placeSwatches = await page.$$eval('.profile__section:first-of-type .donut__swatch',
    (els) => els.map((e) => getComputedStyle(e).backgroundColor));
  check(JSON.stringify(placeSwatches) === JSON.stringify(['rgb(255, 210, 74)', 'rgb(211, 218, 229)', 'rgb(205, 140, 79)']),
        `places are gold, silver and bronze (got ${JSON.stringify(placeSwatches)})`);
  const histo = await page.$$eval('.histogram__col', (els) => els.map((c) => ({
    label: c.querySelector('.histogram__label').textContent,
    // No number on the bar; it is in the tooltip, and in the accessible name.
    count: /: (\d+) \(/.exec(c.getAttribute('aria-label'))?.[1] === '0' ? '' : /: (\d+) \(/.exec(c.getAttribute('aria-label'))?.[1],
    fill: c.querySelector('.histogram__bar') && getComputedStyle(c.querySelector('.histogram__bar')).backgroundColor,
  })));
  check(histo.length === 12, `the value histogram always has twelve bars (got ${histo.length})`);
  const bar = (label) => histo.find((h) => h.label === label);
  check(bar('1k')?.count === '2' && bar('1k')?.fill === 'rgb(74, 158, 255)'
        && bar('Man')?.fill === 'rgb(78, 205, 138)' && bar('Hane')?.fill === 'rgb(180, 122, 232)'
        && bar('Yaku')?.fill === null,
        `bars are counted and coloured by limit (got ${JSON.stringify(histo.filter((h) => h.count))})`);
  check(await page.$('.histogram__count') === null, 'no counts printed over the bars');
  const oneK = histo.findIndex((h) => h.label === '1k') + 1;
  await page.hover(`.histogram__col:nth-child(${oneK})`);
  const histoTip = await page.$eval('.histogram__tipcount', (el) => el.textContent).catch(() => null);
  check(histoTip === '2 (50.0%)', `a bar's tooltip gives its count and share (got ${histoTip})`);
  await shot('72-histogram-tip.png');
  await page.click('.profile__notyet summary');
  const notYet = await page.$$eval('.profile__notyetlist li', (els) => els.map((e) => e.textContent));
  check(notYet.length > 10 && !notYet.includes('Riichi') && !notYet.includes('Tanyao') && !notYet.includes('Dora'),
        `the yaku still to come leave out what was won, and dora (${notYet.length} listed)`);
  // Over both kinds of match, so sanma's page still lists what only four can make.
  check(notYet.includes('Sanshoku Doujun'), 'the yaku still to come are the same on the sanma tab');
  const listTime = await page.$eval('.profile__matchdate', (el) => el.textContent);
  check(/\d{1,2}:\d{2}/.test(listTime), `a match is dated to the minute (got "${listTime}")`);
  await shot('70-profile.png', { fullPage: true });
  await page.hover('.linechart__point');
  await page.waitForSelector('.linechart__tip');
  check((await page.$eval('.linechart__tipname', (el) => el.textContent)) === 'with Beto',
        'hovering a placement names its match');
  const tipTable = await page.$$eval('.linechart__tipseat', (els) => els.map((e) => ({
    place: e.querySelector('.linechart__tipplace').textContent,
    who: e.querySelector('.linechart__tipwho').textContent,
    me: e.classList.contains('linechart__tipseat--me'),
  })));
  check(tipTable.length === 3 && tipTable[0].place === '1st'
        && tipTable.filter((s) => s.me).map((s) => s.who).join() === 'Beto',
        `the tooltip lists the whole table by place, Beto in bold (got ${JSON.stringify(tipTable)})`);
  await shot('71-placement-tip.png');
  await page.click('.linechart__point');
  await page.waitForSelector('.standings', { timeout: 10_000 });
  check(await at() === '/matches/hist-beto', `a placement opens its match (got ${await at()})`);
  await back(); await settle();
  await page.waitForSelector('.profile');
  check((await page.evaluate(() => location.search)) === '?players=3', 'Back returns to the sanma page');

  await byText('Four players');
  await page.waitForFunction(() => document.querySelector('.home__hint')?.textContent
    .includes('No finished matches yet'), { timeout: 10_000 });
  check((await page.evaluate(() => location.search)) === '?players=4',
        'choosing four-player sticks, and is written out so the sanma redirect cannot undo it');
  await page.goto('http://localhost:5199/players/nobody', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.home__hint')?.textContent
    .includes('no such player'), { timeout: 10_000 });
  check(true, 'an unknown player says so');

  // ==================== desktop, and narrow ====================

  const box = (sel) => page.$eval(sel, (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
  const fitsWidth = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  await page.setViewport({ width: 1280, height: 900 });
  await page.goto('http://localhost:5199/matches', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.history__item', { timeout: 10_000 });
  const filtersBox = await box('.history__filters');
  const listBox = await box('.history__list');
  check(filtersBox.right <= listBox.left && Math.abs(filtersBox.top - listBox.top) < 40,
        'on a wide screen the filters sit beside the matches');
  const cards = await page.$$eval('.history__item', (els) => els.map((e) => e.getBoundingClientRect().top));
  check(cards.length >= 2 && cards[0] === cards[1], 'and the matches are laid out two across');
  check(await fitsWidth(), 'the wide history does not scroll sideways');
  await shot('80-desktop-history.png');

  await page.goto('http://localhost:5199/matches/hist-beto', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.standings', { timeout: 10_000 });
  const outcomeBox = await box('.review__outcome');
  const handsBox = await box('.review__hands');
  check(outcomeBox.right <= handsBox.left, 'a wide review puts the outcome beside the hands');
  check(await fitsWidth(), 'the wide review does not scroll sideways');
  await shot('81-desktop-review.png');

  await page.goto('http://localhost:5199/players/beto?players=3', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.linechart', { timeout: 10_000 });
  const tileTops = await page.$$eval('.stat', (els) => els.map((e) => e.getBoundingClientRect().top));
  check(tileTops.length === 7 && new Set(tileTops).size === 3,
        `a wide profile has MAKApoints on a row of its own, then two rows of three (got ${JSON.stringify(tileTops)})`);
  const sections = await page.$$eval('.profile__grid > .profile__section',
    (els) => els.map((e) => e.getBoundingClientRect().left));
  check(new Set(sections).size === 2, 'and its sections in two columns');
  check(await fitsWidth(), 'the wide profile does not scroll sideways');
  await shot('82-desktop-profile.png', { fullPage: true });

  // The table stays a phone-width column even on a wide screen.
  const tableWidth = await page.evaluate(() => {
    const app = document.createElement('div');
    app.className = 'app app--table';
    document.body.append(app);
    const w = app.getBoundingClientRect().width;
    app.remove();
    return w;
  });
  check(tableWidth <= 560, `the table keeps its phone width on a wide screen (got ${tableWidth}px)`);

  await page.setViewport({ width: 360, height: 740 });
  for (const path of ['/matches', '/matches/hist-beto', '/players/beto?players=3']) {
    await page.goto(`http://localhost:5199${path}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.history__item, .standings, .linechart', { timeout: 10_000 });
    check(await fitsWidth(), `${path} fits a 360px phone`);
  }
  await page.setViewport({ width: 390, height: 844 });

  console.log(failed ? '\nBROWSER TEST FAILED' : '\nBROWSER TEST PASSED');
} catch (err) {
  failed = true;
  console.error('\nBROWSER TEST ERRORED:', err.message);
  // What the screen looked like when it gave up, which is usually the answer.
  if (SHOT_DIR && lastPage) {
    await lastPage.screenshot({ path: join(SHOT_DIR, '99-errored.png') }).catch(() => {});
  }
} finally {
  await browser?.close();
  await server.close();
  if (profileDir) rmSync(profileDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
