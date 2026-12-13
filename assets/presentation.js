/* ClayScorer — Presentation deck (Export › Presentation).
 *
 * Builds a 16:9 slide deck from the current round: cover, squad, podium, milestones,
 * stand-by-stand grid, hit-rate and running-total charts, barrels, clay types (from the clay
 * presentation descriptions), streaks, stand stories,
 * awards, a score check and a closing slide. Every number is computed here from the round
 * data (window.ClayScorerDeck.getData() in scorer.js); humour lines are templates driven by
 * those numbers — nothing is invented. Viewed in an in-app slideshow or printed to PDF
 * (one slide per page).
 */
(function () {
    'use strict';

    const W = 1920, H = 1080;
    const COLOURS = ['#2563eb', '#b45309', '#0d9488', '#7c3aed', '#db2777', '#0891b2', '#78350f', '#4d7c0f', '#475569', '#ea580c'];
    const MARKERS = ['circle', 'square', 'triangle', 'diamond', 'down'];
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const pct = (h, n) => (n > 0 ? h / n : null);
    const fmtPct = (p) => (p === null || p === undefined ? '–' : `${Math.round(p * 100)}%`);
    const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    const yyyymmdd = (iso) => (iso && iso.length >= 10 ? iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10) : '');
    const ukDate = (iso) => (iso && iso.length >= 10 ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
    // Gap in percentage points between two rates, from the rounded figures shown on the slides.
    const ptsGap = (a, b) => Math.round((a ?? 0) * 100) - Math.round((b ?? 0) * 100);
    // A gap between two scores as the deck says it. In clay shooting a "point" is a target, so when
    // both shot the same number of clays the gap is given in targets; otherwise in percentage points.
    function scoreGap(aHits, aShot, bHits, bShot) {
        const pts = ptsGap(pct(aHits, aShot), pct(bHits, bShot));
        if (aShot === bShot) { const t = aHits - bHits; return { targets: t, pct: pts, text: `${t} target${t === 1 ? '' : 's'}` }; }
        return { targets: null, pct: pts, text: `${pts} percentage point${pts === 1 ? '' : 's'}` };
    }
    const podiumGap = (m) => (m.ranked.length > 1 ? scoreGap(m.ranked[0].hits, m.ranked[0].shot, m.ranked[1].hits, m.ranked[1].shot) : null);
    const joinNames = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} & ${list[list.length - 1]}`);

    // ---------------------------------------------------------------- analysis

    const RANGES = ['Close', 'Medium', 'Far'];
    const RANGE_OF = { '0-5': 'Close', '5-10': 'Close', '10-15': 'Medium', '15-20': 'Medium', '20-30': 'Far', '30+': 'Far' };
    const TYPE_PLURAL = { Crosser: 'crossers', Teal: 'teal', Crow: 'crows', Driven: 'driven birds', Overhead: 'overheads', Looper: 'loopers', Chondelle: 'chondelles', Battue: 'battues', Rabbit: 'rabbits', Rabbue: 'rabbues', Quartering: 'quartering birds' };
    const typePlural = (t) => TYPE_PLURAL[t] || `${String(t).toLowerCase()}s`;
    const MIN_TYPE_SHOTS = 3;     // a type needs this many shots before it counts as a favourite / nemesis
    // A shooter's best and worst clay type (by hit rate, at least MIN_TYPE_SHOTS shot), or null.
    function typeExtremes(s) {
        const list = Object.entries(s.byType || {}).filter(([, v]) => v.shot >= MIN_TYPE_SHOTS).map(([type, v]) => ({ type, ...v, rate: pct(v.hits, v.shot) }));
        if (list.length < 1) return null;
        const fav = list.slice().sort((a, b) => b.rate - a.rate || b.shot - a.shot)[0];
        const nem = list.slice().sort((a, b) => a.rate - b.rate || b.shot - a.shot)[0];
        return { fav, nem, count: list.length };
    }

    function analyse(data) {
        const SL = data.standLabel;
        const stands = data.stands;
        const nStands = stands.length;
        const standName = (si) => `${SL} ${stands[si].id}`;

        const shooters = data.shooters.map((sh, k) => {
            const seq = [];          // card order, shot targets only
            const perStand = stands.map(() => ({ hits: 0, shot: 0, targets: 0 }));
            const barrel = { b1h: 0, b1n: 0, b2h: 0, b2n: 0, doubles: 0, blanks: 0, pairs: 0, repH: 0, repN: 0, simH: 0, simN: 0 };
            const byType = {}, byRange = {};
            const tally = (o, key, h) => { if (!key) return; o[key] = o[key] || { hits: 0, shot: 0 }; o[key].shot++; if (h) o[key].hits++; };
            sh.stands.forEach((st, si) => {
                (st.clays || []).forEach((c, i) => {
                    const h = st.hits[i];
                    if (!c || h === null) return;
                    tally(byType, c.presentation, h);
                    tally(byRange, RANGE_OF[c.distance], h);
                });
                perStand[si].targets = st.hits.length;
                const kindAt = {};
                const barrelAt = {};
                st.groups.forEach(g => g.idx.forEach((idx, j) => {
                    kindAt[idx] = g.kind;
                    barrelAt[idx] = g.idx.length === 2 ? j + 1 : 0;
                }));
                st.hits.forEach((h, i) => {
                    if (h === null) return;
                    perStand[si].shot++;
                    if (h) perStand[si].hits++;
                    seq.push({ si, clay: i + 1, hit: h, kind: kindAt[i] || 'single', barrel: barrelAt[i] || 0 });
                });
                st.groups.filter(g => g.idx.length === 2).forEach(g => {
                    const [a, b] = g.idx.map(i => st.hits[i]);
                    // On report vs sim pairs (clays shot in each).
                    const kk = g.kind === 'sim pair' ? 'sim' : g.kind === 'report pair' ? 'rep' : null;
                    if (kk) [a, b].forEach(v => { if (v !== null) { barrel[`${kk}N`]++; if (v) barrel[`${kk}H`]++; } });
                    if (a !== null) { barrel.b1n++; if (a) barrel.b1h++; }
                    if (b !== null) { barrel.b2n++; if (b) barrel.b2h++; }
                    if (a !== null && b !== null) {
                        barrel.pairs++;
                        if (a && b) barrel.doubles++;
                        if (!a && !b) barrel.blanks++;
                    }
                });
                // Skeet option target: counted on the station it was taken, after that station's targets.
                if (sh.option && sh.option.standId === stands[si].id) {
                    perStand[si].shot++;
                    perStand[si].targets++;
                    if (sh.option.hit) perStand[si].hits++;
                    seq.push({ si, clay: 'OPT', hit: sh.option.hit, kind: 'option', barrel: 0 });
                }
            });
            const hits = sum(perStand.map(p => p.hits));
            const shot = sum(perStand.map(p => p.shot));
            const scheduled = sum(stands.map(s => s.targets)) + (data.optionLabel ? 1 : 0);
            let cum = 0;
            const cumulative = perStand.map(p => (cum += p.hits));
            const standPcts = perStand.map(p => pct(p.hits, p.shot));
            return {
                k, id: sh.id, name: sh.name, cpsa: sh.cpsa, cls: sh.cls || '', gun: sh.gun, cartridges: sh.cartridges,
                colour: COLOURS[k % COLOURS.length], marker: MARKERS[k % MARKERS.length],
                seq, perStand, standPcts, hits, shot, misses: shot - hits, rate: pct(hits, shot),
                unshot: Math.max(0, scheduled - shot - (data.optionLabel && !sh.option ? 1 : 0)),
                scheduled, cumulative, barrel,
                hitStreak: longestRun(seq, true), missStreak: longestRun(seq, false),
                rawStands: sh.stands, byType, byRange
            };
        });

        const ranked = shooters.slice().sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1) || b.hits - a.hits);
        const squad = {
            hits: sum(shooters.map(s => s.hits)),
            shot: sum(shooters.map(s => s.shot)),
            perStand: stands.map((_, si) => {
                const h = sum(shooters.map(s => s.perStand[si].hits)), n = sum(shooters.map(s => s.perStand[si].shot));
                return { hits: h, shot: n, rate: pct(h, n) };
            })
        };
        squad.rate = pct(squad.hits, squad.shot);
        squad.misses = squad.shot - squad.hits;
        squad.barrel = ['b1h', 'b1n', 'b2h', 'b2n', 'doubles', 'blanks', 'pairs', 'repH', 'repN', 'simH', 'simN']
            .reduce((o, key) => ({ ...o, [key]: sum(shooters.map(s => s.barrel[key])) }), {});

        // Milestones: the running score after the first 60 / 80 / 100 / 120 / 150 clays of the card
        // (stand by stand, in card order), for each count shorter than the full card.
        const maxTargets = Math.max(...stands.map(s => s.targets));
        const cardClays = sum(stands.map(s => s.targets));
        const milestones = [60, 80, 100, 120, 150].filter(k => k < cardClays).map(k => {
            const rows = shooters.map(s => {
                let h = 0, n = 0, pos = 0;
                s.rawStands.forEach(st => st.hits.forEach(v => { if (pos++ >= k) return; if (v !== null) { n++; if (v) h++; } }));
                return { hits: h, shot: n, rate: pct(h, n) };
            });
            return { k, scope: k, rows, leaders: leadersBy(shooters, s => rows[s.k].rate) };
        });
        // ...and the score from only the first 6 / 8 / 10 / 12 clays of every stand added up (3–6 pairs),
        // for each count shorter than the longest stand: who starts a stand well and who fades on the later pairs.
        const standFirsts = [6, 8, 10, 12].filter(k => k < maxTargets).map(k => {
            const rows = shooters.map(s => {
                let h = 0, n = 0;
                s.rawStands.forEach(st => st.hits.slice(0, k).forEach(v => { if (v !== null) { n++; if (v) h++; } }));
                return { hits: h, shot: n, rate: pct(h, n) };
            });
            return { k, rows, leaders: leadersBy(shooters, s => rows[s.k].rate) };
        });

        // Stand stories
        const standIdx = stands.map((_, i) => i).filter(si => squad.perStand[si].shot > 0);
        const best = standIdx.slice().sort((a, b) => squad.perStand[b].rate - squad.perStand[a].rate || a - b)[0];
        const worst = standIdx.slice().sort((a, b) => squad.perStand[a].rate - squad.perStand[b].rate || a - b)[0];
        let contrast = null;
        if (shooters.length > 1) {
            standIdx.forEach(si => {
                const present = shooters.filter(s => s.perStand[si].shot > 0);
                if (present.length < 2) return;
                const hi = present.slice().sort((a, b) => b.standPcts[si] - a.standPcts[si])[0];
                const lo = present.slice().sort((a, b) => a.standPcts[si] - b.standPcts[si])[0];
                const gap = hi.standPcts[si] - lo.standPcts[si];
                if (!contrast || gap > contrast.gap) contrast = { si, hi, lo, gap };
            });
            if (contrast && contrast.gap === 0) contrast = null;
        }

        // Clay presentations (from the clay presentation dialog): squad totals per type / range.
        const squadBy = (field) => {
            const out = {};
            shooters.forEach(s => Object.entries(s[field]).forEach(([k, v]) => { out[k] = out[k] || { hits: 0, shot: 0 }; out[k].hits += v.hits; out[k].shot += v.shot; }));
            return out;
        };
        squad.byType = squadBy('byType');
        squad.byRange = squadBy('byRange');
        const types = Object.keys(squad.byType).sort((a, b) => squad.byType[b].shot - squad.byType[a].shot || a.localeCompare(b));
        const ranges = RANGES.filter(r => squad.byRange[r]);

        const pairsExist = shooters.some(s => s.barrel.pairs > 0);
        // Both kinds of pair were shot: the barrel slide compares them.
        const pairKinds = squad.barrel.repN > 0 && squad.barrel.simN > 0;
        return { pairKinds, types, ranges, data, SL, stands, nStands, standName, shooters, ranked, squad, milestones, standFirsts, best, worst, contrast, pairsExist, maxTargets };
    }

    function longestRun(seq, value) {
        let best = null, start = -1;
        for (let i = 0; i <= seq.length; i++) {
            const match = i < seq.length && seq[i].hit === value;
            if (match && start < 0) start = i;
            if (!match && start >= 0) {
                const len = i - start;
                if (!best || len > best.len) best = { len, from: seq[start], to: seq[i - 1] };
                start = -1;
            }
        }
        return best || { len: 0, from: null, to: null };
    }

    function leadersBy(list, valueOf) {
        const vals = list.map(valueOf).filter(v => v !== null && v !== undefined);
        if (!vals.length) return [];
        const top = Math.max(...vals);
        return list.filter(s => valueOf(s) === top);
    }

    const shortPos = (m, e) => (e ? `${m.stands[e.si].id}.${e.clay === 'OPT' ? 'opt' : e.clay}` : '');
    const posText = (m, e) => (e ? (e.clay === 'OPT' ? `${m.standName(e.si)} option` : `${m.standName(e.si)} clay ${e.clay}`) : '');

    // ---------------------------------------------------------------- picking lines

    // Lines are chosen from pools with a hash of the round (and the chosen title), so the same
    // deck always reads the same in the viewer, the PDF and print, while a new title or another
    // round gives a different mix. Every template only uses numbers and facts from the round.
    const hashStr = (str) => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
    const roundSeed = (m, extra) => [m.data.discipline.id, m.data.ground, m.data.date, m.data.event, `${m.squad.hits}/${m.squad.shot}`, extra].join('|');
    // pick(m, key, pool[, usedKey]): one entry; with usedKey, avoids repeating an entry already
    // picked under that key in this deck (so the squad slide doesn't say the same thing twice).
    function pick(m, key, pool, usedKey) {
        const list = pool.filter(Boolean);
        if (!list.length) return '';
        let i = hashStr(`${m.seed || ''}|${key}`) % list.length;
        if (usedKey) {
            m.used = m.used || {};
            const used = (m.used[usedKey] = m.used[usedKey] || new Set());
            for (let k = 0; k < list.length && used.has(list[i]); k++) i = (i + 1) % list.length;
            used.add(list[i]);
        }
        return list[i];
    }
    const cap = (t) => String(t).charAt(0).toUpperCase() + String(t).slice(1);
    // Short name for titles: the surname (last word), or the only word.
    const shortName = (name) => String(name || '').trim().split(/\s+/).pop().replace(/^[^A-Za-z]+|[^A-Za-z'-]+$/g, '') || String(name || '');

    // ---------------------------------------------------------------- titles

    const VENUE_STOP = new Set(['the', 'shooting', 'ground', 'grounds', 'club', 'school', 'estate', 'clay', 'clays', 'sporting', 'centre', 'center', 'range', 'ranges', 'ltd', 'limited', 'and', '&', 'of', 'gun', 'guns', 'target', 'targets']);

    function venueWord(data) {
        const pick = (text) => String(text || '').split(/[\s,.\-–/]+/).find(w => w && !VENUE_STOP.has(w.toLowerCase()));
        const w = pick(data.ground) || pick(data.event) || data.discipline.name.split(' ').pop();
        return w.charAt(0).toUpperCase() + w.slice(1);
    }

    // Weather as title words: adjective ("Windy") and noun ("Wind").
    function weatherWords(wx) {
        if (!wx) return null;
        if (wx.wet) return /snow/i.test(wx.wet) ? { adj: 'Snowy', noun: 'Snow' } : /sleet/i.test(wx.wet) ? { adj: 'Sleety', noun: 'Sleet' } : /thunder/i.test(wx.wet) ? { adj: 'Stormy', noun: 'Storm' } : { adj: 'Wet', noun: 'Rain' };
        if ((wx.maxGust ?? 0) >= 20 || (wx.maxWind ?? 0) >= 12) return { adj: (wx.maxGust ?? 0) >= 25 ? 'Blustery' : 'Windy', noun: 'Wind' };
        if (wx.minTemp !== null && wx.minTemp <= 5) return { adj: 'Frosty', noun: 'Cold' };
        if (wx.maxTemp !== null && wx.maxTemp >= 25) return { adj: 'Sweltering', noun: 'Heat' };
        if (wx.fog) return { adj: 'Foggy', noun: 'Fog' };
        if (wx.sunny) return { adj: 'Sunny', noun: 'Sun' };
        if (isCalm(wx)) return { adj: 'Still', noun: 'Calm' };
        return null;
    }

    // Three title ideas, each naming the ground or event and mixing in the squad hit rate, the
    // podium result and the weather. `roll` gives a fresh set ("More ideas").
    function titleSuggestions(m, roll = 0) {
        const D = m.data;
        const V = venueWord(D);
        const ev = String(D.event || '').trim();
        const E = ev && ev.length <= 26 ? ev.replace(/\b\w/g, c => c.toUpperCase()) : '';
        const P = E || V;                                  // the place-or-event to name
        const R = Math.round((m.squad.rate ?? 0) * 100);
        const r = m.squad.rate ?? 0;
        const wxw = weatherWords(weatherFacts(D));
        const n = m.ranked.length;
        const W = n ? shortName(m.ranked[0].name) : '';
        const W2 = n > 1 ? shortName(m.ranked[1].name) : '';
        const gap = n > 1 ? ptsGap(m.ranked[0].rate, m.ranked[1].rate) : null;
        const sm = { ...m, seed: roundSeed(m, `titles:${roll}`) };

        const rateBand = r >= 0.8 ? [`${V} Massacre`, `The ${V} Clean Sweep`, `Smoke on the ${V}`, `${P}: No Clay Left Behind`, `${R}% at ${V}: Clay Carnage`, `${P}: A ${R}% Demolition`]
            : r >= 0.65 ? [`${V} of Fury`, `The ${V} Strikes Back`, `${V} Rising`, `${P} at ${R}%: Mostly Harmless`, `${R}% and Counting at ${V}`, `${P}: The ${R}% Job`]
            : r >= 0.5 ? [`The ${V} Wobble`, `${P}: A Game of Two Barrels`, `Half Measures at ${V}`, `${V} Coin Toss`, `${P}: ${R}% and a Prayer`, `${R}% at ${V}: Honours Even`]
            : [`The ${V} Clay Sanctuary`, `${V} Survivors' Club`, `${P}: The Clays Strike Back`, `${R}% at ${V}: Clays 1, Squad 0`, `${P}: A ${R}% Rescue Mission`, `The ${V} Great Escape`];
        let podium;
        if (n < 2) podium = W ? [`${W} Goes Solo at ${V}`, `${W} vs the Clays at ${P}`, `${W}'s ${R}% at ${V}`] : [];
        else if (gap === 0) podium = [`Dead Heat at ${V}`, `${W} and ${W2} Share ${P}`, `${P}: Nothing to Split ${W} and ${W2}`];
        else if (gap <= 2) podium = [`Photo Finish at ${V}`, `${W} Edges ${W2} at ${V}`, `${W} by a Whisker at ${P}`, `${P}: ${W} Pips ${W2}`];
        else if (gap >= 15) podium = [`The ${V} Walkover`, `${W} Runs Away With ${P}`, `${W}'s ${V} Masterclass`, `${P}: ${W} by a Country Mile`];
        else podium = [`${W} Takes ${P}`, `${W} Rules the ${V} Roost`, `${W} Tops ${P} at ${R}%`, `${P}: ${W} Comes Out on Top`];
        const weather = wxw ? [
            `A ${wxw.adj} Day at ${V}`, `${wxw.adj} ${P}`, `${V} in the ${wxw.noun}`, `${R}% in the ${wxw.noun} at ${V}`,
            W ? `${W} Beats the ${wxw.noun} at ${P}` : null, W ? `${W} Wins a ${wxw.adj} ${P}` : null,
            W && n > 1 ? `${P}: ${W} on Top, ${R}% in the ${wxw.noun}` : null
        ] : [];
        const fit = (t) => t && t.length <= 52;
        const chosen = [];
        const take = (key, pool) => {
            const list = pool.filter(fit).filter(t => !chosen.includes(t));
            if (list.length) chosen.push(pick(sm, key, list));
        };
        take('podium', podium);
        take('weather', weather.length ? weather : rateBand);
        take('rate', rateBand);
        take('extra', [...podium, ...weather, ...rateBand]);
        return chosen.slice(0, 3);
    }

    // ---------------------------------------------------------------- humour (data-driven only)

    // Weather recorded in Round notes, boiled down to the facts the jokes may use.
    function weatherFacts(D) {
        const es = D.weatherEntries || [];
        if (!es.length) return null;
        const nums = (k) => es.map(e => e[k]).filter(Number.isFinite);
        const wind = nums('windMph'), gust = nums('gustMph'), temp = nums('tempC');
        const conds = es.map(e => e.conditions).filter(Boolean);
        return {
            wet: conds.find(c => /rain|drizzle|showers|sleet|snow|thunder/i.test(c)) || null,
            fog: conds.some(c => /fog/i.test(c)),
            sunny: conds.some(c => /sunny/i.test(c)),
            maxWind: wind.length ? Math.max(...wind) : null,
            maxGust: gust.length ? Math.max(...gust) : null,
            minTemp: temp.length ? Math.min(...temp) : null,
            maxTemp: temp.length ? Math.max(...temp) : null
        };
    }
    const isCalm = (wx) => !!wx && !wx.wet && wx.maxWind !== null && wx.maxWind <= 5 && (wx.maxGust === null || wx.maxGust <= 10);
    // The most notable weather, as { kind, ...values }, or null.
    function weatherKind(wx) {
        if (!wx) return null;
        if (wx.wet) return { kind: 'wet', w: wx.wet.toLowerCase(), W: wx.wet };
        if (wx.maxGust !== null && wx.maxGust >= 20) return { kind: 'gust', g: wx.maxGust };
        if (wx.maxWind !== null && wx.maxWind >= 12) return { kind: 'wind', v: wx.maxWind };
        if (wx.minTemp !== null && wx.minTemp <= 5) return { kind: 'cold', t: wx.minTemp };
        if (wx.maxTemp !== null && wx.maxTemp >= 25) return { kind: 'hot', t: wx.maxTemp };
        if (wx.fog) return { kind: 'fog' };
        if (wx.sunny) return { kind: 'sunny' };
        if (isCalm(wx)) return { kind: 'calm' };
        return null;
    }
    // Something to blame, as a noun phrase ("18 mph gusts"), or null. Calm days have no excuse.
    function weatherExcuse(m, key) {
        const k = weatherKind(m.wx);
        if (!k) return null;
        const pools = {
            wet: [`the ${k.w}`, `a soggy day of ${k.w}`, `the ${k.w}, obviously`],
            gust: [`${k.g} mph gusts`, `the ${k.g} mph gusts`, `gusts of ${k.g} mph`],
            wind: [`a ${k.v} mph wind`, `the ${k.v} mph breeze`, `${k.v} mph of wind`],
            cold: [`${k.t} °C cold fingers`, `numb fingers at ${k.t} °C`, `a ${k.t} °C chill`],
            hot: [`${k.t} °C heat`, `the ${k.t} °C heat`, `sweaty palms at ${k.t} °C`],
            fog: ['the fog', 'the murk', 'the fog rolling in'],
            sunny: ['the sun in their eyes', 'the glare', 'the low sun']
        };
        return pools[k.kind] ? pick(m, `excuse:${key}`, pools[k.kind]) : null;
    }
    function weatherGag(m) {
        const k = weatherKind(m.wx);
        if (!k) return '';
        const pools = {
            wet: [`Shot in ${k.w}: dedication, or poor judgement.`, `${k.W}. Waterproofs on, standards slipping.`, `A ${k.w} kind of day. The clays didn't mind; the shooters did.`, `${k.W} all round. Nobody stayed dry, few stayed sharp.`],
            gust: [`Gusts of ${k.g} mph. Some clays took the scenic route.`, `${k.g} mph gusts: the clays had a tailwind and an attitude.`, `With gusts to ${k.g} mph, every clay was a surprise.`],
            wind: [`A ${k.v} mph wind gave everyone a ready-made excuse.`, `${k.v} mph of wind. The clays went wherever they liked.`, `Breezy at ${k.v} mph. Excuses were plentiful.`],
            cold: [`${k.t} °C. Gloves on, excuses ready.`, `${k.t} °C: fingers numb, trigger optional.`, `A brisk ${k.t} °C. Hot drinks earned, hits less so.`],
            hot: [`${k.t} °C. Sun cream and sweaty palms.`, `${k.t} °C: the clays weren't the only thing getting baked.`, `A sweltering ${k.t} °C. Shade was in demand.`],
            fog: ['Fog on the ground. Some clays were heard, not seen.', 'Foggy. The clays had cover; the shooters had excuses.', 'Fog: perfect for clays that like to make an entrance.'],
            sunny: ['Sunshine all round. Glare: the excuse of the day.', 'Sunny skies, so nobody can blame the weather. Except the glare.', 'Blue skies and bright light. Sunglasses advised.'],
            calm: ['Barely a breath of wind. No excuses today.', 'Dead calm. Every miss was all their own work.', 'No wind, no rain, no excuses.']
        };
        return pick(m, 'weatherGag', pools[k.kind] || []);
    }

    function coverGag(m) {
        const r = m.squad.rate ?? 0;
        const hits = m.squad.hits, misses = m.squad.misses;
        const esc_ = plural(misses, 'clay');
        const p = fmtPct(r);
        if (!m.squad.shot) return 'No clays were harmed. Yet.';
        if (r >= 0.8) return pick(m, 'cover', [`The clays never stood a chance. Only ${esc_} escaped.`, `Clay carnage: ${hits} broken, ${misses} survivors.`, `${p} of everything thrown came down in pieces.`, `A bad day to be a clay. Only ${esc_} made it out.`, `${hits} clays down. The survivors are in counselling.`]);
        if (r >= 0.65) return pick(m, 'cover', [`Most clays were harmed in the making of this shoot. ${cap(esc_)} got away.`, `${p} broken. The other ${esc_} are telling their friends.`, `Solid work: ${hits} down, ${misses} still out there somewhere.`, `The clays lost ${hits}–${misses}. A respectable beating.`, `More hits than misses, by a comfortable ${hits - misses}.`]);
        if (r >= 0.5) return pick(m, 'cover', [`A fair fight. The clays won ${misses} rounds of it.`, `${hits} hits, ${misses} misses. Honours almost even.`, `Squad ${p}: a coin toss with extra noise.`, `The clays took ${misses} off the squad. It was close.`, `Plenty broke. Plenty didn't. ${p} all told.`]);
        return pick(m, 'cover', [`${cap(esc_)} escaped unharmed and are still celebrating.`, `The clays won ${misses}–${hits}. Rematch requested.`, `${p} squad hit rate. The clays called it an easy day.`, `A great day for clay conservation: ${misses} spared.`, `More misses than hits. The clays are calling it a home win.`]);
    }

    function squadRoast(m, s) {
        const n = m.ranked.length;
        const rank = m.ranked.indexOf(s);
        const p = fmtPct(s.rate);
        const key = `squad:${s.name}`;
        const one = (pool) => pick(m, key, pool, `squad`);
        const valid = m.stands.map((_, si) => si).filter(si => s.perStand[si].shot > 0);
        const bestSi = valid.slice().sort((a, b) => s.standPcts[b] - s.standPcts[a])[0];
        const worstSi = valid.slice().sort((a, b) => s.standPcts[a] - s.standPcts[b])[0];
        if (!s.shot) return one(['Turned up. Has not fired yet.', 'Present, correct, and yet to pull a trigger.', 'Warming up. Some would say for a while.']);
        if (n > 1 && m.ranked.every(x => x.rate === s.rate)) return one([`${p}, dead level with everyone. Nobody gets bragging rights.`, `${p}, same as everyone else. A squad of clones.`, `Identical ${p} across the board. Suspiciously fair.`]);
        const excuse = weatherExcuse(m, s.name);
        const gun = s.gun;
        const gap = n > 1 ? ptsGap(m.ranked[0].rate, m.ranked[1].rate) : 0;
        if (n > 1 && rank === 0) {
            const gunTail = gun ? pick(m, `${key}:gun`, [` The ${gun} earned its keep.`, ` The ${gun} did the talking.`, ` Credit to the ${gun}.`]) : '';
            if (excuse) return one([`Top of the pile at ${p}, despite ${excuse}.`, `${p} and top, ${excuse} and all.`, `Shrugged off ${excuse} to top the squad at ${p}.`]) + gunTail;
            const g = podiumGap(m);
            const walk = gap >= 15 ? [`${p}, ${g.text} clear. Everyone else was shooting for second.`, `Top by ${g.text} at ${p}. Not close.`] : [];
            if (gun) return one([...walk, `Top of the pile at ${p}. The ${gun} earned its keep.`, `${p} and top of the squad. The ${gun} gets a polish tonight.`, `Leads at ${p}. The ${gun} isn't for sale.`]);
            return one([...walk, `Top of the pile at ${p}. Will mention it. Repeatedly.`, `Squad leader at ${p}. Expect a speech.`, `${p}: best in show. Modesty not included.`, `Top dog at ${p}. Insufferable until next week.`, `${p} and top. The bar tab is theirs. (Not confirmed.)`]);
        }
        const ext = typeExtremes(s);
        if (n > 1 && rank === n - 1) {
            if (excuse) return one([`${p}. Blames ${excuse}${gun ? `, not the ${gun}` : ''}.`, `${p}. It was definitely ${excuse}.`, `${p}, and ${excuse} will be mentioned at length.`]);
            if (ext && ext.nem.rate <= 0.5) {
                const t = typePlural(ext.nem.type), h = ext.nem.hits, k = ext.nem.shot;
                return one([`${p}. Undone by the ${t}: ${h}/${k}.`, `${p}. The ${t} won ${k - h}–${h}.`, `${p}. ${cap(t)}: ${h} from ${k}. Say no more.`]);
            }
            if (isCalm(m.wx)) return one([`${p}, on a still day, too. No wind to blame.`, `${p} with no wind to blame. Brave.`]);
            if (gun) return one([`${p}. Not the ${gun}'s fault. Probably.`, `${p}. The ${gun} is considering its options.`, `${p}. The ${gun} wants a word.`]);
            return one([`${p}, the clays' favourite shooter.`, `${p}. The clays send their thanks.`, `${p}. Somebody had to keep the clays company.`, `${p}. Plenty of room for improvement.`, `${p}. The only way is up.`]);
        }
        if (ext && ext.count > 1 && ext.fav.rate - ext.nem.rate >= 0.3) {
            const f = typePlural(ext.fav.type), w = typePlural(ext.nem.type), fp = fmtPct(ext.fav.rate), wp = fmtPct(ext.nem.rate);
            return one([`${fp} on ${f}, ${wp} on ${w}. The ${w} have been told.`, `Loves ${f} (${fp}), loathes ${w} (${wp}).`, `${fp} on ${f}. ${wp} on ${w}. Picky eater.`]);
        }
        if (bestSi !== undefined && worstSi !== undefined && s.standPcts[bestSi] - s.standPcts[worstSi] >= 0.4) {
            const bp = fmtPct(s.standPcts[bestSi]), wp = fmtPct(s.standPcts[worstSi]), bs = m.standName(bestSi), ws = m.standName(worstSi);
            return one([`${bp} on ${bs}, ${wp} on ${ws}. Consistency is overrated.`, `${bs}: ${bp}. ${ws}: ${wp}. Two different shooters, same jacket.`, `Peaked on ${bs} (${bp}), vanished on ${ws} (${wp}).`]);
        }
        return one([`A tidy ${p}. Solid, unspectacular, reliable.`, `${p}. Nothing to see here, in a good way.`, `${p}: the dependable middle.`, `${p}. Quietly effective.`, `${p}. Never the headline, never the punchline.`, `${p}. Steady as you like.`]);
    }

    function streakRoast(m, s) {
        const h = s.hitStreak.len, x = s.missStreak.len;
        const key = `streak:${s.name}`;
        const hot = pick(m, `${key}:hot`, h >= 15 ? ['Unplayable.', 'Machine-like.', 'On another level.']
            : h >= 8 ? ['Briefly unbeatable.', 'Properly in the zone.', 'Hot hands.']
            : h >= 4 ? ['A modest purple patch.', 'Warmed up nicely.', 'Flashes of form.']
            : ['Hot streak? Lukewarm at best.', 'Streaks are for other people.', 'Never quite got going.'], 'streakHot');
        const cold = pick(m, `${key}:cold`, x >= 5 ? ['The clays formed a support group.', 'A drought of biblical proportions.', 'Lost the plot for a while.']
            : x >= 3 ? ['A proper wobble.', 'A brief crisis.', 'A wobble worth forgetting.']
            : x >= 1 ? ['Barely a blip.', 'Nothing a deep breath couldn\'t fix.', 'Minor turbulence.']
            : ['Never missed. Suspicious.', 'A clean sheet.', 'Not one miss. Show-off.'], 'streakCold');
        return `${hot} ${cold}`;
    }

    const storyLine = (m, kind, gap) => pick(m, `story:${kind}`, {
        best: ['Even the clays looked embarrassed.', 'Clays went down like dominoes.', 'Everyone looked good here.', 'The squad\'s happy place.'],
        worst: ['Nobody wants to talk about it.', 'The less said, the better.', 'Still haunting the squad.', 'The clays\' home fortress.'],
        contrast: [`${gap} apart. Same traps, different planet.`, `${gap} between them on the same targets.`, `Same clays, ${gap} apart. Awkward.`]
    }[kind]);

    function typesGag(m, easy, tough, r) {
        const e = typePlural(easy), t = typePlural(tough);
        return pick(m, 'types', [
            `The squad ate ${e} for breakfast (${r(easy)}). The ${t} fought back (${r(tough)}).`,
            `${cap(e)}: ${r(easy)}. ${cap(t)}: ${r(tough)}. Guess which one gets talked about at the bar.`,
            `Easy pickings: ${e} at ${r(easy)}. Hard work: ${t} at ${r(tough)}.`,
            `The ${t} (${r(tough)}) had the squad's number; the ${e} (${r(easy)}) didn't.`
        ]);
    }

    // ---------------------------------------------------------------- round notes

    // Round notes are free text, so they're never interpreted beyond simple keyword topics:
    // a sentence naming a shooter is quoted in their roast, and a recognised topic (trap
    // trouble, new kit, a debut…) picks a closing line. Nothing is made up from them.
    const noteSentences = (D) => String(D.notes || '').split(/\n+/).flatMap(line => line.split(/(?<=[.!?])\s+|\s*;\s*/)).map(t => t.replace(/\s+/g, ' ').trim()).filter(t => t.length >= 3);
    const clip = (t, n = 110) => (t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : t);
    const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // The first notes sentence that names this shooter (full name, first name or surname).
    function noteAbout(m, s) {
        const parts = String(s.name || '').split(/\s+/).map(w => w.replace(/[^A-Za-z'-]/g, '')).filter(w => w.length >= 2);
        if (!parts.length) return null;
        // A first name or surname shared with another shooter doesn't count on its own.
        const others = m.shooters.filter(x => x !== s).map(x => String(x.name || '').toLowerCase());
        const keys = [s.name, ...parts.filter(w => !others.some(o => new RegExp(`\\b${reEsc(w.toLowerCase())}\\b`).test(o)))];
        // Short names ("Jo", "Al") only count when capitalised, so ordinary words don't match.
        return noteSentences(m.data).find(t => keys.some(k => new RegExp(`\\b${reEsc(k)}\\b`, k.length <= 3 ? '' : 'i').test(t))) || null;
    }
    // ---------------------------------------------------------------- "Write with AI"

    // The facts sent to the server for Claude to write from: only numbers and text the deck
    // already shows (or the round already holds), so every AI line can be checked against them.
    function deckFacts(m) {
        const D = m.data;
        m.wx = weatherFacts(D);
        const P = (r) => (r === null || r === undefined ? null : Math.round(r * 100));
        const standOf = (s, si) => ({ stand: m.standName(si), pct: P(s.standPcts[si]), hits: s.perStand[si].hits, shot: s.perStand[si].shot });
        const shooters = m.shooters.map(s => {
            const valid = m.stands.map((_, si) => si).filter(si => s.perStand[si].shot > 0);
            const b = valid.slice().sort((a, c) => s.standPcts[c] - s.standPcts[a])[0];
            const w = valid.slice().sort((a, c) => s.standPcts[a] - s.standPcts[c])[0];
            const ext = typeExtremes(s);
            const out = {
                name: s.name, rank: m.ranked.indexOf(s) + 1, hits: s.hits, shot: s.shot, misses: s.misses, ratePct: P(s.rate),
                bestStand: b !== undefined ? standOf(s, b) : null, worstStand: w !== undefined ? standOf(s, w) : null,
                hitStreak: s.hitStreak.len, missStreak: s.missStreak.len
            };
            if (m.ranked[0] && m.ranked[0].shot === s.shot && m.ranked[0] !== s) out.targetsBehindWinner = m.ranked[0].hits - s.hits;
            if (s.gun) out.gun = s.gun;
            if (s.cartridges) out.cartridges = s.cartridges;
            if (m.pairsExist) out.barrels = { firstPct: P(pct(s.barrel.b1h, s.barrel.b1n)), secondPct: P(pct(s.barrel.b2h, s.barrel.b2n)), doubles: s.barrel.doubles, blanks: s.barrel.blanks };
            if (m.pairKinds && out.barrels) Object.assign(out.barrels, { onReportPairsPct: P(pct(s.barrel.repH, s.barrel.repN)), simPairsPct: P(pct(s.barrel.simH, s.barrel.simN)) });
            if (ext) { out.favouriteClay = { type: ext.fav.type, hits: ext.fav.hits, shot: ext.fav.shot, pct: P(ext.fav.rate) }; out.worstClay = { type: ext.nem.type, hits: ext.nem.hits, shot: ext.nem.shot, pct: P(ext.nem.rate) }; }
            const note = noteAbout(m, s);
            if (note) out.notesMention = note;
            return out;
        });
        const n = m.ranked.length;
        const c = m.contrast;
        m.factsMode = true;
        const { bests, worsts } = awards(m);
        m.factsMode = false;
        const award = (a, kind) => ({ base: a.base, kind, defaultName: a.name, winners: a.who.map(s => s.name), stat: a.stat });
        return {
            discipline: D.discipline.name, ground: D.ground || '', event: D.event || '', date: D.date || '', standLabel: m.SL, standCount: m.nStands,
            squad: { hits: m.squad.hits, shot: m.squad.shot, misses: m.squad.misses, ratePct: P(m.squad.rate) },
            podium: n > 1 ? (() => {
                const g = podiumGap(m);
                return { winner: m.ranked[0].name, runnerUp: m.ranked[1].name, last: m.ranked[n - 1].name, everyoneShotSameNumberOfClays: m.shooters.every(s => s.shot === m.shooters[0].shot),
                    winningMarginTargets: g.targets, winningMarginPercentagePoints: g.pct, deadHeat: g.pct === 0 };
            })() : { winner: m.ranked[0]?.name || '', solo: true },
            shooters,
            standStories: m.best !== undefined ? {
                best: { stand: m.standName(m.best), squadPct: P(m.squad.perStand[m.best].rate) },
                worst: { stand: m.standName(m.worst), squadPct: P(m.squad.perStand[m.worst].rate) },
                contrast: c ? (() => {
                    const g = scoreGap(c.hi.perStand[c.si].hits, c.hi.perStand[c.si].shot, c.lo.perStand[c.si].hits, c.lo.perStand[c.si].shot);
                    return { stand: m.standName(c.si), high: { name: c.hi.name, hits: c.hi.perStand[c.si].hits, shot: c.hi.perStand[c.si].shot, pct: P(c.hi.standPcts[c.si]) }, low: { name: c.lo.name, hits: c.lo.perStand[c.si].hits, shot: c.lo.perStand[c.si].shot, pct: P(c.lo.standPcts[c.si]) }, gapTargets: g.targets, gapPercentagePoints: g.pct };
                })() : null
            } : null,
            milestones: m.milestones.length ? m.milestones.map(ms => ({ afterFirstClays: ms.k, leaders: ms.leaders.map(s => s.name), leaderPct: P(ms.rows[ms.leaders[0].k].rate) })) : null,
            firstClaysOfEachStand: m.standFirsts.length ? m.standFirsts.map(f => ({ firstClaysOfEachStand: f.k, firstPairsOfEachStand: f.k / 2, leaders: f.leaders.map(s => s.name), leaderPct: P(f.rows[f.leaders[0].k].rate) })) : null,
            barrels: m.pairsExist ? { firstPct: P(pct(m.squad.barrel.b1h, m.squad.barrel.b1n)), secondPct: P(pct(m.squad.barrel.b2h, m.squad.barrel.b2n)), doubles: m.squad.barrel.doubles, blanks: m.squad.barrel.blanks, pairs: m.squad.barrel.pairs, ...(m.pairKinds ? { onReportPairsPct: P(pct(m.squad.barrel.repH, m.squad.barrel.repN)), simPairsPct: P(pct(m.squad.barrel.simH, m.squad.barrel.simN)) } : {}) } : null,
            clayTypes: m.types.length ? m.types.map(t => ({ type: t, hits: m.squad.byType[t].hits, shot: m.squad.byType[t].shot, squadPct: P(pct(m.squad.byType[t].hits, m.squad.byType[t].shot)) })) : null,
            distances: m.ranges.length ? m.ranges.map(r => ({ range: r, hits: m.squad.byRange[r].hits, shot: m.squad.byRange[r].shot, squadPct: P(pct(m.squad.byRange[r].hits, m.squad.byRange[r].shot)) })) : null,
            weather: D.weather || null,
            notes: D.notes || null,
            kit: shooters.some(s => s.gun || s.cartridges) ? kitFacts(shooters) : null,
            awards: [...bests.map(a => award(a, 'best')), ...worsts.map(a => award(a, 'worst'))]
        };
    }
    // Kit, with the groupings worked out here (who has the same cartridges, gun or make) so the
    // AI never has to count or compare them itself.
    function kitFacts(shooters) {
        const norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
        const groups = (key) => {
            const by = {};
            shooters.forEach(s => { const k = key(s); if (k) (by[k] = by[k] || { value: '', shooters: [] }).shooters.push(s.name); });
            shooters.forEach(s => { const k = key(s); if (k && !by[k].value) by[k].value = k === norm(s.cartridges) ? s.cartridges : k === norm(s.gun) ? s.gun : by[k].value; });
            return Object.values(by).filter(g => g.shooters.length >= 2).map(g => ({ value: g.value, shooters: g.shooters, count: g.shooters.length }));
        };
        const makeOf = (s) => (s.gun ? norm(s.gun).split(' ')[0] : '');
        const makes = {};
        shooters.forEach(s => { const k = makeOf(s); if (k) (makes[k] = makes[k] || []).push(s.name); });
        return {
            perShooter: shooters.filter(s => s.gun || s.cartridges).map(s => ({ name: s.name, gun: s.gun || '', cartridges: s.cartridges || '' })),
            shootersWithGunListed: shooters.filter(s => s.gun).length,
            shootersWithCartridgesListed: shooters.filter(s => s.cartridges).length,
            identicalCartridgeGroups: groups(s => norm(s.cartridges)),
            identicalGunGroups: groups(s => norm(s.gun)),
            gunMakes: Object.entries(makes).map(([k, names]) => ({ make: cap(k), shooters: names, count: names.length }))
        };
    }
    const factsKey = (facts) => hashStr(JSON.stringify(facts)).toString(36);

    // Numbers an AI line may use: every number that appears anywhere in the facts, plus 0–3
    // (for "one miss", "two barrels"…). A line with any other number is dropped for a pool line.
    function allowedNumbers(facts) {
        const set = new Set(['0', '1', '2', '3']);
        const walk = (v) => {
            if (v === null || v === undefined) return;
            if (typeof v === 'number') set.add(String(v));
            else if (typeof v === 'string') (v.match(/\d+(?:\.\d+)?/g) || []).forEach(x => set.add(String(Number(x))));
            else if (Array.isArray(v)) v.forEach(walk);
            else if (typeof v === 'object') Object.values(v).forEach(walk);
        };
        walk(facts);
        return set;
    }

    // Percentages the facts actually contain (fields named …pct / …Pct, and "N%" in text).
    function allowedPercents(facts) {
        const set = new Set(['0', '100']);
        const walk = (v, key) => {
            if (v === null || v === undefined) return;
            if (typeof v === 'number') { if (/pct/i.test(key || '')) set.add(String(v)); }
            else if (typeof v === 'string') (v.match(/\d+(?=\s*%)/g) || []).forEach(x => set.add(String(Number(x))));
            else if (Array.isArray(v)) v.forEach(x => walk(x, key));
            else if (typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(x, k));
        };
        walk(facts, '');
        return set;
    }

    // Check and tidy the AI's lines against the facts. Returns lookup maps for buildSlides.
    // A line is dropped (the deck uses its own line instead) if it contains a number the facts
    // don't, a percentage that isn't one of the facts' percentages, or a stand that doesn't exist.
    function checkAi(text, facts) {
        if (!text || typeof text !== 'object') return null;
        const nums = allowedNumbers(facts);
        const pcts = allowedPercents(facts);
        // "N points" (a point = a target) must be one of the real target margins/gaps.
        const targetGaps = new Set([facts.podium?.winningMarginTargets, facts.standStories?.contrast?.gapTargets, ...facts.shooters.map(x => x.targetsBehindWinner)].filter(v => Number.isFinite(v)).map(String));
        const standRe = new RegExp(`\\b${facts.standLabel}\\s+(\\d+)`, 'gi');
        const names = new Set(facts.shooters.map(s => s.name));
        const ok = (t, max = 200) => {
            const line = String(t || '').replace(/\s+/g, ' ').trim();
            if (!line || line.length > max) return '';
            const bad = (line.match(/\d+(?:\.\d+)?/g) || []).some(x => !nums.has(String(Number(x))))
                || (line.match(/\d+(?:\.\d+)?(?=\s*%)/g) || []).some(x => !pcts.has(String(Number(x))))
                || [...line.matchAll(standRe)].some(mt => Number(mt[1]) < 1 || Number(mt[1]) > facts.standCount)
                || [...line.matchAll(/(?<!percentage[- ])\b(\d+)[- ]points?\b/gi)].some(mt => !/percentage[- ]$/i.test(line.slice(Math.max(0, mt.index - 11), mt.index)) && !targetGaps.has(String(Number(mt[1]))));
            return bad ? '' : line;
        };
        const byName = (list, field) => {
            const out = {};
            (Array.isArray(list) ? list : []).forEach(e => { if (e && names.has(e.name) && !out[e.name]) { const l = ok(e[field], 220); if (l) out[e.name] = l; } });
            return out;
        };
        const bases = new Set((facts.awards || []).map(a => a.base));
        const awardNames = {};
        (Array.isArray(text.awardNames) ? text.awardNames : []).forEach(e => { if (e && bases.has(e.base)) { const l = ok(e.name, 48); if (l) awardNames[e.base] = l; } });
        const st = text.stories || {};
        return {
            titles: (Array.isArray(text.titles) ? text.titles : []).map(t => ok(t, 60)).filter(Boolean).slice(0, 5),
            cover: ok(text.cover), weather: facts.weather ? ok(text.weather) : '',
            squad: byName(text.squad, 'roast'), verdicts: byName(text.streakVerdicts, 'verdict'),
            kit: ok(text.kit), milestones: ok(text.milestones), barrels: ok(text.barrels), types: ok(text.types),
            storiesOverall: ok(st.overall), storyBest: ok(st.best), storyWorst: ok(st.worst), storyContrast: ok(st.contrast),
            awards: ok(text.awards), awardNames
        };
    }

    // The AI lines stored with the round, if they were written for exactly these facts.
    function activeAi(m) {
        const saved = m.data.deckAi;
        if (!saved || saved.use === false || !saved.text) return null;
        const facts = deckFacts(m);
        if (saved.key !== factsKey(facts)) return null;
        return checkAi(saved.text, facts);
    }

    // ---------------------------------------------------------------- one overall roast per slide

    const slideRoast = (text) => (text ? `<div class="dk-roast dk-slide-roast">${esc(text)}</div>` : '');
    const countBy = (list) => list.reduce((o, k) => ((o[k] = (o[k] || 0) + 1), o), {});

    function kitRoast(m, kit) {
        const pool = [];
        const guns = kit.filter(s => s.gun);
        const makes = countBy(guns.map(s => cap(s.gun.trim().split(/\s+/)[0].toLowerCase())));
        const [make, count] = Object.entries(makes).sort((a, b) => b[1] - a[1])[0] || [];
        if (count >= 2) pool.push(`${count} ${make}s in one squad. Brand loyalty or peer pressure?`, `${make} counted ${count} times. Somebody's on commission.`, `${count} ${make}s on the rack. How original.`);
        else if (guns.length >= 2) pool.push(`${guns.length} different guns, ${guns.length} different excuses.`, 'No two guns the same. A squad of individualists.');
        const W = m.ranked[0];
        if (W && m.ranked.length > 1) {
            if (W.gun) pool.push(`The ${W.gun} won the day. Expect it to be mentioned.`, `${W.name}'s ${W.gun} topped the lot. Correlation, not causation.`);
            else if (guns.length) pool.push(`${W.name} won without telling us the gun. Trade secret.`);
        }
        const essay = kit.filter(s => (s.cartridges || '').length > 60).sort((a, b) => b.cartridges.length - a.cartridges.length)[0];
        if (essay) pool.push(`${essay.name} wrote an essay on cartridges. Commitment noted.`, `${essay.name}'s cartridge notes run longer than some stands.`);
        if (!pool.length) pool.push('Tools of the trade, as declared by the squad.', 'The kit list. Results may vary.');
        return pick(m, 'slide:kit', pool);
    }

    function milestoneRoast(m) {
        const ms = m.milestones;
        const n = m.ranked.length;
        const first = ms[0];
        if (n < 2) {
            const s = m.ranked[0];
            return s ? pick(m, 'slide:ms', [`${s.name} against the clays: ${fmtPct(first.rows[s.k].rate)} after ${first.k} clays, ${fmtPct(s.rate)} at the end.`, `${fmtPct(first.rows[s.k].rate)} early on, ${fmtPct(s.rate)} by the finish. ${s.rate >= first.rows[s.k].rate ? 'Got better with age.' : 'Faded a touch.'}`]) : '';
        }
        const W = m.ranked[0];
        const sole = (lst) => (lst.length === 1 ? lst[0] : null);
        const leaders = [...ms.map(x => sole(x.leaders)), sole(leadersBy(m.shooters, s => s.rate))];
        const early = leaders[0];
        if (leaders.every(l => l && l === W)) return pick(m, 'slide:ms', [`${W.name} led after ${first.k} clays and never let go.`, `Wire to wire: ${W.name} on top at every milestone.`, `${W.name} hit the front early and stayed there.`]);
        if (early && early !== W) return pick(m, 'slide:ms', [`${early.name} led after ${first.k} clays. ${W.name} had other ideas.`, `Early pace from ${early.name}; ${W.name} finished stronger.`, `${early.name} peaked early. ${W.name} timed it better.`]);
        let changes = 0;
        leaders.reduce((prev, l) => { if (l && prev && l !== prev) changes++; return l || prev; }, null);
        if (changes) return pick(m, 'slide:ms', [`The lead changed hands ${plural(changes, 'time')}. Nobody could settle.`, `${plural(changes, 'lead change')} across the milestones. Keep up at the back.`]);
        return pick(m, 'slide:ms', ['Shared leads early on. Nobody wanted to commit.', 'Neck and neck through the milestones.']);
    }

    function barrelRoast(m) {
        const b = m.squad.barrel;
        const r1 = pct(b.b1h, b.b1n), r2 = pct(b.b2h, b.b2n);
        if (r1 === null || r2 === null) return '';
        const p1 = fmtPct(r1), p2 = fmtPct(r2);
        let lead;
        if (r2 > r1 + 0.05) lead = pick(m, 'slide:barrel', [`Second barrels beat first barrels (${p2} vs ${p1}). Slow starters.`, `The second shot was the better shot: ${p2} vs ${p1}.`, `${p2} with the second barrel, ${p1} with the first. Warming up mid-pair.`]);
        else if (r1 > r2 + 0.05) lead = pick(m, 'slide:barrel', [`First barrel ${p1}, second ${p2}. The second clay is where it went wrong.`, `Sharp first shots (${p1}), shakier follow-ups (${p2}).`, `${p1} then ${p2}: the second bird kept getting away.`]);
        else lead = pick(m, 'slide:barrel', [`First and second barrels within a whisker: ${p1} vs ${p2}.`, `${p1} and ${p2}. Both barrels pulling their weight.`]);
        const tail = b.blanks
            ? pick(m, 'slide:barrel:tail', [` ${plural(b.blanks, 'pair')} escaped both barrels.`, ` ${plural(b.blanks, 'pair')} with nothing from either barrel.`, ` ${b.blanks} blank${b.blanks === 1 ? '' : 's'} on the card.`])
            : pick(m, 'slide:barrel:tail', [' Not a single blank pair. Impressive.', ' No blanks at all. Tidy.']);
        return lead + tail;
    }

    // A shooter whose sim pairs went clearly worse (or better) than their pairs on report.
    const MIN_KIND_CLAYS = 4;
    function pairKindLine(m) {
        if (!m.pairKinds) return '';
        const rows = m.shooters.map(s => ({ s, rep: pct(s.barrel.repH, s.barrel.repN), sim: pct(s.barrel.simH, s.barrel.simN) }))
            .filter(x => x.s.barrel.repN >= MIN_KIND_CLAYS && x.s.barrel.simN >= MIN_KIND_CLAYS);
        const worse = rows.filter(x => x.rep - x.sim >= 0.15).sort((a, b) => (b.rep - b.sim) - (a.rep - a.sim))[0];
        const better = rows.filter(x => x.sim - x.rep >= 0.15).sort((a, b) => (b.sim - b.rep) - (a.sim - a.rep))[0];
        if (worse) {
            const n = worse.s.name, r = fmtPct(worse.rep), si = fmtPct(worse.sim);
            return pick(m, 'pairkind:worse', [`${n}: ${r} on report, ${si} on sim pairs. Two at once was one too many.`, `Give ${n} time between clays (${r} on report) and it's fine. Sim pairs: ${si}.`, `${n} on report: ${r}. ${n} on sim pairs: ${si}. Same gun, different shooter.`]);
        }
        if (better) {
            const n = better.s.name, r = fmtPct(better.rep), si = fmtPct(better.sim);
            return pick(m, 'pairkind:better', [`${n} liked them together: ${si} on sim pairs, ${r} on report.`, `${n} shot sim pairs (${si}) better than pairs on report (${r}). Thinking too much on report?`]);
        }
        const sq = m.squad.barrel, r = pct(sq.repH, sq.repN), si = pct(sq.simH, sq.simN);
        if (r - si >= 0.1) return pick(m, 'pairkind:squad', [`Squad on report: ${fmtPct(r)}. Squad on sim pairs: ${fmtPct(si)}. The sim pairs did the damage.`, `Sim pairs cost the squad: ${fmtPct(si)} against ${fmtPct(r)} on report.`]);
        return '';
    }

    function storiesOverall(m) {
        if (m.best === undefined || m.best === m.worst) return '';
        const bp = fmtPct(m.squad.perStand[m.best].rate), wp = fmtPct(m.squad.perStand[m.worst].rate);
        const sb = m.standName(m.best), sw = m.standName(m.worst);
        const gap = ptsGap(m.squad.perStand[m.best].rate, m.squad.perStand[m.worst].rate);
        return pick(m, 'slide:stories', [`From ${bp} on ${sb} to ${wp} on ${sw}: a swing of ${gap} percentage points in one round.`, `${sb} was a party (${bp}); ${sw} was a wake (${wp}).`, `${gap} percentage points between the best and worst ${m.SL.toLowerCase()}s. Variety, they call it.`, `${sb}: smiles (${bp}). ${sw}: silence (${wp}).`]);
    }

    function awardsRoast(m, bests, worsts) {
        const pool = [];
        const good = countBy(bests.flatMap(a => a.who.map(s => s.name)));
        const bad = countBy(worsts.flatMap(a => a.who.map(s => s.name)));
        const [topName, topN] = Object.entries(good).sort((a, b) => b[1] - a[1])[0] || [];
        if (topN >= 2) pool.push(`${topName} collects ${topN} awards. Cabinet space required.`, `${topN} awards for ${topName}. Speech prepared, presumably.`);
        const both = Object.keys(good).filter(nm => bad[nm]);
        if (both.length) pool.push(`${joinNames(both)} made both lists. Range.`, `${joinNames(both)}: a best and a worst. Versatile.`);
        const [badName, badN] = Object.entries(bad).sort((a, b) => b[1] - a[1])[0] || [];
        if (badN >= 2) pool.push(`${badName} takes ${badN} of the worsts. Consistency of a kind.`);
        const none = m.ranked.length > 1 ? m.shooters.filter(s => s.shot && !good[s.name] && !bad[s.name]).map(s => s.name) : [];
        if (none.length) pool.push(`${joinNames(none)} ${none.length === 1 ? 'leaves' : 'leave'} empty-handed. Next time.`, `Nothing for ${joinNames(none)} this week. Quietly anonymous.`);
        if (!pool.length) pool.push('Trophies all round. Well, some of them.', 'The silverware, such as it is.');
        return pick(m, 'slide:awards', pool);
    }

    // ---------------------------------------------------------------- SVG helpers

    function marker(shape, x, y, r, fill) {
        const a = `fill="${fill}" stroke="#ffffff" stroke-width="3"`;
        if (shape === 'square') return `<rect x="${x - r}" y="${y - r}" width="${2 * r}" height="${2 * r}" ${a}/>`;
        if (shape === 'triangle') return `<polygon points="${x},${y - r * 1.2} ${x + r * 1.1},${y + r * 0.9} ${x - r * 1.1},${y + r * 0.9}" ${a}/>`;
        if (shape === 'down') return `<polygon points="${x},${y + r * 1.2} ${x + r * 1.1},${y - r * 0.9} ${x - r * 1.1},${y - r * 0.9}" ${a}/>`;
        if (shape === 'diamond') return `<polygon points="${x},${y - r * 1.3} ${x + r * 1.3},${y} ${x},${y + r * 1.3} ${x - r * 1.3},${y}" ${a}/>`;
        return `<circle cx="${x}" cy="${y}" r="${r}" ${a}/>`;
    }

    // True when two series share a value at the same point (lineChart draws those side by side).
    const sharesPoints = (series) => series.some((a, k) => series.some((b, j) => j > k && a.values.some((v, i) => v !== null && v !== undefined && v === b.values[i])));
    const sharedNote = (series) => (sharesPoints(series) ? '<div class="dk-footnote">Where lines meet on the same value they are drawn side by side, so every shooter stays visible.</div>' : '');

    function lineChart({ series, xLabels, xs = null, left = 130, right = 90, yMin = 0, yMax, yTicks, yFmt, yTitle, highlights = [], notes = [], height = 620, circled = [], breakAfter = null, separators = [] }) {
        const w = 1728, h = height;
        const compact = height < 460;   // short charts: tighter top/bottom margins
        // Top labels ("Toughest / squad 56%"): ones closer than LABEL_W apart stack upwards, so they never overlap.
        const L0 = 130, pw0 = w - L0 - 90, nX = xLabels.length, xAt0 = (i) => L0 + (nX === 1 ? pw0 / 2 : (pw0 * i) / (nX - 1));
        const LABEL_W = 190, LEVEL_H = 60;
        const tops = notes.filter(nt => nt.top).sort((a, b) => a.i - b.i);
        tops.forEach((nt, k) => { nt.level = 0; for (let j = 0; j < k; j++) if (Math.abs(xAt0(tops[j].i) - xAt0(nt.i)) < LABEL_W && tops[j].level >= nt.level) nt.level = tops[j].level + 1; });
        const maxLevel = tops.length ? Math.max(...tops.map(nt => nt.level)) : 0;
        const topNotes = tops.length > 0;
        const L = left, R = right, T = topNotes ? (compact ? 78 : 92) + maxLevel * LEVEL_H : (compact ? 50 : 70), B = (xLabels.length > 10 ? (compact ? 100 : 120) : (compact ? 66 : 90)) + (xLabels.some(l => String(l).includes('\n')) ? 28 : 0);
        const pw = w - L - R, ph = h - T - B;
        const n = xLabels.length;
        // xs: fixed x positions (svg units), e.g. to sit under a table's columns.
        const xAt = (i) => (xs ? xs[i] : L + (n === 1 ? pw / 2 : (pw * i) / (n - 1)));
        const yAt = (v) => T + ph - (ph * (v - yMin)) / (yMax - yMin);
        const rotate = n > 10;
        let g = '';
        highlights.forEach(hl => {
            const half = n === 1 ? pw / 2 : pw / (n - 1) / 2;
            g += `<rect x="${xAt(hl.i) - half}" y="${T}" width="${2 * half}" height="${ph}" fill="${hl.fill}" opacity="0.18"/>`;
        });
        yTicks.forEach(v => {
            g += `<line x1="${L}" x2="${w - R}" y1="${yAt(v)}" y2="${yAt(v)}" stroke="#e2e8f0" stroke-width="2"/>`;
            g += `<text x="${L - 16}" y="${yAt(v) + 9}" text-anchor="end" font-size="24" fill="#475569">${esc(yFmt(v))}</text>`;
        });
        xLabels.forEach((lab, i) => {
            // Sim-pair stands: an orange ring round the label (width estimated from its length).
            if (circled.includes(i)) {
                const lw = String(lab).length * 13 + 26;
                g += rotate
                    ? `<rect transform="translate(${xAt(i)},${T + ph + 30}) rotate(-35)" x="${-lw + 10}" y="-28" width="${lw}" height="40" rx="20" fill="none" stroke="${SIM_RING}" stroke-width="3"/>`
                    : `<rect x="${xAt(i) - lw / 2}" y="${T + ph + 12}" width="${lw}" height="40" rx="20" fill="none" stroke="${SIM_RING}" stroke-width="3"/>`;
            }
            g += rotate
                ? `<text transform="translate(${xAt(i)},${T + ph + 30}) rotate(-35)" text-anchor="end" font-size="24" fill="#475569">${esc(lab)}</text>`
                : `<text x="${xAt(i)}" y="${T + ph + 40}" text-anchor="middle" font-size="24" fill="#475569">${String(lab).split('\n').map((t, k) => `<tspan x="${xAt(i)}" dy="${k ? 28 : 0}">${esc(t)}</tspan>`).join('')}</text>`;
        });
        // Vertical rules (e.g. under a table's column rule), from the top of the plot through the x labels.
        separators.forEach(x => { g += `<line x1="${x}" x2="${x}" y1="${T - 20}" y2="${h - 6}" stroke="#64748b" stroke-width="3"/>`; });
        g += `<text transform="translate(${Math.max(34, L - 96)},${T + ph / 2}) rotate(-90)" text-anchor="middle" font-size="24" fill="#475569">${esc(yTitle)}</text>`;
        // Series on the same value at the same point are spread a few pixels apart (in series
        // order), so lines that run together show as parallel lines and every marker stays visible.
        const DODGE = 12;
        const offsets = series.map(() => new Array(n).fill(0));
        for (let i = 0; i < n; i++) {
            const groups = new Map();
            series.forEach((s, k) => { const v = s.values[i]; if (v === null || v === undefined) return; const key = Math.round(v * 1e6); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(k); });
            groups.forEach(ks => { if (ks.length > 1) ks.forEach((k, j) => { offsets[k][i] = (j - (ks.length - 1) / 2) * DODGE; }); });
        }
        series.forEach((s, k) => {
            const pts = s.values.map((v, i) => (v === null || v === undefined ? null : [xAt(i), yAt(v) + offsets[k][i]]));
            let d = '', pen = false;
            pts.forEach((p, i) => { if (!p) { pen = false; return; } d += `${pen ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)} `; pen = i !== breakAfter; });
            g += `<path d="${d}" fill="none" stroke="${s.colour}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`;
            pts.forEach(p => { if (p) g += marker(s.marker, p[0], p[1], 9, s.colour); });
        });
        // Labels inside the plot: each takes the nearest free spot (up or down in 34px steps)
        // so no two overlap. Width is estimated from the text (24px bold ≈ 13.5px a character).
        const placed = [];
        const boxOf = (nt, y) => {
            const wdt = String(nt.text).length * 13.5 + 8, x = xAt(nt.i);
            const anchor = nt.i === 0 ? 'start' : (nt.i === n - 1 ? 'end' : 'middle');
            const x0 = anchor === 'start' ? x : anchor === 'end' ? x - wdt : x - wdt / 2;
            return { x0, x1: x0 + wdt, y0: y - 26, y1: y + 8 };
        };
        const clash = (b) => placed.some(o => b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1);
        notes.filter(nt => !nt.top).forEach(nt => {
            const base = yAt(nt.v) + (nt.dy || -34);
            const clamp = (y) => Math.max(T + 30, Math.min(T + ph - 10, y));
            let y = clamp(base);
            for (const off of [0, 34, -34, 68, -68, 102, -102, 136, -136]) {
                const c = clamp(base + off);
                if (!clash(boxOf(nt, c))) { y = c; break; }
            }
            nt.y = y;
            placed.push(boxOf(nt, y));
        });
        notes.forEach(nt => {
            const x = xAt(nt.i), y = nt.top ? T - 18 - (nt.level || 0) * LEVEL_H : nt.y;
            if (nt.top && nt.level) g += `<line x1="${x}" x2="${x}" y1="${y + 8}" y2="${T}" stroke="#64748b" stroke-width="2"/>`;
            const anchor = nt.i === 0 ? 'start' : (nt.i === n - 1 ? 'end' : 'middle');
            const lines = nt.top ? String(nt.text).split(/:\s*/) : [nt.text];   // "Toughest" over "squad 56%"
            const tsp = lines.map((t, k) => `<tspan x="${x}" dy="${k ? 28 : 0}">${esc(t)}</tspan>`).join('');
            g += `<text x="${x}" y="${y - 28 * (lines.length - 1)}" text-anchor="${anchor}" font-size="24" font-weight="700" fill="#0f172a" stroke="#eceef1" stroke-width="6" paint-order="stroke">${tsp}</text>`;
        });
        return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" font-family="DM Sans, system-ui, sans-serif">${g}</svg>`;
    }

    // ---------------------------------------------------------------- slides

    const chip = (s) => `<span class="dk-chip" style="background:${s.colour}"></span>`;
    // The colour dot only appears on slides with a chart, where it matches the shooter's line or bars.
    const who = (s) => esc(s.name);
    const whoDot = (s) => `${chip(s)}${esc(s.name)}`;
    // "#19 · Class B" style line from a shooter's CPSA number and class.
    const idLine = (s) => [s.cpsa && `#${s.cpsa}`, s.cls && (/^(b\/?o|birds)/i.test(s.cls) ? s.cls : `Class ${s.cls}`)].filter(Boolean).join(' · ');
    // Stands a shooter shot completely and hit every clay on.
    const cleanStands = (m, s) => m.stands.map((_, si) => si).filter(si => { const p = s.perStand[si]; return p.targets > 0 && p.shot === p.targets && p.hits === p.targets; });
    // Hits in the first and second half of the shooter's card (card order, shot clays only).
    const halves = (s) => { const mid = Math.ceil(s.seq.length / 2); return [s.seq.slice(0, mid), s.seq.slice(mid)].map(x => x.filter(e => e.hit).length); };
    // Gold heat scale for stand cells: darker = more broken. Text flips to light on the dark steps.
    const HEAT = ['#fcfaf6', '#efe1c8', '#d9bd8f', '#bb925a', '#946634', '#673f1a', '#38200a'];
    const heatIdx = (p) => Math.round(p * (HEAT.length - 1));
    const heat = (p) => (p === null ? 'transparent' : HEAT[heatIdx(p)]);
    const heatInk = (p) => (p !== null && heatIdx(p) >= 4 ? '#ffffff' : '#1e293b');
    // Gradient legend for heat-coloured cells: 0% … 100% with the HEAT steps between.
    const heatLegend = () => `<div class="dk-legend dk-heat-legend"><span>0%</span>${HEAT.map(c => `<i style="background:${c}"></i>`).join('')}<span>100%</span><span class="dk-dim">darker = more clays broken</span></div>`;
    // Blue scale for chart columns that are neither best nor worst: t 0–1, lighter = lower.
    const BLUES = ['#93c5fd', '#60a5fa', '#3b82f6', '#2563eb', '#1d4ed8', '#1e40af'];
    const blue = (t) => BLUES[Math.max(0, Math.min(BLUES.length - 1, Math.round((Number.isFinite(t) ? t : 1) * (BLUES.length - 1))))];

    // Column chart: one bar per value (0–1), optional value labels on top and a dashed average line.
    function columnChart({ values, labels, fills, w, h, avg = null, valueLabels = false, labelSize = 24, gapRatio = 0.22, centers = null, barW = null, circled = [] }) {
        const T = valueLabels ? 44 : 8, B = labelSize + 18;
        const ph = h - T - B, n = values.length;
        const slot = w / Math.max(1, n), bw = barW || slot * (1 - gapRatio);
        let g = `<line x1="0" x2="${w}" y1="${T + ph}" y2="${T + ph}" stroke="#94a3b8" stroke-width="3"/>`;
        values.forEach((v, i) => {
            const x = centers ? centers[i] - bw / 2 : i * slot + (slot - bw) / 2;
            if (v !== null && v !== undefined) {
                const bh = Math.max(v > 0 ? 4 : 0, ph * v);
                g += `<rect x="${x.toFixed(1)}" y="${(T + ph - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${fills[i]}" rx="3"/>`;
                if (valueLabels) g += `<text x="${(x + bw / 2).toFixed(1)}" y="${(T + ph - bh - 12).toFixed(1)}" text-anchor="middle" font-size="${labelSize}" font-weight="700" fill="#1e293b">${esc(fmtPct(v))}</text>`;
            }
            if (circled.includes(i)) {
                // Snug round the number, and never wider than its slot (so neighbours never touch).
                const rh = labelSize * 1.3;
                const rw = Math.min(slot - 4, Math.max(rh, String(labels[i]).length * labelSize * 0.58 + labelSize * 0.45));
                g += `<rect x="${(x + bw / 2 - rw / 2).toFixed(1)}" y="${(T + ph + 8 + labelSize * 0.64 - rh / 2).toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="${(rh / 2).toFixed(1)}" fill="none" stroke="${SIM_RING}" stroke-width="2"/>`;
            }
            g += `<text x="${(x + bw / 2).toFixed(1)}" y="${T + ph + labelSize + 8}" text-anchor="middle" font-size="${labelSize}" fill="#475569">${esc(labels[i])}</text>`;
        });
        if (avg !== null) g += `<line x1="0" x2="${w}" y1="${(T + ph - ph * avg).toFixed(1)}" y2="${(T + ph - ph * avg).toFixed(1)}" stroke="#92400e" stroke-width="3" stroke-dasharray="10 8"/>`;
        return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" font-family="DM Sans, system-ui, sans-serif">${g}</svg>`;
    }

    // How many rows a .dk-keys line of shooter keys takes in `width` px (flex-wrap, 36px gaps;
    // marker 36 + gap 10 + bold 24px name ≈ 14px a character, plus `extra` characters each).
    function keyRowCount(names, width = 1728, extra = 0) {
        let rows = 1, x = 0;
        names.forEach(nm => {
            const w = 46 + (String(nm).length + extra) * 14;
            if (x && x + 36 + w > width) { rows++; x = w; } else x += (x ? 36 : 0) + w;
        });
        return rows;
    }

    // Stands thrown as sim pairs (English Sporting) get an orange ring round their number.
    const SIM_RING = '#f97316';
    const simIdx = (m) => m.stands.map((st, i) => (st.sim ? i : -1)).filter(i => i >= 0);
    const simKey = (m) => (simIdx(m).length ? `<span class="dk-sim-key"><svg width="24" height="24" viewBox="0 0 24 24" style="display:inline-block;vertical-align:-4px;margin-right:6px"><circle cx="12" cy="12" r="10" fill="none" stroke="${SIM_RING}" stroke-width="3"/></svg>ringed = sim pairs</span>` : '');
    const simNote = (m) => (simIdx(m).length ? `\nRinged ${m.SL.toLowerCase()} numbers: pairs thrown as sim pairs (${simIdx(m).map(i => m.stands[i].id).join(', ')}).` : '');

    // "100 Registered Sporting": the round's clay count and the discipline's short name.
    const SHORT_DISCIPLINE = { sporting: 'Sporting', sportrap: 'Sportrap', compak: 'Compak Sporting', skeet: 'Skeet' };
    const registeredLine = (m) => `${sum(m.stands.map(st => st.targets)) + (m.data.optionLabel ? 1 : 0)} Registered ${SHORT_DISCIPLINE[m.data.discipline.id] || m.data.discipline.name}`;

    function buildSlides(m, title) {
        const slides = [];
        const SL = m.SL;
        const tight = m.shooters.length > 6 ? ' dk-tight' : '';   // big squads: tighter table rows
        const add = (cls, body, notes) => slides.push({ cls, body, notes });
        const D = m.data;
        m.wx = weatherFacts(D);
        m.seed = roundSeed(m, title);
        m.used = {};
        m.ai = activeAi(m);
        const A = m.ai;
        const say = (slot, fallback) => (A && A[slot]) || fallback();
        const meta = [D.discipline.name, D.ground, D.event, ukDate(D.date)].filter(Boolean).map(esc).join(' · ');
        const incomplete = m.shooters.filter(s => s.unshot > 0);
        const fewer = m.shooters.filter(s => s.shot < Math.max(...m.shooters.map(x => x.shot)));
        const compareNote = fewer.length ? `<div class="dk-note">${esc(joinNames(fewer.map(s => s.name)))} shot fewer clays than the rest, so everyone is compared by hit rate (%).</div>` : '';

        // 1. Cover
        add('dk-cover', `
            <div class="dk-kicker">${meta}</div>
            <h1 class="dk-title">${esc(plainTitle(title))}</h1>
            ${D.registered ? `<div class="dk-registered">${esc(registeredLine(m))}</div>` : ''}
            <div class="dk-gag">${esc([say('cover', () => coverGag(m)), say('weather', () => weatherGag(m))].filter(Boolean).join(' '))}</div>
            ${D.weather ? `<div class="dk-weather">Conditions: ${esc(D.weather)}</div>` : ''}
            `,
            `Squad: ${m.shooters.length} shooters, ${m.squad.shot} clays shot, ${m.squad.hits} hits (${fmtPct(m.squad.rate)}), ${m.squad.misses} misses.${D.weather ? `\nWeather: ${D.weather}` : ''}`);

        // 3. Final standings
        {
            const R = m.ranked, L = R[0];
            const sameShot = m.shooters.every(s => s.shot === L.shot);
            const scoreOf = (s) => (sameShot ? `${s.hits}` : fmtPct(s.rate));
            const classLabel = (c) => (/^(b\/?o|birds)/i.test(c) ? 'Birds only (B/O)' : `Class ${c}`);
            const CLASS_RANK = { AAA: 0, AA: 1, A: 2, B: 3, C: 4 };
            const rankOf = (s) => CLASS_RANK[String(s.cls || '').toUpperCase()];
            // Higher-class shooters finishing below someone from a lower class.
            const upset = R.filter((s, i) => rankOf(s) !== undefined && R.slice(0, i).some(o => rankOf(o) !== undefined && rankOf(o) > rankOf(s) && o.rate > s.rate));
            const gap = podiumGap(m);
            const avgHits = m.shooters.length ? m.squad.hits / m.shooters.length : 0;
            const tile = (label, big, sub, cls = '') => `<div class="dk-tile ${cls}"><div class="dk-tile-label">${label}</div><div class="dk-tile-big">${big}</div><div class="dk-tile-sub">${sub}</div></div>`;
            const fourth = upset.length
                ? tile(`Beaten by a lower class`, upset.length, esc(joinNames(upset.map(s => s.name))))
                : gap ? tile('Winning margin', esc(gap.targets !== null ? gap.targets : `${gap.pct}`), esc(gap.targets !== null ? `targets · ${L.name} over ${R[1].name}` : `percentage points · ${L.name} over ${R[1].name}`))
                    : tile('Hit rate', fmtPct(L.rate), esc(L.name));
            const classes = [...new Set(m.shooters.map(s => s.cls).filter(Boolean))]
                .sort((x, y) => (CLASS_RANK[x.toUpperCase()] ?? 9) - (CLASS_RANK[y.toUpperCase()] ?? 9) || x.localeCompare(y));
            const big = R.length > 6;
            const showClasses = classes.length > 1 && !big;   // one class: its winner is the high gun
            const tightRows = big || (R.length > 4 && showClasses);   // leave room for the class winners
            add('', `
                <h2 class="dk-h">Final standings</h2>
                <div class="dk-tiles">
                    ${tile('High gun', scoreOf(L), esc([L.name, L.cls && classLabel(L.cls)].filter(Boolean).join(' · ')), 'dk-tile-gold')}
                    ${tile('Squad average', sameShot ? avgHits.toFixed(1) : fmtPct(m.squad.rate), sameShot ? `out of ${L.shot}` : 'hit rate')}
                    ${tile('Clays survived', m.squad.misses, 'went home unharmed')}
                    ${fourth}
                </div>
                <div class="dk-standings${tightRows ? ' dk-standings-tight' : ''}">
                    <div class="dk-hd">#</div><div class="dk-hd">Shooter</div><div class="dk-hd dk-c">${sameShot ? 'Score' : 'Rate'}</div><div class="dk-hd">Gap</div><div class="dk-hd">Out of ${sameShot ? L.shot : '100%'}</div>
                    ${R.map((s, i) => {
                        const g = i ? scoreGap(L.hits, L.shot, s.hits, s.shot) : null;
                        const lead = i === 0 ? ' dk-st-lead' : '';
                        const sub = [idLine(s), `${s.hits}/${s.shot} · ${fmtPct(s.rate)}`, s.unshot ? `${s.unshot} not shot` : ''].filter(Boolean).join(' · ');
                        return `<div class="dk-st-rank${lead}">${i + 1}</div>
                            <div class="dk-st-who${lead}"><div class="dk-strong dk-line">${who(s)}</div>${tightRows ? '' : `<div class="dk-dim">${esc(sub)}</div>`}</div>
                            <div class="dk-st-score${lead}">${scoreOf(s)}</div>
                            <div class="dk-st-gap${lead}">${g ? `−${g.targets !== null ? g.targets : `${g.pct} pts`}` : '—'}</div>
                            <div class="dk-st-bar${lead}"><div class="dk-bar"><span style="width:${Math.round((s.rate || 0) * 100)}%"></span></div></div>`;
                    }).join('')}
                </div>
                ${showClasses ? `<div class="dk-hd dk-classes-h">Class winners (in this squad)</div><div class="dk-classes">${classes.map(c => {
                    const top = leadersBy(m.shooters.filter(s => s.cls === c), s => s.rate);
                    return `<div class="dk-class"><div class="dk-dim">${esc(classLabel(c))}</div><div class="dk-strong">${esc(joinNames(top.map(s => s.name)))} · ${scoreOf(top[0])}</div></div>`;
                }).join('')}</div>` : ''}`,
                R.map((s, i) => `${i + 1}. ${s.name}${s.cls ? ` (${classLabel(s.cls)})` : ''} ${s.hits}/${s.shot} = ${fmtPct(s.rate)}`).join('\n')
                + `\nSquad average ${sameShot ? `${avgHits.toFixed(1)} out of ${L.shot}` : fmtPct(m.squad.rate)}; ${m.squad.misses} clays missed.`
                + (upset.length ? `\nBeaten by a lower class: ${upset.map(s => s.name).join(', ')}.` : ''));
        }

        // 2. Squad
        const hasGun = m.shooters.some(s => s.gun), hasCart = m.shooters.some(s => s.cartridges);
        // Guns and cartridges sit on the squad slide (long text wraps; big squads get tighter rows).
        const kitList = m.shooters.filter(s => s.gun || s.cartridges);
        const longKit = m.shooters.some(s => (s.gun || '').length + (s.cartridges || '').length > 50);
        const showCpsa = m.shooters.some(s => s.cpsa), showCls = m.shooters.some(s => s.cls), showGun = hasGun, showCart = hasCart;
        const cols = ['Shooter', 'Clays', showCpsa && 'CPSA no.', showCls && 'Class', showGun && 'Gun', showCart && 'Cartridges', 'Roast'].filter(Boolean);
        const tmpl = ['max-content', '0.5fr', showCpsa && '0.7fr', showCls && '0.5fr', showGun && '1fr', showCart && (longKit ? '1.3fr' : '1fr'), '2.4fr'].filter(Boolean).join(' ');
        add('', `
            <h2 class="dk-h">The squad</h2>
            <div class="dk-sub">${plural(m.shooters.length, 'shooter')} · ${m.squad.shot} clays · ${m.squad.hits} hits · ${fmtPct(m.squad.rate)} squad hit rate</div>
            ${kitList.length ? slideRoast(say('kit', () => kitRoast(m, kitList))) : ''}
            <div class="dk-grid${m.shooters.length > 6 || (longKit && m.shooters.length > 4) ? ' dk-tight' : ''}" style="grid-template-columns:${tmpl}">
                ${cols.map(c => `<div class="dk-hd">${c}</div>`).join('')}
                ${m.shooters.map(s => [
                    `<div class="dk-strong dk-nowrap">${who(s)}</div>`,
                    `<div>${s.shot}${s.unshot ? ` <span class="dk-dim">(${s.unshot} not shot)</span>` : ''}</div>`,
                    showCpsa && `<div>${esc(s.cpsa || '–')}</div>`,
                    showCls && `<div>${esc(s.cls || '–')}</div>`,
                    showGun && `<div>${esc(s.gun || '–')}</div>`,
                    showCart && `<div>${esc(s.cartridges || '–')}</div>`,
                    `<div class="dk-roast">${esc(A?.squad[s.name] || squadRoast(m, s))}${(() => { const t = A?.squad[s.name] ? null : noteAbout(m, s); return t ? ` <span class="dk-note-quote">${esc(pick(m, `notes:${s.name}`, ['Notes say:', 'On the record:', 'The notes add:']))} “${esc(clip(t, 90))}”</span>` : ''; })()}</div>`
                ].filter(Boolean).join('')).join('')}
            </div>
            ${compareNote}`,
            m.shooters.map(s => `${s.name}: ${s.hits}/${s.shot} (${fmtPct(s.rate)})${s.unshot ? `, ${s.unshot} not shot` : ''}${s.gun ? `, gun ${s.gun}` : ''}${s.cartridges ? `, cartridges ${s.cartridges}` : ''}`).join('\n')
            + `\nSquad: ${m.squad.hits}/${m.squad.shot} (${fmtPct(m.squad.rate)}).`);

        // 4. Milestones (only the counts shorter than the full card): the table, then each shooter's
        // hit rate at every milestone and the full card as a line chart below it. First, before a vertical
        // rule, the first 3 / 4 / 5 / 6 pairs (6 / 8 / 10 / 12 clays) of every stand added up; the chart runs
        // under those columns too but its line breaks at the rule (they aren't a point in the round).
        if (m.milestones.length || m.standFirsts.length) {
            const SF = m.standFirsts;
            const full = m.shooters[0] ? m.shooters[0].scheduled : '';
            const msSeries = m.shooters.map(s => ({ colour: s.colour, marker: s.marker, values: [...SF.map(f => f.rows[s.k].rate), ...m.milestones.map(ms => ms.rows[s.k].rate), s.rate] }));
            const msVals = msSeries.flatMap(s => s.values).filter(v => v !== null && v !== undefined);
            // Zoom the y axis to the scores (10% steps), so close races don't look flat.
            const yLo = msVals.length ? Math.max(0, Math.floor((Math.min(...msVals) - 0.05) * 10) / 10) : 0;
            const yHi = msVals.length ? Math.min(1, Math.ceil((Math.max(...msVals) + 0.05) * 10) / 10) : 1;
            const yStep = yHi - yLo > 0.5 ? 0.2 : 0.1;
            const msTicks = []; for (let v = yLo; v <= yHi + 1e-9; v += yStep) msTicks.push(Math.round(v * 100) / 100);
            // Chart points sit under the table's columns: the grid is 1.3fr + one 1fr per column with 2px
            // gaps across the same 1728px width as the chart. With the per-stand columns there are more of
            // them, so the Shooter column is sized from the longest name. Score and percentage share one line
            // when the columns are wide enough (down to 22px); otherwise the percentage goes under the score
            // (set smaller if need be, and names shortened to "A. Surname" rather than go below 22px).
            const nCols = m.milestones.length + 1, allCols = nCols + SF.length;
            const rowsOf = (fn) => m.shooters.flatMap(s => [fn(s), ...m.milestones.map(ms => fn(ms.rows[s.k])), ...SF.map(f => fn(f.rows[s.k]))]);
            const lineW = Math.max(...rowsOf(row => `${row.hits}/${row.shot} · ${fmtPct(row.rate)} ★`.length));
            const stackW = Math.max(...rowsOf(row => Math.max(`${row.hits}/${row.shot}`.length, `${fmtPct(row.rate)} ★`.length)));
            const shortName = (name) => { const w = String(name).trim().split(/\s+/); return w.length > 1 ? `${w[0].charAt(0)}. ${w.slice(1).join(' ')}` : String(name); };
            const nameW = (names) => Math.min(500, Math.max(180, Math.max(...names.map(n => String(n).length)) * 15 + 100));   // 26px bold + chip + padding
            let colW, firstW, cellFs = 26, short = false, stack = false;
            const layout = () => {
                if (SF.length) {
                    firstW = nameW(m.shooters.map(s => (short ? shortName(s.name) : s.name)));
                    colW = (1728 - firstW - 2 * allCols) / allCols;
                } else {
                    colW = (1728 - 2 * allCols) / (1.3 + allCols); firstW = 1.3 * colW;
                }
                // One line, set down to 22px if that's what it takes; below that, stack.
                const lineFs = Math.min(26, Math.floor((colW - 14) / (lineW * 0.55)));
                stack = lineFs < 22;
                cellFs = stack ? Math.max(15, Math.min(26, Math.floor((colW - 12) / (stackW * 0.58)))) : lineFs;
            };
            layout();
            if (SF.length && stack && cellFs < 22) { short = true; layout(); }
            const mcols = SF.length ? `${firstW.toFixed(1)}px repeat(${allCols}, minmax(0, 1fr))` : `1.3fr ${m.milestones.map(() => '1fr').join(' ')} 1fr`;
            const cell = (row, lead, rule) => (stack
                ? `<div class="dk-c dk-stack dk-ms-cell${rule ? ' dk-grp' : ''} ${lead ? 'dk-lead' : ''}"${cellFs < 26 ? ` style="font-size:${cellFs}px"` : ''}><span>${row.hits}/${row.shot}</span><span>${fmtPct(row.rate)}${lead ? ' ★' : ''}</span></div>`
                : `<div class="dk-c dk-ms-cell${rule ? ' dk-grp' : ''} ${lead ? 'dk-lead' : ''}"${cellFs < 26 ? ` style="font-size:${cellFs}px"` : ''}>${row.hits}/${row.shot} · ${fmtPct(row.rate)}${lead ? ' ★' : ''}</div>`);
            const colX = (i) => firstW + 2 + i * (colW + 2);
            const msXs = Array.from({ length: allCols }, (_, i) => colX(i) + colW / 2);
            const nSh = m.shooters.length, keyRows = keyRowCount(m.shooters.map(s => s.name), 1728 - firstW);   // the key sits under the plot only
            // About 920px below the top padding: heading + subtitle, roast, table, keys; the chart takes the
            // rest. Under 220px it would be too flat to read, so it is left out (the table says it all).
            const subText = [SF.length ? `First ${SF.length > 1 ? 'N' : SF[0].k / 2} pairs = only the first ${joinNames(SF.map(f => String(f.k / 2)))} pairs of every stand` : '', m.milestones.length ? `Running score after the first ${joinNames(m.milestones.map(ms => String(ms.k)))} clays` : ''].filter(Boolean).join(' · ') + ' · ★ = leader (by hit rate)';
            const hdrExtra = !SF.length ? 0 : colW < 170 ? 75 : colW < 260 ? 36 : 0;   // headers wrapping onto 2–3 lines
            const msRoom = 920 - 120 - 80 - 50 - nSh * (stack ? Math.round(cellFs * 2.2 + 8) : 48) - keyRows * 44 - 22 - (SF.length && subText.length * 12 > 1728 ? 38 : 0) - hdrExtra;
            const msChart = allCols >= 2 && msRoom >= 220;
            const msChartH = Math.min(480, msRoom);
            // Keep at least ~44px between y-axis labels.
            while (msTicks.length > 2 && (msChartH - 140) / (msTicks.length - 1) < 44) {
                const keep = msTicks.filter((_, i) => i % 2 === 0);
                // (the top value stays only if it lands on the thinned step; otherwise it would crowd its neighbour)
                msTicks.splice(0, msTicks.length, ...keep);
            }
            const nameCell = (s) => `<div class="dk-strong dk-nowrap dk-clip">${msChart ? chip(s) : ''}${esc(short ? shortName(s.name) : s.name)}</div>`;
            add('dk-alt', `
                <h2 class="dk-h">Milestones</h2>
                <div class="dk-sub">${SF.length ? subText : `The running score after the first ${joinNames(m.milestones.map(ms => String(ms.k)))} clays of the card · ★ = leader at that point (by hit rate)`}</div>
                ${m.milestones.length ? slideRoast(say('milestones', () => milestoneRoast(m))) : ''}
                <div class="dk-grid dk-tight" style="grid-template-columns:${msChart || SF.length ? mcols : `minmax(0, 380px) ${m.milestones.map(() => '1fr').join(' ')} 1fr`}">
                    <div class="dk-hd">Shooter</div>
                    ${SF.map(f => `<div class="dk-hd dk-c">First ${f.k / 2} pairs</div>`).join('')}
                    ${m.milestones.map((ms, i) => `<div class="dk-hd dk-c${SF.length && !i ? ' dk-grp' : ''}">After ${ms.k}</div>`).join('')}
                    <div class="dk-hd dk-c${SF.length && !m.milestones.length ? ' dk-grp' : ''}">Full card (${full})</div>
                    ${m.shooters.map(s => `${nameCell(s)}${SF.map(f => cell(f.rows[s.k], f.leaders.includes(s))).join('')}${m.milestones.map((ms, i) => cell(ms.rows[s.k], ms.leaders.includes(s), SF.length && !i)).join('')}${cell(s, false, SF.length && !m.milestones.length)}`).join('')}
                </div>
                ${msChart ? `<div class="dk-chart dk-ms-chart">${lineChart({
                    series: msSeries,
                    xLabels: SF.length
                        ? [...SF.map(f => `First ${f.k / 2}\npairs`), ...m.milestones.map(ms => `After ${ms.k}`), `Full card\n(${full})`]
                        : [...m.milestones.map(ms => `After ${ms.k}`), `Full card (${full})`],
                    xs: msXs, left: firstW, right: 0,   // y axis at the right edge of the Shooter column
                    breakAfter: SF.length ? SF.length - 1 : null,
                    separators: SF.length ? [colX(SF.length) + 1.5] : [],
                    yMin: yLo, yMax: yHi, yTicks: msTicks, yFmt: v => `${Math.round(v * 100)}%`, yTitle: 'Hit rate',
                    height: msChartH
                })}</div>
                <div class="dk-keys" style="margin-left:${firstW.toFixed(1)}px">${m.shooters.map(s => `<div><svg width="36" height="36" viewBox="0 0 36 36">${marker(s.marker, 18, 18, 10, s.colour)}</svg><strong>${esc(s.name)}</strong></div>`).join('')}</div>` : ''}`,
                SF.map(f => `First ${f.k / 2} pairs (${f.k} clays) of every stand: ` + m.shooters.map(s => `${s.name} ${f.rows[s.k].hits}/${f.rows[s.k].shot} (${fmtPct(f.rows[s.k].rate)})`).join(', ') + '\n').join('')
                + m.milestones.map(ms => `After ${ms.k} clays: ` + m.shooters.map(s => `${s.name} ${ms.rows[s.k].hits}/${ms.rows[s.k].shot} (${fmtPct(ms.rows[s.k].rate)})`).join(', ')).join('\n')
                + `\nFull card: ` + m.shooters.map(s => `${s.name} ${s.hits}/${s.shot} (${fmtPct(s.rate)})`).join(', ')
                + (msChart ? `\nChart: each shooter's hit rate${SF.length ? ' on the first pairs of every stand, then (after the rule)' : ''} at every milestone and at the end of the card.` : ''));
        }

        // 5. Stand by stand: shooters down the side, stands along the top (paged when there are many),
        // then the squad's hit rate per stand as columns and the toughest / easiest / closest cards.
        const played = m.stands.map((_, si) => si).filter(si => m.squad.perStand[si].shot > 0);
        const rates = m.stands.map((_, si) => m.squad.perStand[si].rate);
        const hiR = Math.max(...played.map(si => rates[si])), loR = Math.min(...played.map(si => rates[si]));
        const fills = rates.map(r => (r === null ? '#e2e8f0' : played.length > 1 && r === hiR ? '#16a34a' : played.length > 1 && r === loR ? '#dc2626' : blue((r - loR) / (hiR - loR))));
        // Callouts: hardest, easiest and the stand where the squad was closest together.
        const present = (si) => m.shooters.filter(s => s.perStand[si].shot > 0);
        const bestOn = (si) => leadersBy(present(si), s => s.standPcts[si]);
        const hard = m.worst, easy = m.best;
        let level = null;
        if (m.shooters.length > 1) played.forEach(si => {
            const ps = present(si).map(s => s.standPcts[si]);
            if (ps.length < 2) return;
            const spread = Math.max(...ps) - Math.min(...ps);
            if (si !== hard && si !== easy && (!level || spread < level.spread)) level = { si, spread };
        });
        const line = (si) => `${m.squad.perStand[si].hits} of ${m.squad.perStand[si].shot}`;
        const callouts = [];
        if (hard !== undefined && played.length > 1) {
            const b = bestOn(hard);
            callouts.push({ cls: 'bad', head: `Toughest · ${m.standName(hard)}`, text: `${fmtPct(rates[hard])} for the squad (${line(hard)}). Best there: ${joinNames(b.map(s => s.name))} with ${b[0].perStand[hard].hits}/${b[0].perStand[hard].shot}.` });
        }
        if (easy !== undefined && easy !== hard) {
            const clean = present(easy).filter(s => s.perStand[easy].hits === s.perStand[easy].targets && s.perStand[easy].shot === s.perStand[easy].targets);
            callouts.push({ cls: 'good', head: `Easiest · ${m.standName(easy)}`, text: `${fmtPct(rates[easy])} for the squad (${line(easy)}).${clean.length ? ` Clean: ${joinNames(clean.map(s => s.name))}.` : ''}` });
        }
        if (level) {
            const ps = present(level.si);
            const hs = ps.map(s => s.perStand[level.si].hits), lo = Math.min(...hs), hi = Math.max(...hs), n = ps[0].perStand[level.si].shot;
            const sameN = ps.every(s => s.perStand[level.si].shot === n);
            callouts.push({ cls: 'blue', head: `Closest · ${m.standName(level.si)}`, text: sameN ? (lo === hi ? `Everyone scored ${lo}/${n}.` : `Every shooter scored between ${lo} and ${hi} out of ${n}.`) : `The squad was within ${Math.round(level.spread * 100)} percentage points of each other.` });
        }
        const perPage = m.nStands <= 15 ? m.nStands : Math.ceil(m.nStands / Math.ceil(m.nStands / 15));
        const nS = m.shooters.length;
        for (let start = 0; start < m.nStands; start += perPage) {
            const idx = m.stands.map((_, i) => i).slice(start, start + perPage);
            const last = start + perPage >= m.nStands;
            // The name column is as wide as the longest name (chip + bold 26px ≈ 15px a character).
            const nameColW = Math.min(460, Math.max(220, Math.max(...m.shooters.map(s => String(s.name).length)) * 16 + 84));
            const colW = Math.max(72, Math.min(118, Math.floor((1728 - nameColW - (last ? 170 : 0)) / idx.length)));
            const scols = `${nameColW}px repeat(${idx.length}, ${colW}px)${last ? ' 170px' : ''}`;
            // Shooters' cells show hits only; the squad row and the totals keep the hit rate too.
            const cell = (h, n, extra = '', withPct = true) => `<div class="dk-c dk-cell ${n ? '' : 'bnone'} ${extra}" style="${n ? `background:${heat(pct(h, n))};color:${heatInk(pct(h, n))}` : ''}">${n ? `<span class="dk-hn">${h}<span class="dk-hn-of">/${n}</span></span>${withPct ? `<span class="dk-hp">${fmtPct(pct(h, n))}</span>` : ''}` : '–'}</div>`;
            // Rows share the height below the header (about 690px) but a cell is never taller than it is wide.
            // The squad row needs room for two lines (≥ 68px).
            const rowH = Math.max(52, Math.min(colW, Math.floor(((simIdx(m).length ? 650 : 690) - (nS > 8 ? 12 : 0)) / (nS + 1))));
            const hn = Math.round(Math.max(26, Math.min(40, rowH * 0.36)) * (colW < 96 ? 0.86 : 1));
            add('', `
                <h2 class="dk-h">${SL} by ${SL.toLowerCase()}${m.nStands > perPage ? ` <span class="dk-dim">(${start + 1}–${Math.min(start + perPage, m.nStands)})</span>` : ''}</h2>
                <div class="dk-sub dk-sub-row"><span>Hits / clays for every ${SL.toLowerCase()}; hit rate for the squad and totals</span>${heatLegend()}</div>
                <div class="dk-grid dk-tight dk-sbs dk-sbs-hits${nS > 6 ? ' dk-sbs-tight' : ''}" style="grid-template-columns:${scols};grid-template-rows:auto repeat(${nS}, ${rowH}px) ${Math.max(rowH, 68)}px;--hn:${hn}px">
                    <div class="dk-hd">Shooter</div>${idx.map(si => `<div class="dk-hd dk-c dk-stack"><span class="dk-sim-ring${m.stands[si].sim ? '' : ' dk-ring-off'}">${esc(m.stands[si].id)}</span><span class="dk-dim dk-small">${m.stands[si].targets}</span></div>`).join('')}${last ? '<div class="dk-hd dk-c">Total</div>' : ''}
                    ${m.shooters.map(s => `<div class="dk-strong dk-nowrap">${who(s)}</div>${idx.map(si => cell(s.perStand[si].hits, s.perStand[si].shot, '', false)).join('')}${last ? cell(s.hits, s.shot, 'dk-total-col') : ''}`).join('')}
                    <div class="dk-strong dk-squad-row">Squad</div>${idx.map(si => cell(m.squad.perStand[si].hits, m.squad.perStand[si].shot, 'dk-squad-row')).join('')}${last ? cell(m.squad.hits, m.squad.shot, 'dk-total-col dk-squad-row') : ''}
                </div>${simKey(m) ? `<div class="dk-note">${simKey(m)}</div>` : ''}`,
                idx.map(si => `${m.standName(si)}: ` + m.shooters.map(s => `${s.name} ${s.perStand[si].hits}/${s.perStand[si].shot}`).join(', ') + ` | squad ${line(si)} (${fmtPct(rates[si])})`).join('\n')
                );
        }

        // 5c. Shooter profiles: each shooter's stand-by-stand hit rate as columns (6 per slide)
        {
            const avg = m.squad.rate;
            const fill = (s, si) => { const p = s.perStand[si]; if (!p.shot) return '#e2e8f0'; return p.hits === p.targets && p.shot === p.targets ? '#16a34a' : s.standPcts[si] >= avg ? blue(avg < 1 ? (s.standPcts[si] - avg) / (1 - avg) : 1) : '#dc2626'; };
            const verdict = (s) => A?.verdicts[s.name] || streakRoast(m, s);
            const bestWorst = (s) => {
                const valid = m.stands.map((_, si) => si).filter(si => s.perStand[si].shot);
                const b = valid.slice().sort((a, c) => s.standPcts[c] - s.standPcts[a] || a - c)[0];
                const w = valid.slice().sort((a, c) => s.standPcts[a] - s.standPcts[c] || a - c)[0];
                return b === undefined ? null : { b, w };
            };
            const pages = [];
            const perProfile = Math.ceil(m.ranked.length / Math.ceil(m.ranked.length / 6));   // balanced pages
            for (let i = 0; i < m.ranked.length; i += perProfile) pages.push(m.ranked.slice(i, i + perProfile));
            pages.forEach((group, pi) => {
                // Equal panels: 1–2 and 4 shooters in two columns (4 = 2×2), otherwise three; every
                // panel in a slide has the same size (equal rows, see .dk-profiles).
                const cols = group.length <= 2 || group.length === 4 ? 2 : 3;
                const rowsN = Math.ceil(group.length / cols);
                const cw = cols === 2 ? 820 : 530;
                // The whole name on one line: shrink it (34px → 26px), then try "A. Surname", then the surname.
                const profName = (s, cw) => {
                    const room = cw - 48 - 36 - 14 - (String(s.hits).length * 28 + (String(s.shot).length + 1) * 15 + 4);
                    const w = String(s.name).trim().split(/\s+/);
                    const tries = [s.name, ...(w.length > 1 ? [`${w[0].charAt(0)}. ${w.slice(1).join(' ')}`, w.slice(1).join(' ')] : [])];
                    for (const t of tries) for (const fs of [34, 30, 26]) if (t.length * fs * 0.5 <= room) return `<span class="dk-prof-name dk-line" style="font-size:${fs}px">${chip(s)}${esc(t)}</span>`;
                    return `<span class="dk-prof-name dk-line" style="font-size:26px">${chip(s)}${esc(tries[tries.length - 1])}</span>`;
                };
                add(pi % 2 ? 'dk-alt' : '', `
                    <h2 class="dk-h">Shooter profiles${pages.length > 1 ? ` <span class="dk-dim">(${pi + 1}/${pages.length})</span>` : ''}</h2>
                    <div class="dk-legend dk-prof-legend"><span><i style="background:#16a34a"></i>Clean ${SL.toLowerCase()}</span><span><i style="background:linear-gradient(90deg, ${BLUES[0]}, ${BLUES[BLUES.length - 1]})"></i>At or above squad average (darker = higher)</span><span><i style="background:#dc2626"></i>Below squad average</span><span><i class="dk-dash"></i>Squad average (${fmtPct(avg)})</span>${simKey(m)}</div>
                    <div class="dk-profiles" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr))">
                        ${group.map(s => {
                            const clean = cleanStands(m, s);
                            const [f, b] = halves(s);
                            return `<div class="dk-profile">
                                <div class="dk-prof-head">${profName(s, cw)}<span class="dk-prof-score">${s.hits}<span class="dk-dim">/${s.shot}</span></span></div>
                                ${columnChart({ values: s.standPcts, labels: m.stands.map(st => st.id), fills: m.stands.map((_, si) => fill(s, si)), w: cw - 48, h: rowsN > 1 ? 100 : cols === 2 ? 200 : 200, avg, labelSize: m.nStands > 13 ? 18 : 22, gapRatio: 0.18, circled: simIdx(m) })}
                                <div class="dk-prof-stats">
                                    <div><span class="dk-dim">Longest run</span><strong>${s.hitStreak.len}</strong><span class="dk-dim">${s.hitStreak.len ? esc(`${SL === 'Station' ? 'Stn' : 'St'} ${shortPos(m, s.hitStreak.from)} → ${shortPos(m, s.hitStreak.to)}`) : '&nbsp;'}</span></div>
                                    <div><span class="dk-dim">Clean ${SL.toLowerCase()}s</span><strong>${clean.length}</strong><span class="dk-dim">${clean.length ? esc(clean.map(si => m.stands[si].id).join(', ')) : 'none'}</span></div>
                                    <div><span class="dk-dim">1st / 2nd half</span><strong>${f}/${b}</strong><span class="dk-dim">&nbsp;</span></div>
                                </div>
                                ${(() => { const bw = bestWorst(s); return bw ? `<div class="dk-prof-bw"><span>Best <strong>${esc(m.standName(bw.b))}</strong> ${fmtPct(s.standPcts[bw.b])}</span><span>Worst <strong>${esc(m.standName(bw.w))}</strong> ${fmtPct(s.standPcts[bw.w])}</span></div>` : ''; })()}
                                <div class="dk-roast dk-prof-verdict">“${esc(verdict(s))}”</div>
                            </div>`;
                        }).join('')}
                    </div>`,
                    group.map(s => { const [f, b] = halves(s); const c = cleanStands(m, s); return `${s.name}: ${s.hits}/${s.shot}; longest run ${s.hitStreak.len}; clean ${SL.toLowerCase()}s ${c.length ? c.map(si => m.stands[si].id).join(', ') : 'none'}; first half ${f}, second half ${b}; longest miss streak ${s.missStreak.len}${(() => { const bw = bestWorst(s); return bw ? `; best ${m.standName(bw.b)} ${fmtPct(s.standPcts[bw.b])}, worst ${m.standName(bw.w)} ${fmtPct(s.standPcts[bw.w])}` : ''; })()}. Verdict: ${verdict(s)}`; }).join('\n')
                    + `\nGreen = clean ${SL.toLowerCase()}, blue = at or above the squad average (darker = higher), red = below it. Dashed line = squad average ${fmtPct(avg)}.` + simNote(m));
            });
        }

        // 6. Hit rate per stand
        const xLabels = m.stands.map((_, si) => m.standName(si));
        const disasters = m.stands.map((_, si) => si).filter(si => m.squad.perStand[si].rate !== null && (si === m.worst || m.squad.perStand[si].rate < 0.4));
        const bestSt = m.best !== undefined && m.best !== m.worst && !disasters.includes(m.best) ? m.best : undefined;
        const showChart = nS <= 8 && played.length > 1;
        const keyRows = keyRowCount([...m.shooters.map(s => s.name), ...(simIdx(m).length ? ['ringed = sim pairs'] : [])]), shared = sharesPoints(m.shooters.map(s => ({ values: s.standPcts })));
        const squadChartH = nS > 6 ? 130 : 150;
        // Everything below the heading has about 880px; the line chart takes what the rest leaves (≥ 300px).
        const lineH = Math.max(300, Math.min(620, 880 - keyRows * 44 - (showChart ? squadChartH + 30 : 0) - (shared || showChart ? 36 : 0) - 20));
        add('dk-alt', `
            <h2 class="dk-h">Hit rate per ${SL.toLowerCase()}</h2>
            <div class="dk-chart">${lineChart({
                series: m.shooters.map(s => ({ colour: s.colour, marker: s.marker, values: s.standPcts })),
                xLabels, yMax: 1, yTicks: [0, 0.25, 0.5, 0.75, 1], yFmt: v => `${v * 100}%`, yTitle: 'Hit rate',
                highlights: [...disasters.map(i => ({ i, fill: '#ef4444' })), ...(bestSt !== undefined ? [{ i: bestSt, fill: '#16a34a' }] : [])],
                height: lineH, circled: simIdx(m)
            })}</div>
            <div class="dk-keys">${m.shooters.map(s => `<div><svg width="36" height="36" viewBox="0 0 36 36">${marker(s.marker, 18, 18, 10, s.colour)}</svg><strong>${esc(s.name)}</strong></div>`).join('')}${simKey(m) ? `<div>${simKey(m)}</div>` : ''}</div>
            ${shared || showChart ? `<div class="dk-note dk-shared-note"><span>${shared ? 'Where lines meet on the same value they are drawn side by side.' : ''}</span>${showChart ? `<strong>Below: squad hit rate per ${SL.toLowerCase()}</strong>` : ''}</div>` : ''}
            ${showChart ? (() => {
                // Same x positions as the line chart above (L = 130, R = 90 on a 1728 width), so each stand lines up.
                const nn = m.nStands, pw = 1728 - 220, step = nn > 1 ? pw / (nn - 1) : pw;
                const centers = m.stands.map((_, i) => (nn === 1 ? 130 + pw / 2 : 130 + step * i));
                return `<div class="dk-chart dk-squad-chart">${columnChart({ values: rates, labels: m.stands.map(st => st.id), fills, w: 1728, h: squadChartH, valueLabels: true, labelSize: m.nStands > 16 ? 20 : 24, centers, barW: Math.min(160, step * 0.7), circled: simIdx(m) })}</div>`;
            })() : ''}`,
            m.shooters.map(s => `${s.name}: ` + s.standPcts.map((p, si) => `${m.standName(si)} ${fmtPct(p)}`).join(', ')).join('\n')
            + (disasters.length ? `\nShaded red: ${disasters.map(i => `${m.standName(i)} (squad ${fmtPct(m.squad.perStand[i].rate)})`).join(', ')}.` : '')
            + (bestSt !== undefined ? `\nShaded green: ${m.standName(bestSt)}, the squad's best (${fmtPct(m.squad.perStand[bestSt].rate)}).` : '')
            + '\n' + played.map(si => `${m.standName(si)}: squad ${line(si)} (${fmtPct(rates[si])})`).join(', ')
            + (showChart ? '\nColumns: squad hit rate per stand. Green = best stand, red = worst stand, the rest in blue (darker = higher).' : '') + simNote(m));

        // 7. Running total
        const leadNotes = [];
        let soleLeader = null;
        m.stands.forEach((_, si) => {
            const leaders = leadersBy(m.shooters, s => s.cumulative[si]);
            if (leaders.length !== 1) return;          // a tie doesn't change who last led
            if (soleLeader && soleLeader !== leaders[0]) leadNotes.push({ si, text: `${leaders[0].name} takes the lead`, v: leaders[0].cumulative[si] });
            soleLeader = leaders[0];
        });
        const maxCum = Math.max(1, ...m.shooters.map(s => s.cumulative[s.cumulative.length - 1] || 0));
        const step = maxCum > 80 ? 20 : maxCum > 40 ? 10 : 5;
        const yMaxCum = Math.ceil(maxCum / step) * step;
        const finalGap = m.ranked.length > 1 ? m.ranked[0].hits - Math.max(...m.ranked.slice(1).map(s => s.hits)) : 0;
        const cumNotes = leadNotes.slice(-3).map(n => ({ i: n.si, v: n.v, text: n.text }));
        if (m.ranked.length > 1) {
            const topHits = leadersBy(m.shooters, s => s.hits);
            cumNotes.push({ i: m.nStands - 1, v: topHits[0].hits, dy: 44, text: topHits.length > 1 ? 'Level at the finish' : `${topHits[0].name} +${finalGap}` });
        }
        add('', `
            <h2 class="dk-h">Running total</h2>
            <div class="dk-sub">Cumulative hits after each ${SL.toLowerCase()}${fewer.length ? ' · fewer clays shot by some — see the podium for hit rates' : ''}</div>
            <div class="dk-chart">${lineChart({
                series: m.shooters.map(s => ({ colour: s.colour, marker: s.marker, values: s.cumulative })),
                xLabels, yMax: yMaxCum, yTicks: Array.from({ length: yMaxCum / step + 1 }, (_, i) => i * step), yFmt: v => `${v}`, yTitle: 'Hits',
                notes: cumNotes, height: 600, circled: simIdx(m)
            })}</div>
            <div class="dk-keys">${m.shooters.map(s => `<div><svg width="36" height="36" viewBox="0 0 36 36">${marker(s.marker, 18, 18, 10, s.colour)}</svg><strong>${esc(s.name)}</strong> ${s.hits}</div>`).join('')}${simKey(m) ? `<div>${simKey(m)}</div>` : ''}</div>${sharedNote(m.shooters.map(s => ({ values: s.cumulative })))}`,
            m.shooters.map(s => `${s.name}: ${s.cumulative.join(' → ')}`).join('\n')
            + (leadNotes.length ? `\nLead changes: ${leadNotes.map(n => `${m.standName(n.si)} ${n.text}`).join('; ')}.` : '\nNo lead changes.'));

        // 8. Barrel by barrel
        if (m.pairsExist) {
            const rows = [...m.shooters.map(s => ({ label: who(s), b: s.barrel })), { label: '<strong>Squad</strong>', b: m.squad.barrel }];
            const pairing = {
                sporting: 'Clays on each stand are paired in order (1–2, 3–4 …): odd = 1st barrel, even = 2nd barrel. A +1 extra clay is a single and isn\'t counted here.',
                sportrap: 'Pairs follow each stand\'s setup: on-report and sim pairs count, singles don\'t. 1st barrel = the first clay of the pair.',
                compak: 'Pairs follow each stand\'s setup: on-report and sim pairs count, singles don\'t. 1st barrel = the first clay of the pair.',
                skeet: 'Only doubles (H+L / L+H) count; singles and the option target don\'t. 1st barrel = the first bird of the double.'
            }[D.discipline.id] || 'Pairs only; singles are not counted.';
            const K = m.pairKinds;
            const kindCell = (h, n, grp) => `<div class="dk-c${grp ? ' dk-grp' : ''}">${n ? `${fmtPct(pct(h, n))} <span class="dk-dim dk-small">${h}/${n}</span>` : '–'}</div>`;
            const kindLine = K ? say('pairKind', () => pairKindLine(m)) : '';
            add('dk-alt', `
                <h2 class="dk-h">Barrel by barrel</h2>
                ${slideRoast(say('barrels', () => barrelRoast(m)))}
                <div class="dk-grid${tight}" style="grid-template-columns:1.4fr repeat(3,0.8fr) repeat(3,0.8fr) 0.9fr 0.9fr${K ? ' 1.1fr 1.1fr' : ''}">
                    <div class="dk-hd">Shooter</div><div class="dk-hd dk-c dk-grp">1st hit</div><div class="dk-hd dk-c">1st miss</div><div class="dk-hd dk-c">1st %</div>
                    <div class="dk-hd dk-c dk-grp">2nd hit</div><div class="dk-hd dk-c">2nd miss</div><div class="dk-hd dk-c">2nd %</div><div class="dk-hd dk-c dk-grp">Doubles</div><div class="dk-hd dk-c dk-grp">Blanks</div>${K ? '<div class="dk-hd dk-c dk-grp">On report</div><div class="dk-hd dk-c">Sim pairs</div>' : ''}
                    ${rows.map(r => `<div class="dk-strong">${r.label}</div><div class="dk-c dk-grp">${r.b.b1h}</div><div class="dk-c">${r.b.b1n - r.b.b1h}</div><div class="dk-c">${fmtPct(pct(r.b.b1h, r.b.b1n))}</div><div class="dk-c dk-grp">${r.b.b2h}</div><div class="dk-c">${r.b.b2n - r.b.b2h}</div><div class="dk-c">${fmtPct(pct(r.b.b2h, r.b.b2n))}</div><div class="dk-c dk-grp">${r.b.doubles}</div><div class="dk-c dk-grp">${r.b.blanks}</div>${K ? kindCell(r.b.repH, r.b.repN, true) + kindCell(r.b.simH, r.b.simN, false) : ''}`).join('')}
                </div>
                ${kindLine ? `<div class="dk-roast dk-kind-line">${esc(kindLine)}</div>` : ''}
                <div class="dk-note">Doubles = both barrels hit · Blanks = both missed.${K ? ' On report / Sim pairs = hit rate on the clays of each kind of pair.' : ''}</div>
                <div class="dk-footnote">${esc(pairing)}</div>`,
                rows.map((r, i) => `${i < m.shooters.length ? m.shooters[i].name : 'Squad'}: 1st ${r.b.b1h}/${r.b.b1n}, 2nd ${r.b.b2h}/${r.b.b2n}, doubles ${r.b.doubles}, blanks ${r.b.blanks} of ${r.b.pairs} complete pairs${K ? `, on report ${r.b.repH}/${r.b.repN}, sim ${r.b.simH}/${r.b.simN}` : ''}`).join('\n') + (kindLine ? `\n${kindLine}` : '') + `\n${pairing}`);
        }

        // 8b. Clay types (only when clay presentations were described): shooters down, presentations across
        if (m.types.length) {
            const cell = (v, extra = '') => (v && v.shot
                ? `<div class="dk-c dk-cell ${extra}" style="background:${heat(pct(v.hits, v.shot))};color:${heatInk(pct(v.hits, v.shot))}"><span class="dk-hn">${fmtPct(pct(v.hits, v.shot))}</span><span class="dk-hp">${v.hits}/${v.shot}</span></div>`
                : `<div class="dk-c dk-dim ${extra}">–</div>`);
            const toughest = m.types.filter(t => m.squad.byType[t].shot >= MIN_TYPE_SHOTS).sort((a, b) => pct(m.squad.byType[a].hits, m.squad.byType[a].shot) - pct(m.squad.byType[b].hits, m.squad.byType[b].shot))[0];
            const easiest = m.types.filter(t => m.squad.byType[t].shot >= MIN_TYPE_SHOTS).sort((a, b) => pct(m.squad.byType[b].hits, m.squad.byType[b].shot) - pct(m.squad.byType[a].hits, m.squad.byType[a].shot))[0];
            const r = (t) => fmtPct(pct(m.squad.byType[t].hits, m.squad.byType[t].shot));
            const gag = say('types', () => (toughest && easiest && toughest !== easiest ? typesGag(m, easiest, toughest, r) : ''));
            const shown = m.types.slice(0, m.ranges.length ? 7 : 10);
            const RANGE = { Close: ['Close', '0–10 m'], Medium: ['Medium', '10–20 m'], Far: ['Far', '20 m+'] };
            const colsList = [...shown.map(t => ({ field: 'byType', key: t, label: t })), ...m.ranges.map((k, i) => ({ field: 'byRange', key: k, label: (RANGE[k] || [k])[0], sub: (RANGE[k] || [])[1], first: i === 0 }))];
            const cols = `max-content repeat(${colsList.length}, 1fr)`;
            const row = (who_, src, extra = '') => `<div class="dk-strong dk-nowrap ${extra}">${who_}</div>${colsList.map(c => cell(src[c.field][c.key], `${extra}${c.first ? ' dk-range-first' : ''}`)).join('')}`;
            add('dk-alt', `
                <h2 class="dk-h">Clay types</h2>
                <div class="dk-sub">Hit rate by presentation${m.ranges.length ? ' and distance' : ''}, from the clay descriptions${m.types.length > shown.length ? ` · the ${shown.length} most-shot types` : ''}</div>
                <div class="dk-grid dk-tight dk-sbs dk-types${m.shooters.length > 6 ? ' dk-sbs-tight' : ''}" style="grid-template-columns:${cols}">
                    <div class="dk-hd">Shooter</div>${colsList.map(c => `<div class="dk-hd dk-c dk-types-hd${c.first ? ' dk-range-first' : ''}">${esc(c.label)}${c.sub ? `<span class="dk-dim dk-small">${esc(c.sub)}</span>` : ''}</div>`).join('')}
                    ${m.shooters.map(s => row(who(s), s)).join('')}
                    ${row('Squad', m.squad, 'dk-squad-row')}
                </div>
                ${heatLegend()}
                ${gag ? `<div class="dk-roast dk-types-gag">${esc(gag)}</div>` : ''}`,
                m.types.map(t => `${t}: ` + m.shooters.map(s => s.byType[t] ? `${s.name} ${s.byType[t].hits}/${s.byType[t].shot}` : null).filter(Boolean).join(', ') + ` | squad ${m.squad.byType[t].hits}/${m.squad.byType[t].shot}`).join('\n')
                + (m.ranges.length ? '\n' + m.ranges.map(k => `${k}: squad ${m.squad.byRange[k].hits}/${m.squad.byRange[k].shot}`).join(', ') : '')
                + '\nOnly clays with a presentation set in the clay presentation dialog are counted.');
        }

        // 10. Stand stories
        if (m.best !== undefined) {
            // Each list has two columns of about 379px. A name that would overflow its column becomes
            // "A. Surname" (DM Sans ≈ 0.55 em a character; chip ≈ 36px); anything still too long wraps.
            // 28px lists, or 24px for big squads or when a full name wouldn't fit at 28px.
            const tailMax = ' 10/10 · 100%';
            const longestName = Math.max(...m.shooters.map(s => String(s.name).length));
            const storyOne = m.shooters.length <= 4;                 // small squads: one column, full width
            const colPx = storyOne ? 760 : 372;
            const storyFont = m.shooters.length > 6 || (longestName + tailMax.length) * 28 * 0.48 + 8 > colPx ? 24 : 28;
            const fits = (t) => t.length * storyFont * 0.48 + 8 <= colPx;
            const storyName = (name, tail) => {
                const w = String(name).trim().split(/\s+/);
                const tries = [name, ...(w.length > 1 ? [`${w[0].charAt(0)}. ${w.slice(1).join(' ')}`, w.slice(1).join(' ')] : [])];
                return tries.find(t => fits(t + tail)) || tries[tries.length - 1];
            };
            const card = (label, si, gag, cls) => `<div class="dk-story ${cls}">
                <div class="dk-story-label">${label}</div>
                <div class="dk-story-title">${esc(m.standName(si))} · squad ${fmtPct(m.squad.perStand[si].rate)}</div>
                <div class="dk-story-list">${m.shooters.filter(s => s.perStand[si].shot).map(s => { const tail = ` ${s.perStand[si].hits}/${s.perStand[si].shot} · ${fmtPct(s.standPcts[si])}`; return `<div class="dk-line">${esc(storyName(s.name, tail))}${tail}</div>`; }).join('')}</div>
                <div class="dk-roast">${esc(gag)}</div></div>`;
            const c = m.contrast;
            const cl = callouts.find(x => x.cls === 'blue');
            const closest = level && cl ? { si: level.si, text: cl.text } : null;
            add('dk-alt', `
                <h2 class="dk-h">${SL} stories</h2>
                ${slideRoast(say('storiesOverall', () => storiesOverall(m)))}
                <div class="dk-stories${storyFont === 24 ? ' dk-many' : ''}${storyOne ? ' dk-one' : ''}">
                    ${card('Best', m.best, say('storyBest', () => storyLine(m, 'best')), 'good')}
                    ${card('Worst', m.worst, say('storyWorst', () => storyLine(m, 'worst')), 'bad')}
                    ${closest ? card(`Closest together`, closest.si, closest.text, '') : ''}
                    ${c ? `<div class="dk-story blue"><div class="dk-story-label">Same ${SL.toLowerCase()}, different planet</div>
                        <div class="dk-story-title">${esc(m.standName(c.si))}</div>
                        <div><div class="dk-line">${who(c.hi)} ${c.hi.perStand[c.si].hits}/${c.hi.perStand[c.si].shot} · ${fmtPct(c.hi.standPcts[c.si])}</div><div class="dk-line">${who(c.lo)} ${c.lo.perStand[c.si].hits}/${c.lo.perStand[c.si].shot} · ${fmtPct(c.lo.standPcts[c.si])}</div></div>
                        <div class="dk-roast">${esc(say('storyContrast', () => storyLine(m, 'contrast', scoreGap(c.hi.perStand[c.si].hits, c.hi.perStand[c.si].shot, c.lo.perStand[c.si].hits, c.lo.perStand[c.si].shot).text)))}</div></div>` : ''}
                </div>`,
                `Best: ${m.standName(m.best)} ${m.squad.perStand[m.best].hits}/${m.squad.perStand[m.best].shot}. Worst: ${m.standName(m.worst)} ${m.squad.perStand[m.worst].hits}/${m.squad.perStand[m.worst].shot}.`
                + (c ? ` Contrast: ${m.standName(c.si)} ${c.hi.name} ${fmtPct(c.hi.standPcts[c.si])} vs ${c.lo.name} ${fmtPct(c.lo.standPcts[c.si])}.` : '')
                + (closest ? ` Closest together: ${m.standName(closest.si)}. ${closest.text}` : ''));
        }

        // 11. Awards
        const { bests, worsts } = awards(m);
        if (bests.length || worsts.length) {
            const list = (items, cls) => items.map(a => `<div class="dk-award ${cls}"><div class="dk-award-name">${esc(a.name)}</div><div class="dk-award-who">${esc(joinNames(a.who.map(s => s.name)))}</div><div class="dk-dim">${esc(a.stat)}</div></div>`).join('');
            add('', `
                <h2 class="dk-h">Awards</h2>
                ${slideRoast(say('awards', () => awardsRoast(m, bests, worsts)))}
                <div class="dk-awards"><div><div class="dk-hd dk-good">The bests</div>${list(bests, 'good')}</div><div><div class="dk-hd dk-bad">The worsts</div>${list(worsts, 'bad')}</div></div>`,
                [...bests, ...worsts].map(a => `${a.name}: ${a.who.map(s => s.name).join(' & ')} — ${a.stat}`).join('\n'));
        }

        // 12. Score check: every mark, stand by stand, against the stand totals and the final scores
        {
            const marksFor = (s, si) => {
                const st = s.rawStands[si] || { hits: [], groups: [] };
                const startOf = new Set((st.groups || []).map(g => g.idx[0]));
                const simAt = new Set((st.groups || []).filter(g => g.kind === 'sim pair').flatMap(g => g.idx));
                const out = st.hits.map((h, i) => ({ h, gap: i > 0 && startOf.has(i), sim: !m.stands[si].sim && simAt.has(i) }));
                const opt = s.seq.find(e => e.si === si && e.clay === 'OPT');
                if (opt) out.push({ h: opt.hit, gap: true, opt: true });
                return out;
            };
            const markHtml = (list) => list.map(x => `<span class="dk-mk ${x.h === null ? 'dk-mk-none' : x.h ? 'dk-mk-hit' : 'dk-mk-miss'}${x.gap ? ' dk-mk-gap' : ''}${x.sim ? ' dk-mk-sim' : ''}">${x.h === null ? '·' : x.h ? '/' : 'O'}</span>`).join('');
            const recount = (s, si) => marksFor(s, si).filter(x => x.h).length;
            const checks = m.shooters.map(s => m.stands.map((_, si) => recount(s, si) === s.perStand[si].hits));
            const nChecks = m.shooters.length * m.nStands, nOk = sum(checks.map(r => r.filter(Boolean).length));
            const totalsOk = m.shooters.every(s => s.seq.filter(e => e.hit).length === s.hits && (s.cumulative[s.cumulative.length - 1] || 0) === s.hits);
            const maxMarks = Math.max(...m.stands.map((st, si) => Math.max(st.targets, ...m.shooters.map(s => marksFor(s, si).length))));
            // Layout at scale f (1 = 24px text, 19px marks, ~31px rows). A shooter takes their marks or their
            // name (Oswald caps ≈ 15.5px a character), plus padding and the total; Stand + Birds take ~170px.
            // Names wrap onto two lines in the header, so only their longest word has to fit (Oswald caps ≈ 13px).
            const longWord = Math.max(...m.shooters.flatMap(s => String(s.name).split(/[\s-]+/).map(w => w.length)));
            // Marks cell: marks + pair gaps + 24px padding; total cell ("6 ✓") ≈ 50px at full size + 24px padding.
            const shooterW = (f) => Math.max(maxMarks * 19 * f + (Math.ceil(maxMarks / 2) - 1) * 6 * f, longWord * 13 * f) + 24 + 50 * f + 24;
            const fitAt = (f) => Math.max(1, Math.min(8, Math.floor((1728 - 175 * f) / shooterW(f))));
            // Fewest pages first: up to 20 stands and as many shooters as fit at normal size, balanced.
            const stPagesN = Math.ceil(m.nStands / 20);
            const rowsPer = Math.ceil(m.nStands / stPagesN);
            // (down to 85% size when that saves a page)
            const shPagesN = Math.ceil(m.shooters.length / fitAt(0.85));
            const perShooters = Math.ceil(m.shooters.length / shPagesN);
            // Then grow the text to fill the space: rows share ~690px, and the page count must not change.
            // Header names may take two lines (or three, split at a hyphen).
            const headLines = Math.max(...m.shooters.map(s => String(s.name).split(/[\s-]+/).length));
            let ck = Math.min(1.45, Math.max(0.85, 680 / ((rowsPer + 1.6 + Math.min(3, headLines)) * 31)));
            while (ck > 0.85 && fitAt(ck) < perShooters) ck = Math.round((ck - 0.05) * 100) / 100;
            const shPages = [], stPages = [];
            for (let i = 0; i < m.shooters.length; i += perShooters) shPages.push(m.shooters.slice(i, i + perShooters));
            for (let i = 0; i < m.nStands; i += rowsPer) stPages.push(m.stands.map((_, k) => k).slice(i, i + rowsPer));
            const nPages = shPages.length * stPages.length;
            let page = 0;
            stPages.forEach((sts, sp) => shPages.forEach(group => {
                page++;
                const lastRows = sp === stPages.length - 1;
                // Shooters share the spare width; marks start at the left of each block.
                const cols = `max-content max-content repeat(${group.length}, minmax(min-content, 1fr) max-content)`;
                const anySim = group.some(s => sts.some(si => marksFor(s, si).some(x => x.sim)));
                add('dk-alt', `
                    <h2 class="dk-h">Score check${nPages > 1 ? ` <span class="dk-dim">(${page}/${nPages})</span>` : ''}</h2>
                    <div class="dk-sub">Every mark as scored (/ = hit, O = miss, · = not shot${anySim ? ', underlined = sim pair' : ''}${sts.some(si => m.stands[si].sim) ? `, ringed ${SL.toLowerCase()} = sim pairs` : ''}) against each ${SL.toLowerCase()} total. ${nChecks} ${SL.toLowerCase()} totals checked: ${nOk === nChecks ? `all ${nChecks} match` : `${nOk} match, ${nChecks - nOk} don't`}.</div>
                    <div class="dk-check" style="grid-template-columns:${cols};--ck:${ck};--ckrow:${Math.min(56, Math.floor(600 / (sts.length + 1)))}px">
                        <div class="dk-hd">${SL}</div><div class="dk-hd dk-c">Birds</div>${group.map(s => `<div class="dk-hd dk-check-name dk-check-sep">${esc(s.name)}</div><div class="dk-hd"></div>`).join('')}
                        ${sts.map(si => `<div class="dk-strong"><span class="dk-sim-ring${m.stands[si].sim ? '' : ' dk-ring-off'}">${esc(m.stands[si].id)}</span></div><div class="dk-c dk-dim">${m.stands[si].targets}</div>${group.map(s => `<div class="dk-marks dk-check-sep">${markHtml(marksFor(s, si))}</div><div class="dk-check-tot">${s.perStand[si].hits} <span class="${checks[s.k][si] ? 'dk-good' : 'dk-bad'}">${checks[s.k][si] ? '✓' : '✗'}</span></div>`).join('')}`).join('')}
                        ${lastRows ? `<div class="dk-strong dk-check-total">Total</div><div class="dk-check-total"></div>${group.map(s => `<div class="dk-check-total dk-check-sep"></div><div class="dk-check-total dk-strong">${s.hits}</div>`).join('')}` : ''}
                    </div>
                    <div class="dk-footnote">Totals cross-checked three ways (${SL.toLowerCase()} sums, clay-by-clay count, running total): ${totalsOk ? 'all agree ✓' : 'mismatch found ✗'}. Squad ${m.squad.hits} = ${m.shooters.map(s => s.hits).join(' + ')}.${incomplete.length ? ` Not shot: ${esc(joinNames(incomplete.map(s => `${s.name} (${s.unshot})`)))}, left out of every rate.` : ''}${D.optionLabel ? ' The option target is shown last on the station it was taken.' : ''}</div>`,
                    group.map(s => `${s.name}: ` + sts.map(si => `${m.stands[si].id} ${marksFor(s, si).map(x => (x.h === null ? '.' : x.h ? '/' : 'O')).join('')} = ${s.perStand[si].hits}`).join('; ')).join('\n')
                    + `\n${nOk}/${nChecks} stand totals match their marks. Totals cross-checked: ${totalsOk ? 'all agree' : 'mismatch'}.`);
            }));
        }

        return slides;
    }

    const AWARD_NAMES = {
        'Top Gun': ['Top Gun', 'Deadeye', 'The Sharpshooter'],
        'The Unstoppable': ['The Unstoppable', 'Streak Machine', 'On Fire'],
        'Second Barrel Hero': ['Second Barrel Hero', 'Plan B Specialist', 'The Recovery Expert'],
        'Double Act': ['Double Act', 'Two for Two', 'Pair Bonded'],
        'Strong Finisher': ['Strong Finisher', 'Saved the Best for Last', 'The Closer'],
        'Clay Conservation Society': ['Clay Conservation Society', 'Friend of the Clays', 'Clay Rights Activist'],
        'The Long Drought': ['The Long Drought', 'Dry Spell', 'Lost in the Wilderness'],
        'Black Hole': ['Black Hole', 'The Bermuda Triangle', 'Here Be Dragons'],
        'Nemesis': ['Nemesis', 'Arch-Enemy', 'Sworn Enemy'],
        'Blank Cheque': ['Blank Cheque', 'Double Zero', 'Two Barrels, No Bodies'],
        'Second Barrel Snooze': ['Second Barrel Snooze', 'Plan B Failed', 'One-Barrel Wonder'],
        'Fade Away': ['Fade Away', 'Ran Out of Steam', 'Early Peaker']
    };
    // AI-written name if there is one, the plain base name when building facts, else a pool pick.
    const awardName = (m, base, pool) => (m.factsMode ? (pool ? pool[0] : base) : (m.ai?.awardNames?.[base] || pick(m, `award:${base}`, pool || AWARD_NAMES[base] || [base])));

    function awards(m) {
        const S = m.shooters.filter(s => s.shot > 0);
        if (!S.length) return { bests: [], worsts: [] };
        const bests = [], worsts = [];
        const top = (f) => leadersBy(S, f);
        const bottom = (f) => { const vals = S.map(f).filter(v => v !== null); if (!vals.length) return []; const lo = Math.min(...vals); return S.filter(s => f(s) === lo); };
        const standBest = S.map(s => s.standPcts.map((p, si) => ({ s, si, p, n: s.perStand[si].shot })).filter(x => x.n >= 2)).flat();
        const thirds = Math.max(1, Math.floor(m.nStands / 3));
        const rangeRate = (s, a, b) => { const h = sum(s.perStand.slice(a, b).map(p => p.hits)), n = sum(s.perStand.slice(a, b).map(p => p.shot)); return pct(h, n); };

        let w = top(s => s.rate); bests.push({ base: 'Top Gun', name: awardName(m, 'Top Gun'), who: w, stat: `${fmtPct(w[0].rate)} hit rate` });
        w = top(s => s.hitStreak.len); if (w[0].hitStreak.len) bests.push({ base: 'The Unstoppable', name: awardName(m, 'The Unstoppable'), who: w, stat: `${w[0].hitStreak.len} hits in a row` });
        if (standBest.length) {
            const hi = Math.max(...standBest.map(x => x.p)); const xs = standBest.filter(x => x.p === hi);
            bests.push({ base: 'Stand Slayer', name: awardName(m, 'Stand Slayer', [`${m.SL} Slayer`, `${m.SL} Destroyer`, `Owner of ${m.standName(xs[0].si)}`]), who: [...new Set(xs.map(x => x.s))], stat: `${fmtPct(hi)} on ${[...new Set(xs.map(x => x.si))].sort((a, b) => a - b).slice(0, 3).map(m.standName).join(', ')}` });
        }
        if (m.types.length) {
            // Specialist: best hit rate on the squad's most-shot clay type.
            const t = m.types[0];
            const rateOn = (s) => (s.byType[t] && s.byType[t].shot >= MIN_TYPE_SHOTS ? pct(s.byType[t].hits, s.byType[t].shot) : null);
            w = top(rateOn); if (w.length && rateOn(w[0]) !== null) bests.push({ base: 'Clay Specialist', name: awardName(m, 'Clay Specialist', [`${t} Specialist`, `${t} Whisperer`, `${t} Assassin`]), who: w, stat: `${fmtPct(rateOn(w[0]))} on ${typePlural(t)} (${w[0].byType[t].hits}/${w[0].byType[t].shot})` });
        }
        if (m.pairsExist) {
            w = top(s => pct(s.barrel.b2h, s.barrel.b2n)); if (w.length && w[0].barrel.b2n) bests.push({ base: 'Second Barrel Hero', name: awardName(m, 'Second Barrel Hero'), who: w, stat: `${fmtPct(pct(w[0].barrel.b2h, w[0].barrel.b2n))} with the 2nd barrel` });
            w = top(s => s.barrel.doubles); if (w[0].barrel.doubles) bests.push({ base: 'Double Act', name: awardName(m, 'Double Act'), who: w, stat: plural(w[0].barrel.doubles, 'double') });
        }
        if (m.nStands >= 3) {
            w = top(s => rangeRate(s, m.nStands - thirds, m.nStands)); if (w.length) bests.push({ base: 'Strong Finisher', name: awardName(m, 'Strong Finisher'), who: w, stat: `${fmtPct(rangeRate(w[0], m.nStands - thirds, m.nStands))} ${thirds === 1 ? `on the last ${m.SL.toLowerCase()}` : `over the last ${thirds} ${m.SL.toLowerCase()}s`}` });
        }

        if (S.length > 1) { w = bottom(s => s.rate); worsts.push({ base: 'Clay Conservation Society', name: awardName(m, 'Clay Conservation Society'), who: w, stat: `${fmtPct(w[0].rate)} — the most clays spared` }); }
        w = top(s => s.missStreak.len); if (w[0].missStreak.len >= 2) worsts.push({ base: 'The Long Drought', name: awardName(m, 'The Long Drought'), who: w, stat: `${w[0].missStreak.len} misses in a row` });
        if (standBest.length) {
            const lo = Math.min(...standBest.map(x => x.p)); const xs = standBest.filter(x => x.p === lo);
            if (lo < 1) worsts.push({ base: 'Black Hole', name: awardName(m, 'Black Hole'), who: [...new Set(xs.map(x => x.s))], stat: `${fmtPct(lo)} on ${[...new Set(xs.map(x => x.si))].sort((a, b) => a - b).slice(0, 3).map(m.standName).join(', ')}` });
        }
        {
            // Nemesis: the lowest hit rate anyone had on one clay type.
            const nems = S.map(s => ({ s, e: typeExtremes(s) })).filter(x => x.e && x.e.nem.rate < 0.5);
            if (nems.length) {
                const lo = Math.min(...nems.map(x => x.e.nem.rate));
                const xs = nems.filter(x => x.e.nem.rate === lo);
                worsts.push({ base: 'Nemesis', name: awardName(m, 'Nemesis'), who: xs.map(x => x.s), stat: `${xs[0].e.nem.type}: ${xs[0].e.nem.hits}/${xs[0].e.nem.shot} (${fmtPct(lo)})` });
            }
        }
        if (m.pairsExist) {
            w = top(s => s.barrel.blanks); if (w[0].barrel.blanks) worsts.push({ base: 'Blank Cheque', name: awardName(m, 'Blank Cheque'), who: w, stat: `${plural(w[0].barrel.blanks, 'pair')} missed with both barrels` });
            w = bottom(s => pct(s.barrel.b2h, s.barrel.b2n)); if (w.length && w[0].barrel.b2n && pct(w[0].barrel.b2h, w[0].barrel.b2n) < 1) worsts.push({ base: 'Second Barrel Snooze', name: awardName(m, 'Second Barrel Snooze'), who: w, stat: `${fmtPct(pct(w[0].barrel.b2h, w[0].barrel.b2n))} with the 2nd barrel` });
        }
        if (m.nStands >= 4) {
            const half = Math.floor(m.nStands / 2);
            const drop = (s) => { const a = rangeRate(s, 0, half), b = rangeRate(s, half, m.nStands); return a === null || b === null ? null : a - b; };
            w = top(drop); if (w.length && drop(w[0]) > 0) worsts.push({ base: 'Fade Away', name: awardName(m, 'Fade Away'), who: w, stat: `${fmtPct(rangeRate(w[0], 0, half))} first half → ${fmtPct(rangeRate(w[0], half, m.nStands))} second half` });
        }
        return { bests: bests.slice(0, 6), worsts: worsts.slice(0, 6) };
    }

    // ---------------------------------------------------------------- styles

    const FONT_FACES = `
        @font-face { font-family: 'Oswald'; font-weight: 600; font-display: swap; src: url('assets/vendor/fonts/oswald-latin-600-normal.woff2') format('woff2'); }
        @font-face { font-family: 'Oswald'; font-weight: 700; font-display: swap; src: url('assets/vendor/fonts/oswald-latin-700-normal.woff2') format('woff2'); }
        @font-face { font-family: 'DM Sans'; font-weight: 400; font-display: swap; src: url('assets/vendor/fonts/dm-sans-latin-400-normal.woff2') format('woff2'); }
        @font-face { font-family: 'DM Sans'; font-weight: 700; font-display: swap; src: url('assets/vendor/fonts/dm-sans-latin-700-normal.woff2') format('woff2'); }`;

    const CSS = `${FONT_FACES}
        .dk-slide { width: ${W}px; height: ${H}px; box-sizing: border-box; padding: 64px 96px 96px; position: relative; overflow: hidden;
            display: flex; flex-direction: column; background: #eceef1; color: #1e293b; font-family: 'DM Sans', system-ui, sans-serif; font-size: 28px; line-height: 1.35;
            -webkit-print-color-adjust: exact; print-color-adjust: exact; text-align: left; }
        .dk-slide.dk-alt { background: #eceef1; }
        .dk-slide.dk-cover { background: #eceef1; border-left: 28px solid #1e40af; justify-content: center; }
        .dk-slide * { box-sizing: border-box; }
        .dk-h { font-family: 'Oswald', 'Arial Narrow', sans-serif; font-weight: 700; font-size: 76px; line-height: 1.05; text-transform: uppercase; color: #1e3a8a; margin: 0 0 6px; letter-spacing: 1px; }
        .dk-sub { font-size: 28px; color: #475569; margin-bottom: 26px; }
        .dk-kicker { font-family: 'Oswald', sans-serif; font-weight: 600; font-size: 32px; letter-spacing: 3px; text-transform: uppercase; color: #92400e; }
        .dk-title { font-family: 'Oswald', 'Arial Narrow', sans-serif; font-weight: 700; font-size: 132px; line-height: 1.02; margin: 18px 0 28px; color: #0f172a; text-transform: uppercase; }
        .dk-registered { font-family: 'Oswald', sans-serif; font-weight: 600; font-size: 44px; letter-spacing: 3px; text-transform: uppercase; color: #1e40af; margin: -14px 0 24px; }
        .dk-gag { font-size: 40px; color: #92400e; font-style: italic; max-width: 1500px; }
        .dk-weather { margin-top: 28px; font-size: 28px; color: #475569; max-width: 1600px; }
        .dk-grid { display: grid; align-items: stretch; font-size: 26px; }
        .dk-grid:not(.dk-sbs), .dk-standings { background: #cfd5dd; column-gap: 2px; } .dk-grid:not(.dk-sbs) > div, .dk-standings > div { background: #eceef1; }
        .dk-grid > div { padding: 12px 14px; border-bottom: 2px solid #e2e8f0; display: flex; align-items: center; flex-wrap: wrap; column-gap: 12px; }
        .dk-grid > div.dk-stack { flex-direction: column; justify-content: center; }
        .dk-grid > div.dk-grp { border-left: 3px solid #64748b; }
        .dk-line { display: flex; align-items: center; }
        .dk-grid.dk-tight > div { padding: 6px 10px; }
        .dk-grid > div.dk-ms-cell { flex-wrap: nowrap; white-space: nowrap; padding: 3px 6px; line-height: 1.1; }
        .dk-hd { font-family: 'Oswald', sans-serif; font-weight: 600; text-transform: uppercase; letter-spacing: 1px; color: #1e3a8a; font-size: 26px; border-bottom: 3px solid #94a3b8 !important; }
        .dk-c { justify-content: center; text-align: center; }
        .dk-strong { font-weight: 700; }
        .dk-dim { color: #64748b; font-weight: 400; }
        .dk-roast { color: #92400e; font-style: italic; }
        .dk-note-quote { color: #92400e; font-style: normal; }
        .dk-slide-roast { font-size: 30px; margin: 6px 0 18px; max-width: 1700px; }
        .dk-types-gag { margin-top: 18px; font-size: 30px; }
        .dk-good { color: #15803d; } .dk-bad { color: #b91c1c; }
        .dk-lead { color: #1d4ed8; font-weight: 700; }
        .dk-slide[data-fit] .dk-grid { font-size: var(--fit) !important; }
        .dk-grid > div.dk-who-top { align-items: center; justify-content: flex-start; text-align: center; row-gap: 6px; }
        .dk-grid > div.dk-who-top .dk-chip { margin-right: 0; }
        .dk-grid > div.dk-nowrap { flex-wrap: nowrap; white-space: nowrap; padding-right: 28px; }
        .dk-chip { display: inline-block; width: 24px; height: 24px; border-radius: 50%; margin-right: 12px; flex: 0 0 auto; border: 2px solid #ffffff; }
        .dk-note { margin-top: 14px; font-size: 22px; color: #7b8794; }
        .dk-footnote { position: absolute; left: 96px; right: 96px; bottom: 80px; font-size: 22px; color: #7b8794; }
        .dk-ms-chart { margin-top: 10px; }
        .dk-callouts { margin-top: 22px; display: grid; gap: 4px; font-size: 22px; color: #7b8794; }
        .dk-cell { border-radius: 8px; font-weight: 700; }
        .dk-grid .dk-cell { margin: 3px; }
        .bnone { background: transparent; color: #94a3b8; }
        .dk-total { border-top: 3px solid #94a3b8; }
        .dk-legend { display: flex; gap: 14px; margin-top: 16px; font-size: 24px; } .dk-legend span { padding: 6px 14px; }
        .dk-chart svg { display: block; width: 100%; height: auto; }
        .dk-keys { display: flex; flex-wrap: wrap; gap: 8px 36px; font-size: 24px; margin-top: 6px; } .dk-keys > div { display: flex; align-items: center; gap: 10px; }
        .dk-podium { display: flex; align-items: flex-end; justify-content: center; gap: 48px; flex: 1; }
        .dk-step { width: 420px; text-align: center; }
        .dk-step-name { font-size: 36px; font-weight: 700; display: flex; justify-content: center; align-items: center; }
        .dk-step-stat { font-size: 30px; margin: 8px 0 14px; color: #92400e; }
        .dk-step-block { background: #ffffff; border: 1px solid #e2e8f0; border-top: 10px solid; border-radius: 14px 14px 0 0; display: flex; justify-content: center; padding-top: 24px; }
        .dk-step-block span { font-family: 'Oswald', sans-serif; font-weight: 700; font-size: 120px; color: #1e40af; line-height: 1; }
        .dk-rest { margin-top: 18px; font-size: 26px; text-align: center; display: flex; justify-content: center; flex-wrap: wrap; gap: 4px 14px; align-items: center; }
        .dk-stories { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: repeat(2, minmax(0, 1fr)); gap: 24px 36px; margin-top: 16px; flex: 1 1 0; min-height: 0; }
        .dk-stories .dk-story { padding: 20px 28px; gap: 8px; min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; } .dk-stories .dk-story > * { flex-shrink: 0; min-width: 0; } .dk-stories .dk-story-title { font-size: 34px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .dk-stories .dk-story > div.dk-story-list { display: block; columns: 2; column-gap: 32px; } .dk-stories.dk-many .dk-story > div.dk-story-list { font-size: 24px; } .dk-stories.dk-one .dk-story > div.dk-story-list { columns: 1; }
        .dk-stories .dk-line { display: block; } .dk-stories .dk-line .dk-chip { vertical-align: -3px; }
        .dk-story-list > .dk-line { break-inside: avoid; margin-bottom: 4px; }
        .dk-story { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 18px; padding: 30px; border-top: 10px solid #94a3b8; display: grid; gap: 14px; align-content: start; font-size: 28px; }
        .dk-story.good { border-top-color: #16a34a; } .dk-story.bad { border-top-color: #dc2626; } .dk-story.blue { border-top-color: #2563eb; }
        .dk-story > div:nth-child(3) { display: grid; gap: 6px; } .dk-story > div:nth-child(3) span { vertical-align: middle; }
        .dk-story-label { font-family: 'Oswald', sans-serif; font-weight: 600; text-transform: uppercase; letter-spacing: 2px; color: #92400e; font-size: 28px; }
        .dk-story-title { font-size: 40px; font-weight: 700; }
        .dk-awards { display: grid; grid-template-columns: 1fr 1fr; gap: 48px; }
        .dk-awards .dk-hd { padding-bottom: 8px; margin-bottom: 10px; }
        .dk-award { display: grid; grid-template-columns: 1.15fr 1fr; column-gap: 18px; padding: 8px 0; border-bottom: 2px solid #e2e8f0; font-size: 26px; }
        .dk-award .dk-dim { grid-column: 1 / -1; font-size: 24px; }
        .dk-award-name { font-family: 'Oswald', sans-serif; font-weight: 600; font-size: 30px; } .dk-award.good .dk-award-name { color: #15803d; } .dk-award.bad .dk-award-name { color: #b91c1c; }
        .dk-award-who { font-weight: 700; text-align: right; }
        .dk-pageno { position: absolute; right: 96px; bottom: 28px; font-size: 24px; color: #94a3b8; }
        .dk-slide strong { font-weight: 700; }
        .dk-small { font-size: 24px; }
        /* Final standings */
        .dk-clip { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
        .dk-tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 24px; margin: 10px 0 16px; }
        .dk-tile { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px 24px; min-width: 0; overflow: hidden; }
        .dk-tile.dk-tile-gold { background: #1e40af; border-color: #1e40af; } .dk-tile.dk-tile-gold .dk-tile-label, .dk-tile.dk-tile-gold .dk-tile-sub { color: #dbeafe; } .dk-tile.dk-tile-gold .dk-tile-big { color: #ffffff; }
        .dk-tile-label { font-family: 'Oswald', sans-serif; font-weight: 600; text-transform: uppercase; letter-spacing: 2px; font-size: 24px; color: #64748b; }
        .dk-tile-big { font-family: 'Oswald', sans-serif; font-weight: 700; font-size: 76px; line-height: 1.1; color: #0f172a; }
        .dk-tile-sub { font-size: 24px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .dk-standings { display: grid; grid-template-columns: 70px 1fr 140px 120px 420px; align-items: stretch; }
        .dk-standings > div { padding: 8px 12px; border-bottom: 2px solid #e2e8f0; display: flex; flex-direction: column; justify-content: center; }
        .dk-standings > .dk-hd { flex-direction: row; align-items: flex-end; justify-content: flex-start; font-size: 24px; padding-bottom: 6px; }
        .dk-standings .dk-st-lead { background: #e0e7ff; }
        .dk-st-rank { font-family: 'Oswald', sans-serif; font-weight: 700; font-size: 56px; color: #1d4ed8; line-height: 1; align-items: center; }
        .dk-st-who { font-size: 30px; } .dk-st-who .dk-dim { font-size: 24px; }
        .dk-st-score { font-family: 'Oswald', sans-serif; font-weight: 700; font-size: 56px; line-height: 1; align-items: center; color: #0f172a; }
        .dk-st-gap { font-size: 28px; color: #475569; }
        .dk-bar { height: 26px; background: #e2e8f0; border-radius: 4px; overflow: hidden; } .dk-bar span { display: block; height: 100%; background: #94a3b8; }
        .dk-st-lead .dk-bar span { background: #1d4ed8; }
        .dk-standings-tight > div { padding: 4px 12px; } .dk-standings-tight .dk-st-rank, .dk-standings-tight .dk-st-score { font-size: 40px; }
        .dk-classes-h { margin-top: 22px; border-bottom: none !important; }
        .dk-classes { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 20px; margin-top: 8px; }
        .dk-class { border: 1px solid #e2e8f0; border-left: 6px solid #a16207; background: #ffffff; padding: 10px 18px; font-size: 28px; } .dk-class .dk-dim { font-size: 24px; text-transform: uppercase; letter-spacing: 1px; }
        /* Stand by stand (shooters down, stands across) */
        .dk-sbs > div.dk-cell { flex-direction: column; justify-content: center; row-gap: 0; line-height: 1.15; padding: 6px 2px; }
        .dk-hn { font-size: 28px; } .dk-sbs-hits .dk-hn { font-size: var(--hn, 28px); } .dk-hn-of { font-size: 0.62em; font-weight: 600; opacity: 0.85; } .dk-hp { font-size: 24px; font-weight: 400; opacity: .9; }
        .dk-sbs .dk-squad-row { border-top: 3px solid #94a3b8; } .dk-sbs .dk-total-col { outline: 3px solid #1e40af; outline-offset: -3px; }
        .dk-sbs-tight > div.dk-cell { flex-direction: row; column-gap: 6px; } .dk-sbs-tight .dk-hp { display: none; }
        .dk-squad-chart { margin-top: 10px; } .dk-squad-chart .dk-story-label { font-size: 24px; margin-bottom: 4px; } .dk-shared-note { margin-top: 4px; display: flex; justify-content: space-between; gap: 24px; } .dk-shared-note strong { color: #64748b; }
        .dk-sub-row { display: flex; justify-content: space-between; align-items: center; gap: 24px; } .dk-sub-row .dk-heat-legend { margin-top: 0; font-size: 24px; } .dk-sub-row .dk-heat-legend i { width: 34px; height: 18px; }
        .dk-sbs-hits > div.dk-nowrap { min-width: 0; overflow: hidden; text-overflow: ellipsis; } .dk-sbs-hits > div.dk-cell { padding: 2px; } .dk-sbs-hits .dk-total-col .dk-hn, .dk-sbs-hits .dk-squad-row .dk-hn { font-size: min(var(--hn, 28px), 30px); } .dk-sbs-hits > div.dk-total-col:not(.dk-squad-row) { flex-direction: row; flex-wrap: nowrap; white-space: nowrap; column-gap: 8px; padding: 3px 2px; } .dk-sbs-hits.dk-sbs-tight .dk-total-col .dk-hp, .dk-sbs-hits.dk-sbs-tight .dk-squad-row .dk-hp { display: inline; } .dk-sbs-hits.dk-sbs-tight > div.dk-squad-row.dk-cell { flex-direction: column; flex-wrap: nowrap; line-height: 1.05; } .dk-sbs-hits.dk-sbs-tight > div.dk-squad-row.dk-cell .dk-hp { font-size: 20px; }
        .dk-callcards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; margin-top: 12px; }
        .dk-callcard { background: #ffffff; border: 1px solid #e2e8f0; border-top: 6px solid #94a3b8; padding: 12px 20px; font-size: 24px; display: grid; gap: 4px; align-content: start; }
        .dk-callcard.good { border-top-color: #16a34a; } .dk-callcard.bad { border-top-color: #dc2626; } .dk-callcard.blue { border-top-color: #2563eb; }
        .dk-callcard .dk-story-label { font-size: 26px; }
        .dk-heat-legend { align-items: center; gap: 6px; margin-top: 14px; } .dk-heat-legend span { padding: 0 6px; } .dk-heat-legend i { display: inline-block; width: 44px; height: 22px; border-radius: 3px; } .dk-heat-legend .dk-dim { margin-left: 18px; }
        .dk-types .dk-types-hd { font-size: 24px; line-height: 1.1; text-align: center; flex-direction: column; justify-content: flex-end; } .dk-types .dk-types-hd .dk-dim { text-transform: none; letter-spacing: 0; }
        .dk-types > .dk-range-first { border-left: 3px solid #94a3b8; }
        /* Shooter profiles */
        .dk-prof-legend { margin: 4px 0 10px; gap: 30px; } .dk-prof-legend span { padding: 0; display: flex; align-items: center; gap: 10px; }
        .dk-prof-legend i { display: inline-block; width: 26px; height: 20px; border-radius: 3px; } .dk-prof-legend i.dk-dash { height: 0; border-top: 3px dashed #92400e; border-radius: 0; }
        .dk-profiles { display: grid; gap: 14px; }
        .dk-profiles { grid-auto-rows: 1fr; }
        .dk-profile { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 14px 24px 12px; display: flex; flex-direction: column; min-width: 0; overflow: hidden; }
        .dk-profile .dk-prof-verdict { margin-top: auto; padding-top: 4px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
        .dk-profile svg { display: block; }
        .dk-prof-bw { display: flex; gap: 28px; margin-top: 6px; font-size: 24px; color: #475569; } .dk-prof-bw strong { color: #1e293b; }
        .dk-prof-verdict { margin-top: 4px; font-size: 24px; line-height: 1.25; }
        .dk-prof-head { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; margin-bottom: 4px; }
        .dk-prof-name { font-family: 'Oswald', sans-serif; font-weight: 700; font-size: 34px; text-transform: uppercase; white-space: nowrap; overflow: hidden; min-width: 0; flex: 1 1 auto; text-overflow: ellipsis; display: block; }
        .dk-prof-score { flex-shrink: 0; font-family: 'Oswald', sans-serif; font-weight: 700; font-size: 52px; color: #1e40af; line-height: 1; } .dk-prof-score .dk-dim { font-size: 28px; }
        .dk-prof-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; font-size: 24px; margin-top: 8px; line-height: 1.2; }
        .dk-prof-stats > div { display: flex; flex-direction: column; min-width: 0; } .dk-prof-stats strong { font-size: 34px; line-height: 1.1; } .dk-prof-stats .dk-dim { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        /* Score check */
        .dk-check { display: grid; font-size: calc(24px * var(--ck, 1)); column-gap: 0; }
        .dk-check > div { padding: 0 10px; line-height: 1.2; border-bottom: 1px solid #dde1e7; display: flex; align-items: center; white-space: nowrap; }
        .dk-check > .dk-hd { font-size: calc(24px * var(--ck, 1)); padding-bottom: 6px; }
        .dk-marks { font-weight: 700; letter-spacing: 0; padding-left: 14px !important; }
        .dk-check > div:not(.dk-hd) { min-height: var(--ckrow, 0); }
        .dk-sim-ring { display: inline-flex; align-items: center; justify-content: center; min-width: 1.6em; height: 1.6em; padding: 0 0.3em; border: 3px solid #f97316; border-radius: 999px; line-height: 1; }
        .dk-ring-off { border-color: transparent; }
        .dk-check .dk-sim-ring { height: 1.3em; min-width: 1.3em; padding: 0 0.2em; border-width: 2.5px; box-sizing: border-box; }
        .dk-sim-key { white-space: nowrap; color: #475569; } .dk-sim-key .dk-sim-ring { font-size: 0.75em; height: 1.4em; min-width: 1.4em; border-width: 2px; margin-right: 4px; color: #1e293b; vertical-align: 0.1em; }
        .dk-mk { display: inline-block; width: calc(19px * var(--ck, 1)); text-align: center; border-bottom: 4px solid transparent; } .dk-mk-sim { border-bottom-color: #f97316; } .dk-mk-gap { margin-left: calc(6px * var(--ck, 1)); }
        .dk-mk-hit { color: #15803d; } .dk-mk-miss { color: #dc2626; } .dk-mk-none { color: #94a3b8; }
        .dk-check-name { padding-left: 14px !important; white-space: normal !important; line-height: 1.05 !important; align-items: flex-end !important; }
        .dk-check > .dk-check-sep { border-left: 2px solid #94a3b8; }
        .dk-check-tot { font-weight: 700; padding-right: 14px !important; }
        .dk-check-total { border-top: 3px solid #94a3b8; border-bottom: none !important; font-size: calc(30px * var(--ck, 1)); }

        /* Viewer */
        #deck-viewer { position: fixed; inset: 0; z-index: 80; background: #0f172a; display: flex; flex-direction: column; color: #f1f5f9; }
        #deck-viewer .dkv-bar { display: flex; align-items: center; gap: 8px; padding: max(8px, env(safe-area-inset-top)) 10px 8px; background: #1e293b; border-bottom: 1px solid #334155; }
        #deck-viewer .dkv-title { flex: 1; min-width: 0; font: 700 15px/1.2 'DM Sans', system-ui, sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        #deck-viewer button { font: 700 13px 'DM Sans', system-ui, sans-serif; border-radius: 10px; padding: 9px 12px; border: 1px solid #475569; background: #334155; color: #f1f5f9; }
        #deck-viewer button.dkv-primary { background: #ea580c; border-color: #ea580c; color: #fff; }
        #deck-viewer .dkv-stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; touch-action: pan-y pinch-zoom; }
        #deck-viewer .dkv-frame { position: relative; box-shadow: 0 10px 40px rgba(0,0,0,.45); }
        #deck-viewer .dkv-desktop { display: none; }
        @media (hover: hover) and (pointer: fine) { #deck-viewer .dkv-desktop { display: inline-block; } }
        #deck-viewer .dkv-frame > .dk-slide { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
        #deck-viewer .dkv-nav { display: flex; align-items: center; justify-content: center; gap: 14px; padding: 8px 10px max(10px, env(safe-area-inset-bottom)); background: #1e293b; border-top: 1px solid #334155; font: 700 14px 'DM Sans', system-ui, sans-serif; }
        #deck-viewer .dkv-notes { max-height: 28vh; overflow-y: auto; padding: 10px 14px; background: #0f172a; border-top: 1px solid #334155; font: 14px/1.45 'DM Sans', system-ui, sans-serif; white-space: pre-wrap; color: #e2e8f0; }
        #deck-picker { position: fixed; inset: 0; z-index: 80; background: rgba(15,23,42,.75); display: flex; align-items: center; justify-content: center; padding: 16px; }
        #deck-picker .dkp-box { width: min(32rem, 100%); max-height: 90vh; overflow-y: auto; background: #fff; color: #0f172a; border-radius: 16px; border: 4px solid #f97316; padding: 16px; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }
        #deck-picker h3 { margin: 0 0 4px; font-size: 18px; font-weight: 800; }
        #deck-picker p { margin: 0 0 12px; font-size: 13px; color: #475569; }
        #deck-picker label.dkp-opt { display: flex; gap: 10px; align-items: center; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 10px; margin-bottom: 8px; font-size: 15px; font-weight: 600; }
        #deck-picker label.dkp-opt:has(input:checked) { border-color: #f97316; background: #fff7ed; }
        #deck-picker input[type=text] { width: 100%; height: 42px; border: 1px solid #94a3b8; border-radius: 8px; padding: 0 10px; font-size: 15px; font-weight: 600; }
        #deck-picker h4 { margin: 14px 0 2px; font-size: 15px; font-weight: 800; }
        #deck-picker .dkp-badge { display: inline-block; margin-left: 6px; padding: 1px 6px; border-radius: 6px; background: #f97316; color: #fff; font-size: 11px; font-weight: 800; vertical-align: middle; }
        #deck-picker .dkp-ai { margin-top: 10px; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 10px; background: #f8fafc; font-size: 14px; color: #334155; display: grid; gap: 8px; }
        #deck-picker .dkp-tone { display: flex; align-items: center; gap: 8px; font-weight: 700; }
        #deck-picker .dkp-tone select { height: 38px; border: 1px solid #94a3b8; border-radius: 8px; padding: 0 8px; font-size: 15px; font-weight: 600; background: #fff; }
        #deck-picker button.dkp-ai-btn { background: #f97316; color: #fff; border-color: #f97316; }
        #deck-picker button.dkp-ai-btn:disabled { opacity: 0.45; }
        #deck-picker button.dkp-link { border: 0; padding: 0; background: none; color: #9a3412; text-decoration: underline; font-size: 14px; }
        #deck-picker .dkp-ai-hint { font-size: 13px; color: #64748b; }
        #deck-picker .dkp-ai-error { font-size: 13px; color: #b91c1c; font-weight: 600; }
        #deck-picker button.dkp-more { width: 100%; margin-bottom: 8px; border-style: dashed; color: #9a3412; }
        #deck-picker .dkp-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; flex-wrap: wrap; }
        #deck-picker button { font-size: 14px; font-weight: 700; padding: 10px 14px; border-radius: 10px; border: 1px solid #cbd5e1; background: #fff; color: #0f172a; }
        #deck-picker button.dkp-primary { background: #0f172a; color: #fff; border-color: #0f172a; }
        #deck-picker button.dkp-orange { background: #f97316; color: #fff; border-color: #f97316; }

        /* Printing: one slide per 16:9 landscape page */
        #deck-print { display: none; }
        @page deck { size: 297mm 167.0625mm; margin: 0; }
        @media print {
            body.print-deck { margin: 0 !important; padding: 0 !important; background: #eceef1 !important; }
            body.print-deck > *:not(#deck-print) { display: none !important; }
            body.print-deck #deck-print { display: block !important; }
            #deck-print .dk-page { page: deck; width: 297mm; height: 167.0625mm; overflow: hidden; break-after: page; page-break-after: always; }
            #deck-print .dk-page:last-child { break-after: auto; page-break-after: auto; }
            #deck-print .dk-slide { zoom: 0.58464; }
        }`;

    function ensureStyles() {
        if (document.getElementById('deck-styles')) return;
        const st = document.createElement('style');
        st.id = 'deck-styles';
        st.textContent = CSS;
        document.head.appendChild(st);
    }

    const loadFonts = async () => {
        try { if (document.fonts?.load) await Promise.all(["700 40px 'Oswald'", "600 40px 'Oswald'", "400 24px 'DM Sans'", "700 24px 'DM Sans'"].map(f => document.fonts.load(f))); } catch (e) {}
    };

    // Very long text (e.g. unlimited cartridge descriptions) could run off a slide: render each
    // slide off-screen and step the table text down until it fits. Normal slides are untouched.
    function fitSlides(slides, title) {
        ensureStyles();
        const host = document.createElement('div');
        host.style.cssText = `position:fixed; left:-${W * 2}px; top:0; width:${W}px; height:${H}px; overflow:hidden; visibility:hidden;`;
        document.body.appendChild(host);
        try {
            slides.forEach((sl, i) => {
                delete sl.fit;
                host.innerHTML = slideHtml(sl, i, slides.length, title);
                const el = host.firstElementChild;
                const grid = el.querySelector('.dk-grid');
                if (!grid) return;
                // Only overflow the bottom padding can't absorb counts (the page number sits there).
                const over = () => el.scrollHeight - (el.clientHeight + 12);
                if (over() <= 0) return;
                const start = parseFloat(getComputedStyle(grid).fontSize) || 26;
                let size = start;
                const h0 = el.scrollHeight;
                while (over() > 0 && size > 16) {
                    size -= 1;
                    el.style.setProperty('--fit', `${size}px`); el.setAttribute('data-fit', '');
                }
                // A grid whose rows don't follow the text (fixed heights) gains nothing from smaller
                // text: leave it at full size.
                if (size < start && el.scrollHeight < h0) sl.fit = size;
            });
        } finally { host.remove(); }
        return slides;
    }

    // Titles carried a YYYYMMDD prefix before; it stays in file names but not on the slides.
    const plainTitle = (t) => String(t || '').replace(/^\s*\d{8}\s+/, '').trim();

    function slideHtml(sl, i, n, title) {
        title = plainTitle(title);
        return `<section class="dk-slide ${sl.cls}"${sl.fit ? ` data-fit style="--fit:${sl.fit}px"` : ''} data-notes="${esc(sl.notes || '')}">${sl.body}<div class="dk-pageno">${esc(title)} · ${i + 1}/${n}</div></section>`;
    }

    // ---------------------------------------------------------------- UI

    let current = null;   // { model, title, slides, index }

    function model() {
        const data = window.ClayScorerDeck.getData();
        return analyse(data);
    }

    function open() {
        ensureStyles();
        const m = model();
        if (!m.squad.shot) {
            window.ClayScorerDeck.notify('Score some targets first — the presentation is built from the round\'s scores.', 'error');
            return;
        }
        const bridge = window.ClayScorerDeck;
        const saved = plainTitle(m.data.deckTitle);
        let roll = 0;
        let options = [];
        let aiStatus = null;          // { available, signedIn } from the server, or null (unknown / no server)
        let busy = false, aiError = '', justWrote = false;
        const tone = () => m.data.deckTone || 'cheeky';   // Cheeky is the default tone
        const ai = () => activeAi(m);
        // With AI-written jokes in use, the first set of title ideas is the AI's; "More ideas" then
        // offers the built-in ones. Right after writing, the first AI title is pre-selected.
        const optionsHtml = () => {
            const a = roll === 0 ? ai() : null;
            const aiTitles = a && a.titles.length ? a.titles.slice(0, 4) : [];
            const suggestions = aiTitles.length ? aiTitles : titleSuggestions(m, roll);
            options = saved && !suggestions.includes(saved) ? [saved, ...suggestions] : suggestions;
            const pickIdx = justWrote && aiTitles.length ? options.indexOf(aiTitles[0]) : -1;
            return options.map((t, i) => {
                const on = pickIdx >= 0 ? i === pickIdx : (saved && roll === 0 ? t === saved : i === (saved ? 1 : 0));
                return `<label class="dkp-opt"><input type="radio" name="dkp-title" value="${esc(t)}" ${on ? 'checked' : ''}> <span>${esc(t)}${aiTitles.includes(t) ? ' <span class="dkp-badge">AI</span>' : ''}</span></label>`;
            }).join('');
        };
        const aiHtml = () => {
            const st = aiStatus;
            const stored = m.data.deckAi;
            const a = ai();
            const toneSel = `<label class="dkp-tone">Tone <select id="dkp-tone">${['gentle', 'cheeky', 'savage'].map(t => `<option value="${t}" ${tone() === t ? 'selected' : ''}>${cap(t)}</option>`).join('')}</select></label>`;
            let line;
            if (busy) line = '<span>Writing the jokes… this takes a few seconds.</span>';
            else if (a) line = `<span><strong>Using AI-written jokes</strong> (${esc(cap(stored.tone || 'cheeky'))}${stored.tone && stored.tone !== tone() ? ` — Rewrite to use ${esc(cap(tone()))}` : ''}).${stored.removed ? ` ${stored.removed} line${stored.removed === 1 ? '' : 's'} failed the fact check, so built-in lines are used there.` : ''}</span> <button type="button" data-act="builtin" class="dkp-link">Use built-in jokes</button>`;
            else if (stored && stored.use === false && stored.key === factsKey(deckFacts(m))) line = '<span>Using the built-in jokes.</span> <button type="button" data-act="useai" class="dkp-link">Use the AI-written ones</button>';
            else if (stored && stored.text) line = '<span>The scores or notes have changed since the AI wrote the jokes, so the built-in ones are used. Write again to update.</span>';
            else line = '<span>Built-in jokes, or have AI write the jokes and some title ideas for this round.</span>';
            const canWrite = st && st.available && st.signedIn && !busy;
            const btnLabel = a || (stored && stored.text) ? 'Rewrite with AI' : 'Write with AI';
            const hint = !st ? '' : !st.available ? '<div class="dkp-ai-hint">Writing with AI isn’t set up on this server.</div>' : !st.signedIn ? '<div class="dkp-ai-hint">Sign in (cloud button) to write with AI.</div>' : '';
            return `${st && st.available ? toneSel : ''}<div class="dkp-ai-line">${line}</div>
                ${st && st.available ? `<button type="button" data-act="ai" class="dkp-ai-btn" ${canWrite ? '' : 'disabled'}>${btnLabel}</button>` : ''}
                ${hint}${aiError ? `<div class="dkp-ai-error">${esc(aiError)}</div>` : ''}`;
        };
        const picker = document.createElement('div');
        picker.id = 'deck-picker';
        picker.setAttribute('role', 'dialog');
        picker.setAttribute('aria-modal', 'true');
        picker.innerHTML = `<div class="dkp-box">
            <h3>Presentation</h3>
            <div class="dkp-ai">${aiHtml()}</div>
            <h4>Title</h4>
            <p>Pick a title for the deck, or write your own.</p>
            <div class="dkp-list">${optionsHtml()}</div>
            <button type="button" data-act="more" class="dkp-more">More ideas</button>
            <label class="dkp-opt"><input type="radio" name="dkp-title" value="__custom"> <input type="text" id="dkp-custom" placeholder="Your own title" value=""></label>
            <div class="dkp-actions">
                <button type="button" data-act="cancel">Cancel</button>
                <button type="button" data-act="view" class="dkp-primary">Show slides</button>
            </div></div>`;
        document.body.appendChild(picker);
        const refresh = (titlesToo) => {
            picker.querySelector('.dkp-ai').innerHTML = aiHtml();
            if (titlesToo) { roll = 0; picker.querySelector('.dkp-list').innerHTML = optionsHtml(); }
        };
        // Is "Write with AI" available here? (No server → no AI controls; the deck still works.)
        fetch('/api/presentation/status', { credentials: 'same-origin' })
            .then(r => (r.ok ? r.json() : null)).catch(() => null)
            .then(st => { aiStatus = st && typeof st.available === 'boolean' ? st : null; if (document.body.contains(picker)) refresh(false); });
        const custom = picker.querySelector('#dkp-custom');
        custom.addEventListener('focus', () => { picker.querySelector('input[value="__custom"]').checked = true; });
        picker.addEventListener('change', (e) => {
            if (e.target.id !== 'dkp-tone') return;
            m.data.deckTone = e.target.value;
            bridge.setDeckTone(e.target.value);
            refresh(false);
        });
        const chosen = () => {
            const sel = picker.querySelector('input[name="dkp-title"]:checked');
            return sel && sel.value === '__custom' ? (custom.value.trim() || options[0]) : (sel ? sel.value : options[0]);
        };
        const writeWithAi = async () => {
            busy = true; aiError = ''; refresh(false);
            try {
                const facts = deckFacts(m);
                const res = await fetch('/api/presentation/write', {
                    method: 'POST', credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'X-ClayScorer': '1' },
                    body: JSON.stringify({ facts, tone: tone() })
                });
                let data = null;
                try { data = await res.json(); } catch (e) {}
                if (!res.ok || !data || !data.text) throw new Error(data?.error || `Server error (${res.status})`);
                const stored = { key: factsKey(facts), tone: data.tone || tone(), model: data.model || '', at: Date.now(), text: data.text, factChecked: true, removed: Array.isArray(data.removed) ? data.removed.length : 0 };
                m.data.deckAi = stored;
                bridge.setDeckAi(stored);
                justWrote = true;
            } catch (err) {
                aiError = `${err.message || 'The AI writer failed.'} The built-in jokes still work.`;
            } finally {
                busy = false;
                if (document.body.contains(picker)) refresh(true);
            }
        };
        picker.addEventListener('click', (e) => {
            if (e.target === picker) return picker.remove();
            const act = e.target.closest('button')?.dataset.act;
            if (!act) return;
            if (act === 'cancel') return picker.remove();
            if (act === 'more') { roll++; picker.querySelector('.dkp-list').innerHTML = optionsHtml(); return; }
            if (act === 'ai') return writeWithAi();
            if (act === 'builtin' || act === 'useai') {
                const stored = { ...m.data.deckAi, use: act === 'useai' };
                m.data.deckAi = stored;
                bridge.setDeckAi(stored);
                return refresh(true);
            }
            const title = chosen();
            bridge.setDeckTitle(title);
            picker.remove();
            view(m, title);
            // Re-fit once the slide fonts have loaded (their widths decide what fits).
            loadFonts().then(() => { if (current && current.title === title) { fitSlides(current.slides, title); show(); } });
        });
    }

    function view(m, title) {
        const slides = fitSlides(buildSlides(m, title), title);
        current = { m, title, slides, index: 0, notes: false };
        const v = document.createElement('div');
        v.id = 'deck-viewer';
        v.setAttribute('role', 'dialog');
        v.setAttribute('aria-modal', 'true');
        v.setAttribute('aria-label', title);
        v.innerHTML = `
            <div class="dkv-bar">
                <div class="dkv-title">${esc(title)}</div>
                <button type="button" data-act="notes" aria-pressed="false">Notes</button>
                <button type="button" data-act="share" class="dkv-primary">Share</button>
                <button type="button" data-act="save" class="dkv-desktop" title="Save to this computer">Save</button>
                <button type="button" data-act="print">Print</button>
                <button type="button" data-act="close">Close</button>
            </div>
            <div class="dkv-stage"><div class="dkv-frame"></div></div>
            <div class="dkv-notes" hidden></div>
            <div class="dkv-nav">
                <button type="button" data-act="prev" aria-label="Previous slide">‹ Prev</button>
                <span class="dkv-count"></span>
                <button type="button" data-act="next" aria-label="Next slide">Next ›</button>
            </div>`;
        document.body.appendChild(v);
        document.body.style.overflow = 'hidden';
        v.addEventListener('click', (e) => {
            const act = e.target.closest('button')?.dataset.act;
            if (act === 'close') close();
            else if (act === 'prev') go(-1);
            else if (act === 'next') go(1);
            else if (act === 'print') printDeck(m, title);
            else if (act === 'share') shareDeck(m, title, e.target.closest('button'));
            else if (act === 'save') shareDeck(m, title, e.target.closest('button'), true);
            else if (act === 'notes') { current.notes = !current.notes; e.target.setAttribute('aria-pressed', String(current.notes)); show(); }
        });
        let x0 = null;
        const stage = v.querySelector('.dkv-stage');
        stage.addEventListener('touchstart', (e) => { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
        stage.addEventListener('touchend', (e) => {
            if (x0 === null) return;
            const dx = e.changedTouches[0].clientX - x0; x0 = null;
            if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
        });
        window.addEventListener('resize', fit);
        document.addEventListener('keydown', onKey);
        show();
    }

    function onKey(e) {
        if (!current) return;
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); go(1); }
        else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(-1); }
        else if (e.key === 'Escape') close();
    }

    function go(d) {
        if (!current) return;
        current.index = Math.max(0, Math.min(current.slides.length - 1, current.index + d));
        show();
    }

    function show() {
        const v = document.getElementById('deck-viewer');
        if (!v || !current) return;
        const { slides, index, title } = current;
        v.querySelector('.dkv-frame').innerHTML = slideHtml(slides[index], index, slides.length, title);
        v.querySelector('.dkv-count').textContent = `${index + 1} / ${slides.length}`;
        const notes = v.querySelector('.dkv-notes');
        notes.hidden = !current.notes;
        notes.textContent = slides[index].notes || '';
        v.querySelector('[data-act="prev"]').disabled = index === 0;
        v.querySelector('[data-act="next"]').disabled = index === slides.length - 1;
        fit();
    }

    function fit() {
        const v = document.getElementById('deck-viewer');
        if (!v) return;
        const stage = v.querySelector('.dkv-stage');
        const frame = v.querySelector('.dkv-frame');
        const slide = frame.firstElementChild;
        const scale = Math.min((stage.clientWidth - 16) / W, (stage.clientHeight - 16) / H);
        frame.style.width = `${W * scale}px`;
        frame.style.height = `${H * scale}px`;
        if (slide) slide.style.transform = `scale(${scale})`;
    }

    function close() {
        document.getElementById('deck-viewer')?.remove();
        document.body.style.overflow = '';
        window.removeEventListener('resize', fit);
        document.removeEventListener('keydown', onKey);
        current = null;
    }

    // Share: render every slide to an image and wrap them in a 16:9 PDF (one slide per page).
    async function shareDeck(m, title, btn, saveOnly = false) {
        const bridge = window.ClayScorerDeck;
        if (!window.html2canvas || !bridge?.pdfFromCanvases) return;
        const label = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'Preparing…'; }
        const host = document.createElement('div');
        host.style.cssText = `position:fixed; left:0; top:0; width:${W}px; height:${H}px; z-index:-1; overflow:hidden;`;
        document.body.appendChild(host);
        // html2canvas finds each font's baseline from an inline <img> it adds to the page; Tailwind's
        // preflight makes images block-level, which puts every line of text ~15px too low (clipped names).
        const fix = document.createElement('style');
        fix.textContent = 'body > div > img { display: inline !important; vertical-align: baseline !important; }';
        document.head.appendChild(fix);
        try {
            if (document.fonts?.load) await Promise.all(["700 40px 'Oswald'", "600 40px 'Oswald'", "400 24px 'DM Sans'", "700 24px 'DM Sans'"].map(f => document.fonts.load(f)));
            const slides = fitSlides(buildSlides(m, title), title);
            const canvases = [];
            for (let i = 0; i < slides.length; i++) {
                host.innerHTML = slideHtml(slides[i], i, slides.length, title);
                canvases.push(await window.html2canvas(host.firstElementChild, { scale: 0.75, width: W, height: H, backgroundColor: null, useCORS: true }));
            }
            const blob = await bridge.pdfFromCanvases(canvases, 841.89, 473.56);
            const file = new File([blob], `${m.data.filenameStem}_presentation.pdf`, { type: 'application/pdf' });
            await (saveOnly && bridge.saveFiles ? bridge.saveFiles([file]) : bridge.shareFiles([file]));
        } catch (e) {
            console.error(e);
            bridge.notify('Could not create the presentation PDF.', 'error');
        } finally {
            host.remove(); fix.remove();
            if (btn) { btn.disabled = false; btn.textContent = label; }
        }
    }

    async function printDeck(m, title) {
        ensureStyles();
        try { if (document.fonts?.load) await Promise.all(["700 40px 'Oswald'", "600 40px 'Oswald'", "400 24px 'DM Sans'", "700 24px 'DM Sans'"].map(f => document.fonts.load(f))); } catch (e) {}
        const slides = fitSlides(buildSlides(m, title), title);
        let host = document.getElementById('deck-print');
        if (!host) { host = document.createElement('div'); host.id = 'deck-print'; document.body.appendChild(host); }
        host.innerHTML = slides.map((sl, i) => `<div class="dk-page">${slideHtml(sl, i, slides.length, title)}</div>`).join('');
        try {
            if (document.fonts?.load) await Promise.all(["700 40px 'Oswald'", "600 40px 'Oswald'", "400 24px 'DM Sans'", "700 24px 'DM Sans'"].map(f => document.fonts.load(f)));
        } catch (e) {}
        const prevTitle = document.title;
        const fileTitle = `${m.data.filenameStem}_presentation`;
        document.title = fileTitle;
        document.body.classList.remove('print-images');
        document.body.classList.add('print-deck');
        const restore = () => {
            document.body.classList.remove('print-deck');
            document.title = prevTitle;
            window.removeEventListener('afterprint', restore);
        };
        window.addEventListener('afterprint', restore);
        window.print();
    }

    window.ClayScorerPresentation = { open, analyse, titleSuggestions, buildSlides, _fit: fitSlides, _ai: { deckFacts, factsKey, checkAi }, _view: view, _print: printDeck, _share: shareDeck, _model: model };
})();
