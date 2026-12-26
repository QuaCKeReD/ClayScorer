/* ClayScorer — weather for a round (Round notes › Weather).
 *
 * Weather entries are stored with the round as state.weather = { place?, entries: [...] }
 * (only once something is added, so older rounds keep their shape for sync). Each entry is
 * { id, time 'HH:MM', place?: { name, lat, lon }, conditions, tempC, windMph, windDir, gustMph,
 *   source 'auto'|'manual' }. Each entry keeps its own place; state.weather.place is only the
 *   last place used (the default for the next entry, and the fallback for entries saved
 *   before per-entry places existed)
 * (entries saved before mph were in windKmh / gustKmh; norm() converts them on read).
 *
 * "Get weather" uses Open-Meteo (free, no key, CORS-enabled): the forecast API for recent and
 * upcoming dates, the archive API for older ones, and its geocoding API to search for a place
 * by name. Location comes from the device (navigator.geolocation) or a place search. Units are
 * °C for temperature and mph for wind. Talks to the scorer only through window.ClayScorerWeatherHost.
 */
(function () {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const CONDITIONS = ['Sunny', 'Clear', 'Mainly clear', 'Partly cloudy', 'Overcast', 'Fog', 'Drizzle', 'Light rain', 'Rain', 'Heavy rain', 'Showers', 'Sleet', 'Snow', 'Thunderstorm'];
    const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    // The Wind from list offers the 8 main points; Get weather can still fill any of the 16
    // (it's then added to the list so it shows).
    const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const windDirOptions = (current) => COMPASS.filter(c => COMPASS_8.includes(c) || c === current);

    // WMO weather codes (as returned by Open-Meteo) → the conditions list above.
    function conditionsFromCode(code, isDay = 1) {
        if (code === 0) return isDay === 0 ? 'Clear' : 'Sunny';
        if (code === 1) return 'Mainly clear';
        if (code === 2) return 'Partly cloudy';
        if (code === 3) return 'Overcast';
        if (code === 45 || code === 48) return 'Fog';
        if ([51, 53, 55].includes(code)) return 'Drizzle';
        if ([56, 57, 66, 67].includes(code)) return 'Sleet';
        if (code === 61) return 'Light rain';
        if (code === 63) return 'Rain';
        if (code === 65) return 'Heavy rain';
        if ([80, 81, 82].includes(code)) return 'Showers';
        if ([71, 73, 75, 77, 85, 86].includes(code)) return 'Snow';
        if ([95, 96, 99].includes(code)) return 'Thunderstorm';
        return '';
    }
    const compass = (deg) => (Number.isFinite(deg) ? COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16] : '');
    const round = (v) => (Number.isFinite(v) ? Math.round(v) : null);
    // Older entries stored wind in km/h; present everything in mph.
    const KMH_PER_MPH = 1.609344;
    function norm(e) {
        const out = { ...e };
        if (!Number.isFinite(out.windMph) && Number.isFinite(e.windKmh)) out.windMph = Math.round(e.windKmh / KMH_PER_MPH);
        if (!Number.isFinite(out.gustMph) && Number.isFinite(e.gustKmh)) out.gustMph = Math.round(e.gustKmh / KMH_PER_MPH);
        delete out.windKmh; delete out.gustKmh;
        return out;
    }

    // "10:30 · Partly cloudy · 12 °C · wind 11 mph SW, gusts 19 mph"
    function describe(entry, placeName = '') {
        const e = norm(entry);
        const parts = [];
        if (e.time) parts.push(e.time);
        if (placeName) parts.push(placeName);
        if (e.conditions) parts.push(e.conditions);
        if (Number.isFinite(e.tempC)) parts.push(`${e.tempC} °C`);
        let wind = '';
        if (Number.isFinite(e.windMph)) wind = `wind ${e.windMph} mph${e.windDir ? ` ${e.windDir}` : ''}`;
        else if (e.windDir) wind = `wind from ${e.windDir}`;
        if (Number.isFinite(e.gustMph)) wind += `${wind ? ', ' : 'wind '}gusts ${e.gustMph} mph`;
        if (wind) parts.push(wind);
        return parts.join(' · ');
    }
    // Older "Use my location" entries were named by their coordinates: show the round's ground instead.
    const roundGround = () => String(host()?.round()?.ground || '').trim();
    const placeName = (p) => (p && /^My location \(/.test(p.name || '') && roundGround()) ? roundGround() : (p?.name || '');
    const placeOf = (e, w) => { const p = e.place || w?.place || null; return p ? { ...p, name: placeName(p) } : null; };
    // The one place every entry shares (name), or '' when they differ or none is known.
    function commonPlace(w, list) {
        const names = [...new Set(list.map(e => placeOf(e, w)?.name || ''))];
        return names.length === 1 ? names[0] : '';
    }
    const sortedEntries = (w) => (w?.entries || []).slice().sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
    // One line for print/CSV/presentation, e.g. "Wergs — 10:30 · Sunny · 12 °C … | 14:00 · …"
    function summary(w) {
        const list = sortedEntries(w);
        if (!list.length) return '';
        const common = commonPlace(w, list);
        if (common) return `${common} — ${list.map(e => describe(e)).join(' | ')}`;
        return list.map(e => describe(e, placeOf(e, w)?.name || '')).join(' | ');
    }

    // ---------------------------------------------------------------- Open-Meteo

    const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const daysBetween = (a, b) => Math.round((new Date(`${a}T12:00:00`) - new Date(`${b}T12:00:00`)) / 86400000);

    async function getJson(url) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Weather service error (${res.status})`);
        return res.json();
    }

    async function searchPlaces(name) {
        const q = String(name || '').trim();
        if (!q) return [];
        const data = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en&format=json`);
        return (data.results || []).map(r => ({
            name: [r.name, r.admin2 || r.admin1, r.country_code].filter(Boolean).join(', '),
            lat: r.latitude, lon: r.longitude
        }));
    }

    // Weather at a place on a date (YYYY-MM-DD) and local time (HH:MM). Recent and upcoming
    // dates use the forecast API (it also serves the last ~3 months); older ones the archive.
    async function fetchWeather(place, date, time) {
        const day = date || todayIso();
        const age = daysBetween(todayIso(), day);
        if (age < -15) throw new Error('Weather is only available up to about two weeks ahead.');
        const vars = 'temperature_2m,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day';
        // Within ~45 minutes of now on today's date: use the live "current" conditions.
        const [th, tm] = String(time || '').split(':').map(Number);
        const now = new Date();
        if (age === 0 && Number.isFinite(th) && Math.abs((th * 60 + (tm || 0)) - (now.getHours() * 60 + now.getMinutes())) <= 45) {
            const cur = (await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${place.lat.toFixed(4)}&longitude=${place.lon.toFixed(4)}&current=${vars}&timezone=auto&wind_speed_unit=mph`)).current;
            if (cur) return {
                conditions: conditionsFromCode(cur.weather_code, cur.is_day), tempC: round(cur.temperature_2m), windMph: round(cur.wind_speed_10m),
                windDir: compass(cur.wind_direction_10m), gustMph: round(cur.wind_gusts_10m), hour: String(cur.time || '').slice(11, 16) || 'now'
            };
        }
        const base = age > 85 ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
        const data = await getJson(`${base}?latitude=${place.lat.toFixed(4)}&longitude=${place.lon.toFixed(4)}&hourly=${vars}&start_date=${day}&end_date=${day}&timezone=auto&wind_speed_unit=mph`);
        const h = data.hourly;
        if (!h || !h.time || !h.time.length) throw new Error('No weather found for that date.');
        const [hh, mm] = String(time || '12:00').split(':').map(Number);
        const want = Math.min(23, hh + (mm >= 30 ? 1 : 0));
        let idx = h.time.findIndex(t => Number(t.slice(11, 13)) === want);
        if (idx < 0) idx = 0;
        const code = h.weather_code?.[idx];
        const temp = round(h.temperature_2m?.[idx]);
        if (temp === null && code == null) throw new Error('No weather recorded for that time yet.');
        return {
            conditions: conditionsFromCode(code, h.is_day?.[idx]),
            tempC: temp,
            windMph: round(h.wind_speed_10m?.[idx]),
            windDir: compass(h.wind_direction_10m?.[idx]),
            gustMph: round(h.wind_gusts_10m?.[idx]),
            hour: h.time[idx].slice(11, 16)
        };
    }

    // Nearest named place to a point ("Codsall, Staffordshire"), '' if none / offline.
    async function nearestPlaceName(lat, lon) {
        try {
            const d = await getJson(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&zoom=14&addressdetails=1&accept-language=en`);
            const a = d.address || {};
            const local = a.village || a.town || a.city || a.hamlet || a.suburb || a.municipality || '';
            return [local, a.county || a.state_district || a.state || ''].filter(Boolean).filter((v, i, l) => l.indexOf(v) === i).join(', ');
        } catch { return ''; }
    }

    // Where the ground is, found by searching its name (then without words like "Shooting Ground").
    async function placeFromGround(ground) {
        const plain = ground.replace(/\b(the|shooting|school|grounds?|clay|clays|pigeon|club|ltd|limited|centre|center|sporting|estate)\b/gi, ' ').replace(/[^\p{L}\p{N}' -]+/gu, ' ').replace(/\s+/g, ' ').trim();
        for (const q of [...new Set([ground, plain])].filter(Boolean)) {
            const data = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en&format=json`);
            const list = data.results || [];
            const r = list.find(x => x.country_code === 'GB') || list[0];
            if (r) return { name: ground, lat: r.latitude, lon: r.longitude, near: [r.name, r.admin2 || r.admin1].filter(Boolean).join(', ') };
        }
        return null;
    }

    function myLocation() {
        return new Promise((resolve, reject) => {
            if (!window.isSecureContext) return reject(new Error('Your location can only be used when the app is opened over https. Search for a place instead.'));
            if (!navigator.geolocation) return reject(new Error('This device can’t share its location. Search for a place instead.'));
            navigator.geolocation.getCurrentPosition(
                (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
                (err) => reject(new Error(err.code === 1 ? 'Location permission was refused. Allow it in your browser settings, or search for a place instead.' : 'Couldn’t get your location. Search for a place instead.')),
                { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60 * 1000 }
            );
        });
    }

    // ---------------------------------------------------------------- notes section

    const host = () => window.ClayScorerWeatherHost;

    function sectionHtml(w) {
        const list = sortedEntries(w);
        // One shared place goes in the heading; different places are shown on each entry.
        const common = list.length ? commonPlace(w, list) : '';
        return `<div class="flex items-center justify-between gap-2 mb-1.5">
                <div class="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1">Weather${common ? ` <span class="normal-case font-semibold text-slate-500 truncate">· ${esc(common)}</span>` : ''}</div>
                <button type="button" onclick="ClayWeather.open()" class="text-xs font-bold px-3 py-1.5 rounded-lg border bg-slate-900 text-white border-slate-900 flex-shrink-0">+ Add weather</button>
            </div>
            ${list.length ? `<ul class="space-y-1.5 mb-3">${list.map(e => `<li class="flex items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-sm text-slate-800">
                    <span class="flex-1 min-w-0">${esc(describe(e, common ? '' : (placeOf(e, w)?.name || '')))}</span>
                    <button type="button" onclick="ClayWeather.open('${esc(e.id)}')" class="text-xs font-bold px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 flex-shrink-0" aria-label="Edit weather at ${esc(e.time || '')}">Edit</button>
                </li>`).join('')}</ul>`
                : `<p class="text-xs text-slate-600 mb-3">No weather yet. Add it from your location, a place search, or by hand.</p>`}`;
    }

    // ---------------------------------------------------------------- dialog

    let draft = null;   // { id?, place, time, conditions, tempC, windMph, windDir, gustMph, source }

    const nowHHMM = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    const numOrNull = (v) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? Math.round(n) : null; };

    function open(entryId) {
        const h = host();
        if (!h) return;
        const w = h.get() || {};
        const round_ = h.round();
        const existing = entryId ? (w.entries || []).find(e => e.id === entryId) : null;
        draft = existing
            ? { ...norm(existing), place: placeOf(existing, w) }
            : { time: round_.date === todayIso() || !round_.date ? nowHHMM() : '10:00', conditions: '', tempC: null, windMph: null, windDir: '', gustMph: null, source: 'manual', place: w.place ? { ...w.place, name: placeName(w.place) } : null };
        let el = document.getElementById('weather-dialog');
        if (!el) { el = document.createElement('div'); el.id = 'weather-dialog'; el.className = 'no-print'; document.body.appendChild(el); }
        render(round_.ground || round_.event || '');
        // No location yet but the ground is known: look the ground up and name the place after it.
        const ground = String(round_.ground || '').trim();
        if (!draft.place && ground) {
            const d = draft;
            status('Looking up the ground…');
            placeFromGround(ground).then(p => {
                if (draft !== d || draft.place) return;
                if (p) { setPlace({ name: p.name, lat: p.lat, lon: p.lon }); status(`Location found from the ground name (near ${p.near}). Change it if that's wrong.`); }
                else status('');
            }).catch(() => { if (draft === d) status(''); });
        }
    }

    function close() {
        document.getElementById('weather-dialog')?.remove();
        draft = null;
    }

    function field(label, inner) {
        return `<label class="block space-y-1"><span class="block text-xs font-semibold text-slate-800">${label}</span>${inner}</label>`;
    }
    const INPUT = 'block w-full h-11 bg-white border border-slate-400 rounded-lg px-2 text-sm font-semibold text-slate-900';

    function render(searchDefault) {
        const el = document.getElementById('weather-dialog');
        if (!el || !draft) return;
        const editing = !!draft.id;
        el.innerHTML = `<div class="cs-backdrop z-[60]" data-wx="close" aria-hidden="true"></div>
            <div role="dialog" aria-modal="true" aria-label="Weather" class="cs-dialog z-[61]">
                <div class="cs-dialog-head">
                    <span class="cs-dialog-title">${editing ? 'Edit weather' : 'Add weather'}</span>
                    <button type="button" data-wx="close" class="cs-dialog-x" aria-label="Close" title="Close"></button>
                </div>
                <div class="p-3 space-y-3">
                    <div class="rounded-xl border border-slate-300 bg-slate-50 p-2.5 space-y-2">
                        <div class="text-xs font-semibold text-slate-800">Location</div>
                        <div class="text-sm font-semibold text-slate-900" data-wx-place>${draft.place ? esc(draft.place.name) : '<span class="text-slate-500 font-normal">Not set — only needed for “Get weather”</span>'}</div>
                        <div class="flex gap-2 flex-wrap">
                            <button type="button" data-wx="locate" class="text-xs font-bold px-3 py-2 rounded-lg border bg-white text-slate-800 border-slate-400">📍 Use my location</button>
                        </div>
                        <div class="flex gap-2">
                            <input type="search" data-wx-q value="${esc(searchDefault)}" placeholder="Search a place, e.g. town or ground" aria-label="Search a place" class="${INPUT} !h-10 flex-1 min-w-0">
                            <button type="button" data-wx="search" class="text-xs font-bold px-3 rounded-lg border bg-white text-slate-800 border-slate-400 flex-shrink-0">Search</button>
                        </div>
                        <div data-wx-results class="space-y-1"></div>
                    </div>
                    <div class="flex gap-2 items-end">
                        <div class="flex-shrink-0">${field('Time', `<input type="time" step="60" data-wx-f="time" value="${esc(draft.time || '')}" class="${INPUT} !w-[8.75rem] text-base leading-[2.6rem] tabular-nums [&::-webkit-date-and-time-value]:text-left [&::-webkit-datetime-edit]:leading-[2.6rem] [&::-webkit-datetime-edit]:p-0">`)}</div>
                        <button type="button" data-wx="fetch" class="h-11 px-3 rounded-lg bg-orange-500 text-white text-sm font-bold flex-1 disabled:opacity-50" ${draft.place ? '' : 'disabled'}>Get weather</button>
                    </div>
                    <div data-wx-status class="text-xs text-slate-600 min-h-[1rem]"></div>
                    ${field('Conditions', `<select data-wx-f="conditions" class="${INPUT}"><option value="">—</option>${[...CONDITIONS].sort((a, b) => a.localeCompare(b)).map(c => `<option ${draft.conditions === c ? 'selected' : ''}>${c}</option>`).join('')}</select>`)}
                    <div class="grid grid-cols-2 gap-2">
                        ${field('Temperature (°C)', `<input type="number" inputmode="decimal" step="1" data-wx-f="tempC" value="${draft.tempC ?? ''}" class="${INPUT}">`)}
                        ${field('Wind (mph)', `<input type="number" inputmode="numeric" step="1" min="0" data-wx-f="windMph" value="${draft.windMph ?? ''}" class="${INPUT}">`)}
                        ${field('Wind from', `<select data-wx-f="windDir" class="${INPUT}"><option value="">—</option>${windDirOptions(draft.windDir).map(c => `<option ${draft.windDir === c ? 'selected' : ''}>${c}</option>`).join('')}</select>`)}
                        ${field('Gusts (mph, optional)', `<input type="number" inputmode="numeric" step="1" min="0" data-wx-f="gustMph" value="${draft.gustMph ?? ''}" class="${INPUT}">`)}
                    </div>
                    <p class="text-[11px] text-slate-500">Weather data from Open-Meteo.com. Place names from OpenStreetMap. Your location is only sent to look up the weather and the nearest place.</p>
                </div>
                <div class="cs-dialog-foot">
                    ${editing ? `<button type="button" data-wx="delete" class="cs-btn cs-btn-danger cs-foot-left">Delete</button>` : ''}
                    <button type="button" data-wx="close" class="cs-btn${editing ? '' : ' cs-foot-left'}">Cancel</button>
                    <button type="button" data-wx="save" class="cs-btn cs-btn-primary">Save</button>
                </div>
            </div>`;
        el.onclick = onClick;
        el.onchange = onChange;
        el.querySelector('[data-wx-q]').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
    }

    const status = (msg, tone = '') => {
        const s = document.querySelector('#weather-dialog [data-wx-status]');
        if (s) { s.textContent = msg; s.className = `text-xs min-h-[1rem] ${tone === 'error' ? 'text-red-700 font-semibold' : 'text-slate-600'}`; }
    };
    function setPlace(place) {
        draft.place = place;
        const el = document.querySelector('#weather-dialog [data-wx-place]');
        if (el) el.textContent = place.name;
        const btn = document.querySelector('#weather-dialog [data-wx="fetch"]');
        if (btn) btn.disabled = false;
        const res = document.querySelector('#weather-dialog [data-wx-results]');
        if (res) res.innerHTML = '';
    }

    function onChange(e) {
        const f = e.target.dataset.wxF;
        if (!f || !draft) return;
        const v = e.target.value;
        draft[f] = ['tempC', 'windMph', 'gustMph'].includes(f) ? numOrNull(v) : v;
        draft.source = 'manual';
    }

    async function doSearch() {
        const q = document.querySelector('#weather-dialog [data-wx-q]')?.value;
        const res = document.querySelector('#weather-dialog [data-wx-results]');
        if (!res) return;
        res.innerHTML = '<div class="text-xs text-slate-600">Searching…</div>';
        try {
            const places = await searchPlaces(q);
            res.innerHTML = places.length
                ? places.map((p, i) => `<button type="button" data-wx="pick" data-i="${i}" class="block w-full text-left text-sm px-2.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-orange-50">${esc(p.name)}</button>`).join('')
                : '<div class="text-xs text-slate-600">No places found. Try a nearby town.</div>';
            res._places = places;
        } catch (err) {
            res.innerHTML = `<div class="text-xs text-red-700 font-semibold">${esc(navigator.onLine ? err.message : 'You’re offline — enter the weather by hand.')}</div>`;
        }
    }

    async function onClick(e) {
        const btn = e.target.closest('[data-wx]');
        if (!btn || !draft) return;
        const act = btn.dataset.wx;
        if (act === 'close') return close();
        if (act === 'search') return doSearch();
        if (act === 'pick') {
            const places = document.querySelector('#weather-dialog [data-wx-results]')._places || [];
            const p = places[Number(btn.dataset.i)];
            if (p) setPlace(p);
            return;
        }
        if (act === 'locate') {
            status('Finding your location…');
            try {
                const pos = await myLocation();
                const ground = roundGround();
                // At the ground: name the place after it. Otherwise the nearest town or village.
                const name = ground || await nearestPlaceName(pos.lat, pos.lon) || `My location (${pos.lat.toFixed(2)}, ${pos.lon.toFixed(2)})`;
                setPlace({ name, lat: pos.lat, lon: pos.lon });
                status('');
            }
            catch (err) { status(err.message, 'error'); }
            return;
        }
        if (act === 'fetch') {
            if (!draft.place) return status('Set a location first.', 'error');
            const time = document.querySelector('#weather-dialog [data-wx-f="time"]').value || draft.time;
            draft.time = time;
            btn.disabled = true;
            status('Getting the weather…');
            try {
                const wx = await fetchWeather(draft.place, host().round().date, time);
                Object.assign(draft, { conditions: wx.conditions, tempC: wx.tempC, windMph: wx.windMph, windDir: wx.windDir, gustMph: wx.gustMph, source: 'auto' });
                const set = (f, v) => { const i = document.querySelector(`#weather-dialog [data-wx-f="${f}"]`); if (i) i.value = v ?? ''; };
                // A 16-point direction (e.g. WSW) isn't in the 8-point list: add it so it shows.
                const dirSel = document.querySelector('#weather-dialog [data-wx-f="windDir"]');
                if (dirSel && wx.windDir && ![...dirSel.options].some(o => o.value === wx.windDir)) {
                    dirSel.innerHTML = `<option value="">—</option>${windDirOptions(wx.windDir).map(c => `<option>${c}</option>`).join('')}`;
                }
                set('conditions', wx.conditions); set('tempC', wx.tempC); set('windMph', wx.windMph); set('windDir', wx.windDir); set('gustMph', wx.gustMph);
                status(`Weather for ${wx.hour} at ${draft.place.name}. Check it and press Save.`);
            } catch (err) {
                status(navigator.onLine ? err.message : 'You’re offline — enter the weather by hand.', 'error');
            } finally { btn.disabled = false; }
            return;
        }
        if (act === 'delete') {
            if (!confirm('Delete this weather entry?')) return;
            const w = host().get() || {};
            const entries = (w.entries || []).filter(x => x.id !== draft.id);
            host().set(entries.length || w.place ? { ...w, entries } : null);
            return close();
        }
        if (act === 'save') {
            const time = document.querySelector('#weather-dialog [data-wx-f="time"]').value || draft.time || '';
            const entry = {
                id: draft.id || `w${Date.now().toString(36)}`,
                time, conditions: draft.conditions || '',
                tempC: draft.tempC ?? null, windMph: draft.windMph ?? null, windDir: draft.windDir || '', gustMph: draft.gustMph ?? null,
                source: draft.source || 'manual'
            };
            if (draft.place) entry.place = { name: draft.place.name, lat: draft.place.lat, lon: draft.place.lon };
            if (!entry.conditions && entry.tempC === null && entry.windMph === null && !entry.windDir) return status('Enter some weather, or press Get weather.', 'error');
            const w = host().get() || {};
            // Entries from before per-entry places keep the place they were shown with.
            const entries = (w.entries || []).filter(x => x.id !== entry.id)
                .map(x => (x.place || !w.place ? x : { ...x, place: w.place }))
                .concat(entry);
            const next = { entries };
            // Remember the last place used as the default for the next entry.
            if (entry.place) next.place = entry.place;
            else if (w.place) next.place = w.place;
            host().set(next);
            return close();
        }
    }

    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && draft) close(); });

    window.ClayWeather = { open, close, sectionHtml, describe, summary, norm, searchPlaces, fetchWeather, conditionsFromCode, CONDITIONS };
})();
