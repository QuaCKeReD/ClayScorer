/* Builds the phone screenshots used by docs/USER_GUIDE.md (docs/guide/*.png).
 * Drives a throwaway app container (see generate-docs.sh) with fictitious sample data,
 * emulating an iPhone 13. Regenerate whenever the UI shown in the guide changes.
 */
const { chromium, devices } = require('playwright');
const fs = require('fs');

const B = process.env.BASE_URL || 'http://cstest-app:8080';
const OUT = process.env.OUT_DIR || '/out/guide';
const ADMIN_USER = process.env.ADMIN_USERNAME || 'examples';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || 'examples-not-used';
fs.mkdirSync(OUT, { recursive: true });

const SQUAD = [
  { name: 'J. Carter', cpsa: '104233', class: 'AA', gun: 'Over-and-under 12g', cartridges: '28 g No. 7½' },
  { name: 'S. Patel', cpsa: '118902', class: 'A', gun: 'Sporter 30"' },
  { name: 'R. Hughes', cpsa: '097751', class: 'B' },
];

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  // Answer "OK" to the app's confirm() prompts (e.g. "Start a new round?").
  p.on('dialog', d => d.accept());
  // Scroll so `sel` sits just below the sticky header + stand bar.
  const scrollTo = (sel, offset = 140) => p.evaluate(({ sel, offset }) => {
    const e = document.querySelector(sel); window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - offset);
  }, { sel, offset });
  const shot = async (name, opts = {}) => { await p.waitForTimeout(250); await p.screenshot({ path: `${OUT}/${name}.png`, ...opts }); console.log('  ', name); };
  const el = async (sel, name) => { await p.waitForTimeout(250); await p.locator(sel).first().screenshot({ path: `${OUT}/${name}.png` }); console.log('  ', name); };
  const fresh = async (page) => { await p.goto(`${B}/${page}`); await p.evaluate(() => localStorage.clear()); await p.reload(); await p.waitForTimeout(900); };
  const fillRound = (ground, event, date) => p.evaluate(({ ground, event, date, SQUAD }) => {
    commitField('ground', ground); commitField('event', event); commitField('date', date);
    const st = () => JSON.parse(localStorage.getItem(window.DISCIPLINE.storageKey));
    while (st().shooters.length < SQUAD.length) addShooter();
    SQUAD.forEach((s, i) => { updateShooter(i, 'name', s.name); updateShooter(i, 'cpsa', s.cpsa); updateShooter(i, 'class', s.class); updateShooter(i, 'gun', s.gun || ''); updateShooter(i, 'cartridges', s.cartridges || ''); });
  }, { ground, event, date, SQUAD });
  const scoreStand = (standId, patterns) => p.evaluate(({ standId, patterns }) => {
    const sh = JSON.parse(localStorage.getItem(window.DISCIPLINE.storageKey)).shooters;
    // H = hit, M = miss, 2 = 2nd-barrel kill (DTL), . = not shot
    patterns.forEach((pat, k) => { [...pat].forEach((c, i) => { if (c !== '.') toggleHit(sh[k].id, standId, i, c === '2' ? 2 : c === 'H'); }); });
  }, { standId, patterns });

  // 1. Landing page
  await fresh('index.html');
  await shot('home');

  // 2. Round setup (English Sporting)
  await fresh('sporting.html');
  await fillRound('Example Shooting Ground', 'Club Sporting', '2026-11-08');
  await p.evaluate(() => { document.getElementById('setup-panel').open = true; window.scrollTo(0, 0); });
  await shot('setup');

  // 2b. Regular shooters: save two via the star, then the picker and the manager
  await p.evaluate(() => { saveShooterAsRegular(0); saveShooterAsRegular(1); document.getElementById('toast').className = 'toast hidden'; });
  await scrollTo('#regular-picker', 200);
  await shot('regulars-squad');
  await p.evaluate(() => { document.getElementById('toast').className = 'toast hidden'; toggleSquadOrder(); });
  await scrollTo('#squad-order-help', 200);
  await shot('squad-order');
  await p.evaluate(() => toggleSquadOrder());
  await scrollTo('#regular-picker', 200);
  await p.locator('button:has-text("Regulars")').click();
  await shot('regulars-manager');
  await p.evaluate(() => closeRegulars());

  // 3. Scoring a stand: pairs, +1, Shooting / First up
  await p.evaluate(() => { setExtraClay(); });
  await scoreStand(1, ['HHMHHHM', 'HM.', '']);
  await p.evaluate(() => { document.getElementById('clay-meta-panel').open = false; });
  await scrollTo('#scoring-controls', 130);
  await shot('scoring');

  // 3b. "Last pair" alert: stand 2 with the first-up shooter on their final pair
  await p.evaluate(() => nav(1));
  await scoreStand(2, ['', 'HHMH']);   // order rotates: S. Patel is first up on stand 2
  await p.waitForTimeout(1200);         // let the app's own smooth scroll to the shooter finish first
  await scrollTo('#scoring-area', 150);
  await el('#scoring-area > div', 'last-pair');
  await p.evaluate(() => nav(-1));

  // 4. Clay presentation section + dialog
  await p.evaluate(() => {
    document.getElementById('clay-meta-panel').open = true;
    toggleClayMeta(0, 'presentation', 'Crosser'); toggleClayMeta(0, 'direction', 'LR'); toggleClayMeta(0, 'distance', '20-30'); toggleClayMeta(0, 'clayFace', 'Belly');
    toggleClayMeta(1, 'presentation', 'Teal'); toggleClayMeta(1, 'direction', 'Away'); toggleClayMeta(1, 'travelling', 'Up');
  });
  await p.evaluate(() => { updatePresentationText('Left to right crosser at 25 m, then a teal going away. Extra: rabbit right to left', true); nav(1); nav(-1); });
  await scrollTo('#scoring-card', 130);
  await shot('clay-presentation');
  await p.locator('[data-clay-meta-control][data-clay-idx="0"] summary').click();
  await shot('clay-dialog');
  await p.evaluate(() => closeClayMeta());
  await p.locator('#presentation-text-btn').click();
  await p.waitForSelector('#clay-text-review');
  await shot('clay-text-review');
  await p.evaluate(() => closeClayTextReview());

  // 5. History (needs a couple of named rounds)
  await p.evaluate(() => { newRound(); });
  await p.waitForTimeout(300);
  await fillRound('Hillside Ground', 'Winter League', '2026-10-25');
  await scoreStand(1, ['HHMHHH', 'HHHHMM', 'MHHHHH']);
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.locator('#history-menu-btn').click();
  await shot('history');
  await p.evaluate(() => closeHeaderMenus());

  // 6. Export menu + in-app scorecard
  await p.locator('#export-menu-btn').click();
  await shot('export-menu');
  await p.locator('button:has-text("Show scorecard")').click();
  await p.waitForSelector('#scorecard-viewer-body img', { timeout: 20000 });
  await shot('scorecard-viewer');
  await p.evaluate(() => closeScorecard());
  await p.locator('#export-menu-btn').click();
  await p.locator('button:has-text("Show PDF")').click();
  await p.waitForSelector('#scorecard-viewer-body img', { timeout: 30000 });
  await shot('pdf-viewer');
  await p.evaluate(() => closeScorecard());

  // 6b. Presentation: fill in the rest of the round, then the title picker and the slideshow
  await p.evaluate(() => {
    let seed = 99; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const rates = [0.85, 0.72, 0.6];
    const s = JSON.parse(localStorage.getItem(window.DISCIPLINE.storageKey));
    s.stands.forEach(st => s.shooters.forEach((sh, k) => {
      const total = st.targets + (st.extraClay ? 1 : 0);
      for (let i = 0; i < total; i++) {
        const cur = s.hits?.[sh.id]?.[st.id]?.[i];
        if (cur !== true && cur !== false) toggleHit(sh.id, st.id, i, rnd() < rates[k % rates.length]);
      }
    }));
    window.scrollTo(0, 0);
  });
  await p.locator('#export-menu-btn').click();
  await p.locator('button:has-text("Presentation")').click();
  await shot('presentation-picker');
  await p.locator('#deck-picker button[data-act="view"]').click();
  await p.setViewportSize({ width: 844, height: 390 });
  await p.waitForTimeout(400);
  await shot('presentation-viewer');
  // Slide 4 = stand by stand (no milestones slide: every stand here has 6 or fewer clays)
  for (let i = 0; i < 3; i++) await p.locator('#deck-viewer button[data-act="next"]').click();
  await shot('presentation-slide');
  await p.locator('#deck-viewer button[data-act="close"]').click();
  await p.setViewportSize(devices['iPhone 13'].viewport);

  // 6c. Weather: a typed entry (no network needed), then the notes section
  await p.evaluate(() => ClayScorerWeatherHost.set({ entries: [{ id: 'w1', time: '10:15', conditions: 'Partly cloudy', tempC: 11, windMph: 9, windDir: 'SW', gustMph: 16, source: 'manual' }], place: { name: 'Example, England, GB', lat: 52.6, lon: -2.2 } }));
  await scrollTo('#weather-section', 160);
  await p.locator('#weather-section button:has-text("+ Add weather")').click();
  await p.locator('#weather-dialog [data-wx-f="time"]').fill('14:30');
  await p.locator('#weather-dialog [data-wx-f="conditions"]').selectOption('Showers');
  for (const [f, v] of [['tempC', '9'], ['windMph', '14'], ['gustMph', '24']]) { await p.locator(`#weather-dialog [data-wx-f="${f}"]`).fill(v); await p.locator(`#weather-dialog [data-wx-f="${f}"]`).dispatchEvent('change'); }
  await p.locator('#weather-dialog [data-wx-f="windDir"]').selectOption('W');
  await shot('weather-dialog');
  await p.locator('#weather-dialog [data-wx="save"]').click();
  await scrollTo('#weather-section', 160);
  await shot('weather-section');

  // 7. Locked round
  await p.evaluate(() => { toggleLock(); });
  await scrollTo('#lock-banner', 130);
  await shot('locked');
  await p.evaluate(() => { toggleLock(); });

  // 8. Sportrap: rounds, stand per shooter, presentations panel
  await fresh('sportrap.html');
  await fillRound('Example Shooting Ground', 'Club Sportrap', '2026-11-08');
  await p.evaluate(() => {
    toggleClayMeta(0, 'presentation', 'Crosser'); toggleClayMeta(0, 'direction', 'RL');
    toggleClayMeta(1, 'presentation', 'Rabbit'); toggleClayMeta(1, 'direction', 'LR');
    [1, 2, 3, 4, 5].forEach((v, i) => updateStandShotPresentation(1, i, v));
  });
  await scoreStand(1, ['HHM..', 'H....', '']);
  await scrollTo('#scoring-card', 130);
  await shot('sportrap');
  // Course setup auto-collapses once scoring starts; open it for its own shots.
  await p.evaluate(() => { setStandMenu(1, 'A, B+C, D&E'); document.getElementById('course-panel').open = true; });
  await scrollTo('#course-panel', 70);
  await shot('sportrap-presentations');
  await p.evaluate(() => { setStandMenu(2, 'E, A+B, C&D'); pickCourseStand(1); document.getElementById('course-panel').open = true; });
  await scrollTo('#stand-shot-controls', 330);
  await shot('stand-setup');

  // 9. English Skeet: labels + option target
  await fresh('skeet.html');
  await fillRound('Example Shooting Ground', 'Skeet Monthly', '2026-11-08');
  await scoreStand(1, ['HM.', 'HH', '']);
  await scrollTo('#option-status', 130);
  await shot('skeet');

  // 9b. Olympic Skeet: station 4 doubles as "4D"
  await fresh('osk.html');
  await fillRound('Example Shooting Ground', 'Olympic Skeet Practice', '2026-11-08');
  await scoreStand(1, ['HHH', 'HM', '']);
  await scrollTo('#stand-nav-wrap', 70);
  await shot('osk');

  // 9c. Down The Line: pegs, 1st / 2nd barrel, points; the squad takes one target each in turn
  await fresh('dtl.html');
  await fillRound('Example Shooting Ground', 'DTL Club Shoot', '2026-11-08');
  await scoreStand(1, ['H2', 'HM', 'H']);
  await scrollTo('.shooting-row', 300);
  await shot('dtl');

  // 10. Sign-in panel (signed out)
  await fresh('sporting.html');
  await p.locator('#cloud-menu-btn').click();
  await shot('sign-in');
  await p.evaluate(() => closeHeaderMenus());

  // 11. Account & users page (signed in as the throwaway admin)
  await p.evaluate(async ({ u, pw }) => {
    await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ClayScorer': '1' }, body: JSON.stringify({ username: u, password: pw }) });
  }, { u: ADMIN_USER, pw: ADMIN_PASS });
  await p.goto(`${B}/users.html`); await p.waitForTimeout(1200);
  await shot('account', { fullPage: true });

  // 12. Import scorecard photos (the docs container runs the reader in mock mode: made-up cards, no API call)
  const cardPng = async (name, marks) => {
    const q = await ctx.newPage();
    await q.setViewportSize({ width: 330, height: 330 });
    await q.setContent(`<meta name="viewport" content="width=device-width"><body style="margin:0;background:#e7e2d3;font:12px sans-serif"><div style="margin:12px;padding:10px;background:#fffdf5;border:2px solid #555;transform:rotate(-2deg)">
      <div style="font-weight:bold;border-bottom:1px solid #555;margin-bottom:8px">SCORECARD &nbsp; Name: <span style="font-family:cursive">${name}</span></div>
      ${marks.map((m, i) => `<div style="display:flex;gap:6px;margin:4px 0"><b style="width:48px">Stand ${i + 1}</b>${[...m].map(c => `<span style="width:18px;height:18px;border:1px solid #777;text-align:center;font-family:cursive;font-size:14px">${c === 'H' ? '/' : 'O'}</span>`).join('')}</div>`).join('')}
    </div></body>`);
    const buf = await q.screenshot(); await q.close(); return buf;
  };
  await p.evaluate(async () => {
    await fetch('/api/regulars', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-ClayScorer': '1' }, body: JSON.stringify({ updatedAt: Date.now(), regulars: [
      { id: 'g1', name: 'Jo Carter', cpsa: '104233', class: 'AA' }, { id: 'g2', name: 'Sam Patel', cpsa: '118902', class: 'A' } ] }) });
  });
  await p.goto(`${B}/import.html?discipline=sporting`); await p.waitForTimeout(1000);
  await p.setInputFiles('input[data-act="files"]', [
    { name: 'card1.png', mimeType: 'image/png', buffer: await cardPng('J. Carter', ['HHMHHHHM', 'HHHHMHHH', 'HMHHHH', 'HHHHHH', 'HHMHHHMHHH']) },
    { name: 'card2.png', mimeType: 'image/png', buffer: await cardPng('S. Patel', ['HMHHHHMM', 'HHMHHHHH', 'HHHHMH', 'MHHHHH', 'HHHHMHHHHM']) }
  ]);
  await p.fill('[data-act="ground"]', 'Example Shooting Ground'); await p.fill('[data-act="event"]', 'Club Sporting');
  await p.locator('[data-act="date"]').fill('2026-11-08'); await p.locator('[data-act="date"]').blur();
  await p.evaluate(() => window.scrollTo(0, 0));
  await shot('import-photos', { fullPage: true });
  // The mock reader always returns its own fictitious names; show them as these regulars' cards.
  await p.click('[data-act="read"]');
  await p.waitForSelector('#review', { timeout: 20000 });
  await p.evaluate(() => {
    const S = ClayImport._state;
    const names = ['J. Carter', 'S. Patel', 'R. Hughes'];
    S.cards = S.cards.slice(0, 3); S.notes = '';
    S.cards.forEach((c, i) => { c.readName = names[i]; c.newName = names[i]; c.regularId = i < 2 ? `g${i + 1}` : ''; c.autoMatched = i < 2; });
    ClayImport._render();
  });
  await el('#review > section:nth-child(1)', 'import-layout');
  await el('#review > section:nth-child(2)', 'import-card');

  // 12b. Into an existing round that has no scores yet
  await p.goto(`${B}/sporting.html`); await p.evaluate(() => localStorage.removeItem(window.DISCIPLINE.storageKey)); await p.reload(); await p.waitForTimeout(900);
  await fillRound('Example Shooting Ground', 'Club Sporting', '2026-11-08');
  await p.evaluate(() => { toggleClayMeta(0, 'presentation', 'Crosser'); toggleClayMeta(0, 'direction', 'LR'); document.getElementById('setup-panel').open = true; });
  await p.goto(`${B}/import.html?discipline=sporting&into=1`); await p.waitForTimeout(1000);
  await el('section:has([data-act="newRound"])', 'import-into');

  // 13. Presentation picker when signed in: tone + "Write with AI" (the docs container runs the writer in mock mode)
  await p.goto(`${B}/sporting.html`); await p.waitForTimeout(900);
  await scoreStand(1, ['HHMHHH', 'HMHHHM', 'MHHHHH']);
  await scoreStand(2, ['HHHHMH', 'HHMHHH', 'HMHMHH']);
  await p.evaluate(() => { window.scrollTo(0, 0); ClayScorerPresentation.open(); });
  await p.waitForSelector('#deck-picker button[data-act="ai"]:not([disabled])', { timeout: 10000 });
  await p.selectOption('#dkp-tone', 'cheeky');
  await shot('presentation-ai');
  await p.locator('#deck-picker .cs-foot-left[data-act="cancel"]').click();

  console.log('screenshots done, errors:', JSON.stringify(errs));
  await b.close();
})();
