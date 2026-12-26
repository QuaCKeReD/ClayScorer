/* Multi-discipline clay scoring engine.
 *
 * Each discipline page sets `window.DISCIPLINE` before loading this file:
 *   {
 *     id, name, code, storageKey, standLabel,
 *     maxShooters, showFirstUpRotation,
 *     editable: { standCount, targetsPerStand, extraClay },
 *     defaults: { standCount, targetsPerStand },  // only when standCount editable
 *     targetOptions: [4, 6, 8, 10],               // only when targetsPerStand editable
 *     enableStandDescriptions: false,             // optional, defaults to true
 *     scrollScoreRows: false,                     // optional, defaults to true: on phones the H/M
 *                                                 // stacks scroll sideways, ~3 pairs in view
 *     fixedStands: [{ id, targets, labels? }],    // null for variable ESP
 *     optionTarget: { label, fallbackStandId }     // optional floating target
 *   }
 *
 * Storage keys are per-discipline so each round is independent.
 */
(function () {
    'use strict';

    // Bump this string when you ship a change so it's easy to confirm from DevTools
    // that a page has picked up the new build (rather than serving from SW cache).
    const SCORER_BUILD = 'scorer 2026-12-26 (class change redraws)';
    console.info('%c[ClayScorer] %s', 'color:#f97316;font-weight:bold', SCORER_BUILD);

    const D = window.DISCIPLINE;
    if (!D) { console.error('DISCIPLINE config missing'); return; }

    const KEY = D.storageKey;
    const MAX_SHOOTERS = D.maxShooters || 6;
    const MAX_STANDS = 40;              // English Sporting: stands 1–40
    const CLASSES = ['AAA', 'AA', 'A', 'B', 'C', 'U'];
    const HAS_STAND_DESCRIPTIONS = D.enableStandDescriptions !== false;
    const HAS_PRESENTATION_MAP = D.id === 'compak' || D.id === 'sportrap';
    const ROTATE = !HAS_PRESENTATION_MAP && D.showFirstUpRotation !== false;
    const ROUND_LABEL = HAS_PRESENTATION_MAP ? 'Round' : D.standLabel;
    // Trap disciplines (DTL, ABT): every target is a single, and the squad takes one target each in
    // turn (singleTargets + alternateShots). DTL also moves each shooter one peg right per stand
    // (pegRotation, CPSA B7 1.12) and scores 3 points for a 1st-barrel kill, 2 for a 2nd (barrelPoints,
    // B7 1.19–1.21). Fixed stands may carry a display `name` (Olympic Skeet shoots station 4 twice).
    const ALTERNATE_SHOTS = !!D.alternateShots;
    const PEG_ROTATION = !!D.pegRotation;
    // Round formats a discipline offers (D.variants: DTL, Single Barrel, Double Rise, Handicap by
    // Distance — CPSA B7 §§1–4). state.variant is stored only when not the first (default) one,
    // and can only change while nothing is scored.
    const VARIANTS = Array.isArray(D.variants) && D.variants.length ? D.variants : null;
    const variantInfo = () => (VARIANTS && VARIANTS.find(v => v.id === state?.variant)) || (VARIANTS ? VARIANTS[0] : null);
    const variantId = () => variantInfo()?.id || '';
    // Two shots, 3 / 2 / 0 points (standard DTL and Handicap); Single Barrel and Double Rise score 1 a kill.
    const barrelPointsOn = () => !!D.barrelPoints && !variantInfo()?.onePoint;
    // Double Rise throws two targets together: pairs, twice the targets per stand.
    const pairsVariant = () => !!variantInfo()?.pairs;
    const singleTargetsOn = () => !!D.singleTargets && !pairsVariant();
    // Phone rows scroll sideways with pairs side by side (ESP, CSP, and DTL Double Rise's pairs).
    const scrollScoreRows = () => D.scrollScoreRows !== false || pairsVariant();
    // Shown wherever the discipline is named (headers, exports): "Single Barrel DTL" etc.
    const disciplineTitle = () => (variantInfo() && variantInfo() !== VARIANTS[0] ? variantInfo().title : D.name);
    // Handicap by Distance: firing mark by DTL class (B7 4.00; unclassified shoot from 21 yd, 4.01).
    const HANDICAP_YARDS = { AAA: 23, AA: 23, A: 21, B: 19, C: 17, U: 21 };
    const standName = (st) => st?.name ?? st?.id;
    // Five-stand disciplines (STR, CSP, DTL, ABT) can be shot as more than one round of 25:
    // extendableStands lets Round setup add stands (5 by default, up to MAX_EXTENDED). Extra stands
    // repeat the fixed layout (stand n uses fixedStands[(n - 1) % length]); on STR/CSP the first five
    // stay the physical stands that hold the menus, later rounds start each shooter on one of them.
    const EXTENDABLE = !!(D.extendableStands && D.fixedStands);
    const MAX_EXTENDED = D.maxStands || 20;   // STR / CSP: 7 physical stands
    const fixedTemplate = (idx) => {
        if (!D.fixedStands) return null;
        const t = D.fixedStands[idx % D.fixedStands.length];
        return pairsVariant() ? { ...t, targets: t.targets * 2 } : t;
    };
    const physicalStands = () => state.stands.slice(0, physicalStandCount());
    // Scorecard photo import reads the original four disciplines only (DTL needs 1st/2nd barrel marks).
    const PHOTO_IMPORT = ['sporting', 'sportrap', 'compak', 'skeet'].includes(D.id);
    const PHYSICAL_STAND_LABEL = 'Stand';
    const STAND_ROTATION_DEFAULT_VERSION = 1;
    const SPORTRAP_STAND_FORMAT_DEFAULT_VERSION = 1;
    const CLAY_META_OPTIONS = {
        presentation: ['Crosser', 'Teal', 'Rabbit', 'Driven', 'Overhead', 'Looper', 'Chondelle', 'Battue', 'Crow', 'Rabbue'],
        direction: ['LR', 'RL', 'Away', 'Towards'],
        starting: ['Low', 'Mid', 'High'],
        travelling: ['Up', 'Level', 'Down'],
        claySize: ['Std110', 'Midi90', 'Mini70'],
        clayFace: ['Edge', 'Belly', 'Top'],
        clayVisibility: ['Full', 'Part'],
        colour: ['Orange', 'Black', 'Pink', 'Green'],
        distance: ['0-5', '5-10', '10-15', '15-20', '20-30', '30+']
    };
    // Distance bands (metres) are picked as one choice across three labelled groups.
    const CLAY_DISTANCE_GROUPS = [
        { label: 'Close', options: ['0-5', '5-10'] },
        { label: 'Medium', options: ['10-15', '15-20'] },
        { label: 'Far', options: ['20-30', '30+'] }
    ];
    const clayDistanceText = (v) => `${v.replace('-', '–')} m`;
    // Presentation choices are laid out over two rows in the clay dialog.
    const CLAY_PRESENTATION_ROWS = [
        ['Crosser', 'Teal', 'Rabbit', 'Driven', 'Overhead'],
        ['Looper', 'Chondelle', 'Battue', 'Crow', 'Rabbue']
    ];
    // Picking a presentation fills in how that kind of clay usually flies (all still editable).
    // depth = the Away/Towards half of Direction; the left/right half is left alone.
    const CLAY_PRESENTATION_DEFAULTS = {
        Teal: { depth: 'Away', starting: 'Low', travelling: 'Up', clayFace: 'Top', clayVisibility: 'Full' },
        Driven: { depth: 'Towards', starting: 'Low', travelling: 'Up', clayFace: 'Belly', clayVisibility: 'Full' },
        Overhead: { depth: 'Away', starting: 'Low', travelling: 'Level', clayFace: 'Belly', clayVisibility: 'Full' },
        Looper: { starting: 'Low', travelling: 'Up', clayFace: 'Top', clayVisibility: 'Full' },
        Chondelle: { starting: 'Low', travelling: 'Up', clayFace: 'Top', clayVisibility: 'Full' },
        Battue: { starting: 'Low', travelling: 'Up', clayFace: 'Top', clayVisibility: 'Full' },
        Crow: { starting: 'Low', travelling: 'Up', clayFace: 'Top', clayVisibility: 'Full' },
        Rabbue: { starting: 'Low', travelling: 'Level', clayFace: 'Edge', clayVisibility: '' }
    };
    // Pre-selected in the dialog for a clay nobody has described yet, and stored on its first edit.
    const CLAY_META_DEFAULTS = {
        starting: 'Low',
        travelling: 'Level',
        claySize: 'Std110',
        clayVisibility: 'Full',
        colour: 'Orange'
    };
    const CLAY_META_FIELDS = [
        { key: 'presentation', label: 'Presentation', rows: CLAY_PRESENTATION_ROWS },
        { key: 'direction', label: 'Direction', multi: true, groups: [['LR', 'RL'], ['Away', 'Towards']] },
        { key: 'distance', label: 'Distance', labelledGroups: CLAY_DISTANCE_GROUPS },
        { key: 'starting', label: 'Starting' },
        { key: 'travelling', label: 'Travelling' },
        { key: 'claySize', label: 'Clay size' },
        { key: 'clayFace', label: 'Clay face' },
        { key: 'clayVisibility', label: 'Clay face amount' },
        { key: 'colour', label: 'Colour' }
    ];
    // Fields a presentation's defaults may fill ('direction' = its Away/Towards half).
    const CLAY_MANUAL_KEYS = ['direction', 'starting', 'travelling', 'clayFace', 'clayVisibility'];
    // Older rounds stored the misspelt 'Batue'.
    const LEGACY_PRESENTATION = { Batue: 'Battue' };

    // Shared class strings so sizing/contrast for field use (sunlight, gloves) is tuned in one place.
    const LABEL = 'block text-xs font-semibold text-slate-800';
    const FIELD = 'block w-full min-w-0 h-11 bg-white border border-slate-400 rounded-lg px-2 text-sm font-semibold text-slate-900';
    const CARD = 'bg-white rounded-xl shadow border border-slate-300';
    const SECTION_HEAD = 'text-xs font-bold uppercase tracking-wider text-slate-700';
    const BTN_SCORE = 'flex-1 h-12 rounded-md font-black text-sm border-2 shadow-sm';
    const BTN_SMALL = 'text-xs font-bold px-3 py-1.5 rounded-lg border';
    const MENU_ITEM = 'w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-left text-sm font-semibold text-slate-700 hover:bg-slate-100';
    const scoreBtnClass = (selected, isHit) => `${BTN_SCORE} ${selected
        ? (isHit ? 'hit-bg' : 'miss-bg')
        : (isHit ? 'score-btn-hit' : 'score-btn-miss')}`;

    const standTargets = (s) => s.targets + (s.extraClay ? 1 : 0);
    const presentationCountForStand = (s) => s.presentationCount || D.presentationCount || (D.fixedStands ? standTargets(s) : 2 + (s.extraClay ? 1 : 0));
    const presentationLabel = (idx) => {
        const letter = String.fromCharCode(65 + idx);
        if (D.id === 'sportrap') return letter;
        if (D.id === 'compak') return `${idx + 1}/${letter}`;
        return `Clay ${idx + 1}`;
    };
    const OPTION = D.optionTarget || null;
    const scheduledRoundTargets = () => state.stands.reduce((sum, s) => sum + standTargets(s), 0);

    const KEY_CURRENT = KEY;
    const KEY_HISTORY = KEY + ':history';

    const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const roundKey = (s) => `${(s.ground || '').trim().toLowerCase()}|${s.date || ''}|${(s.event || '').trim().toLowerCase()}`;
    const isNamedRound = (s) => !!((s.ground || '').trim() || (s.event || '').trim());
    const readHistory = () => { try { return JSON.parse(localStorage.getItem(KEY_HISTORY) || '{}'); } catch (e) { return {}; } };
    // Every history write is announced so the server sync (assets/server-sync.js) can push
    // changes, renames and deletes; it diffs against what it last synced.
    const writeHistory = (h) => {
        try { localStorage.setItem(KEY_HISTORY, JSON.stringify(h)); } catch (e) {}
        document.dispatchEvent(new CustomEvent('clayscorer:history-written'));
    };
    // Deletes reach the server too when signed in; the sync module sets this flag.
    const syncNote = () => (window.ClayScorerCloud?.isSignedIn?.() ? ' (and from the server)' : '');

    // yyyymmdd from an ISO date string like "2026-07-06" -> "260706".
    const yyyymmdd = (iso) => (!iso || iso.length < 10) ? '' : iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10);
    // Filename-safe slug: lowercase alphanumerics with dashes.
    const slug = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    // Stem shared by every export: `YYYYMMDD-${discipline}[-ground][-event]`. Empty parts are skipped.
    const filenameStem = () => [yyyymmdd(state.date), D.id, slug(state.ground), slug(state.event)].filter(Boolean).join('_');

    // Minimal RFC-4180ish CSV helpers. Quote values that contain comma/quote/newline;
    // parser respects quoted fields and "" escaping so round-tripping user-typed ground
    // or shooter names (e.g. "Smith, John") is safe.
    const csvEscape = (v) => {
        const s = String(v ?? '');
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    function csvParseLine(line) {
        const out = [];
        let cur = '', inQ = false, i = 0;
        while (i < line.length) {
            const c = line[i];
            if (inQ) {
                if (c === '"') {
                    if (line[i + 1] === '"') { cur += '"'; i += 2; continue; }
                    inQ = false; i++;
                } else { cur += c; i++; }
            } else {
                if (c === ',') { out.push(cur); cur = ''; i++; }
                else if (c === '"' && cur === '') { inQ = true; i++; }
                else { cur += c; i++; }
            }
        }
        out.push(cur);
        return out;
    }

    // Accepts YYYYMMDD, YYMMDD, or already-ISO YYYY-MM-DD and returns YYYY-MM-DD (or null).
    function parseDateField(str) {
        if (!str) return null;
        const s = String(str).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        const digits = s.replace(/[^0-9]/g, '');
        if (digits.length === 8) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
        if (digits.length === 6) return `20${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4, 6)}`;
        return null;
    }

    function normalizeClayMeta(meta, total) {
        const current = Array.isArray(meta) ? meta : [];
        return Array.from({ length: total }, (_, idx) => {
            const item = current[idx] || {};
            return {
                presentation: LEGACY_PRESENTATION[item.presentation] || item.presentation || '',
                direction: Array.isArray(item.direction) ? item.direction.filter(v => CLAY_META_OPTIONS.direction.includes(v)) : [],
                starting: item.starting || '',
                travelling: item.travelling || '',
                claySize: item.claySize || '',
                clayFace: item.clayFace || '',
                clayVisibility: item.clayVisibility || '',
                colour: item.colour || '',
                // Fields the user picked themselves (a presentation's defaults leave them alone); only once set.
                ...(Array.isArray(item.manual) && item.manual.length ? { manual: item.manual.filter(k => CLAY_MANUAL_KEYS.includes(k)) } : {}),
                // Only present once set, so rounds saved before distance existed don't
                // change shape on load (which sync would treat as an edit).
                ...(CLAY_META_OPTIONS.distance.includes(item.distance) ? { distance: item.distance } : {})
            };
        });
    }

    const CLAY_DIRECTION_TEXT = { LR: 'left to right', RL: 'right to left', Away: 'away', Towards: 'towards you' };
    const CLAY_TRAVEL_TEXT = { Up: 'rising', Level: 'staying level', Down: 'dropping' };
    const CLAY_SIZE_TEXT = { Std110: 'standard', Midi90: 'midi', Mini70: 'mini' };

    const isClayMetaEmpty = (meta) => !meta || CLAY_META_FIELDS.every(f => f.multi
        ? !(meta[f.key] || []).length
        : !meta[f.key]);
    // What the dialog shows as selected: an untouched clay shows the defaults.
    const effectiveClayMeta = (meta) => (isClayMetaEmpty(meta) ? { ...meta, ...CLAY_META_DEFAULTS } : meta);

    // Natural-language description of one clay, e.g.
    // "Crosser quartering away left to right, starting low and rising. Orange standard clay showing its full belly."
    function clayMetaDescription(meta) {
        if (isClayMetaEmpty(meta)) return '';
        // One choice from each direction group (older rounds may hold both; first wins).
        const dirs = meta.direction || [];
        const lateral = ['LR', 'RL'].find(d => dirs.includes(d));
        const depth = ['Away', 'Towards'].find(d => dirs.includes(d));
        let dirText = '';
        if (lateral && depth) {
            // Across and away/towards = quartering ("Crosser quartering away left to right").
            const lead = meta.presentation === 'Quartering' ? '' : 'quartering ';
            dirText = `${lead}${depth === 'Towards' ? 'towards you' : 'away'} ${CLAY_DIRECTION_TEXT[lateral]}`;
        } else if (lateral) {
            dirText = `going ${CLAY_DIRECTION_TEXT[lateral]}`;
        } else if (depth) {
            dirText = depth === 'Away' ? 'going away' : 'coming towards you';
        }

        const moveParts = [];
        if (meta.starting) moveParts.push(`starting ${meta.starting.toLowerCase()}`);
        if (meta.travelling) moveParts.push(CLAY_TRAVEL_TEXT[meta.travelling] || meta.travelling.toLowerCase());
        const moveText = moveParts.join(' and ');

        const distText = meta.distance ? `at ${clayDistanceText(meta.distance)}` : '';
        let flight = [meta.presentation, dirText, distText].filter(Boolean).join(' ');
        flight = [flight, moveText].filter(Boolean).join(', ');

        const face = (meta.clayFace || '').toLowerCase();
        const part = meta.clayVisibility === 'Part';
        let faceText = '';
        if (face === 'edge') faceText = part ? 'partly edge-on' : 'edge-on';
        else if (face) {
            // No amount chosen: say nothing about how much is showing.
            faceText = part ? `showing part of its ${face}`
                : (meta.clayVisibility === 'Full' ? `showing its full ${face}` : `showing its ${face}`);
        }
        else if (meta.clayVisibility) faceText = part ? ', partly visible' : ', fully visible';
        const clayWords = [(meta.colour || '').toLowerCase(), CLAY_SIZE_TEXT[meta.claySize] || ''].filter(Boolean);
        const clayText = (clayWords.length || faceText)
            ? `${clayWords.join(' ')} clay${faceText.startsWith(',') ? faceText : (faceText ? ` ${faceText}` : '')}`.trim()
            : '';

        const sentence = (t) => (t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}.` : '');
        return [sentence(flight), sentence(clayText)].filter(Boolean).join(' ');
    }

    function clayMetaLabel(stand, idx) {
        const total = presentationCountForStand(stand);
        return (!D.fixedStands && stand.extraClay && idx === total - 1) ? 'Extra' : presentationLabel(idx);
    }

    // One description line per described clay, prefixed with its label ("Clay 1: …", "A: …").
    function standPresentationLines(stand) {
        return (stand.clayMeta || [])
            .map((meta, idx) => {
                const text = clayMetaDescription(meta);
                return text ? `${clayMetaLabel(stand, idx)}: ${text}` : '';
            })
            .filter(Boolean);
    }

    const CLAY_CHIP = 'flex-1 basis-0 min-w-0 h-10 px-0.5 rounded-lg border text-[11px] min-[375px]:text-xs font-semibold whitespace-nowrap overflow-hidden text-ellipsis';
    const clayChipClass = (on) => `${CLAY_CHIP} ${on
        ? 'bg-orange-500 border-orange-500 text-white'
        : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'}`;
    const clayOptionText = (key, opt) => {
        if (key === 'direction') return { LR: 'L → R', RL: 'R → L', Away: 'Away', Towards: 'Towards' }[opt] || opt;
        if (key === 'distance') return opt.replace('-', '–');
        return opt;
    };
    const clayOptionOn = (meta, field, opt) => (field.multi
        ? (meta[field.key] || []).includes(opt)
        : meta[field.key] === opt);

    function clayMetaPanelHtml(targetIdx, meta) {
        const shown = effectiveClayMeta(meta);
        return CLAY_META_FIELDS.map(field => {
            const chip = (opt) => {
                const on = clayOptionOn(shown, field, opt);
                return `<button type="button" data-meta-key="${field.key}" data-meta-value="${escapeHtml(opt)}" aria-pressed="${on}"
                    onclick="toggleClayMeta(${targetIdx}, '${field.key}', '${escapeHtml(opt)}')" class="${clayChipClass(on)}">${escapeHtml(clayOptionText(field.key, opt))}</button>`;
            };
            const body = field.labelledGroups
                ? `<div class="flex gap-2">${field.labelledGroups.map(g => `<div class="flex-1 min-w-0 p-1 rounded-xl bg-slate-100 border border-slate-200">
                        <div class="text-[11px] font-bold uppercase tracking-wider text-slate-600 text-center pb-1">${g.label}</div>
                        <div class="flex flex-col gap-1 [&>button]:flex-none">${g.options.map(chip).join('')}</div>
                    </div>`).join('')}</div>`
                : field.groups
                ? `<div class="flex gap-2">${field.groups.map(g => `<div class="flex-1 min-w-0 flex gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200">${g.map(chip).join('')}</div>`).join('')}</div>`
                : (field.rows || [CLAY_META_OPTIONS[field.key]]).map(row => `<div class="flex gap-1">${row.map(chip).join('')}</div>`).join('');
            return `<div class="space-y-1" role="group" aria-label="${field.label}">
                <div class="${LABEL}">${field.label}${field.groups ? ' <span class="font-normal text-slate-500">(one of each, both = quartering)</span>' : ''}${field.labelledGroups ? ' <span class="font-normal text-slate-500">(metres)</span>' : ''}</div>
                ${body}
            </div>`;
        }).join('');
    }

    function renderClayMetaControls(stand) {
        if (!HAS_STAND_DESCRIPTIONS) return '';
        const standWord = HAS_PRESENTATION_MAP ? PHYSICAL_STAND_LABEL : ROUND_LABEL;
        const total = presentationCountForStand(stand);
        stand.clayMeta = normalizeClayMeta(stand.clayMeta, total);
        return stand.clayMeta.map((meta, idx) => {
            const label = clayMetaLabel(stand, idx);
            const text = clayMetaDescription(meta);
            return `<details data-clay-meta-control data-clay-idx="${idx}" class="relative">
                <summary class="list-none cursor-pointer rounded-lg border border-slate-500 bg-slate-700 px-2 py-2 text-xs font-bold text-white flex items-start gap-1.5 leading-snug h-full" title="${escapeHtml(text)}">
                    <span class="text-orange-400 flex-shrink-0">${label}</span>
                    <span data-clay-meta-summary="${idx}" class="min-w-0 break-words font-semibold ${text ? 'text-slate-100' : 'text-slate-300 italic'}">${escapeHtml(text || 'Tap to describe')}</span>
                </summary>
                <div class="cs-backdrop z-[60]" onclick="closeClayMeta()" aria-hidden="true"></div>
                <div role="dialog" aria-modal="true" aria-label="${standWord} ${stand.id} ${label} presentation" class="cs-dialog z-[61]">
                    <div class="cs-dialog-head">
                        <span class="cs-dialog-title">${standWord} ${stand.id} · <span class="text-orange-600">${label}</span></span>
                        <button type="button" onclick="closeClayMeta()" class="cs-dialog-x" aria-label="Close" title="Close"></button>
                    </div>
                    <div class="p-2 min-[375px]:p-3 space-y-2.5">${clayMetaPanelHtml(idx, meta)}</div>
                    <div data-clay-meta-preview="${idx}" class="px-3 pb-3 text-sm text-slate-700 ${text ? '' : 'hidden'}"><span class="font-semibold text-slate-900">Description:</span> <span data-clay-meta-preview-text>${escapeHtml(text)}</span></div>
                    <div class="cs-dialog-foot"><button type="button" onclick="closeClayMeta()" class="cs-btn cs-btn-primary">Done</button></div>
                </div>
            </details>`;
        }).join('');
    }

    function updateClayMetaCount(stand) {
        const el = document.getElementById('clay-meta-count');
        if (!el) return;
        const metas = stand.clayMeta || [];
        el.textContent = `${metas.filter(m => !isClayMetaEmpty(m)).length}/${metas.length} described`;
    }

    // Updates the open dialog in place (no innerHTML swap, so the outside-click handler
    // still sees the tapped button inside the dialog).
    function refreshClayMetaControl(targetIdx, meta) {
        const control = document.querySelector(`[data-clay-meta-control][data-clay-idx="${targetIdx}"]`);
        if (!control) return;
        const shown = effectiveClayMeta(meta);
        control.querySelectorAll('[data-meta-key]').forEach(btn => {
            const field = CLAY_META_FIELDS.find(f => f.key === btn.dataset.metaKey);
            const on = clayOptionOn(shown, field, btn.dataset.metaValue);
            btn.setAttribute('aria-pressed', String(on));
            btn.className = clayChipClass(on);
        });
        const text = clayMetaDescription(meta);
        const summaryEl = control.querySelector(`[data-clay-meta-summary="${targetIdx}"]`);
        if (summaryEl) {
            summaryEl.textContent = text || 'Tap to describe';
            summaryEl.className = `min-w-0 break-words font-semibold ${text ? 'text-slate-100' : 'text-slate-300 italic'}`;
            summaryEl.parentElement.title = text;
        }
        const preview = control.querySelector(`[data-clay-meta-preview="${targetIdx}"]`);
        if (preview) {
            preview.classList.toggle('hidden', !text);
            preview.querySelector('[data-clay-meta-preview-text]').textContent = text;
        }
    }

    function normalizeShotPresentationMap(values, totalShots, presentationCount) {
        const current = Array.isArray(values) ? values : [];
        return Array.from({ length: totalShots }, (_, idx) => {
            const value = parseInt(current[idx], 10);
            return value >= 1 && value <= presentationCount ? value : '';
        });
    }

    function defaultShotFormat(idx) {
        if (D.id === 'sportrap') {
            if (idx === 1) return 'report';
            if (idx === 3) return 'sim';
        }
        return 'single';
    }

    function isOldSportrapDefault(values, totalShots) {
        if (D.id !== 'sportrap' || totalShots !== 5 || !Array.isArray(values)) return false;
        const joined = values.slice(0, 5).join(',');
        return joined === 'report,single,single,sim,single'
            || joined === 'single,report,report,sim,sim';
    }

    function normalizeShotFormatMap(values, totalShots) {
        const current = isOldSportrapDefault(values, totalShots) ? [] : (Array.isArray(values) ? values : []);
        return Array.from({ length: totalShots }, (_, idx) => {
            const value = current[idx];
            return ['single', 'report', 'sim'].includes(value) ? value : defaultShotFormat(idx);
        });
    }

    function legacyShotFormatMap(stand) {
        if (!state.presentationFormat || !Array.isArray(state.shooters)) return [];
        const shooterWithFormat = state.shooters.find(sh => Array.isArray(state.presentationFormat?.[sh.id]?.[stand.id]));
        return shooterWithFormat ? state.presentationFormat[shooterWithFormat.id][stand.id] : [];
    }

    function legacyShotPresentationMap(stand) {
        if (!state.presentationMap || !Array.isArray(state.shooters)) return [];
        const shooterWithPresentation = state.shooters.find(sh => Array.isArray(state.presentationMap?.[sh.id]?.[stand.id]));
        return shooterWithPresentation ? state.presentationMap[shooterWithPresentation.id][stand.id] : [];
    }

    function getShotPresentationMap(shId, stand) {
        if (!HAS_PRESENTATION_MAP) return [];
        state.presentationMap = state.presentationMap || {};
        state.presentationMap[shId] = state.presentationMap[shId] || {};
        const normalized = normalizeShotPresentationMap(
            state.presentationMap[shId][stand.id],
            standTargets(stand),
            presentationCountForStand(stand)
        );
        state.presentationMap[shId][stand.id] = normalized;
        return normalized;
    }

    function getStandPresentationMap(stand) {
        if (!HAS_PRESENTATION_MAP) return [];
        state.standPresentation = state.standPresentation || {};
        const source = Array.isArray(state.standPresentation[stand.id]) ? state.standPresentation[stand.id] : legacyShotPresentationMap(stand);
        const normalized = normalizeShotPresentationMap(source, standTargets(stand), presentationCountForStand(stand));
        state.standPresentation[stand.id] = normalized;
        return normalized;
    }

    function getStandFormatMap(stand) {
        if (!HAS_PRESENTATION_MAP) return [];
        state.standFormat = state.standFormat || {};
        const source = Array.isArray(state.standFormat[stand.id]) ? state.standFormat[stand.id] : legacyShotFormatMap(stand);
        const normalized = normalizeShotFormatMap(source, standTargets(stand));
        state.standFormat[stand.id] = normalized;
        return normalized;
    }

    function resetSportrapStandFormatDefaults() {
        if (D.id !== 'sportrap') return;
        state.standFormat = state.standFormat || {};
        state.stands.forEach(st => {
            state.standFormat[st.id] = normalizeShotFormatMap([], standTargets(st));
        });
        state._sportrapStandFormatDefaultVersion = SPORTRAP_STAND_FORMAT_DEFAULT_VERSION;
    }

    // STR / CSP with more stands: every stand is a physical stand (and a round of the squad).
    function physicalStandCount() {
        if (EXTENDABLE && HAS_PRESENTATION_MAP) return Math.max(1, state.stands?.length || D.fixedStands.length);
        return Math.max(1, D.fixedStands?.length || state.stands?.length || 1);
    }

    function defaultShooterRoundStand(shId, roundId) {
        const count = physicalStandCount();
        const shooterIdx = Math.max(0, state.shooters.findIndex(sh => sh.id === shId));
        const roundIdx = Math.max(0, state.stands.findIndex(st => st.id === roundId));
        return ((shooterIdx + roundIdx) % count) + 1;
    }

    function resetShooterStandDefaults() {
        if (!HAS_PRESENTATION_MAP) return;
        state.shooterStand = {};
        state.shooters.forEach(sh => {
            state.shooterStand[sh.id] = {};
            state.stands.forEach(st => {
                state.shooterStand[sh.id][st.id] = defaultShooterRoundStand(sh.id, st.id);
            });
        });
        state._standRotationDefaultVersion = STAND_ROTATION_DEFAULT_VERSION;
    }

    // After the squad order changes, rounds nobody has shot yet follow the new order
    // (shooter k starts round r on stand k + r); rounds already started keep their stands.
    function reflowShooterStands() {
        if (!HAS_PRESENTATION_MAP) return;
        const started = (roundId) => state.shooters.some(sh => (state.hits?.[sh.id]?.[roundId] || []).some(h => h !== null && h !== undefined));
        state.shooterStand = state.shooterStand || {};
        state.stands.forEach(st => {
            if (started(st.id)) return;
            state.shooters.forEach(sh => {
                state.shooterStand[sh.id] = state.shooterStand[sh.id] || {};
                state.shooterStand[sh.id][st.id] = defaultShooterRoundStand(sh.id, st.id);
            });
        });
    }

    function getShooterRoundStand(shId, roundId) {
        if (!HAS_PRESENTATION_MAP) return '';
        state.shooterStand = state.shooterStand || {};
        state.shooterStand[shId] = state.shooterStand[shId] || {};
        const count = physicalStandCount();
        const existing = parseInt(state.shooterStand[shId][roundId], 10);
        if (existing >= 1 && existing <= count) return existing;
        const defaultStand = defaultShooterRoundStand(shId, roundId);
        state.shooterStand[shId][roundId] = defaultStand;
        return defaultStand;
    }

    // Note: the outer `history` variable is the undo snapshot — the persisted round history
    // dict is read/written via readHistory()/writeHistory() to avoid the name collision.
    let history = null;
    let state;

    function makeDefaultState() {
        const stands = D.fixedStands
            ? D.fixedStands.map(s => {
                const stand = { ...s, extraClay: !!s.extraClay, description: HAS_STAND_DESCRIPTIONS ? (s.description || '') : '' };
                stand.clayMeta = normalizeClayMeta(s.clayMeta, presentationCountForStand(stand));
                return stand;
            })
            : Array.from({ length: D.defaults.standCount }, (_, i) => ({
                id: i + 1, targets: D.defaults.targetsPerStand, extraClay: false, description: '', clayMeta: normalizeClayMeta([], 2)
            }));
        const fresh = {
            ground: '', date: new Date().toISOString().split('T')[0], event: '', notes: '',
            shooters: [{ id: Date.now(), name: 'Shooter 1', cpsa: '', class: 'U' }],
            stands, hits: {}, optionHits: {}, activeIdx: 0, isLocked: false
        };
        // Normalise now (normalizeState works on the global `state`) so a fresh round already has
        // the shape it will have after a reload; otherwise the first reload looks like an edit.
        const current = state;
        state = fresh;
        normalizeState();
        state = current;
        return fresh;
    }

    function normalizeStands(stands) {
        const current = Array.isArray(stands) ? stands : [];
        if (!D.fixedStands) {
            return current.map(st => {
                const normalized = { ...st, extraClay: !!st.extraClay, description: HAS_STAND_DESCRIPTIONS ? (st.description || '') : '' };
                normalized.clayMeta = normalizeClayMeta(st.clayMeta, presentationCountForStand(normalized));
                return normalized;
            });
        }
        // Rounds saved when the default presentation count was higher (Compak had 7, now 6)
        // keep the extra presentations they use: a description, or a stand menu / shooter map entry.
        const highest = (vals) => vals.reduce((m, v) => { const n = parseInt(v, 10); return n > m ? n : m; }, 0);
        const usedCount = Math.max(0,
            ...current.map(st => (Array.isArray(st.clayMeta) ? st.clayMeta.reduce((m, meta, i) => (isClayMetaEmpty(meta) ? m : i + 1), 0) : 0)),
            ...Object.values(state?.standPresentation || {}).map(v => highest(Array.isArray(v) ? v : [])),
            ...Object.values(state?.presentationMap || {}).flatMap(byStand => Object.values(byStand || {}).map(v => highest(Array.isArray(v) ? v : []))));
        const count = EXTENDABLE ? Math.max(D.fixedStands.length, Math.min(MAX_EXTENDED, current.length)) : D.fixedStands.length;
        return Array.from({ length: count }, (_, idx) => ({ ...fixedTemplate(idx), id: idx < D.fixedStands.length ? fixedTemplate(idx).id : idx + 1 })).map((fixed, idx) => {
            const existing = current.find(st => st.id === fixed.id) || current[idx] || {};
            const keepCount = existing.presentationCount || (D.presentationCount && usedCount > D.presentationCount ? usedCount : 0);
            const normalized = {
                ...fixed,
                extraClay: !!fixed.extraClay,
                description: HAS_STAND_DESCRIPTIONS ? (existing.description || fixed.description || '') : '',
                ...(keepCount ? { presentationCount: keepCount } : {})
            };
            normalized.clayMeta = normalizeClayMeta(existing.clayMeta || fixed.clayMeta, presentationCountForStand(normalized));
            return normalized;
        });
    }

    function normalizeState() {
        state.stands = normalizeStands(state.stands);
        state.optionHits = state.optionHits || {};
        state.presentationMap = state.presentationMap || {};
        state.presentationFormat = state.presentationFormat || {};
        state.standFormat = state.standFormat || {};
        state.standPresentation = state.standPresentation || {};
        state.shooterStand = state.shooterStand || {};

        // Previous Skeet build stored the option as a fifth Station 7 target.
        // Move that saved value into the per-shooter floating option slot.
        if (OPTION && OPTION.migrateFromStandId) {
            state.shooters.forEach(sh => {
                const arr = state.hits?.[sh.id]?.[OPTION.migrateFromStandId];
                if (arr && arr.length > OPTION.migrateFromIndex && !state.optionHits[sh.id]) {
                    const hit = arr[OPTION.migrateFromIndex];
                    if (hit !== null && hit !== undefined) {
                        state.optionHits[sh.id] = { standId: OPTION.fallbackStandId, hit };
                    }
                }
            });
        }
        if (OPTION) state.shooters.forEach(sh => reconcileOptionHit(sh.id));
        if (HAS_PRESENTATION_MAP) {
            if (state._standRotationDefaultVersion !== STAND_ROTATION_DEFAULT_VERSION) {
                resetShooterStandDefaults();
            }
            if (D.id === 'sportrap' && state._sportrapStandFormatDefaultVersion !== SPORTRAP_STAND_FORMAT_DEFAULT_VERSION) {
                resetSportrapStandFormatDefaults();
            }
            state.stands.forEach(st => {
                getStandFormatMap(st);
                getStandPresentationMap(st);
            });
            state.shooters.forEach(sh => state.stands.forEach(st => {
                getShooterRoundStand(sh.id, st.id);
            }));
        }
    }

    function shooterScheduledStats(shId) {
        let hit = 0, shot = 0, firstMissStandId = null;
        state.stands.forEach(st => {
            const total = standTargets(st);
            const arr = state.hits[shId]?.[st.id] || [];
            for (let i = 0; i < total; i++) {
                if (arr[i] === true) hit++;
                if (arr[i] !== null && arr[i] !== undefined) shot++;
                if (arr[i] === false && firstMissStandId === null) firstMissStandId = st.id;
            }
        });
        return { hit, shot, firstMissStandId };
    }

    function getOptionStandId(shId) {
        if (!OPTION) return null;
        const existing = state.optionHits?.[shId];
        if (existing?.standId) return existing.standId;
        const stats = shooterScheduledStats(shId);
        if (stats.firstMissStandId !== null) return stats.firstMissStandId;
        if (stats.shot >= scheduledRoundTargets() && stats.hit === scheduledRoundTargets()) {
            return OPTION.fallbackStandId || state.stands[state.stands.length - 1]?.id || null;
        }
        return null;
    }

    function getOptionHit(shId) {
        const opt = state.optionHits?.[shId];
        return opt ? opt.hit : null;
    }

    function getOptionHitForStand(shId, stId) {
        const opt = state.optionHits?.[shId];
        return opt && opt.standId === stId ? opt.hit : null;
    }

    function shooterStandStats(shId, stand) {
        const total = standTargets(stand);
        const arr = state.hits[shId]?.[stand.id] || [];
        let hits = 0, shot = 0;
        for (let i = 0; i < total; i++) {
            if (arr[i] === true) hits++;
            if (arr[i] !== null && arr[i] !== undefined) shot++;
        }
        const opt = getOptionHitForStand(shId, stand.id);
        const hasOption = OPTION && getOptionStandId(shId) === stand.id;
        if (hasOption && opt !== null && opt !== undefined) {
            shot++;
            if (opt === true) hits++;
        }
        const possible = total + (hasOption ? 1 : 0);
        return { hits, shot, possible, completed: shot >= possible };
    }

    function completedStandDifficulty(stand) {
        if (!state.shooters.length) return null;
        let hits = 0, possible = 0;
        for (const sh of state.shooters) {
            const stats = shooterStandStats(sh.id, stand);
            if (!stats.completed) return null;
            hits += stats.hits;
            possible += stats.possible;
        }
        return possible > 0 ? { id: stand.id, avg: hits / possible } : null;
    }

    function reconcileOptionHit(shId) {
        if (!OPTION || !state.optionHits?.[shId]) return;
        const stats = shooterScheduledStats(shId);
        const straightComplete = stats.shot >= scheduledRoundTargets() && stats.hit === scheduledRoundTargets();
        const validStandId = stats.firstMissStandId !== null
            ? stats.firstMissStandId
            : (straightComplete ? (OPTION.fallbackStandId || state.stands[state.stands.length - 1]?.id) : null);

        if (validStandId === null) {
            delete state.optionHits[shId];
        } else if (state.optionHits[shId].standId !== validStandId) {
            state.optionHits[shId].standId = validStandId;
        }
    }

    function saveStateOnly() {
        try { localStorage.setItem(KEY_CURRENT, JSON.stringify(state)); } catch (e) {}
    }

    function save() {
        // Sync history first so state._roundKey is up-to-date before the live snapshot is persisted.
        syncHistory();
        saveStateOnly();
    }

    // Writes the current state into the per-discipline history dict keyed by
    // (ground|date|event). Renames (moves) the previous entry when both old and
    // new keys are named. Unnamed rounds are not written — but if a previously
    // named round becomes unnamed the old entry is retained as an archive.
    function syncHistory() {
        const newKey = roundKey(state);
        const prev = state._roundKey;
        const named = isNamedRound(state);
        const store = readHistory();
        let dirty = false;
        if (prev && prev !== newKey && named && store[prev]) {
            delete store[prev];
            dirty = true;
        }
        if (named) {
            // Only re-stamp _updatedAt when the round actually changed: sync resolves conflicts
            // by newest _updatedAt, so a save that merely re-opens a round mustn't look like an edit.
            const { _updatedAt: _prevStamp, ...prevContent } = store[newKey] || {};
            const { _updatedAt: _stateStamp, ...nextContent } = { ...state, _roundKey: newKey };
            if (!store[newKey] || JSON.stringify(prevContent) !== JSON.stringify(nextContent)) {
                store[newKey] = { ...nextContent, _updatedAt: Date.now() };
                dirty = true;
            }
        }
        if (dirty) writeHistory(store);
        state._roundKey = named ? newKey : null;
    }

    function cloneData(value) {
        return JSON.parse(JSON.stringify(value || {}));
    }

    function replaceHistory(store) {
        writeHistory(store || {});
        renderHistory();
    }

    function refreshCurrentRoundFromHistory() {
        if (!state._roundKey) return false;
        const store = readHistory();
        const round = store[state._roundKey];
        if (!round) return false;
        state = Object.assign({}, makeDefaultState(), round);
        normalizeState();
        render();
        saveStateOnly();
        return true;
    }

    function setMenuExpanded(name, expanded) {
        const button = document.getElementById(`${name}-menu-btn`);
        const menu = document.getElementById(`${name}-dropdown`);
        if (!button || !menu) return;
        button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        menu.classList.toggle('hidden', !expanded);
    }

    window.closeHeaderMenus = () => {
        setMenuExpanded('history', false);
        setMenuExpanded('cloud', false);
        setMenuExpanded('export', false);
    };

    window.toggleHeaderMenu = (name) => {
        const menu = document.getElementById(`${name}-dropdown`);
        if (!menu) return;
        const willOpen = menu.classList.contains('hidden');
        window.closeHeaderMenus();
        if (willOpen) setMenuExpanded(name, true);
    };

    // Open/closed state of the stand's clay presentation section is a per-device preference.
    const PRESENTATION_OPEN_KEY = KEY + ':presentation-open';
    function readPresentationOpen() {
        try { return localStorage.getItem(PRESENTATION_OPEN_KEY) !== '0'; } catch (e) { return true; }
    }
    window.savePresentationOpen = (open) => {
        try { localStorage.setItem(PRESENTATION_OPEN_KEY, open ? '1' : '0'); } catch (e) {}
    };
    // Same rule as the stand settings: once a stand has a score the section folds, unless it was
    // opened by hand on that stand (UI only: presentationOpenStandId). Before that, the per-device
    // preference applies. panelWant is what render() last set, so its own toggle events are ignored.
    let presentationOpenStandId = null, panelWant = null;
    function syncPresentationPanel(st) {
        const panel = document.getElementById('clay-meta-panel');
        if (!panel) return;
        const want = standProgress(st) !== 'empty' ? presentationOpenStandId === st.id : readPresentationOpen();
        panelWant = want;
        if (panel.open !== want) panel.open = want;
    }
    window.onPresentationToggle = (open) => {
        if (open === panelWant) return;
        panelWant = open;
        const st = state.stands[state.activeIdx];
        if (standProgress(st) !== 'empty') presentationOpenStandId = open ? st.id : null;
        else savePresentationOpen(open);
    };

    function closeClayMetaControls() {
        document.querySelectorAll('[data-clay-meta-control][open]').forEach(detail => { detail.open = false; });
    }

    function load() {
        const s = localStorage.getItem(KEY_CURRENT);
        if (!s) return false;
        try {
            const parsed = JSON.parse(s);
            state = Object.assign({}, state, parsed);
            normalizeState();
            return true;
        } catch (e) { return false; }
    }

    window.toggleLock = () => { state.isLocked = !state.isLocked; render(); save(); };
    // Live-typing handler: updates state and persists KEY_CURRENT immediately, but for
    // ground/event we deliberately skip the history write so we don't churn a rename
    // per keystroke. History is committed by commitField on onchange/blur instead.
    window.updateField = (k, v) => {
        state[k] = v;
        if (k === 'ground' || k === 'event') {
            saveStateOnly();
        } else {
            save();
        }
    };

    // Commit handler: called from onchange (blur / date-picker commit) on ground/date/event.
    // Does a full save so the round history is written / renamed at commit time only.
    window.commitField = (k, v) => {
        state[k] = v;
        save();
        renderHistory();
    };

    // ---- Ground lookup: the search button in the ground field (lookupGround) checks the name
    // against the CPSA grounds list ([{ name, county? }]); a confident match replaces the typed
    // name with the list's spelling, and the list feeds the ground field's suggestions.
    // The list comes from the server (GET /api/cpsa-grounds, which re-downloads it from the
    // clayshooting.co.uk directory weekly) and is kept on the device in localStorage
    // ('clayscorer:cpsa-grounds' = { updatedAt, fetchedAt, items }), asked for again once a week.
    // Without a server (or offline on first use) the list bundled with the app is used.
    // After a failed lookup, #cpsa-ground-hint offers "Refresh list" (refreshCpsaGrounds).
    const CPSA_KEY = 'clayscorer:cpsa-grounds';
    const CPSA_WEEK = 7 * 24 * 3600 * 1000;
    let cpsaGrounds = null;      // promise of the list in use
    let cpsaList = null;         // { updatedAt, items, bundled? } once loaded
    const readCpsaCache = () => { try { const c = JSON.parse(localStorage.getItem(CPSA_KEY)); return c && Array.isArray(c.items) && c.items.length ? c : null; } catch { return null; } };
    const storeCpsaCache = (j) => {
        const c = { updatedAt: j.updatedAt || 0, fetchedAt: Date.now(), items: j.items };
        try { localStorage.setItem(CPSA_KEY, JSON.stringify(c)); } catch { /* storage full: still use it this time */ }
        return c;
    };
    async function fetchCpsaList() {
        const cached = readCpsaCache();
        if (cached && Date.now() - (cached.fetchedAt || 0) < CPSA_WEEK) return cached;
        try {
            const r = await fetch('/api/cpsa-grounds', { cache: 'no-store' });
            const j = r.ok ? await r.json() : null;
            if (j && Array.isArray(j.items) && j.items.length) return storeCpsaCache(j);
        } catch { /* offline or no server */ }
        if (cached) return cached;
        try {
            const r = await fetch('assets/cpsa-grounds.json');
            if (r.ok) return { updatedAt: 0, items: await r.json(), bundled: true };
        } catch { /* nothing available */ }
        return { updatedAt: 0, items: [] };
    }
    function useCpsaList(c) {
        const items = (Array.isArray(c.items) ? c.items : []).map(g => (typeof g === 'string' ? { name: g } : g)).filter(g => g && g.name);
        cpsaList = { ...c, items };
        let dl = document.getElementById('cpsa-grounds');
        if (!dl) { dl = document.createElement('datalist'); dl.id = 'cpsa-grounds'; document.body.appendChild(dl); }
        dl.innerHTML = items.map(g => `<option value="${escapeHtml(g.name)}">${g.county ? escapeHtml(g.county) : ''}</option>`).join('');
        return items;
    }
    function loadCpsaGrounds() {
        if (!cpsaGrounds) cpsaGrounds = fetchCpsaList().then(useCpsaList);
        return cpsaGrounds;
    }
    const cpsaListDate = () => (cpsaList && cpsaList.updatedAt
        ? new Date(cpsaList.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
        : '');
    // The note under the ground field after a lookup finds nothing (null hides it).
    function showCpsaHint(typed) {
        const el = document.getElementById('cpsa-ground-hint');
        if (!el) return;
        if (typed === null) { el.classList.add('hidden'); el.innerHTML = ''; return; }
        const when = cpsaListDate();
        el.dataset.ground = typed;
        el.innerHTML = `<span>"${escapeHtml(typed)}" isn't in the CPSA grounds list${when ? ` (updated ${escapeHtml(when)})` : ''}. Check the spelling, or refresh the list if the ground is new.</span>
            <button type="button" id="cpsa-refresh-btn" onclick="refreshCpsaGrounds()" class="${BTN_SMALL} bg-white text-slate-800 border-slate-400 inline-flex items-center gap-1 flex-shrink-0"><i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i> Refresh list</button>`;
        el.classList.remove('hidden');
        if (window.lucide) lucide.createIcons();
    }
    // Ask the server to download the directory again now (it allows one download every
    // 10 minutes), then repeat the lookup.
    window.refreshCpsaGrounds = async () => {
        const btn = document.getElementById('cpsa-refresh-btn');
        if (btn) { btn.disabled = true; btn.lastChild.textContent = ' Refreshing…'; }
        let j = null;
        try {
            const r = await fetch('/api/cpsa-grounds/refresh', { method: 'POST', headers: { 'X-ClayScorer': '1' }, cache: 'no-store' });
            j = r.ok ? await r.json() : null;
            if (!j) notify(r.status === 404 || r.status === 405 || r.status === 501 ? 'Refreshing the list needs the ClayScorer server.' : 'Couldn\'t refresh the grounds list. Try again later.', 'error');
        } catch { notify('Couldn\'t refresh the grounds list: you seem to be offline.', 'error'); }
        if (j && Array.isArray(j.items) && j.items.length) {
            const c = storeCpsaCache(j);
            cpsaGrounds = Promise.resolve(useCpsaList(c));
            const when = cpsaListDate();
            if (j.ok) notify(`Grounds list updated: ${c.items.length} grounds.`, 'success');
            else if (j.throttled) notify(`The list was refreshed a few minutes ago${when ? ` (${when})` : ''}. Try again later.`, 'info');
            else notify(`Couldn't reach the grounds directory, so the list from ${when || 'before'} is still in use.`, 'error');
        }
        if (btn && btn.isConnected) { btn.disabled = false; btn.lastChild.textContent = ' Refresh list'; }
        await checkCpsaGround(true);
    };
    const groundKey = (t) => String(t || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ')
        .replace(/\b(the|shooting|school|grounds?|clay|clays|pigeon|club|ltd|limited|centre|center|sporting)\b/g, ' ').replace(/\s+/g, ' ').trim();
    function matchCpsaGround(typed, items) {
        const k = groundKey(typed);
        if (!k) return null;
        const exact = items.filter(g => groundKey(g.name) === k);
        if (exact.length === 1) return exact[0];
        const part = items.filter(g => { const gk = groundKey(g.name); return gk && (gk.includes(k) || k.includes(gk)); });
        return part.length === 1 ? part[0] : null;
    }
    async function checkCpsaGround(fromButton = false) {
        const typed = (state.ground || '').trim();
        if (!typed) { showCpsaHint(null); return; }
        const items = await loadCpsaGrounds();
        if (!items.length) {   // no list available: leave the name alone
            showCpsaHint(null);
            if (fromButton) notify('The CPSA grounds list isn\'t available right now.', 'error');
            return;
        }
        const hit = matchCpsaGround(typed, items);
        if (!hit) {
            showCpsaHint(typed);   // the note under the field says so and offers Refresh list
            return;
        }
        showCpsaHint(null);
        if (hit.name !== typed && (state.ground || '').trim() === typed) {
            state.ground = hit.name;
            document.getElementById('field-ground').value = hit.name;
            save(); renderHistory();
            notify(`Ground set to the CPSA name: ${hit.name}`, 'success');
        } else if (fromButton) notify(`${hit.name} is in the CPSA grounds list.`, 'success');
    }
    window.loadGroundSuggestions = () => { loadCpsaGrounds(); };
    // The search button inside the ground field: commits what's typed, then looks it up.
    window.lookupGround = () => {
        const input = document.getElementById('field-ground');
        const typed = input.value.trim();
        if (!typed) { notify('Type the ground name first, then tap search.', 'info'); input.focus(); return; }
        if (typed !== (state.ground || '')) { state.ground = input.value; save(); renderHistory(); }
        checkCpsaGround(true);
    };
    window.setRegistered = (on) => {
        if (on) state.registered = true; else delete state.registered;   // stored only when set
        render(); save();
    };

    // Round setup › Pairs per stand (ESP): the round's default stand size, stored as targets in
    // state.defaultTargets only once chosen. Older rounds show their most common stand size.
    function defaultPairsTargets() {
        const opts = D.targetOptions || [4, 6, 8, 10];
        if (opts.includes(state.defaultTargets)) return state.defaultTargets;
        const counts = {};
        state.stands.forEach(st => { counts[st.targets] = (counts[st.targets] || 0) + 1; });
        const common = Object.keys(counts).map(Number).filter(t => opts.includes(t)).sort((a, b) => counts[b] - counts[a] || a - b)[0];
        return common || D.defaults.targetsPerStand;
    }

    // Sets every stand to the chosen pairs (each stand can still be changed on its own afterwards).
    window.setDefaultPairs = (v) => {
        if (state.isLocked || !D.editable.targetsPerStand) return;
        const targets = parseInt(v, 10);
        const lost = state.stands.some(st => targets < st.targets && state.shooters.some(sh =>
            (state.hits[sh.id]?.[st.id] || []).some((h, i) => i >= targets && i < st.targets && h !== null && h !== undefined)));
        if (lost && !confirm(`Some stands have scores beyond ${targets / 2} pairs. Set every stand to ${targets / 2} pairs and remove those scores?`)) { render(); return; }
        state.defaultTargets = targets;
        state.stands.forEach(st => setStandTargets(st, targets));
        history = null; render(); save();
    };

    window.setVariant = (v) => {
        if (!VARIANTS || state.isLocked) return;
        const anyShot = state.shooters.some(sh => shooterHasScores(sh.id));
        if (anyShot) { notify('The format can only be changed before any target is scored.', 'error'); render(); return; }
        const pick = VARIANTS.find(x => x.id === v) || VARIANTS[0];
        if (pick === VARIANTS[0]) delete state.variant; else state.variant = pick.id;
        state.hits = {};
        delete state.secondBarrel;
        state.stands = normalizeStands(state.stands.map((st, idx) => ({ ...st, targets: fixedTemplate(idx).targets })));
        history = null; render(); save();
    };

    window.updateStandCount = (c) => {
        if (EXTENDABLE) {
            if (state.isLocked) return;
            const want = Math.max(D.fixedStands.length, Math.min(MAX_EXTENDED, parseInt(c, 10) || D.fixedStands.length));
            const dropped = state.stands.slice(want);
            if (dropped.some(st => state.shooters.some(sh => (state.hits[sh.id]?.[st.id] || []).some(h => h !== null && h !== undefined)))
                && !confirm(HAS_PRESENTATION_MAP
                    ? `Removing ${PHYSICAL_STAND_LABEL.toLowerCase()}s ${dropped[0].id}–${dropped[dropped.length - 1].id} also removes rounds R${dropped[0].id}–R${dropped[dropped.length - 1].id}, which have scores. Remove them?`
                    : `${ROUND_LABEL}s ${dropped[0].id}–${dropped[dropped.length - 1].id} have scores. Remove them?`)) { render(); return; }
            state.stands = normalizeStands([...state.stands.slice(0, want), ...Array.from({ length: Math.max(0, want - state.stands.length) }, () => ({}))]
                .map((st, idx) => (st.id ? st : { ...fixedTemplate(idx), id: idx + 1 })));
            // STR / CSP: the course gets the new stands' presentations, and rounds nobody has shot yet
            // re-rotate the squad over the new number of stands.
            if (HAS_PRESENTATION_MAP) { shareCoursePresentations(); reflowShooterStands(); state.shooters.forEach(sh => state.stands.forEach(st => getShooterRoundStand(sh.id, st.id))); }
            if (state.activeIdx >= want) state.activeIdx = want - 1;
            render(); save();
            return;
        }
        if (!D.editable.standCount) return;
        const count = parseInt(c);
        const current = state.stands.length;
        if (count > current) {
            for (let i = current + 1; i <= count; i++) {
                state.stands.push({ id: i, targets: defaultPairsTargets(), extraClay: false, description: '', clayMeta: normalizeClayMeta([], 2) });
            }
        } else if (count < current) {
            state.stands = state.stands.slice(0, count);
            if (state.activeIdx >= count) state.activeIdx = count - 1;
        }
        render(); save();
    };

    window.addShooter = () => {
        if (state.shooters.length >= MAX_SHOOTERS) return;
        state.shooters.push({ id: Date.now(), name: `Shooter ${state.shooters.length + 1}`, cpsa: '', class: 'U' });
        render(); save();
    };

    // ---- Regular shooters: a saved list (name, CPSA no., class per discipline, gear) shared by
    // every discipline on this device, and synced per user by server-sync.js when signed in.
    // Stored as { items, updatedAt }; the newest whole list wins when syncing. CPSA classes are
    // per discipline: `classes` = { sporting, sportrap, compak, skeet } (only those set); a legacy
    // single `class` (older lists) is the fallback for any discipline without its own.
    const REGULARS_KEY = 'clayscorer:regulars';
    function readRegularsStore() {
        try {
            const v = JSON.parse(localStorage.getItem(REGULARS_KEY) || 'null');
            return v && Array.isArray(v.items) ? v : { items: [], updatedAt: 0 };
        } catch (e) { return { items: [], updatedAt: 0 }; }
    }
    const readRegulars = () => readRegularsStore().items;
    function writeRegulars(items) {
        try { localStorage.setItem(REGULARS_KEY, JSON.stringify({ items, updatedAt: Date.now() })); } catch (e) {}
        document.dispatchEvent(new CustomEvent('clayscorer:regulars-written'));
    }
    // Alphabetical by name (case-insensitive); unnamed entries (just added) go last.
    const byRegularName = (a, b) => {
        const an = String(a.name || '').trim(), bn = String(b.name || '').trim();
        if (!an || !bn) return an ? -1 : (bn ? 1 : 0);
        return an.localeCompare(bn, undefined, { sensitivity: 'base' });
    };
    const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    const regularFields = (s) => ({ name: String(s.name || '').trim(), cpsa: s.cpsa || '', class: s.class || 'U', gun: s.gun || '', cartridges: s.cartridges || '' });
    const CLASS_DISCIPLINES = [['sporting', 'ESP'], ['sportrap', 'STR'], ['compak', 'CSP'], ['skeet', 'ESK'], ['osk', 'OSK'], ['dtl', 'DTL'], ['abt', 'ABT']];
    // A regular's class for one discipline (this page's by default).
    const regularClass = (reg, disc = D.id) => {
        const c = reg?.classes?.[disc] || reg?.class;
        return CLASSES.includes(c) ? c : 'U';
    };
    // Set one discipline's class, first spelling out a legacy single class for every discipline.
    function setRegularClass(reg, disc, value) {
        if (!reg.classes || typeof reg.classes !== 'object') reg.classes = {};
        if (reg.class) { CLASS_DISCIPLINES.forEach(([id]) => { if (!reg.classes[id]) reg.classes[id] = regularClass(reg, id); }); delete reg.class; }
        reg.classes[disc] = CLASSES.includes(value) ? value : 'U';
    }
    // A regular as a squad shooter on this page: their class is this discipline's.
    const regularAsShooter = (reg) => regularFields({ ...reg, class: regularClass(reg) });
    const shooterHasScores = (id) => Object.values(state.hits[id] || {}).some(arr => (arr || []).some(h => h !== null && h !== undefined))
        || (state.optionHits?.[id]?.hit ?? null) !== null;
    // 'saved' = matches a regular exactly, 'changed' = a regular with this name differs, '' = not saved.
    function regularStatus(s) {
        const reg = readRegulars().find(x => sameName(x.name, s.name));
        if (!reg) return '';
        const a = regularFields(s), b = regularAsShooter(reg);
        return Object.keys(a).every(k => a[k] === b[k]) ? 'saved' : 'changed';
    }

    // The squad row's ☆: filled = saved as a regular, half = a regular with this name differs.
    function regularStarHtml(s, i) {
        const st = regularStatus(s);
        const label = st === 'saved' ? 'Saved as a regular shooter' : (st === 'changed' ? 'Update regular shooter with these details' : 'Save as a regular shooter');
        return `<button id="regular-star-${i}" onclick="saveShooterAsRegular(${i})" class="flex justify-center items-center h-8 ${st ? 'text-amber-500' : 'text-slate-400'}" aria-label="${label}: ${escapeHtml(s.name)}" title="${label}"><i data-lucide="${st === 'changed' ? 'star-half' : 'star'}" class="w-5 h-5 ${st === 'saved' ? 'fill-amber-400' : ''}"></i></button>`;
    }
    // Refresh one row's star in place (a full render would take focus from the next field).
    function refreshRegularStar(i) {
        const el = document.getElementById(`regular-star-${i}`);
        const s = state.shooters[i];
        if (!el || !s) return;
        el.outerHTML = regularStarHtml(s, i);
        if (window.lucide) lucide.createIcons();
    }

    window.saveShooterAsRegular = (idx) => {
        const s = state.shooters[idx];
        if (!s || !String(s.name || '').trim()) return;
        const items = readRegulars();
        const existing = items.find(x => sameName(x.name, s.name));
        const { class: cls, ...f } = regularFields(s);   // the class is saved for this discipline only
        if (existing) { Object.assign(existing, f); setRegularClass(existing, D.id, cls); }
        else items.push({ id: `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ...f, classes: { [D.id]: cls } });
        writeRegulars(items);
        render();
        notify(existing ? `Updated ${s.name.trim()} in your regular shooters.` : `Saved ${s.name.trim()} as a regular shooter.`, 'success');
    };

    window.addRegularToSquad = (id) => {
        const reg = readRegulars().find(x => x.id === id);
        if (!reg) return;
        if (state.shooters.some(s => sameName(s.name, reg.name))) { notify(`${reg.name} is already in the squad.`); return; }
        // Fill an untouched placeholder ("Shooter 2", no CPSA no., no scores) before adding a row.
        let sh = state.shooters.find(s => /^Shooter \d+$/.test(s.name || '') && !s.cpsa && !s.gun && !s.cartridges && !shooterHasScores(s.id));
        if (!sh) {
            if (state.shooters.length >= MAX_SHOOTERS) { notify(`The squad is full (${MAX_SHOOTERS} shooters).`, 'error'); return; }
            sh = { id: Date.now(), name: '', cpsa: '', class: 'U' };
            state.shooters.push(sh);
        }
        applyRegular(sh, reg);
        render(); save();
    };

    function applyRegular(sh, reg) {
        const f = regularAsShooter(reg);
        sh.name = f.name; sh.cpsa = f.cpsa; sh.class = f.class;
        if (f.gun) sh.gun = f.gun; else delete sh.gun;
        if (f.cartridges) sh.cartridges = f.cartridges; else delete sh.cartridges;
    }

    // Turn an existing squad row into a regular shooter. The shooter keeps their id, so their
    // scores, option target and stand assignments stay with them; only the details change.
    window.setShooterToRegular = (idx, regId) => {
        const sh = state.shooters[idx];
        const reg = readRegulars().find(x => x.id === regId);
        if (!sh || !reg) return;
        if (state.shooters.some((s, i) => i !== idx && sameName(s.name, reg.name))) { notify(`${reg.name} is already in the squad.`); render(); return; }
        const was = sh.name;
        applyRegular(sh, reg);
        render(); save();
        if (!sameName(was, reg.name)) notify(`${was || 'Shooter'} is now ${reg.name}${shooterHasScores(sh.id) ? ' — scores kept' : ''}.`, 'success');
    };

    // Manage regulars: a centred window listing every saved shooter with editable fields.
    function regularsDialogHtml() {
        const items = readRegulars().slice().sort(byRegularName);
        const field = (r, key, ph, max) => `<input type="text" value="${escapeHtml(r[key] || '')}" ${max ? `maxlength="${max}"` : ''} placeholder="${ph}" aria-label="${ph}" onchange="updateRegular('${r.id}', '${key}', this.value)" class="bg-white border border-slate-400 rounded-md px-2 py-1.5 text-sm w-full min-w-0">`;
        return `<div class="cs-backdrop z-[60]" onclick="closeRegulars()" aria-hidden="true"></div>
            <div role="dialog" aria-modal="true" aria-label="Regular shooters" class="cs-dialog z-[61]">
                <div class="cs-dialog-head">
                    <span class="cs-dialog-title">Regular shooters <span class="normal-case font-semibold text-slate-500">(${items.length})</span></span>
                    <button type="button" onclick="closeRegulars()" class="cs-dialog-x" aria-label="Close" title="Close"></button>
                </div>
                <div class="p-3 space-y-2">
                    ${items.length ? '' : `<p class="text-sm text-slate-600">No regular shooters yet. Tap <strong>+ Add regular</strong> below, or the ☆ next to a shooter in the squad.</p>`}
                    ${items.map(r => `<div class="rounded-xl border border-slate-300 bg-slate-50 p-2 space-y-2">
                        <div class="flex gap-2 items-center">
                            ${field(r, 'name', 'Name', 40)}
                            <input type="text" value="${escapeHtml(r.cpsa || '')}" maxlength="8" placeholder="CPSA no." aria-label="CPSA no." onchange="updateRegular('${r.id}', 'cpsa', this.value)" class="bg-white border border-slate-400 rounded-md px-2 py-1.5 text-sm w-24 flex-shrink-0">
                            <button type="button" onclick="deleteRegular('${r.id}')" class="text-red-500 flex-shrink-0 w-8 h-8 flex items-center justify-center" aria-label="Delete ${escapeHtml(r.name || 'regular')}" title="Delete"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
                        </div>
                        <div class="grid grid-cols-3 min-[400px]:grid-cols-4 gap-2">${CLASS_DISCIPLINES.map(([id, code]) => `<label class="flex items-center gap-1 min-w-0 text-xs font-bold ${id === D.id ? 'text-orange-700' : 'text-slate-600'}" title="CPSA class for ${code}">
                            <span class="flex-shrink-0">${code}</span>
                            <select onchange="updateRegular('${r.id}', 'class:${id}', this.value)" aria-label="${code} class" class="bg-white border ${id === D.id ? 'border-orange-400' : 'border-slate-400'} rounded-md px-1 py-1.5 text-sm font-semibold text-slate-900 w-full min-w-0">${CLASSES.map(c => `<option ${regularClass(r, id) === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
                        </label>`).join('')}</div>
                        <div class="flex gap-2">${field(r, 'gun', 'Gun (optional)', 60)}${field(r, 'cartridges', 'Cartridges (optional)', 0)}</div>
                    </div>`).join('')}
                    <button type="button" onclick="addRegular()" class="${BTN_SMALL} bg-white text-slate-900 border-slate-400 w-full h-10">+ Add regular</button>
                    <p class="text-xs text-slate-600">Saved on this device for every discipline${window.ClayScorerCloud?.isSignedIn?.() ? ', and synced to your account' : '. Sign in to sync them to your other devices'}. Classes are per discipline (${CLASS_DISCIPLINES.find(([id]) => id === D.id)?.[1] || 'this one'} is used here). Changes here don't alter rounds you've already set up.</p>
                </div>
                <div class="cs-dialog-foot"><button type="button" onclick="closeRegulars()" class="cs-btn cs-btn-primary">Done</button></div>
            </div>`;
    }
    function renderRegularsDialog() {
        const el = document.getElementById('regulars-dialog');
        if (!el) return;
        el.innerHTML = regularsDialogHtml();
        if (window.lucide) lucide.createIcons();
    }
    window.openRegulars = () => {
        let el = document.getElementById('regulars-dialog');
        if (!el) { el = document.createElement('div'); el.id = 'regulars-dialog'; el.className = 'no-print'; document.body.appendChild(el); }
        renderRegularsDialog();
    };
    window.closeRegulars = () => {
        const el = document.getElementById('regulars-dialog');
        if (!el) return;
        el.remove();
        // Drop blank entries left by "+ Add regular".
        const items = readRegulars();
        const named = items.filter(x => String(x.name || '').trim());
        if (named.length !== items.length) writeRegulars(named);
        render();
    };
    window.updateRegular = (id, key, value) => {
        const items = readRegulars();
        const reg = items.find(x => x.id === id);
        if (!reg) return;
        if (key.startsWith('class:')) setRegularClass(reg, key.slice(6), value);
        else reg[key] = String(value || '').trim();
        writeRegulars(items);
    };
    window.addRegular = () => {
        const items = readRegulars();
        items.push({ id: `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: '', cpsa: '', classes: {}, gun: '', cartridges: '' });
        writeRegulars(items);
        renderRegularsDialog();
        const inputs = document.querySelectorAll('#regulars-dialog input[aria-label="Name"]');
        inputs[inputs.length - 1]?.focus();
    };
    window.deleteRegular = (id) => {
        const items = readRegulars();
        const reg = items.find(x => x.id === id);
        if (!reg) return;
        if (String(reg.name || '').trim() && !confirm(`Delete ${reg.name} from your regular shooters? Rounds they're in aren't affected.`)) return;
        writeRegulars(items.filter(x => x.id !== id));
        renderRegularsDialog();
    };

    // Shooting order = the order of state.shooters (ids, and so scores, move with each shooter).
    let squadOrdering = false;
    window.toggleSquadOrder = () => {
        if (state.isLocked) return;
        squadOrdering = !squadOrdering;
        render();
    };
    window.moveShooter = (idx, dir) => {
        if (state.isLocked) return;
        const j = idx + dir;
        if (j < 0 || j >= state.shooters.length) return;
        const list = state.shooters;
        [list[idx], list[j]] = [list[j], list[idx]];
        reflowShooterStands();
        render(); save();
    };

    window.removeShooter = (id) => {
        if (state.shooters.length <= 1) return;
        const shooter = state.shooters.find(s => s.id === id);
        const hasScores = Object.values(state.hits[id] || {}).some(arr => (arr || []).some(h => h !== null && h !== undefined))
            || (state.optionHits?.[id]?.hit ?? null) !== null;
        if (hasScores && !confirm(`Remove ${shooter?.name || 'this shooter'} and their recorded scores? This can't be undone.`)) return;
        state.shooters = state.shooters.filter(s => s.id !== id);
        if (state.presentationMap) delete state.presentationMap[id];
        if (state.presentationFormat) delete state.presentationFormat[id];
        reflowShooterStands();
        render(); save();
    };

    // Optional per-shooter gear, shown on the Presentation deck. Stored only when set so
    // rounds saved before these fields existed keep their shape (sync compares content).
    const GEAR_FIELDS = ['gun', 'cartridges'];
    window.updateShooter = (idx, field, value) => {
        if (GEAR_FIELDS.includes(field) && !String(value || '').trim()) delete state.shooters[idx][field];
        else state.shooters[idx][field] = GEAR_FIELDS.includes(field) ? String(value).trim() : value;
        save();
        // The class select also redraws: DTL Handicap by Distance shows each shooter's yardage from it.
        if (field === 'name' || field === 'class') render(); else refreshRegularStar(idx);
    };

    function ensureHitsArray(shId, stand) {
        const total = standTargets(stand);
        if (!state.hits[shId]) state.hits[shId] = {};
        const existing = state.hits[shId][stand.id];
        if (!existing || existing.length !== total) {
            state.hits[shId][stand.id] = Array.from({ length: total }, (_, i) => existing?.[i] ?? null);
        }
        return state.hits[shId][stand.id];
    }

    // Tapping H/M on a pair that isn't the current (enlarged) one only selects it: it becomes the
    // current pair and slides to the middle, and the next tap scores it. The pick lasts while that
    // pair is incomplete, and 3 s after the last tap that leaves it complete (so its other clay can
    // still be corrected); then the shooter who's up gets their next pair again. Another stand
    // also ends it.
    // Calls without a button (docs generators) score directly.
    window.toggleHit = (shId, stId, idx, val, btn) => {
        if (state.isLocked) return;
        const stand = state.stands.find(s => s.id === stId);
        if (!stand) return;
        const stack = btn?.closest?.('.pair-stack');
        const tappedRow = btn?.closest?.('[data-shooter-row]');
        if (tappedRow) scrollAnchor = { shId, top: tappedRow.getBoundingClientRect().top };
        if (stack && !stack.classList.contains('pair-current')) {
            clearTimeout(pickTimer);
            pickedGroup = { stId, shId, first: Number(stack.dataset.first) };
            pickScroll = { shId, first: pickedGroup.first };
            render();
            return;
        }
        history = { hits: JSON.parse(JSON.stringify(state.hits)), optionHits: JSON.parse(JSON.stringify(state.optionHits || {})), secondBarrel: JSON.parse(JSON.stringify(state.secondBarrel || {})) };
        const arr = ensureHitsArray(shId, stand);
        // val: true = hit (1st barrel on DTL), 2 = 2nd-barrel kill (DTL), false = miss. Same again clears.
        const curr = arr[idx] === true && barrelPointsOn() && isSecondBarrel(shId, stId, idx) ? 2 : arr[idx];
        const next = curr === val ? null : val;
        arr[idx] = next === null ? null : next !== false;
        if (barrelPointsOn()) setSecondBarrel(shId, stId, idx, next === 2);
        lastTap = { shId, stId, idx };
        if (stack && pickedGroup && pickedGroup.stId === stId && pickedGroup.shId === shId) {
            const first = Number(stack.dataset.first), last = Number(stack.dataset.last);
            let done = true;
            for (let i = first; i <= last; i++) if (arr[i] === null || arr[i] === undefined) done = false;
            clearTimeout(pickTimer);
            if (done) {
                const pick = pickedGroup;
                pickTimer = setTimeout(() => {
                    if (pickedGroup !== pick) return;
                    pickedGroup = null;
                    centreCurrentNext = true;
                    render();
                }, 3000);
            }
        }
        reconcileOptionHit(shId);
        if (arr[idx] !== null && navigator.vibrate) {
            val ? navigator.vibrate(50) : navigator.vibrate([40, 40, 40]);
        }
        render(); save();
    };

    window.toggleOptionHit = (shId, stId, val) => {
        if (state.isLocked || !OPTION) return;
        const optionStandId = getOptionStandId(shId);
        if (optionStandId !== stId) return;
        history = { hits: JSON.parse(JSON.stringify(state.hits)), optionHits: JSON.parse(JSON.stringify(state.optionHits || {})) };
        if (!state.optionHits) state.optionHits = {};
        const curr = state.optionHits[shId]?.hit ?? null;
        if (curr === val) {
            delete state.optionHits[shId];
        } else {
            state.optionHits[shId] = { standId: stId, hit: val };
        }
        if (val !== null && navigator.vibrate) {
            val ? navigator.vibrate(50) : navigator.vibrate([40, 40, 40]);
        }
        render(); save();
    };

    window.undo = () => {
        if (!history) return;
        if (history.hits) {
            state.hits = history.hits;
            state.optionHits = history.optionHits || {};
            if (history.secondBarrel && Object.keys(history.secondBarrel).length) state.secondBarrel = history.secondBarrel;
            else delete state.secondBarrel;
        } else {
            state.hits = history;
        }
        history = null; render(); save();
    };

    // Resizes a stand's pairs, keeping each shooter's scores on the pairs that remain and the
    // +1 extra clay's score (always the last mark) on the extra clay.
    function setStandTargets(st, targets) {
        if (st.targets === targets) return;
        state.shooters.forEach(sh => {
            const arr = state.hits[sh.id]?.[st.id];
            if (!arr) return;
            const extra = st.extraClay ? (arr[st.targets] ?? null) : undefined;
            const next = Array.from({ length: targets }, (_, i) => i < st.targets ? (arr[i] ?? null) : null);
            if (st.extraClay) next.push(extra);
            state.hits[sh.id][st.id] = next;
        });
        st.targets = targets;
        st.clayMeta = normalizeClayMeta(st.clayMeta, presentationCountForStand(st));
    }

    window.setBirds = (c) => {
        if (state.isLocked || !D.editable.targetsPerStand) return;
        setStandTargets(state.stands[state.activeIdx], c);
        render(); save();
    };

    // English Sporting: a stand's pairs are on report (default) or simultaneous; stored only when sim.
    window.setSimPairs = (on) => {
        if (state.isLocked || D.fixedStands) return;
        const st = state.stands[state.activeIdx];
        if (on) st.simPairs = true; else delete st.simPairs;
        render(); save();
    };

    window.setExtraClay = () => {
        if (state.isLocked || !D.editable.extraClay) return;
        const st = state.stands[state.activeIdx];
        st.extraClay = !st.extraClay;
        st.clayMeta = normalizeClayMeta(st.clayMeta, presentationCountForStand(st));
        state.shooters.forEach(sh => { if (state.hits[sh.id]?.[st.id]) ensureHitsArray(sh.id, st); });
        render(); save();
    };

    // Free-text description for the presentation of clays at the active stand
    // (e.g. "left-to-right crosser + rabbit"). Persists per-round so it survives
    // history load/save, and appears in every export (CSV Descriptions line,
    // PDF + PNG grid header subtitle).
    window.updateStandDescription = (v) => {
        if (state.isLocked || !HAS_STAND_DESCRIPTIONS) return;
        const st = state.stands[state.activeIdx];
        if (!st) return;
        st.description = v;
        save();
    };

    // Tap an option in the clay dialog. Single-choice fields toggle (tap again to clear);
    // Direction is multi-choice. The first edit of an untouched clay stores the defaults
    // the dialog was showing, then applies the tap as a plain selection.
    window.toggleClayMeta = (targetIdx, key, opt) => {
        if (state.isLocked || !HAS_STAND_DESCRIPTIONS) return;
        if (HAS_PRESENTATION_MAP) adoptCourseView();
        const st = clayMetaStand();
        if (!st) return;
        st.clayMeta = normalizeClayMeta(st.clayMeta, presentationCountForStand(st));
        const meta = st.clayMeta[targetIdx];
        if (!meta) return;
        const fresh = isClayMetaEmpty(meta);
        if (fresh) Object.assign(meta, CLAY_META_DEFAULTS);
        const prevType = meta.presentation;
        // Anything but the presentation itself is a manual choice (direction: only its Away/Towards half).
        if (key !== 'presentation' && CLAY_MANUAL_KEYS.includes(key) && (key !== 'direction' || ['Away', 'Towards'].includes(opt))) {
            meta.manual = [...new Set([...(meta.manual || []), key])];
        }
        if (key === 'direction') {
            const set = new Set(meta.direction || []);
            const group = CLAY_META_FIELDS.find(f => f.key === 'direction').groups.find(g => g.includes(opt)) || [opt];
            const wasOn = set.has(opt);
            group.forEach(v => set.delete(v));
            if (!wasOn) set.add(opt);
            meta.direction = CLAY_META_OPTIONS.direction.filter(v => set.has(v));
        } else if (fresh) {
            meta[key] = opt;
        } else {
            meta[key] = meta[key] === opt ? '' : opt;
        }
        if (key === 'presentation' && CLAY_PRESENTATION_DEFAULTS[meta.presentation]) {
            const { depth, ...rest } = CLAY_PRESENTATION_DEFAULTS[meta.presentation];
            const oldDefaults = CLAY_PRESENTATION_DEFAULTS[prevType] || {};
            const curDepth = ['Away', 'Towards'].find(d => (meta.direction || []).includes(d)) || '';
            // A field is left alone once the user picked it. Rounds from before that was tracked:
            // only fields that are empty or still hold a default get the new type's value.
            const mayFill = (k, cur) => (Array.isArray(meta.manual)
                ? !meta.manual.includes(k)
                : (!cur || cur === CLAY_META_DEFAULTS[k] || cur === oldDefaults[k === 'direction' ? 'depth' : k]));
            const faceKept = !mayFill('clayFace', meta.clayFace);
            Object.entries(rest).forEach(([k, v]) => {
                if (k === 'clayVisibility' && v === '' && faceKept) return;   // edge-on only clears the amount with the face
                if (mayFill(k, meta[k])) meta[k] = v;
            });
            if (meta.clayFace === 'Edge' && !(meta.manual || []).includes('clayVisibility')) meta.clayVisibility = '';
            if (depth && mayFill('direction', curDepth)) meta.direction = CLAY_META_OPTIONS.direction.filter(v => v === depth || ((meta.direction || []).includes(v) && (v === 'LR' || v === 'RL')));
        }
        if (key === 'distance' && !meta.distance) delete meta.distance;
        // An edge-on clay shows no face, so the face amount doesn't apply.
        if (key === 'clayFace' && meta.clayFace === 'Edge') meta.clayVisibility = '';
        refreshClayMetaControl(targetIdx, meta);
        updateClayMetaCount(st);
        shareCoursePresentations();
        save();
    };

    window.closeClayMeta = () => closeClayMetaControls();

    // ---- Clay presentation text: the clays described in the user's own words. ESP keeps one per
    // stand (stand.presentationText), STR/CSP one for the course (state.coursePresentationText);
    // both stored only when non-empty. "Fill in clays" reads it (Claude via /api/clays/interpret,
    // else simple word matching on the device), shows a review, and fills only empty fields.
    function presentationTextBoxHtml(onDark) {
        const example = HAS_PRESENTATION_MAP
            ? 'e.g. A: battue from the left, high. B: rabbit right to left, 20 m. C: driven midi'
            : 'e.g. Left-to-right crosser at 25 m, then a rabbit right to left. Extra: driven bird';
        return `<div class="${onDark ? 'px-3 pb-2' : 'mb-2'} space-y-1">
            <label for="presentation-text" class="block text-xs font-semibold ${onDark ? 'text-white' : 'text-slate-800'}">Describe the clays in your own words</label>
            <textarea id="presentation-text" rows="2" placeholder="${example}" oninput="updatePresentationText(this.value, false)" onchange="updatePresentationText(this.value, true)"
                class="block w-full min-w-0 bg-white border border-slate-400 rounded-lg px-2 py-1.5 text-sm text-slate-900"></textarea>
            <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] ${onDark ? 'text-slate-200' : 'text-slate-600'}">Shown on the scorecard and PDF. Fill in clays only fills fields that are still empty.</span>
                <button type="button" id="presentation-text-btn" onclick="interpretPresentationText()" class="${BTN_SMALL} flex-shrink-0 inline-flex items-center gap-1 bg-orange-500 text-white border-orange-500 disabled:opacity-50"><i data-lucide="wand-sparkles" class="w-3.5 h-3.5"></i> Fill in clays</button>
            </div>
        </div>`;
    }
    const presentationTextFor = () => (HAS_PRESENTATION_MAP ? state.coursePresentationText : state.stands[state.activeIdx]?.presentationText) || '';
    window.updatePresentationText = (v, commit) => {
        if (state.isLocked || !HAS_STAND_DESCRIPTIONS) return;
        const text = commit ? String(v).trim() : String(v);
        if (HAS_PRESENTATION_MAP) {
            if (text.trim()) state.coursePresentationText = text; else delete state.coursePresentationText;
        } else {
            const st = state.stands[state.activeIdx];
            if (!st) return;
            if (text.trim()) st.presentationText = text; else delete st.presentationText;
        }
        if (commit) save(); else saveStateOnly();
    };

    // Reading fields: the clay dialog's fields, with Direction split into its two halves.
    const CLAY_TEXT_FIELDS = ['presentation', 'lateral', 'depth', 'distance', 'starting', 'travelling', 'claySize', 'clayFace', 'clayVisibility', 'colour'];
    const CLAY_TEXT_FIELD_LABEL = { presentation: 'Presentation', lateral: 'Direction', depth: 'Direction', distance: 'Distance', starting: 'Starting', travelling: 'Travelling', claySize: 'Clay size', clayFace: 'Clay face', clayVisibility: 'Face amount', colour: 'Colour' };
    const clayTextValueText = (k, v) => (k === 'lateral' || k === 'depth' ? clayOptionText('direction', v) : k === 'distance' ? `${clayOptionText('distance', v)} m` : v);
    const metaFieldValue = (meta, k) => (k === 'lateral' ? ['LR', 'RL'].find(d => (meta.direction || []).includes(d)) || ''
        : k === 'depth' ? ['Away', 'Towards'].find(d => (meta.direction || []).includes(d)) || '' : meta[k] || '');

    // Simple word matching (no server, offline or signed out). Splits the text between the clays
    // by their labels ("first", "second", "extra", "A:"), else by "then" / ";" / new lines.
    const LOCAL_CLAY_WORDS = [
        ['presentation', 'Rabbue', /\brabbues?\b/], ['presentation', 'Rabbit', /\brabbits?\b|\brollers?\b/],
        ['presentation', 'Crosser', /\bcross(er|ers|ing)\b/], ['presentation', 'Teal', /\bteals?\b/],
        ['presentation', 'Driven', /\bdriven\b|\bincomers?\b/], ['presentation', 'Overhead', /\boverheads?\b/],
        ['presentation', 'Looper', /\bloop(er|ers|ing)\b/], ['presentation', 'Chondelle', /\bch[oa]n?delles?\b/],
        ['presentation', 'Battue', /\bbatt?ues?\b/], ['presentation', 'Crow', /\bcrows?\b/],
        ['lateral', 'LR', /\bl\s*(?:-|→|->|>|to)\s*r\b|\bleft\s+to\s+right\b/], ['lateral', 'RL', /\br\s*(?:-|→|->|>|to)\s*l\b|\bright\s+to\s+left\b/],
        ['depth', 'Away', /\bgoing\s+away\b|\boutgoing\b|\bquartering\s+away\b/], ['depth', 'Towards', /\bincoming\b|\bcoming\s+(?:in|towards)\b|\btowards\s+you\b/],
        ['claySize', 'Midi90', /\bmidis?\b/], ['claySize', 'Mini70', /\bminis?\b/], ['claySize', 'Std110', /\bstandards?\b/],
        ['clayFace', 'Edge', /\bedge[\s-]?on\b/], ['clayFace', 'Belly', /\bbell(y|ies)\b|\bunderside\b/], ['clayFace', 'Top', /\bshowing\s+(?:its\s+|the\s+)?top\b|\bdome\b/],
        ['starting', 'Low', /\bstart(?:s|ing)?\s+low\b/], ['starting', 'Mid', /\bstart(?:s|ing)?\s+(?:mid|middle)\b/], ['starting', 'High', /\bstart(?:s|ing)?\s+high\b/],
        ['starting', 'High', /\bhigh\b/], ['starting', 'Low', /\blow\b/],
        ['travelling', 'Up', /\brising\b|\bclimbing\b/], ['travelling', 'Down', /\bdropping\b|\bfalling\b/], ['travelling', 'Level', /\blevel\b|\bflat\b/],
        ['colour', 'Orange', /\borange\b/], ['colour', 'Black', /\bblack\b/], ['colour', 'Pink', /\bpink\b/], ['colour', 'Green', /\bgreen\b/]
    ];
    function localClayFields(segment) {
        const t = ` ${segment.toLowerCase()} `;
        const out = {};
        LOCAL_CLAY_WORDS.forEach(([k, v, re]) => { if (!out[k] && re.test(t)) out[k] = v; });
        const d = t.match(/(\d+(?:\.\d+)?)\s*(m|metres?|meters?|yds?|yards?)\b/);
        if (d) {
            const m = parseFloat(d[1]) * (/^y/.test(d[2]) ? 0.91 : 1);
            out.distance = m < 5 ? '0-5' : m < 10 ? '5-10' : m < 15 ? '10-15' : m < 20 ? '15-20' : m < 30 ? '20-30' : '30+';
        }
        return out;
    }
    function localReadClayText(text, labels) {
        const read = labels.map(() => ({}));
        const marks = [];
        if (HAS_PRESENTATION_MAP) {
            labels.forEach((label, i) => {
                const letter = label.split('/').pop();
                const re = new RegExp(`(?:^|[\\s,;(])(?:trap\\s+)?${letter}\\s*(?:[:\\-–).=]|is\\b)|\\btrap\\s+${letter}\\b`, 'gi');
                let m; while ((m = re.exec(text))) marks.push({ i, at: m.index });
                // "C quartering away…": a capital letter starting a sentence.
                const start = new RegExp(`(?:^|[.;\\n]\\s*)(${letter})\\s+\\S`, 'g');
                while ((m = start.exec(text))) { const at = m.index + m[0].indexOf(m[1]); if (!marks.some(x => Math.abs(x.at - at) < 3)) marks.push({ i, at }); }
            });
        } else {
            const res = [/\b(?:clay|bird|target)\s*1\b|\b(?:first|1st)\b/gi, /\b(?:clay|bird|target)\s*2\b|\b(?:second|2nd)\b/gi, /\bextra\b|\+\s*1\b|\bsingle\b/gi];
            labels.forEach((label, i) => {
                const re = label === 'Extra' ? res[2] : res[i];
                if (!re) return;
                let m; while ((m = re.exec(text))) marks.push({ i, at: m.index });
            });
        }
        marks.sort((a, b) => a.at - b.at);
        const merge = (i, seg) => { const f = localClayFields(seg); Object.keys(f).forEach(k => { if (!read[i][k]) read[i][k] = f[k]; }); };
        marks.forEach((mk, n) => merge(mk.i, text.slice(mk.at, n + 1 < marks.length ? marks[n + 1].at : undefined)));
        // Text before the first label (or all of it) goes to the clays no label named, in order.
        const lead = marks.length ? text.slice(0, marks[0].at) : text;
        const free = labels.map((l, i) => i).filter(i => !marks.some(mk => mk.i === i));
        if (lead.trim() && free.length) {
            const hasType = (seg) => !!localClayFields(seg).presentation;
            let parts = lead.split(/\bthen\b|\bfollowed\s+by\b|;|\n|\s\/\s|\s\+\s|\s&\s/i).filter(x => x.trim());
            if (parts.length < 2) {
                const byAnd = lead.split(/\band\b|,/i).filter(hasType);
                if (byAnd.length >= 2) parts = byAnd;
            }
            const pairFree = free.filter(i => labels[i] !== 'Extra');
            if (parts.length === 1 && !HAS_PRESENTATION_MAP && /\b(?:pair\s+of|both|two)\b/i.test(lead)) pairFree.forEach(i => merge(i, parts[0]));
            else parts.slice(0, free.length).forEach((seg, n) => merge(free[n], seg));
        }
        return { clays: labels.map((label, i) => ({ label, ...read[i] })), unmatched: [] };
    }

    // Fills one clay from a reading, only where the field is empty. Returns what it added and kept.
    // A clay nobody had described also gets the presentation's usual defaults and the dialog's defaults.
    function fillClayFromReading(meta, reading) {
        const fresh = isClayMetaEmpty(meta);
        const adds = [], kept = [];
        CLAY_TEXT_FIELDS.forEach(k => {
            const v = reading[k];
            if (!v) return;
            const cur = metaFieldValue(meta, k);
            if (cur) { if (cur !== v) kept.push([k, cur, v]); return; }
            adds.push([k, v]);
            if (k === 'lateral' || k === 'depth') meta.direction = CLAY_META_OPTIONS.direction.filter(d => d === v || (meta.direction || []).includes(d));
            else meta[k] = v;
        });
        if (!adds.length) return { adds, kept };
        const added = new Set(adds.map(([k]) => k));
        if (fresh) {
            const { depth, ...rest } = CLAY_PRESENTATION_DEFAULTS[meta.presentation] || {};
            Object.entries(rest).forEach(([k, v]) => { if (!meta[k] && !added.has(k)) meta[k] = v; });
            if (depth && !metaFieldValue(meta, 'depth')) meta.direction = CLAY_META_OPTIONS.direction.filter(d => d === depth || (meta.direction || []).includes(d));
            Object.entries(CLAY_META_DEFAULTS).forEach(([k, v]) => { if (!meta[k]) meta[k] = v; });
            if (meta.clayFace === 'Edge' && !added.has('clayVisibility')) meta.clayVisibility = '';
        }
        const manual = adds.map(([k]) => (k === 'depth' ? 'direction' : k)).filter(k => CLAY_MANUAL_KEYS.includes(k));
        if (manual.length) meta.manual = [...new Set([...(meta.manual || []), ...manual])];
        return { adds, kept };
    }

    let clayTextReading = null;   // { reading, standIdx, via } while the review is open
    window.interpretPresentationText = async () => {
        if (state.isLocked || !HAS_STAND_DESCRIPTIONS) return;
        const text = presentationTextFor().trim();
        if (!text) { notify('Type a description of the clays first.', 'error'); return; }
        const st = HAS_PRESENTATION_MAP ? courseStandView() : state.stands[state.activeIdx];
        const labels = normalizeClayMeta(st.clayMeta, presentationCountForStand(st)).map((_, i) => clayMetaLabel(st, i));
        const btn = document.getElementById('presentation-text-btn');
        const btnHtml = btn ? btn.innerHTML : '';
        if (btn) { btn.disabled = true; btn.textContent = 'Reading…'; }
        let reading = null, via = 'ai', why = '';
        try {
            const r = await fetch('/api/clays/interpret', {
                method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-ClayScorer': '1' },
                body: JSON.stringify({ discipline: D.id, text, labels })
            });
            const body = await r.json().catch(() => ({}));
            if (r.ok && Array.isArray(body.clays)) reading = body;
            else if (r.status === 401) why = 'Sign in to have Claude read it.';
            else if (r.status === 429 || r.status === 400 || r.status === 422) { why = body.error || 'The description couldn’t be read.'; }
            else why = r.status === 503 ? 'Claude reading isn’t set up on this server.' : (body.error || '');
        } catch (e) { why = 'Offline.'; }
        if (btn) { btn.disabled = false; btn.innerHTML = btnHtml; if (window.lucide) lucide.createIcons(); }
        if (!reading) { reading = localReadClayText(text, labels); via = 'local'; }
        clayTextReading = { reading, standIdx: state.activeIdx, via, why };
        showClayTextReview();
    };

    function showClayTextReview() {
        const { reading, via, why } = clayTextReading;
        const st = HAS_PRESENTATION_MAP ? courseStandView() : state.stands[clayTextReading.standIdx];
        const metas = normalizeClayMeta(st.clayMeta, presentationCountForStand(st)).map(m => JSON.parse(JSON.stringify(m)));
        let anyAdds = false;
        const rows = reading.clays.map((c, i) => {
            if (!metas[i]) return '';
            const { adds, kept } = fillClayFromReading(metas[i], c);
            if (adds.length) anyAdds = true;
            if (!adds.length && !kept.length) return '';
            const desc = clayMetaDescription(metas[i]);
            return `<div class="rounded-lg border border-slate-300 p-2 space-y-1">
                <div class="text-sm font-bold text-slate-900"><span class="text-orange-600">${escapeHtml(clayMetaLabel(st, i))}</span></div>
                ${adds.length ? `<div class="text-xs text-slate-800"><span class="font-semibold">Adds:</span> ${adds.map(([k, v]) => `${CLAY_TEXT_FIELD_LABEL[k]} ${escapeHtml(clayTextValueText(k, v))}`).join(' · ')}</div>` : ''}
                ${kept.length ? `<div class="text-xs text-slate-600"><span class="font-semibold">Already set, kept:</span> ${kept.map(([k, cur, v]) => `${CLAY_TEXT_FIELD_LABEL[k]} ${escapeHtml(clayTextValueText(k, cur))} (text says ${escapeHtml(clayTextValueText(k, v))})`).join(' · ')}</div>` : ''}
                ${adds.length && desc ? `<div class="text-xs text-slate-700 italic">${escapeHtml(desc)}</div>` : ''}
            </div>`;
        }).join('');
        const source = via === 'ai' ? 'Read by Claude.' : `Read with simple word matching on this device.${why ? ` ${escapeHtml(why)}` : ''}`;
        const el = document.createElement('div');
        el.id = 'clay-text-review';
        el.className = 'cs-backdrop z-[70]';
        el.innerHTML = `<div role="dialog" aria-modal="true" aria-label="Fill in clays" class="cs-dialog">
            <div class="cs-dialog-head">
                <span class="cs-dialog-title">Fill in clays</span>
                <button type="button" onclick="closeClayTextReview()" class="cs-dialog-x" aria-label="Close" title="Close"></button>
            </div>
            <div class="p-3 space-y-2">
                <p class="text-xs text-slate-600">${source} Only empty fields are filled; anything you've already set stays as it is.</p>
                ${rows || '<p class="text-sm text-slate-800">Nothing in the description matched the clay fields.</p>'}
                ${reading.unmatched?.length ? `<div class="text-xs text-slate-600"><span class="font-semibold">Not used:</span> ${reading.unmatched.map(u => `“${escapeHtml(u)}”`).join(', ')}</div>` : ''}
            </div>
            <div class="cs-dialog-foot">
                <button type="button" onclick="closeClayTextReview()" class="cs-btn cs-foot-left">Cancel</button>
                ${anyAdds ? `<button type="button" onclick="applyClayTextReading()" class="cs-btn cs-btn-primary">Apply</button>` : ''}
            </div>
        </div>`;
        el.addEventListener('click', (e) => { if (e.target === el) closeClayTextReview(); });
        document.getElementById('clay-text-review')?.remove();
        document.body.appendChild(el);
    }
    window.closeClayTextReview = () => { document.getElementById('clay-text-review')?.remove(); clayTextReading = null; };
    window.applyClayTextReading = () => {
        if (!clayTextReading || state.isLocked) { closeClayTextReview(); return; }
        const { reading, standIdx } = clayTextReading;
        if (HAS_PRESENTATION_MAP) adoptCourseView();
        const st = HAS_PRESENTATION_MAP ? state.stands[0] : state.stands[standIdx];
        if (st) {
            st.clayMeta = normalizeClayMeta(st.clayMeta, presentationCountForStand(st));
            reading.clays.forEach((c, i) => { if (st.clayMeta[i]) fillClayFromReading(st.clayMeta[i], c); });
            shareCoursePresentations();
        }
        closeClayTextReview();
        render(); save();
    };

    window.updateShotPresentation = (shId, stId, shotIdx, value) => {
        if (state.isLocked || !HAS_PRESENTATION_MAP) return;
        const st = state.stands.find(s => s.id === stId);
        if (!st) return;
        const map = getShotPresentationMap(shId, st);
        const parsed = parseInt(value, 10);
        map[shotIdx] = Number.isFinite(parsed) ? parsed : '';
        save();
    };

    window.updateStandShotPresentation = (stId, shotIdx, value) => {
        if (state.isLocked || !HAS_PRESENTATION_MAP) return;
        const st = state.stands.find(s => s.id === stId);
        if (!st) return;
        const map = getStandPresentationMap(st);
        const parsed = parseInt(value, 10);
        map[shotIdx] = Number.isFinite(parsed) ? parsed : '';
        save(); render();
    };

    window.updateStandShotFormat = (stId, shotIdx, value) => {
        if (state.isLocked || !HAS_PRESENTATION_MAP) return;
        const st = state.stands.find(s => s.id === stId);
        if (!st) return;
        const formats = getStandFormatMap(st);
        formats[shotIdx] = ['single', 'report', 'sim'].includes(value) ? value : 'single';
        save(); render();
    };

    window.updateShooterRoundStand = (shId, roundId, value) => {
        if (state.isLocked || !HAS_PRESENTATION_MAP) return;
        state.shooterStand = state.shooterStand || {};
        state.shooterStand[shId] = state.shooterStand[shId] || {};
        const parsed = parseInt(value, 10);
        state.shooterStand[shId][roundId] = parsed >= 1 && parsed <= physicalStandCount() ? parsed : getShooterRoundStand(shId, roundId);
        save(); render();
    };

    // ---- Course setup (STR/CSP): the course's presentations first (shared by every stand —
    // all stands shoot from the same traps), then each stand's menu. Presentations are still
    // stored per stand (stand.clayMeta / presentationCount, read by the exports and deck), so
    // edits are written to every stand; stand 1 is the copy shown. courseStandIdx is the stand
    // whose menu is shown (UI only; until one is picked it follows the round on screen).
    // ESP's clay dialog edits the active stand.
    let courseStandIdx = null;
    const clayMetaStand = () => (HAS_PRESENTATION_MAP ? state.stands[0] : state.stands[state.activeIdx]);
    // Rounds from before presentations were course-wide may have them on other stands:
    // the course list takes stand 1's, filling gaps from the first stand that has one.
    function courseStandView() {
        const src = state.stands[0];
        const count = Math.max(...state.stands.map(x => presentationCountForStand(x)));
        const metas = state.stands.map(x => normalizeClayMeta(x.clayMeta, count));
        const clayMeta = metas[0].map((m, i) => (isClayMetaEmpty(m) ? (metas.find(ms => !isClayMetaEmpty(ms[i])) || metas[0])[i] : m));
        return { ...src, presentationCount: count > presentationCountForStand(src) || src.presentationCount ? count : undefined, clayMeta };
    }
    // Before the first course-wide edit, move that merged list onto stand 1.
    function adoptCourseView() {
        const v = courseStandView();
        const src = state.stands[0];
        if (v.presentationCount) src.presentationCount = v.presentationCount;
        src.clayMeta = v.clayMeta.map(m => JSON.parse(JSON.stringify(m)));
    }
    // The menu shown: the picked physical stand, else the active round's (rounds past the fifth show stand 1–5 in turn).
    const menuStand = () => state.stands[courseStandIdx !== null && state.stands[courseStandIdx] && courseStandIdx < physicalStandCount() ? courseStandIdx : state.activeIdx % physicalStandCount()];
    window.pickCourseStand = (i) => { courseStandIdx = i; render(); };
    // Copy the course presentations (from stand 1) to every other stand.
    function shareCoursePresentations() {
        if (!HAS_PRESENTATION_MAP) return;
        const src = state.stands[0];
        const count = presentationCountForStand(src);
        src.clayMeta = normalizeClayMeta(src.clayMeta, count);
        state.stands.slice(1).forEach(x => {
            if (src.presentationCount) x.presentationCount = src.presentationCount; else delete x.presentationCount;
            x.clayMeta = src.clayMeta.map(m => JSON.parse(JSON.stringify(m)));
        });
    }

    // ---- Stand menu (STR/CSP): the stand's throws as text, e.g. "A, E+F, C&D" —
    // a letter is a single, "+" a pair on report, "&" a sim pair. Sets the stand's format and
    // presentation maps in one go; the per-clay selects below it show the result.
    const MENU_JOIN = { report: '+', sim: '&' };
    function standMenuGroups(stand) {
        const formats = getStandFormatMap(stand);
        const pres = getStandPresentationMap(stand);
        return shotGroups(stand, formats).map(idxs => ({
            idxs,
            kind: idxs.length === 2 ? (formats[idxs[0]] === 'sim' ? 'sim' : 'report') : 'single',
            letters: idxs.map(i => (pres[i] ? String.fromCharCode(64 + pres[i]) : '?'))
        }));
    }
    const standMenuText = (stand) => (getStandPresentationMap(stand).every(v => !v) ? '' : standMenuGroups(stand).map(g => g.letters.join(g.kind === 'single' ? '' : MENU_JOIN[g.kind])).join(', '));
    // → { groups: [{ kind, letters: [n…] }] } or { error }
    function parseStandMenu(text, stand) {
        const clean = String(text || '').toUpperCase().replace(/\s*([+&\/])\s*/g, '$1').trim();
        if (!clean) return { error: 'Type the menu, e.g. A, B+C, D&E.' };
        const groups = [];
        for (const tok of clean.split(/[,;\s]+/).filter(Boolean)) {
            const m = tok.match(/^([A-Z]|\d{1,2})(?:([+&\/])([A-Z]|\d{1,2}))?$/);
            if (!m) return { error: `"${tok}" isn't a single (A) or a pair (A+B on report, A&B sim).` };
            const num = (v) => (/\d/.test(v) ? parseInt(v, 10) : v.charCodeAt(0) - 64);
            groups.push(m[3] ? { kind: m[2] === '&' ? 'sim' : 'report', letters: [num(m[1]), num(m[3])] } : { kind: 'single', letters: [num(m[1])] });
        }
        const clays = groups.reduce((n, g) => n + g.letters.length, 0);
        const need = standTargets(stand);
        if (clays !== need) return { error: `That's ${clays} clay${clays === 1 ? '' : 's'}; ${PHYSICAL_STAND_LABEL.toLowerCase()} ${stand.id} throws ${need}.` };
        const top = Math.max(...groups.flatMap(g => g.letters));
        const max = D.id === 'compak' ? 26 : presentationCountForStand(stand);
        if (top < 1 || top > max) return { error: `Presentations run from A to ${String.fromCharCode(64 + max)}.` };
        return { groups };
    }
    function applyStandMenu(stand, groups) {
        const formats = getStandFormatMap(stand);
        const pres = getStandPresentationMap(stand);
        const top = Math.max(...groups.flatMap(g => g.letters));
        if (top > presentationCountForStand(stand)) {   // Compak: a new letter adds presentations (course-wide)
            adoptCourseView();
            const src = state.stands[0];
            src.presentationCount = top;
            src.clayMeta = normalizeClayMeta(src.clayMeta, top);
            shareCoursePresentations();
        }
        let i = 0;
        groups.forEach(g => g.letters.forEach(n => { formats[i] = g.kind === 'single' ? 'single' : g.kind; pres[i] = n; i++; }));
    }
    window.setStandMenu = (stId, text) => {
        if (state.isLocked || !HAS_PRESENTATION_MAP) return;
        const st = state.stands.find(s => s.id === stId);
        if (!st) return;
        const res = parseStandMenu(text, st);
        if (res.error) {
            const err = document.getElementById(`stand-menu-error-${stId}`);
            if (err) { err.textContent = res.error; err.classList.remove('hidden'); }
            return;
        }
        applyStandMenu(st, res.groups);
        save(); render();
    };
    // Tap a pair in the menu preview to switch it between on report and sim.
    window.toggleStandMenuPair = (stId, firstIdx) => {
        if (state.isLocked || !HAS_PRESENTATION_MAP) return;
        const st = state.stands.find(s => s.id === stId);
        if (!st) return;
        const formats = getStandFormatMap(st);
        const next = formats[firstIdx] === 'sim' ? 'report' : 'sim';
        formats[firstIdx] = next; formats[firstIdx + 1] = next;
        save(); render();
    };

    window.addPresentationOption = () => {
        if (state.isLocked || D.id !== 'compak') return;
        adoptCourseView();
        const st = clayMetaStand();
        st.presentationCount = presentationCountForStand(st) + 1;
        st.clayMeta = normalizeClayMeta(st.clayMeta, presentationCountForStand(st));
        shareCoursePresentations();
        render(); save();
    };

    // Compak: remove the last presentation added with + Presentation (never below the standard
    // count). Stand menus that use it lose that clay (shown as "?") after a confirm.
    window.removePresentationOption = () => {
        if (state.isLocked || D.id !== 'compak') return;
        adoptCourseView();
        const st = clayMetaStand();
        const count = presentationCountForStand(st);
        if (count <= (D.presentationCount || 0)) return;
        const letter = presentationLabel(count - 1);
        const usedOn = physicalStands().filter(x => getStandPresentationMap(x).includes(count)).map(x => x.id);
        if (usedOn.length && !confirm(`Presentation ${letter} is on the menu of ${PHYSICAL_STAND_LABEL.toLowerCase()} ${usedOn.join(', ')}. Remove it anyway? Those clays will need a new presentation.`)) return;
        if (!usedOn.length && !isClayMetaEmpty(st.clayMeta?.[count - 1] || {}) && !confirm(`Remove presentation ${letter} and its description?`)) return;
        const next = count - 1;
        if (next === D.presentationCount) delete st.presentationCount; else st.presentationCount = next;
        st.clayMeta = normalizeClayMeta((st.clayMeta || []).slice(0, next), next);
        state.stands.forEach(x => { if (x !== st) { if (st.presentationCount) x.presentationCount = st.presentationCount; else delete x.presentationCount; } });
        shareCoursePresentations();
        state.stands.forEach(x => getStandPresentationMap(x));
        render(); save();
    };

    window.nav = (d) => {
        if (state.isLocked) return;
        state.activeIdx = Math.max(0, Math.min(state.stands.length - 1, state.activeIdx + d));
        centreShooterNext = true;
        render(); save();
    };

    const getUKDate = (d) => d ? new Date(d).toLocaleDateString('en-GB') : 'N/A';

    // Non-blocking message for outcomes that need no decision (import results, sync failures).
    // Keep confirm() for anything destructive.
    let toastTimer = null;
    function notify(message, tone = 'info') {
        const el = document.getElementById('toast');
        if (!el) { alert(message); return; }
        el.textContent = message;
        el.className = `toast toast-${tone}`;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.className = 'toast hidden'; }, 5000);
    }

    // DTL second-barrel kills: state.secondBarrel[shId][stId] = sorted target indices (stored only
    // when set). The target itself is a hit (true) in state.hits, so every hit count still works.
    const isSecondBarrel = (shId, stId, idx) => !!state.secondBarrel?.[shId]?.[stId]?.includes(idx);
    function setSecondBarrel(shId, stId, idx, on) {
        const list = (state.secondBarrel?.[shId]?.[stId] || []).filter(i => i !== idx);
        if (on) list.push(idx);
        list.sort((a, b) => a - b);
        if (!state.secondBarrel) state.secondBarrel = {};
        if (!state.secondBarrel[shId]) state.secondBarrel[shId] = {};
        if (list.length) state.secondBarrel[shId][stId] = list;
        else delete state.secondBarrel[shId][stId];
        if (!Object.keys(state.secondBarrel[shId]).length) delete state.secondBarrel[shId];
        if (!Object.keys(state.secondBarrel).length) delete state.secondBarrel;
    }
    // Points on one stand / the round: 3 per 1st-barrel kill, 2 per 2nd-barrel kill (DTL only).
    function standPoints(shId, st) {
        const hits = state.hits[shId]?.[st.id] || [];
        let pts = 0;
        hits.forEach((h, idx) => { if (h === true) pts += isSecondBarrel(shId, st.id, idx) ? 2 : 3; });
        return pts;
    }
    const getShooterPoints = (shId) => state.stands.reduce((t, st) => t + standPoints(shId, st), 0);

    function getShooterTotal(shId) {
        let t = 0;
        state.stands.forEach(st => {
            if (state.hits[shId]?.[st.id]) t += state.hits[shId][st.id].filter(h => h === true).length;
        });
        if (getOptionHit(shId) === true) t++;
        return t;
    }
    // Every output (scorecard grid, CSV, Presentation) lists shooters by total, highest first;
    // ties keep the squad's shooting order.
    // DTL ranks by points (then kills).
    const shootersByTotal = () => state.shooters.slice().sort((a, b) => (barrelPointsOn() ? getShooterPoints(b.id) - getShooterPoints(a.id) : 0) || getShooterTotal(b.id) - getShooterTotal(a.id));

    window.deleteCurrentRound = async () => {
        const key = state._roundKey || (isNamedRound(state) ? roundKey(state) : null);
        const store = readHistory();
        const storedRound = key ? store[key] : null;
        const label = ((storedRound || state).ground || '').trim()
            || ((storedRound || state).event || '').trim()
            || getUKDate((storedRound || state).date);
        const hasStoredRound = key && !!storedRound;
        const message = hasStoredRound
            ? `Delete "${label}" from the current round and history${syncNote()}?`
            : `Delete the current ${D.name} round from this device?`;
        if (!confirm(message)) return;

        if (hasStoredRound) {
            delete store[key];
            writeHistory(store);
        }
        localStorage.removeItem(KEY_CURRENT);
        state = makeDefaultState();
        history = null;
        saveStateOnly();
        render();
    };

    window.deleteHistory = async () => {
        if (!confirm(`Delete all saved ${D.name} round history and the current round from this device${syncNote()}?`)) return;
        writeHistory({});
        localStorage.removeItem(KEY_HISTORY);
        localStorage.removeItem(KEY_CURRENT);
        state = makeDefaultState();
        history = null;
        saveStateOnly();
        render();
    };

    window.newRound = () => {
        const hasActiveNamed = isNamedRound(state);
        const hasUnsavedScores = !hasActiveNamed && Object.keys(state.hits || {}).length > 0;
        if (hasActiveNamed && !confirm('Start a new round? The current round stays in history.')) return;
        if (hasUnsavedScores && !confirm('Discard the current unsaved round?')) return;
        save();
        state = makeDefaultState();
        history = null;
        render(); save();
    };

    window.loadRound = (key) => {
        const store = readHistory();
        const round = store[key];
        if (!round) return;
        save();
        state = Object.assign({}, makeDefaultState(), round);
        normalizeState();
        if (!state.stands.length) state.stands = makeDefaultState().stands;
        state.activeIdx = Math.min(state.activeIdx || 0, state.stands.length - 1);
        history = null;
        render(); save();
    };

    window.deleteRound = async (key) => {
        const store = readHistory();
        if (!store[key]) return;
        const round = store[key];
        const label = (round.ground || '').trim() || (round.event || '').trim() || getUKDate(round.date);
        if (!confirm(`Delete round "${label}" from history${syncNote()}?`)) return;
        delete store[key];
        writeHistory(store);
        if (state._roundKey === key) {
            state = makeDefaultState();
            history = null;
            save();
        }
        render();
    };

    window.downloadCSV = () => {
        const q = csvEscape;
        const abbr = ROUND_LABEL.slice(0, 2).toUpperCase();
        // Header block: Discipline / Date / Ground / Event / Rounds/Stands (base + optional +1 per row)
        let csv = `Discipline,${q(D.name)}\n`;
        csv += `Date,${yyyymmdd(state.date)}\n`;
        csv += `Ground,${q(state.ground)}\n`;
        csv += `Event,${q(state.event)}\n`;
        if (state.weather?.entries?.length) csv += `Weather,${q(JSON.stringify(state.weather))}\n`;
        csv += `${HAS_PRESENTATION_MAP ? 'Rounds' : 'Stands'},${state.stands.map(s => `${s.targets}${s.simPairs ? 's' : ''}${s.extraClay ? '+1' : ''}`).join(',')}\n`;
        if (OPTION) csv += `Option Target,${q(OPTION.label || 'OPT')}\n`;
        if (VARIANTS && variantInfo() !== VARIANTS[0]) csv += `Format,${q(variantInfo().id)}\n`;
        // Only emit the Descriptions line if any stand actually has one — keeps the CSV
        // tidy for rounds that never used the field.
        if (HAS_STAND_DESCRIPTIONS && state.stands.some(s => (s.description || '').trim())) {
            csv += `Descriptions,${state.stands.map(s => q(s.description || '')).join(',')}\n`;
        }
        // Clay presentation text (new lines written as \n so the CSV stays one line per row).
        const csvText = (t) => q(String(t || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n'));
        if (HAS_STAND_DESCRIPTIONS && HAS_PRESENTATION_MAP && (state.coursePresentationText || '').trim()) {
            csv += `Course Presentation Text,${csvText(state.coursePresentationText)}\n`;
        }
        if (HAS_STAND_DESCRIPTIONS && !HAS_PRESENTATION_MAP && state.stands.some(s => (s.presentationText || '').trim())) {
            csv += `Presentation Text,${state.stands.map(s => csvText(s.presentationText)).join(',')}\n`;
        }
        if (HAS_STAND_DESCRIPTIONS && state.stands.some(s => (s.clayMeta || []).some(meta => !isClayMetaEmpty(meta)))) {
            csv += `Clay Metadata,${state.stands.map(s => q(JSON.stringify(normalizeClayMeta(s.clayMeta, presentationCountForStand(s))))).join(',')}\n`;
        }
        csv += `\n`;
        const byTotal = shootersByTotal();
        // Totals block (shooters by total, as in every output): per-shooter, per-stand hits + grand total
        csv += `Shooter,CPSA,Class,`;
        csv += state.stands.map(s => `${abbr}${standName(s)}${s.extraClay ? '+1' : ''}`).join(',') + `,Total${barrelPointsOn() ? ',Points' : ''}\n`;
        byTotal.forEach(s => {
            const perStand = state.stands.map(st => {
                const base = state.hits[s.id]?.[st.id]?.filter(h => h === true).length || 0;
                return base + (getOptionHitForStand(s.id, st.id) === true ? 1 : 0);
            });
            csv += `${q(s.name)},${q(s.cpsa)},${q(s.class)},${perStand.join(',')},${getShooterTotal(s.id)}${barrelPointsOn() ? `,${getShooterPoints(s.id)}` : ''}\n`;
        });
        // Details block: per-target H (hit) / M (miss) / . (not shot). Lets importCSV
        // reconstruct the exact hit arrays instead of falling back to "N hits at front".
        csv += `\nDetails\nShooter,Stand,Shots\n`;
        byTotal.forEach(s => {
            state.stands.forEach(st => {
                const arr = state.hits[s.id]?.[st.id];
                if (!arr || !arr.length) return;
                // H = hit (1st barrel on DTL), 2 = 2nd-barrel kill (DTL), M = miss, . = not shot.
                const shots = arr.map((h, idx) => h === true ? (barrelPointsOn() && isSecondBarrel(s.id, st.id, idx) ? '2' : 'H') : h === false ? 'M' : '.').join('');
                csv += `${q(s.name)},${st.id},${shots}\n`;
            });
        });
        if (OPTION) {
            csv += `\nOption\nShooter,Stand,Shot\n`;
            byTotal.forEach(s => {
                const opt = state.optionHits?.[s.id];
                if (!opt || opt.hit === null || opt.hit === undefined) return;
                csv += `${q(s.name)},${opt.standId},${opt.hit === true ? 'H' : 'M'}\n`;
            });
        }
        const blob = new Blob([csv], { type: 'text/csv' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${filenameStem()}.csv`;
        a.click();
    };

    // Parse an exported CSV back into { meta, stands, shooters, totals, details }.
    // Both the new format (with Stands line + Details block) and legacy exports work.
    function parseCSV(text) {
        const lines = text.replace(/\r\n?/g, '\n').split('\n');
        const meta = {};
        let stands = null;              // [{ targets, extraClay, description? }]
        let descriptions = null;        // parallel array of strings, applied to stands below
        let clayMetadata = null;        // parallel array of per-stand clay metadata JSON strings
        let presentationTexts = null;   // parallel array of per-stand presentation text (ESP)
        const csvUnText = (t) => String(t || '').replace(/\\(\\|n)/g, (m, c) => (c === 'n' ? '\n' : '\\'));
        const shooters = [];            // [{ name, cpsa, class }]
        const totals = {};              // shooterName -> [perStandHits]
        const details = {};             // shooterName -> { standId -> shotString }
        const optionDetails = {};       // shooterName -> { standId, hit }

        let i = 0;
        // Header block: Key,Value lines until blank line
        while (i < lines.length && lines[i].trim()) {
            const parts = csvParseLine(lines[i]);
            const [key, ...rest] = parts;
            if (key === 'Discipline') meta.discipline = rest[0];
            else if (key === 'Date') meta.date = rest[0];
            else if (key === 'Ground') meta.ground = rest[0];
            else if (key === 'Format') meta.variant = rest[0];
            else if (key === 'Event') meta.event = rest[0];
            else if (key === 'Option Target') meta.optionTarget = rest[0];
            else if (key === 'Weather') { try { meta.weather = JSON.parse(rest[0]); } catch (e) {} }
            else if (key === 'Stands' || key === 'Rounds') {
                stands = rest.filter(spec => spec !== '' || rest.length === 1).map(spec => {
                    const m = String(spec).match(/^(\d+)(s)?(\+1)?$/i);   // "6s+1" = 3 sim pairs + 1
                    return m ? { targets: parseInt(m[1], 10), extraClay: !!m[3], ...(m[2] ? { simPairs: true } : {}) } : null;
                }).filter(Boolean);
            }
            else if (key === 'Descriptions') {
                // rest is a parallel array to Stands — one entry per stand, possibly empty.
                descriptions = rest;
            }
            else if (key === 'Clay Metadata') {
                clayMetadata = rest;
            }
            else if (key === 'Presentation Text') presentationTexts = rest.map(csvUnText);
            else if (key === 'Course Presentation Text') meta.coursePresentationText = csvUnText(rest[0]);
            i++;
        }
        // Merge descriptions into stands (positional match)
        if (stands && descriptions) {
            stands = stands.map((s, idx) => ({ ...s, description: descriptions[idx] || '' }));
        }
        if (stands && presentationTexts) {
            stands = stands.map((s, idx) => ((presentationTexts[idx] || '').trim() ? { ...s, presentationText: presentationTexts[idx] } : s));
        }
        if (stands && clayMetadata) {
            stands = stands.map((s, idx) => {
                let parsedMeta = [];
                try { parsedMeta = JSON.parse(clayMetadata[idx] || '[]'); } catch (e) { parsedMeta = []; }
                const standForCount = { ...s, id: idx + 1 };
                const presentationCount = Math.max(presentationCountForStand(standForCount), parsedMeta.length);
                return { ...s, presentationCount, clayMeta: normalizeClayMeta(parsedMeta, presentationCount) };
            });
        }
        while (i < lines.length && !lines[i].trim()) i++;

        // Totals block header
        if (i >= lines.length) throw new Error('missing totals block');
        const totalsHeader = csvParseLine(lines[i++]);
        if (totalsHeader[0] !== 'Shooter') throw new Error('malformed totals header');
        const standCols = [];
        // Stand columns run up to "Total" (DTL adds a "Points" column after it).
        const totalCol = totalsHeader.lastIndexOf('Total') > 2 ? totalsHeader.lastIndexOf('Total') : totalsHeader.length - 1;
        for (let c = 3; c < totalCol; c++) {
            const m = String(totalsHeader[c]).match(/^[A-Z]{1,3}(\d+)(\+1)?$/);
            standCols.push(m ? { id: parseInt(m[1], 10), extraClay: !!m[2] } : { id: c - 2, extraClay: false });
        }
        // Fall back to inferring stands from header columns if the Stands line was absent
        if (!stands) {
            const defaultTargets = D.fixedStands ? null : (D.defaults?.targetsPerStand || 8);
            stands = standCols.map((sc, idx) => ({
                targets: D.fixedStands ? (fixedTemplate(idx)?.targets ?? defaultTargets ?? 8) : defaultTargets,
                extraClay: sc.extraClay,
                clayMeta: [],
            }));
        }
        // Attach the id from the totals header (in case ids aren't 1..N contiguous)
        stands = stands.map((s, idx) => ({ ...s, id: standCols[idx]?.id ?? idx + 1 }));

        // Totals rows: until blank line, next section header, or EOF
        while (i < lines.length && lines[i].trim() && lines[i].trim() !== 'Details') {
            const parts = csvParseLine(lines[i++]);
            const [name, cpsa, cls] = parts;
            if (!name) continue;
            shooters.push({ name, cpsa: cpsa || '', class: cls || 'U' });
            totals[name] = stands.map((_, sIdx) => parseInt(parts[3 + sIdx], 10) || 0);
        }
        while (i < lines.length && !lines[i].trim()) i++;

        // Optional Details block
        if (i < lines.length && lines[i].trim() === 'Details') {
            i++;
            if (i < lines.length && csvParseLine(lines[i])[0] === 'Shooter') i++;
            while (i < lines.length && lines[i].trim()) {
                const [name, standStr, shots] = csvParseLine(lines[i++]);
                if (!name || !standStr || !shots) continue;
                const standId = parseInt(standStr, 10);
                if (!details[name]) details[name] = {};
                details[name][standId] = shots;
            }
        }
        while (i < lines.length && !lines[i].trim()) i++;

        // Optional Skeet option-target block.
        if (i < lines.length && lines[i].trim() === 'Option') {
            i++;
            if (i < lines.length && csvParseLine(lines[i])[0] === 'Shooter') i++;
            while (i < lines.length && lines[i].trim()) {
                const [name, standStr, shot] = csvParseLine(lines[i++]);
                if (!name || !standStr || !shot) continue;
                optionDetails[name] = { standId: parseInt(standStr, 10), hit: shot === 'H' ? true : shot === 'M' ? false : null };
            }
        }

        return { meta, stands, shooters, totals, details, optionDetails };
    }

    // File-picker onchange handler — hidden input lives inside the history section.
    window.handleImportChange = (input) => {
        const file = input.files?.[0];
        input.value = '';  // reset so the same file can be re-picked
        if (file) window.importCSV(file);
    };

    window.importCSV = async (file) => {
        let text;
        try { text = await file.text(); } catch (err) { notify('Could not read file: ' + err.message, 'error'); return; }
        let parsed;
        try { parsed = parseCSV(text); } catch (err) { notify('Could not parse CSV: ' + err.message, 'error'); return; }

        // Discipline guard — the shared engine can only score what the current page is set up for.
        if (parsed.meta.discipline && parsed.meta.discipline !== D.name && parsed.meta.discipline !== D.code) {
            notify(`This CSV is from "${parsed.meta.discipline}". Open that discipline's page and import there.`, 'error');
            return;
        }

        // Fixed disciplines: the CSV's stand structure must line up with the discipline's fixed layout.
        // The CSV's format (DTL variants) decides the layout it's checked against; the live round's
        // format is restored once the imported stands are built.
        const liveVariant = state.variant;
        const importVariant = VARIANTS && VARIANTS.some(v => v.id === parsed.meta.variant) && parsed.meta.variant !== VARIANTS[0].id ? parsed.meta.variant : null;
        if (importVariant) state.variant = importVariant; else delete state.variant;
        const restoreVariant = () => { if (liveVariant) state.variant = liveVariant; else delete state.variant; };
        if (D.fixedStands) {
            const ok = (EXTENDABLE ? parsed.stands.length >= D.fixedStands.length && parsed.stands.length <= MAX_EXTENDED : parsed.stands.length === D.fixedStands.length)
                && parsed.stands.every((s, idx) => {
                    const fixed = fixedTemplate(idx);
                    const isMigratedOptionStand = OPTION
                        && OPTION.migrateFromStandId === fixed.id
                        && s.targets === fixed.targets + 1;
                    return s.targets === fixed.targets || isMigratedOptionStand;
                });
            if (!ok) { restoreVariant(); notify(`Stand structure doesn't match ${D.name}'s fixed layout — import cancelled.`, 'error'); return; }
        }

        const importedState = makeDefaultState();
        importedState.date = parseDateField(parsed.meta.date) || importedState.date;
        importedState.ground = parsed.meta.ground || '';
        importedState.event = parsed.meta.event || '';
        if (parsed.meta.weather && Array.isArray(parsed.meta.weather.entries) && parsed.meta.weather.entries.length) importedState.weather = parsed.meta.weather;
        if (HAS_STAND_DESCRIPTIONS && HAS_PRESENTATION_MAP && (parsed.meta.coursePresentationText || '').trim()) importedState.coursePresentationText = parsed.meta.coursePresentationText;
        // Rebuild stands using imported target/extraClay/description + labels from D.fixedStands if it exists
        importedState.stands = parsed.stands.map((s, idx) => {
            const fixed = fixedTemplate(idx);
            return {
                id: s.id,
                targets: fixed?.targets ?? s.targets,
                extraClay: fixed ? !!fixed.extraClay : !!s.extraClay,
                ...(!fixed && s.simPairs ? { simPairs: true } : {}),
                ...(!fixed && HAS_STAND_DESCRIPTIONS && s.presentationText ? { presentationText: s.presentationText } : {}),
                description: HAS_STAND_DESCRIPTIONS ? (s.description || '') : '',
                ...(s.presentationCount ? { presentationCount: s.presentationCount } : {}),
                clayMeta: normalizeClayMeta(s.clayMeta, presentationCountForStand({ ...(fixed || s), ...(s.presentationCount ? { presentationCount: s.presentationCount } : {}), extraClay: fixed ? !!fixed.extraClay : !!s.extraClay })),
                ...(fixed?.labels ? { labels: fixed.labels } : {}),
            };
        });
        if (importVariant) importedState.variant = importVariant;
        restoreVariant();
        // Fresh shooter ids so they don't collide with any existing round's ids
        importedState.shooters = parsed.shooters.map((sh, idx) => ({
            id: Date.now() + idx,
            name: sh.name,
            cpsa: sh.cpsa,
            class: sh.class || 'U',
        }));
        // Reconstruct hits: prefer the Details block when present, otherwise pack N hits
        // then (total - N) misses so per-stand totals and the leaderboard match.
        importedState.hits = {};
        importedState.optionHits = {};
        importedState.shooters.forEach((sh, shIdx) => {
            importedState.hits[sh.id] = {};
            const srcName = parsed.shooters[shIdx].name;
            importedState.stands.forEach((st, stIdx) => {
                const total = standTargets(st);
                const detail = parsed.details[srcName]?.[st.id];
                let arr;
                if (detail) {
                    arr = detail.split('').slice(0, total).map(c => c === 'H' || c === '2' ? true : c === 'M' ? false : null);
                    while (arr.length < total) arr.push(null);
                    if (barrelPointsOn()) detail.split('').slice(0, total).forEach((c, k) => {
                        if (c !== '2') return;
                        const sb = importedState.secondBarrel || (importedState.secondBarrel = {});
                        ((sb[sh.id] || (sb[sh.id] = {}))[st.id] || (sb[sh.id][st.id] = [])).push(k);
                    });
                } else {
                    const hitCount = Math.min(parsed.totals[srcName]?.[stIdx] || 0, total);
                    arr = Array.from({ length: total }, (_, k) => k < hitCount ? true : false);
                }
                importedState.hits[sh.id][st.id] = arr;
            });
            if (OPTION) {
                const opt = parsed.optionDetails?.[srcName];
                if (opt && opt.hit !== null && opt.hit !== undefined) {
                    importedState.optionHits[sh.id] = opt;
                } else if (OPTION.migrateFromStandId) {
                    const detail = parsed.details[srcName]?.[OPTION.migrateFromStandId];
                    const migratedShot = detail?.[OPTION.migrateFromIndex];
                    if (migratedShot === 'H' || migratedShot === 'M') {
                        importedState.optionHits[sh.id] = {
                            standId: OPTION.fallbackStandId,
                            hit: migratedShot === 'H'
                        };
                    } else {
                        const standIdx = parsed.stands.findIndex(st => st.id === OPTION.migrateFromStandId);
                        const legacyHits = parsed.totals[srcName]?.[standIdx];
                        const fixedTotal = fixedTemplate(standIdx)?.targets;
                        if (Number.isFinite(legacyHits) && Number.isFinite(fixedTotal) && legacyHits > fixedTotal) {
                            importedState.optionHits[sh.id] = {
                                standId: OPTION.fallbackStandId,
                                hit: true
                            };
                        }
                    }
                }
            }
        });
        const currentState = state;
        state = importedState;
        normalizeState();
        state = currentState;

        // Legacy CSVs (no `Details` block) can't tell us the real per-shot order —
        // we can only pack `hitCount` H's at the front and the remaining misses after.
        // Warn before proceeding so the user knows a subsequent re-export will show
        // that same "all hits then all misses" pattern rather than the true sequence.
        const hasDetails = Object.keys(parsed.details).length > 0;
        if (!hasDetails) {
            if (!confirm(
                'This CSV has no per-target Details block, so the exact hit/miss order can\'t be recovered.\n\n' +
                'Per-stand totals will be preserved, but hits will be packed at the start of each stand and misses at the end. ' +
                'A subsequent CSV export will show that same order.\n\n' +
                'Import anyway?'
            )) return;
        }

        const importKey = roundKey(importedState);
        const store = readHistory();
        if (!isNamedRound(importedState)) {
            notify('Import needs at least a Ground or Event so the round has an identity — import cancelled.', 'error');
            return;
        }
        if (store[importKey] && !confirm('A round already exists in history for this date/ground/event. Overwrite it?')) return;

        store[importKey] = { ...importedState, _roundKey: importKey, _updatedAt: Date.now() };
        writeHistory(store);
        renderHistory();

        if (confirm(`Imported "${importedState.ground || importedState.event}". Load it as the current round now?`)) {
            window.loadRound(importKey);
        } else {
            notify('Import saved to round history.', 'success');
        }
    };

    // ---- Scorecard photo import (import.html) ----
    // The import page leaves a reviewed transcription in localStorage and opens this
    // discipline's page; here it becomes a round in history and is opened.
    // Payload: { discipline, ground, event, date, standClays: [n per stand], shooters: [{ name, cpsa,
    //   class, gun, cartridges, stands: [[true|false|null, ...] per stand] }] }
    const PENDING_IMPORT_KEY = 'clayscorer:pending-import';
    function applyPendingImport() {
        let p = null;
        try { p = JSON.parse(localStorage.getItem(PENDING_IMPORT_KEY) || 'null'); } catch (e) {}
        if (!p || p.discipline !== D.id) return;
        try { localStorage.removeItem(PENDING_IMPORT_KEY); } catch (e) {}
        if (p.into) return applyImportIntoCurrent(p);
        const st = makeDefaultState();
        st.ground = String(p.ground || '').trim();
        st.event = String(p.event || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(p.date || '')) st.date = p.date;
        if (!isNamedRound(st)) { notify('Scorecard import needs a ground or event name.', 'error'); return; }
        if (!D.fixedStands) {
            // English Sporting: one stand per card stand; odd counts mean pairs plus a +1 single.
            const opts = D.targetOptions || [4, 6, 8, 10, 12];
            const minT = Math.min(...opts), maxT = Math.max(...opts);
            st.stands = (p.standClays || []).slice(0, MAX_STANDS).map((n, i) => {
                const extraClay = n % 2 === 1;
                const targets = Math.max(minT, Math.min(maxT, extraClay ? n - 1 : n));
                return { id: i + 1, targets, extraClay, description: '', clayMeta: normalizeClayMeta([], 2 + (extraClay ? 1 : 0)) };
            });
            if (!st.stands.length) st.stands = makeDefaultState().stands;
        }
        const baseId = Date.now();
        st.shooters = (p.shooters || []).slice(0, MAX_SHOOTERS).map((sh, i) => {
            const out = { id: baseId + i, name: String(sh.name || `Shooter ${i + 1}`).slice(0, 40), cpsa: sh.cpsa || '', class: sh.class || 'U' };
            if (sh.gun) out.gun = sh.gun;
            if (sh.cartridges) out.cartridges = sh.cartridges;
            return out;
        });
        if (!st.shooters.length) { notify('No scorecards to import.', 'error'); return; }
        st.hits = {};
        st.optionHits = {};
        st.shooters.forEach((sh, i) => {
            const src = p.shooters[i].stands || [];
            st.hits[sh.id] = {};
            st.stands.forEach((stand, si) => {
                const total = standTargets(stand);
                const marks = Array.isArray(src[si]) ? src[si] : [];
                st.hits[sh.id][stand.id] = Array.from({ length: total }, (_, k) => (marks[k] === true || marks[k] === false ? marks[k] : null));
                // Skeet: a mark beyond a station's targets is the option target shot there.
                if (OPTION && marks.length > total && !st.optionHits[sh.id]) {
                    const extra = marks.slice(total).find(m => m === true || m === false);
                    if (extra !== undefined) st.optionHits[sh.id] = { standId: stand.id, hit: extra };
                }
            });
        });
        const current = state;
        state = st;
        normalizeState();
        state = current;
        const key = roundKey(st);
        const store = readHistory();
        if (store[key] && !confirm(`A round for ${st.ground || st.event} on ${getUKDate(st.date)} is already in history. Replace it with the imported scorecards?`)) return;
        store[key] = { ...st, _roundKey: key, _updatedAt: Date.now() };
        writeHistory(store);
        window.loadRound(key);
        notify(`Imported ${st.shooters.length} scorecard${st.shooters.length === 1 ? '' : 's'}. Check the scores, then carry on as normal.`, 'success');
    }

    // Scorecards imported into the open round (import.html?into=1). Only while it has no scores:
    // ground/date/event, notes, weather and clay presentations stay; cards matched to the round's
    // shooters keep that shooter (id, details, stand assignments); English Sporting stands take
    // their clay counts from the cards (stands not on the cards are left as they are).
    function applyImportIntoCurrent(p) {
        if (roundKey(state) !== p.into.key) { notify('The open round changed since the photos were read, so nothing was imported. Try again from this round.', 'error'); return; }
        if (state.isLocked) { notify('This round is locked. Unlock it, then import the scorecards again.', 'error'); return; }
        if (state.shooters.some(sh => shooterHasScores(sh.id))) { notify('This round already has scores, so the scorecards weren’t added.', 'error'); return; }
        if (!D.fixedStands) {
            const opts = D.targetOptions || [4, 6, 8, 10, 12];
            const minT = Math.min(...opts), maxT = Math.max(...opts);
            (p.standClays || []).slice(0, MAX_STANDS).forEach((n, i) => {
                if (!n) return;
                const extraClay = n % 2 === 1;
                const targets = Math.max(minT, Math.min(maxT, extraClay ? n - 1 : n));
                let stand = state.stands[i];
                if (!stand) {
                    stand = { id: Math.max(0, ...state.stands.map(x => x.id)) + 1, targets, extraClay, description: '', clayMeta: [] };
                    state.stands.push(stand);
                }
                stand.targets = targets;
                stand.extraClay = extraClay;
                stand.clayMeta = normalizeClayMeta(stand.clayMeta, presentationCountForStand(stand));
            });
        }
        const baseId = Date.now();
        const byId = new Map(state.shooters.map(sh => [String(sh.id), sh]));
        const used = new Set();
        const entries = (p.shooters || []).slice(0, MAX_SHOOTERS).map((sh, i) => {
            const existing = sh.roundShooterId != null ? byId.get(String(sh.roundShooterId)) : null;
            if (existing && !used.has(existing)) { used.add(existing); return { shooter: existing, stands: sh.stands }; }
            const out = { id: baseId + i, name: String(sh.name || `Shooter ${i + 1}`).slice(0, 40), cpsa: sh.cpsa || '', class: sh.class || 'U' };
            if (sh.gun) out.gun = sh.gun;
            if (sh.cartridges) out.cartridges = sh.cartridges;
            return { shooter: out, stands: sh.stands };
        });
        if (!entries.length) { notify('No scorecards to import.', 'error'); return; }
        // Named shooters in the round without a card stay (no scores); untouched placeholders go.
        state.shooters.forEach(sh => {
            if (used.has(sh) || entries.length >= MAX_SHOOTERS) return;
            if (/^Shooter \d+$/.test(sh.name || '') && !sh.cpsa && !sh.gun && !sh.cartridges) return;
            entries.push({ shooter: sh, stands: [] });
        });
        history = null;
        state.shooters = entries.map(e => e.shooter);
        state.hits = {};
        state.optionHits = {};
        entries.forEach(({ shooter, stands: src }) => {
            state.hits[shooter.id] = {};
            state.stands.forEach((stand, si) => {
                const total = standTargets(stand);
                const marks = Array.isArray(src?.[si]) ? src[si] : [];
                state.hits[shooter.id][stand.id] = Array.from({ length: total }, (_, k) => (marks[k] === true || marks[k] === false ? marks[k] : null));
                if (OPTION && marks.length > total && !state.optionHits[shooter.id]) {
                    const extra = marks.slice(total).find(m => m === true || m === false);
                    if (extra !== undefined) state.optionHits[shooter.id] = { standId: stand.id, hit: extra };
                }
            });
        });
        state.activeIdx = 0;
        normalizeState();
        render(); save();
        const added = entries.filter(e => e.stands.length).length;
        notify(`Added ${added} scorecard${added === 1 ? '' : 's'} to this round. Check the scores, then carry on as normal.`, 'success');
    }

    function generateExportGrid(tid) {
        const grid = document.getElementById(tid);
        grid.innerHTML = '';
        const isShare = tid === 'cap-grid';
        const rowH = isShare ? '45px' : '30px';
        const headH = isShare ? '40px' : '25px';
        const pairH = isShare ? '25px' : '18px';
        const abbr = ROUND_LABEL.slice(0, 3).toUpperCase();
        // Big rounds (ESP allows up to 40 stands): headers drop "STA" and pairs show just their
        // number, so the narrow columns stay readable.
        const many = state.stands.length > 20;
        const hitBg = '#4ade80';
        const missBg = '#f87171';
        const markStyle = isShare ? 'font-weight:900;' : 'font-weight:400; color:#334155;';
        const blockBorder = '1pt solid black';
        const standHeaderBorder = `border-left:${blockBorder} !important; border-right:${blockBorder} !important;`;
        const standEdgeBorder = (idx, count) => [
            idx === 0 ? `border-left:${blockBorder} !important;` : '',
            idx === count - 1 ? `border-right:${blockBorder} !important;` : ''
        ].filter(Boolean).join(' ');
        const shooterBorder = `border-top:${blockBorder} !important;`;
        const shooterBottomBorder = `border-bottom:${blockBorder} !important;`;
        const headerBottomBorder = `border-bottom:${blockBorder} !important;`;
        const markCellStyle = `${markStyle} line-height:1;${isShare ? ` height:${rowH}; min-height:${rowH};` : ''}`;
        const optionMarkStyle = `${markStyle} line-height:1;${isShare ? ' min-height:90px;' : ''}`;
        const markCell = (mark) => isShare
            ? `<div style="position:relative; width:100%; height:${rowH};"><div style="position:absolute; left:0; right:0; top:50%; transform:translateY(-58%); text-align:center; ${markStyle} line-height:1;">${mark}</div></div>`
            : `<div class="cell-center" style="${markCellStyle}">${mark}</div>`;
        const optionCell = (mark, stand) => isShare
            ? `<div style="position:relative; width:100%; height:90px;"><div style="position:absolute; left:0; right:0; top:50%; transform:translateY(-58%); text-align:center; ${markStyle} line-height:1;"><div>${mark}</div><div style="font-size:7pt; font-weight:normal; margin-top:2px;">${stand}</div></div></div>`
            : `<div class="cell-center" style="flex-direction:column; ${optionMarkStyle}"><span>${mark}</span><span style="font-size:7pt; font-weight:normal;">${stand}</span></div>`;

        // Column widths: a narrow name column, fixed option/total columns, and the rest split
        // evenly between stands (each stand's pair columns share that stand's slice), so a
        // 2-pair stand is as wide as a 6-pair one. table-layout:fixed honours the colgroup.
        const NAME_PCT = 11, OPT_PCT = OPTION ? 5 : 0, TOTAL_PCT = 5;
        const standPct = (100 - NAME_PCT - OPT_PCT - TOTAL_PCT) / Math.max(1, state.stands.length);
        let cols = `<colgroup><col style="width:${NAME_PCT}%">`;
        state.stands.forEach(st => {
            const pairCount = Math.ceil(standTargets(st) / 2);
            for (let p = 0; p < pairCount; p++) cols += `<col style="width:${(standPct / pairCount).toFixed(4)}%">`;
        });
        if (OPTION) cols += `<col style="width:${OPT_PCT}%">`;
        cols += `<col style="width:${TOTAL_PCT}%"></colgroup>`;

        let h = `${cols}<tr style="background:#f0f0f0"><th style="vertical-align:middle; border-right:${blockBorder} !important; ${headerBottomBorder}" rowspan="2"><div class="cell-center">NAME</div></th>`;
        state.stands.forEach(st => {
            const total = standTargets(st);
            const pairCount = Math.ceil(total / 2);
            h += `<th colspan="${pairCount}" style="vertical-align:middle; height:${headH}; ${standHeaderBorder}"><div style="display:flex; flex-direction:column; align-items:center; justify-content:center; padding:2px 0;"><div style="font-weight:900;">${many ? '' : `${abbr} `}${standName(st)}${st.extraClay ? '+1' : ''}</div>${st.simPairs ? `<div style="font-size:0.75em; font-weight:700;">SIM</div>` : ''}</div></th>`;
        });
        if (OPTION) {
            h += `<th style="vertical-align:middle; border-left:${blockBorder} !important; border-right:${blockBorder} !important; ${headerBottomBorder}" rowspan="2"><div class="cell-center">${escapeHtml(OPTION.label || 'OPT')}</div></th>`;
        }
        h += `<th style="vertical-align:middle; border-left:${blockBorder} !important; ${headerBottomBorder}" rowspan="2"><div class="cell-center">TOTAL</div></th></tr><tr>`;
        state.stands.forEach(st => {
            const total = standTargets(st);
            const pairCount = Math.ceil(total / 2);
            for (let p = 1; p <= pairCount; p++) {
                h += `<th style="font-size:6pt; height:${pairH}; background:#fafafa; vertical-align:middle; ${standEdgeBorder(p - 1, pairCount)} ${headerBottomBorder}"><div class="cell-center">${many ? p : `P${p}`}</div></th>`;
            }
        });
        grid.innerHTML = h + '</tr>';

        // Multi-word names go one word per line so the narrow name column stays readable.
        const nameLines = (name) => String(name || '').trim().split(/\s+/).map(escapeHtml).join('<br>');
        shootersByTotal().map(s => ({ ...s, t: getShooterTotal(s.id) })).forEach(s => {
            let r1 = `<tr><td style="text-align:left; padding:2px 4px; vertical-align:middle; white-space:normal; word-break:break-word; line-height:1.15; border-right:${blockBorder} !important; ${shooterBorder} ${shooterBottomBorder}" rowspan="2"><strong>${nameLines(s.name)}</strong></td>`;
            let r2 = `<tr>`;
            state.stands.forEach(st => {
                const total = standTargets(st);
                const pairCount = Math.ceil(total / 2);
                const hits = state.hits[s.id]?.[st.id] || Array(total).fill(null);
                for (let i = 0; i < pairCount * 2; i += 2) {
                    const edgeStyle = standEdgeBorder(i / 2, pairCount);
                    const d = (idx) => {
                        if (idx >= total) return { m: '', bg: 'transparent' };
                        // Colour only: green = hit, red = miss.
                        if (hits[idx] === true && barrelPointsOn() && isSecondBarrel(s.id, st.id, idx)) return { m: '2', bg: '#bbf7d0' };
                        if (hits[idx] === true) return { m: '', bg: hitBg };
                        if (hits[idx] === false) return { m: '', bg: missBg };
                        return { m: '', bg: 'transparent' };
                    };
                    const b1 = d(i), b2 = d(i + 1);
                    r1 += `<td style="background:${b1.bg}; height:${rowH}; vertical-align:middle; ${edgeStyle} ${shooterBorder}">${markCell(b1.m)}</td>`;
                    r2 += `<td style="background:${b2.bg}; height:${rowH}; vertical-align:middle; ${edgeStyle} ${shooterBottomBorder}">${markCell(b2.m)}</td>`;
                }
            });
            if (OPTION) {
                const opt = state.optionHits?.[s.id];
                const optMark = '';
                const optBg = opt?.hit === true ? hitBg : opt?.hit === false ? missBg : 'transparent';
                const optStand = opt?.standId ? `${abbr} ${opt.standId}` : '';
                r1 += `<td style="background:${optBg}; vertical-align:middle; border-left:${blockBorder} !important; border-right:${blockBorder} !important; ${shooterBorder} ${shooterBottomBorder}" rowspan="2">${optionCell(optMark, optStand)}</td>`;
            }
            r1 += `<td style="font-weight:bold; font-size:16pt; vertical-align:middle; background:#fafafa; border-left:${blockBorder} !important; ${shooterBorder} ${shooterBottomBorder}" rowspan="2"><div class="cell-center" style="flex-direction:column;"><span>${s.t}</span>${barrelPointsOn() ? `<span style="font-size:9pt; font-weight:700;">${getShooterPoints(s.id)} pts</span>` : ''}</div></td></tr>`;
            grid.innerHTML += r1 + r2 + '</tr>';
        });
    }

    // Clay presentation descriptions for the PDF/PNG, on their own page: the PDF starts a
    // new printed page, the PNG export renders a second image. Same ground/date header as
    // the scorecard, one block per stand that has any, one bullet per described clay.
    // Empty string when nothing is described (so no blank page / extra image).
    function exportPresentationsHtml(isShare) {
        if (!HAS_STAND_DESCRIPTIONS) return '';
        // STR/CSP: one course-wide list, then each stand's menu.
        const blocks = HAS_PRESENTATION_MAP
            ? [{ title: 'Course', text: (state.coursePresentationText || '').trim(), lines: standPresentationLines(courseStandView()) },
               { title: `${PHYSICAL_STAND_LABEL} menus`, lines: physicalStands().filter(x => standMenuText(x)).map(x => `${PHYSICAL_STAND_LABEL} ${x.id}: ${standMenuText(x)}`) }]
                .filter(b => b.lines.length || b.text)
            : state.stands
                .map(st => ({ title: `${ROUND_LABEL} ${st.id}${st.extraClay ? ' (+1)' : ''}${st.simPairs ? ' · sim pairs' : ''}`, text: (st.presentationText || '').trim(), lines: standPresentationLines(st) }))
                .filter(b => b.lines.length || b.text);
        if (!blocks.length) return '';
        const ground = escapeHtml(state.ground || 'N/A');
        const date = escapeHtml(yyyymmdd(state.date) || 'N/A');
        const title = `${escapeHtml(disciplineTitle())} Presentations`;
        const event = (state.event || '').trim() ? escapeHtml(state.event) : '';
        const header = isShare
            ? `<div style="border-bottom: 2pt solid black; padding: 10px 0; display: flex; justify-content: space-between; font-size: 14pt;">
                    <div><strong>GROUND:</strong> ${ground}</div>
                    <div style="text-align:center; text-transform: uppercase;"><strong>${title}</strong></div>
                    <div><strong>DATE:</strong> ${date}</div>
                </div>
                ${event ? `<div style="text-align:center; font-size: 12pt; font-weight: bold; font-style: italic; padding: 6px 0 10px; border-bottom: 1pt solid #ccc;"><strong>EVENT:</strong> ${event}</div>` : ''}`
            : `<div class="print-header">
                    <div><strong>GROUND:</strong> ${ground}</div>
                    <div style="text-align:center; text-transform: uppercase;"><strong>${title}</strong></div>
                    <div style="text-align:right"><strong>DATE:</strong> ${date}</div>
                </div>
                ${event ? `<div class="print-event"><strong>EVENT:</strong> ${event}</div>` : ''}`;
        const size = isShare ? '12pt' : '8.5pt';
        const list = blocks.map(({ title: blockTitle, text, lines }) => `<div style="margin-bottom:${isShare ? '14px' : '5pt'}; page-break-inside:avoid; break-inside:avoid;">
                <div style="font-weight:bold; font-size:${isShare ? '13pt' : '9.5pt'};">${escapeHtml(blockTitle)}</div>
                ${text ? `<div style="margin:${isShare ? '3px' : '1pt'} 0 0; font-style:italic; white-space:pre-wrap;">${escapeHtml(text)}</div>` : ''}
                ${lines.length ? `<ul style="margin:${isShare ? '3px' : '1pt'} 0 0; padding-left:${isShare ? '28px' : '14pt'}; list-style:disc;">
                    ${lines.map(l => `<li style="margin:${isShare ? '2px' : '0.5pt'} 0;">${escapeHtml(l)}</li>`).join('')}
                </ul>` : ''}
            </div>`).join('');
        return `<div style="${isShare ? '' : 'break-before:page; page-break-before:always;'}">
            ${header}
            <div style="margin-top:${isShare ? '20px' : '8pt'}; font-size:${size}; line-height:${isShare ? 1.4 : 1.3};">${list}</div>
        </div>`;
    }

    function fillPrintView() {
        document.getElementById('p-ground').innerText = state.ground || 'N/A';
        document.getElementById('p-date').innerText = yyyymmdd(state.date) || 'N/A';
        document.getElementById('p-event').innerText = state.event || '';
        const evRow = document.getElementById('p-event-row');
        if (evRow) evRow.style.display = (state.event || '').trim() ? '' : 'none';
        document.getElementById('p-notes').innerText = state.notes || '';
        const wxText = window.ClayWeather ? ClayWeather.summary(state.weather) : '';
        document.getElementById('p-weather').innerText = wxText;
        document.getElementById('p-weather-row').style.display = wxText ? '' : 'none';
        document.getElementById('p-discipline').innerText = disciplineTitle();
        generateExportGrid('p-grid');
        document.getElementById('p-presentations').innerHTML = exportPresentationsHtml(false);
    }

    // Only one print mode at a time: afterprint (which normally clears them) isn't reliable everywhere.
    const clearPrintModes = () => document.body.classList.remove('print-images', 'print-deck');

    window.exportToPDF = () => {
        clearPrintModes();
        fillPrintView();
        // The browser derives the print dialog's suggested filename from document.title.
        // Swap it, print, then restore on the afterprint event so the tab title stays clean.
        const prevTitle = document.title;
        document.title = filenameStem();
        const restore = () => { document.title = prevTitle; window.removeEventListener('afterprint', restore); };
        window.addEventListener('afterprint', restore);
        window.print();
    };

    // Renders an off-screen container to a PNG blob. html2canvas needs the element laid out
    // on-screen, so it is briefly pinned at 0,0 behind the page, then parked off-screen again.
    async function captureToBlob(container) {
        container.style.position = 'fixed'; container.style.left = '0'; container.style.top = '0'; container.style.zIndex = '-1';
        try {
            const canvas = await html2canvas(container, { scale: 3, backgroundColor: '#ffffff', useCORS: true });
            return await new Promise(resolve => canvas.toBlob(resolve));
        } finally {
            container.style.position = 'absolute'; container.style.left = '-9999px';
        }
    }

    // Builds the scorecard PNG (and, when any clay is described, a second presentations PNG)
    // as File objects. Shared by "Share scorecard image" and the in-app "Show scorecard" viewer.
    async function buildScorecardImages() {
        const container = document.getElementById('capture-container');
        document.getElementById('cap-ground').innerText = state.ground || 'N/A';
        document.getElementById('cap-date').innerText = yyyymmdd(state.date) || 'N/A';
        document.getElementById('cap-event').innerText = state.event || '';
        const capEv = document.getElementById('cap-event-row');
        if (capEv) capEv.style.display = (state.event || '').trim() ? '' : 'none';
        document.getElementById('cap-discipline').innerText = disciplineTitle();
        generateExportGrid('cap-grid');
        const presContainer = document.getElementById('capture-presentations');
        const presHtml = exportPresentationsHtml(true);
        presContainer.innerHTML = presHtml;
        const stem = filenameStem();
        const files = [];
        const scoreBlob = await captureToBlob(container);
        if (scoreBlob) files.push(new File([scoreBlob], `${stem}.png`, { type: 'image/png' }));
        if (presHtml) {
            const presBlob = await captureToBlob(presContainer);
            if (presBlob) files.push(new File([presBlob], `${stem}_presentations.png`, { type: 'image/png' }));
        }
        return files;
    }

    // Native share sheet where files can be shared (phones), otherwise one download per file.
    async function shareOrDownload(files) {
        if (!files.length) return;
        if (navigator.share && navigator.canShare && navigator.canShare({ files })) {
            try { await navigator.share({ files, title: `${disciplineTitle()} Squad Leaderboard` }); }
            catch (e) { if (e.name !== 'AbortError') throw e; }
            return;
        }
        await downloadFiles(files);
    }

    // Save straight to the computer: one download per file (the viewers' Save button).
    async function downloadFiles(files) {
        for (const file of files) {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(file);
            a.download = file.name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 10000);
            // Some browsers drop back-to-back downloads; give each its own tick.
            await new Promise(res => setTimeout(res, 300));
        }
    }

    window.shareAsImage = async () => {
        try { await shareOrDownload(await buildScorecardImages()); }
        catch (e) { console.error(e); notify('Could not create the scorecard image.', 'error'); }
    };

    // ---- Minimal PDF writer: one full-page JPEG per page (used for sharing PDFs) ----
    // Pages are canvases; each becomes a DCT-encoded image XObject stretched over a page of
    // wPt × hPt points. Plain ASCII structure, byte offsets tracked for the xref table.
    async function pdfFromCanvases(canvases, wPt, hPt, quality = 0.88) {
        const enc = new TextEncoder();
        const chunks = [];
        const offsets = [];
        let size = 0;
        const push = (part) => { const b = typeof part === 'string' ? enc.encode(part) : part; chunks.push(b); size += b.length; };
        const obj = (n, body) => { offsets[n] = size; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };
        const jpegs = [];
        for (const c of canvases) {
            const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', quality));
            jpegs.push({ bytes: new Uint8Array(await blob.arrayBuffer()), w: c.width, h: c.height });
        }
        const n = jpegs.length;
        const pageNum = (i) => 3 + i * 3;           // page, contents, image objects per page
        push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
        obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
        obj(2, () => push(`<< /Type /Pages /Count ${n} /Kids [${jpegs.map((_, i) => `${pageNum(i)} 0 R`).join(' ')}] >>`));
        jpegs.forEach((img, i) => {
            const p = pageNum(i);
            const content = `q ${wPt.toFixed(2)} 0 0 ${hPt.toFixed(2)} 0 0 cm /Im0 Do Q`;
            obj(p, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt.toFixed(2)} ${hPt.toFixed(2)}] /Resources << /XObject << /Im0 ${p + 2} 0 R >> >> /Contents ${p + 1} 0 R >>`));
            obj(p + 1, () => { push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`); });
            obj(p + 2, () => {
                push(`<< /Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`);
                push(img.bytes);
                push('\nendstream');
            });
        });
        const total = 3 + n * 3;
        const xref = size;
        push(`xref\n0 ${total}\n0000000000 65535 f \n`);
        for (let i = 1; i < total; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
        push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
        return new Blob(chunks, { type: 'application/pdf' });
    }
    const A4_LANDSCAPE_PT = [841.89, 595.28];
    const A4_LANDSCAPE_PX = [1123, 794];       // at 96 dpi

    // ---- The Print/PDF scorecard rendered as A4-landscape page images ----
    // Clones the filled #print-view into off-screen pages styled like the print stylesheet
    // (.print-sim mirrors the @media print rules), paginating the presentations list by stand
    // block so nothing is cut in half.
    async function buildPdfPages() {
        fillPrintView();
        const [PW, PH] = A4_LANDSCAPE_PX;
        const host = document.createElement('div');
        host.style.cssText = 'position:absolute; left:-9999px; top:0;';
        document.body.appendChild(host);
        const newPage = () => {
            const pg = document.createElement('div');
            pg.className = 'print-sim';
            pg.style.cssText = `width:${PW}px; height:${PH}px; box-sizing:border-box; padding:19px; background:#fff; overflow:hidden;`;
            host.appendChild(pg);
            return pg;
        };
        const stripIds = (el) => { el.removeAttribute('id'); el.querySelectorAll('[id]').forEach(e => e.removeAttribute('id')); return el; };
        try {
            const pv = document.getElementById('print-view');
            // Page 1: the scorecard
            const p1 = newPage();
            Array.from(pv.children).forEach(ch => { if (ch.id !== 'p-presentations') p1.appendChild(stripIds(ch.cloneNode(true))); });
            const pages = [p1];
            // Presentations pages
            const pres = document.getElementById('p-presentations').firstElementChild;
            if (pres) {
                const parts = Array.from(pres.children);
                const header = parts.filter(el => el.classList.contains('print-header') || el.classList.contains('print-event'));
                const list = parts.find(el => !header.includes(el) && el.children.length && el.querySelector('ul'));
                const blocks = list ? Array.from(list.children) : [];
                let pg = null, listEl = null;
                const start = () => {
                    pg = newPage(); pages.push(pg);
                    header.forEach(h => pg.appendChild(h.cloneNode(true)));
                    listEl = list.cloneNode(false); pg.appendChild(listEl);
                };
                start();
                blocks.forEach(b => {
                    const el = b.cloneNode(true);
                    listEl.appendChild(el);
                    if (pg.scrollHeight > PH && listEl.children.length > 1) { el.remove(); start(); listEl.appendChild(el); }
                });
            }
            const canvases = [];
            for (const pg of pages) {
                host.style.position = 'fixed'; host.style.left = '0'; host.style.zIndex = '-1';
                pages.forEach(x => { x.style.display = x === pg ? 'block' : 'none'; });
                canvases.push(await html2canvas(pg, { scale: 2, backgroundColor: '#ffffff', useCORS: true, width: PW, height: PH }));
            }
            return canvases;
        } finally {
            host.remove();
        }
    }

    // ---- In-app viewer shared by Show scorecard and Show PDF: page images + Share / Print ----
    let viewer = null;   // { kind, files, urls, canvases }
    const canvasUrl = (c) => new Promise(res => c.toBlob(b => res(URL.createObjectURL(b)), 'image/png'));

    async function openViewer(kind) {
        const el = document.getElementById('scorecard-viewer');
        const body = document.getElementById('scorecard-viewer-body');
        const isPdf = kind === 'pdf';
        document.getElementById('doc-viewer-title').innerHTML = `${isPdf ? 'PDF' : 'Scorecard'} <span class="font-normal text-slate-400">· tap ${isPdf ? 'a page' : 'an image'} to zoom</span>`;
        el.classList.remove('hidden');
        el.classList.add('flex');
        document.body.style.overflow = 'hidden';
        body.innerHTML = `<div class="m-auto text-sm font-semibold text-slate-200 flex items-center gap-2"><i data-lucide="loader" class="w-4 h-4 animate-spin"></i> Creating ${isPdf ? 'PDF' : 'scorecard'}…</div>`;
        if (window.lucide) lucide.createIcons();
        closeViewerResources();
        viewer = { kind, files: [], urls: [], canvases: [] };
        const mine = viewer;
        let captions;
        try {
            if (isPdf) {
                mine.canvases = await buildPdfPages();
                mine.urls = await Promise.all(mine.canvases.map(canvasUrl));
                captions = mine.canvases.map((_, i) => `Page ${i + 1} of ${mine.canvases.length}`);
            } else {
                mine.files = await buildScorecardImages();
                mine.urls = mine.files.map(f => URL.createObjectURL(f));
                captions = mine.files.map((_, i) => (i === 0 ? 'Scorecard' : 'Presentations'));
            }
        } catch (e) {
            console.error(e);
            body.innerHTML = `<div class="m-auto text-sm font-semibold text-red-200">Could not create the ${isPdf ? 'PDF' : 'scorecard'}.</div>`;
            return;
        }
        if (viewer !== mine || el.classList.contains('hidden')) return;   // closed or replaced while rendering
        body.innerHTML = mine.urls.map((url, i) => `<figure class="space-y-1">
            <figcaption class="text-[11px] font-bold uppercase tracking-wider text-slate-300">${captions[i]}</figcaption>
            <div class="overflow-x-auto rounded-lg bg-white shadow-lg">
                <img src="${url}" alt="${escapeHtml(captions[i])}" onclick="this.classList.toggle('max-w-none'); this.classList.toggle('w-[250%]')" class="block w-full h-auto cursor-zoom-in">
            </div>
        </figure>`).join('');
    }

    function closeViewerResources() {
        if (viewer) viewer.urls.forEach(u => URL.revokeObjectURL(u));
        viewer = null;
    }

    // Scoring is portrait-only on phones; the scorecard/PDF viewers and the Presentation may turn.
    // iOS can't lock the screen, so a landscape phone gets the #rotate-block cover (CSS in scorer.css,
    // which also lifts it while a viewer is open). Where the browser allows it (Android, installed app),
    // the orientation is also locked to portrait and unlocked while a viewer is open.
    function setupPortraitScoring() {
        const cover = document.createElement('div');
        cover.id = 'rotate-block';
        cover.className = 'no-print';
        cover.setAttribute('role', 'alert');
        cover.innerHTML = `<div><i data-lucide="smartphone" class="w-14 h-14 mx-auto mb-4"></i>
            <p class="text-lg font-bold">Turn your phone upright</p>
            <p class="text-sm mt-1 opacity-80">Scoring works in portrait. The scorecard, PDF and presentation views can be turned.</p></div>`;
        document.body.appendChild(cover);
        const so = screen.orientation;
        if (!so || typeof so.lock !== 'function' || !matchMedia('(pointer: coarse)').matches) return;
        const viewing = () => !!document.querySelector('#deck-viewer, #deck-picker, #scorecard-viewer:not(.hidden)');
        let locked = null;
        const sync = () => {
            const want = !viewing();
            if (want === locked) return;
            locked = want;
            if (want) so.lock('portrait').catch(() => { locked = null; });
            else try { so.unlock(); } catch (e) {}
        };
        new MutationObserver(sync).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        sync();
    }

    window.showScorecard = () => openViewer('scorecard');
    window.showPdf = () => openViewer('pdf');

    window.closeScorecard = () => {
        const el = document.getElementById('scorecard-viewer');
        if (!el || el.classList.contains('hidden')) return;
        el.classList.add('hidden');
        el.classList.remove('flex');
        document.body.style.overflow = '';
        document.getElementById('scorecard-viewer-body').innerHTML = '';
        closeViewerResources();
    };

    window.shareFromViewer = async () => {
        if (!viewer) return;
        try {
            if (viewer.kind === 'pdf') {
                const canvases = viewer.canvases.length ? viewer.canvases : await buildPdfPages();
                const blob = await pdfFromCanvases(canvases, ...A4_LANDSCAPE_PT);
                await shareOrDownload([new File([blob], `${filenameStem()}.pdf`, { type: 'application/pdf' })]);
            } else {
                await shareOrDownload(viewer.files.length ? viewer.files : await buildScorecardImages());
            }
        } catch (e) { console.error(e); notify('Could not share it.', 'error'); }
    };

    window.saveFromViewer = async () => {
        if (!viewer) return;
        try {
            if (viewer.kind === 'pdf') {
                const canvases = viewer.canvases.length ? viewer.canvases : await buildPdfPages();
                const blob = await pdfFromCanvases(canvases, ...A4_LANDSCAPE_PT);
                await downloadFiles([new File([blob], `${filenameStem()}.pdf`, { type: 'application/pdf' })]);
            } else {
                await downloadFiles(viewer.files.length ? viewer.files : await buildScorecardImages());
            }
        } catch (e) { console.error(e); notify('Could not save it.', 'error'); }
    };

    window.printFromViewer = () => {
        if (!viewer) return;
        if (viewer.kind === 'pdf') return window.exportToPDF();   // vector print of the real print view
        printImages(viewer.urls, filenameStem());
    };

    // Print a set of images, one per A4-landscape page (Show scorecard › Print).
    function printImages(urls, title) {
        let host = document.getElementById('image-print');
        if (!host) { host = document.createElement('div'); host.id = 'image-print'; document.body.appendChild(host); }
        host.innerHTML = urls.map(u => `<div class="ip-page"><img src="${u}" alt=""></div>`).join('');
        const imgs = Array.from(host.querySelectorAll('img'));
        Promise.all(imgs.map(i => (i.complete ? null : new Promise(res => { i.onload = i.onerror = res; })))).then(() => {
            const prevTitle = document.title;
            document.title = title;
            clearPrintModes();
            document.body.classList.add('print-images');
            const restore = () => { document.body.classList.remove('print-images'); document.title = prevTitle; window.removeEventListener('afterprint', restore); };
            window.addEventListener('afterprint', restore);
            window.print();
        });
    }

    function mountSkeleton() {
        const setupStand = D.editable.standCount
            ? `<div class="space-y-1 min-w-0">
                 <label for="field-stand-count" class="${LABEL}">Number of ${ROUND_LABEL.toLowerCase()}s</label>
                 <select id="field-stand-count" onchange="updateStandCount(this.value)" class="${FIELD}">
                   ${Array.from({ length: MAX_STANDS }, (_, i) => `<option value="${i + 1}">${i + 1} ${ROUND_LABEL}${i > 0 ? 's' : ''}</option>`).join('')}
                 </select>
               </div>${D.editable.targetsPerStand ? `
               <div class="space-y-1 min-w-0">
                 <label for="field-default-pairs" class="${LABEL}">Pairs per ${ROUND_LABEL.toLowerCase()}</label>
                 <select id="field-default-pairs" onchange="setDefaultPairs(this.value)" class="${FIELD}">
                   ${(D.targetOptions || [4, 6, 8, 10]).map(o => `<option value="${o}">${o / 2} pairs</option>`).join('')}
                 </select>
               </div>` : ''}`
            : EXTENDABLE
            ? `<div class="space-y-1 min-w-0">
                 <label for="field-stand-count" class="${LABEL}">Number of ${(HAS_PRESENTATION_MAP ? PHYSICAL_STAND_LABEL : ROUND_LABEL).toLowerCase()}s</label>
                 <select id="field-stand-count" onchange="updateStandCount(this.value)" class="${FIELD}"></select>
               </div>${VARIANTS ? `
               <div class="space-y-1 min-w-0">
                 <label for="field-variant" class="${LABEL}">Format</label>
                 <select id="field-variant" onchange="setVariant(this.value)" class="${FIELD}">
                   ${VARIANTS.map(v => `<option value="${v.id}">${escapeHtml(v.label)}</option>`).join('')}
                 </select>
               </div>` : ''}`
            : `<div class="space-y-1 min-w-0">
                 <span class="${LABEL}">Format</span>
                 <div id="field-format" class="h-11 flex items-center bg-slate-100 border border-slate-300 rounded-lg px-2 text-sm font-semibold text-slate-700"></div>
               </div>`;
        const standDescriptionControl = HAS_STAND_DESCRIPTIONS && !HAS_PRESENTATION_MAP
            ? `<details id="clay-meta-panel" class="group bg-slate-500 border-t border-slate-400 no-print" ${readPresentationOpen() ? 'open' : ''} ontoggle="window.onPresentationToggle && onPresentationToggle(this.open)">
                    <summary class="list-none cursor-pointer px-3 py-2 flex items-center justify-between gap-2 text-xs font-semibold text-white">
                        <span class="flex items-center gap-1.5 min-w-0"><i data-lucide="chevron-right" class="w-4 h-4 flex-shrink-0 transition-transform group-open:rotate-90"></i> Clay presentation <span class="font-normal text-slate-200 group-open:hidden">(tap to show)</span><span class="font-normal text-slate-200 hidden group-open:inline">— tap a clay to describe it</span></span>
                        <span id="clay-meta-count" class="flex-shrink-0 font-normal text-slate-200"></span>
                    </summary>
                    ${presentationTextBoxHtml(true)}
                    <div id="clay-meta-controls" class="px-3 pb-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5"></div>
                </details>`
            : '';
        const headerBtn = 'bg-slate-800 h-9 px-2 rounded-lg border border-slate-700 inline-flex items-center gap-1.5 text-slate-200';

        document.getElementById('app-root').innerHTML = `
        <header id="app-header" class="bg-slate-900 text-white sticky top-0 z-50 shadow-md no-print w-full relative">
            <div class="max-w-5xl mx-auto p-3 flex justify-between items-center gap-2 relative">
                <div class="flex items-center gap-2 min-w-0">
                    <a href="index.html" aria-label="All disciplines" title="All disciplines" class="w-9 h-9 flex-shrink-0 flex items-center justify-center bg-orange-500 rounded-lg shadow-sm">
                        ${window.ClayIcons ? `<span class="w-7 h-7 text-white">${ClayIcons.svg(D.id, 'w-7 h-7')}</span>` : ''}
                    </a>
                    <div class="min-w-0">
                        <div class="text-[11px] text-orange-400 font-black uppercase tracking-widest leading-none">${D.code}</div>
                        <h1 class="text-[15px] sm:text-base font-bold tracking-tight uppercase italic leading-[1.05] mt-0.5 max-w-[120px] sm:max-w-none">${D.name}</h1>
                    </div>
                    <span id="offline-status" class="hidden flex-shrink-0 items-center gap-1 rounded-full bg-slate-800 border border-slate-700 px-2 py-0.5 text-[11px] font-semibold text-amber-300" title="No connection — scores are still saved on this device">
                        <i data-lucide="wifi-off" class="w-3 h-3"></i><span class="hidden sm:inline">Offline</span>
                    </span>
                </div>
                <div class="flex items-center gap-1 flex-shrink-0">
                    <button id="history-menu-btn" onclick="toggleHeaderMenu('history')" class="${headerBtn}" aria-expanded="false" aria-controls="history-dropdown" aria-label="Round history" title="Round history">
                        <i data-lucide="archive" class="w-4 h-4"></i>
                        <span class="hidden sm:inline text-xs font-semibold">History</span>
                        <span id="history-count-badge" class="min-w-5 h-5 px-1 rounded bg-orange-500 text-white text-[11px] font-black leading-5 text-center">0</span>
                    </button>
                    <button id="cloud-menu-btn" onclick="toggleHeaderMenu('cloud')" class="${headerBtn}" aria-expanded="false" aria-controls="cloud-dropdown" aria-label="Cloud sync" title="Cloud sync">
                        <i data-lucide="cloud" class="w-4 h-4"></i>
                        <span id="cloud-status-badge" class="h-5 px-1.5 rounded bg-slate-700 text-slate-300 text-[11px] font-black leading-5 text-center uppercase">Off</span>
                    </button>
                    <button id="export-menu-btn" onclick="toggleHeaderMenu('export')" class="bg-orange-500 h-9 px-2 rounded-lg border border-orange-400 inline-flex items-center gap-1.5 text-white" aria-expanded="false" aria-controls="export-dropdown" aria-label="Export or share" title="Export or share">
                        <i data-lucide="share-2" class="w-4 h-4"></i>
                        <span class="hidden sm:inline text-xs font-semibold">Export</span>
                    </button>
                    <button id="lock-btn" onclick="toggleLock()" class="${headerBtn}" aria-pressed="false" aria-label="Lock scores" title="Lock scores">
                        <i data-lucide="unlock" id="lock-icon" class="w-4 h-4"></i>
                        <span id="lock-label" class="hidden sm:inline text-xs font-semibold">Lock</span>
                    </button>
                </div>
            </div>
            <div class="w-full bg-slate-800 h-1"><div id="progress-bar" class="bg-orange-500 h-full transition-all duration-500 w-0"></div></div>
            <div id="header-dropdown-layer" class="absolute left-0 right-0 top-full pointer-events-none">
                <div class="max-w-5xl mx-auto relative">
                    <div id="history-dropdown" class="hidden pointer-events-auto absolute right-2 top-2 w-[calc(100vw-1rem)] max-w-md">
                        <section id="history-section" class="bg-white text-slate-900 rounded-xl shadow-xl border border-slate-200 overflow-hidden"></section>
                    </div>
                    <div id="cloud-dropdown" class="hidden pointer-events-auto absolute right-2 top-2 w-[calc(100vw-1rem)] max-w-md">
                        <div id="cloud-sync-panel"></div>
                    </div>
                    <div id="export-dropdown" class="hidden pointer-events-auto absolute right-2 top-2 w-60">
                        <div class="bg-white text-slate-900 rounded-xl shadow-xl border border-slate-200 overflow-hidden p-2">
                            <button onclick="closeHeaderMenus(); showScorecard();" class="${MENU_ITEM}">
                                <i data-lucide="eye" class="w-4 h-4 text-slate-500"></i>
                                Show scorecard
                            </button>
                            <button onclick="closeHeaderMenus(); showPdf();" class="${MENU_ITEM}">
                                <i data-lucide="file-text" class="w-4 h-4 text-slate-500"></i>
                                Show PDF
                            </button>
                            <button onclick="closeHeaderMenus(); window.ClayScorerPresentation ? ClayScorerPresentation.open() : notify('Presentation is still loading — try again in a moment.');" class="${MENU_ITEM}">
                                <i data-lucide="presentation" class="w-4 h-4 text-slate-500"></i>
                                Show presentation
                            </button>
                            <button onclick="closeHeaderMenus(); downloadCSV();" class="${MENU_ITEM}">
                                <i data-lucide="file-spreadsheet" class="w-4 h-4 text-slate-500"></i>
                                Download CSV
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </header>

        <main id="app-container" class="max-w-5xl mx-auto p-2 space-y-3">

            <details id="setup-panel" class="${CARD} no-print group" open>
                <summary class="list-none cursor-pointer p-3 block">
                    <!-- Flex lives on inner divs: iOS Safari doesn't reliably lay out a flex <summary>. -->
                    <div class="flex items-center gap-2">
                        <i data-lucide="chevron-right" class="w-4 h-4 text-slate-500 flex-shrink-0 transition-transform group-open:rotate-90"></i>
                        <div class="flex-1 min-w-0 ${SECTION_HEAD}">Round setup</div>
                        <button onclick="event.preventDefault(); newRound()" class="${BTN_SMALL} bg-white text-slate-700 border-slate-300 flex-shrink-0">+ New round</button>
                    </div>
                    <div id="setup-summary" class="mt-1 pl-6 text-sm font-semibold text-slate-800 break-words"></div>
                </summary>
                <div class="px-3 pb-3 pt-3 space-y-4 border-t border-slate-100">
                    <div class="grid grid-cols-2 gap-2">
                        <div class="col-span-2 sm:col-span-1 space-y-1 min-w-0">
                            <label for="field-ground" class="${LABEL}">Shooting ground</label>
                            <div class="relative">
                                <input type="text" id="field-ground" list="cpsa-grounds" placeholder="e.g. West Wycombe" class="${FIELD} pr-11" autocomplete="off" oninput="updateField('ground', this.value)" onchange="commitField('ground', this.value)" onfocus="loadGroundSuggestions()">
                                <button type="button" id="ground-lookup-btn" onmousedown="event.preventDefault()" onclick="lookupGround()" title="Look up in the CPSA grounds list" aria-label="Look up the ground in the CPSA grounds list" class="absolute right-0 top-0 h-11 w-11 flex items-center justify-center text-slate-600 hover:text-orange-600"><i data-lucide="search" class="w-5 h-5"></i></button>
                            </div>
                            <div id="cpsa-ground-hint" class="hidden flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"></div>
                        </div>
                        <div class="${D.editable.standCount && D.editable.targetsPerStand ? 'col-span-2 sm:col-span-1 ' : ''}space-y-1 min-w-0">
                            <label for="field-date" class="${LABEL}">Date</label>
                            <input type="date" id="field-date" class="${FIELD}" onchange="commitField('date', this.value)">
                        </div>
                        ${setupStand}
                        <div class="col-span-2 space-y-1">
                            <label for="field-event" class="${LABEL}">Event name</label>
                            <input type="text" id="field-event" placeholder="e.g. Club Championship" class="${FIELD}" oninput="updateField('event', this.value)" onchange="commitField('event', this.value)">
                        </div>
                        <label class="col-span-2 flex items-center gap-2 text-sm font-semibold text-slate-800">
                            <input type="checkbox" id="field-registered" class="w-5 h-5 flex-shrink-0 accent-orange-500" onchange="setRegistered(this.checked)">
                            <span>Registered competition</span>
                        </label>
                        <p class="col-span-2 text-xs text-slate-500">Scores save automatically. Enter a ground or event name to keep this round in History.</p>
                    </div>

                    <div>
                        <div class="flex justify-between items-center mb-2">
                            <h3 class="${SECTION_HEAD}">Squad <span id="squad-count" class="normal-case font-semibold text-slate-400"></span></h3>
                            <div class="flex gap-2">
                                <button id="squad-order-btn" onclick="toggleSquadOrder()" class="${BTN_SMALL} bg-white text-slate-800 border-slate-400 inline-flex items-center gap-1" title="Change the shooting order"><i data-lucide="arrow-up-down" class="w-3.5 h-3.5"></i> <span>Order</span></button>
                                <button onclick="openRegulars()" class="${BTN_SMALL} bg-white text-slate-800 border-slate-400 inline-flex items-center gap-1"><i data-lucide="users" class="w-3.5 h-3.5"></i> Regulars</button>
                                <button id="add-shooter-btn" onclick="addShooter()" class="${BTN_SMALL} bg-slate-900 text-white border-slate-900 disabled:opacity-40">+ Add shooter</button>
                            </div>
                        </div>
                        <div id="regular-picker" class="mb-2"></div>
                        <div id="squad-order-help" class="hidden mb-2 text-sm text-slate-700"></div>
                        <div id="squad-head" class="squad-grid-item px-2.5 pb-1 text-[11px] font-semibold text-slate-700" aria-hidden="true">
                            <span>#</span><span>Name</span><span>CPSA no.</span><span>Class</span><span></span>
                        </div>
                        <div id="squad-list" class="space-y-2"></div>
                        <a id="import-into-link" href="import.html?discipline=${D.id}&into=1" class="hidden mt-2 inline-flex items-center gap-1.5 text-sm font-bold text-orange-700 underline"><i data-lucide="camera" class="w-4 h-4"></i> Fill in this round from scorecard photos</a>
                    </div>

                </div>
            </details>

            ${HAS_PRESENTATION_MAP ? `
            <details id="course-panel" class="${CARD} group overflow-visible no-print" open>
                <summary class="list-none cursor-pointer p-3 block">
                    <div class="flex items-center gap-1.5 ${SECTION_HEAD}"><i data-lucide="chevron-right" class="w-4 h-4 flex-shrink-0 transition-transform group-open:rotate-90"></i> Course setup</div>
                    <div id="course-summary" class="mt-1 pl-6 text-sm font-semibold text-slate-800"></div>
                </summary>
                <div class="px-3 pb-3 pt-2 space-y-3 border-t border-slate-100">
                    <p class="text-xs text-slate-600">Describe the course's presentations, then type each ${PHYSICAL_STAND_LABEL.toLowerCase()}'s menu. A <strong>round</strong> (R1, R2…) is one pass of the squad; each shooter starts each round on a different physical ${PHYSICAL_STAND_LABEL.toLowerCase()}, so the squad shoots one round per ${PHYSICAL_STAND_LABEL.toLowerCase()}.</p>
                    <div>
                        <div class="flex items-center justify-between gap-2 mb-1.5">
                            <div class="${SECTION_HEAD}">1. Presentations</div>
                            ${D.id === 'compak' ? `<div class="flex gap-1.5 flex-shrink-0"><span id="presentation-remove-slot"></span><button onclick="addPresentationOption()" class="${BTN_SMALL} bg-slate-900 text-white border-slate-900">+ Presentation</button></div>` : ''}
                        </div>
                        ${presentationTextBoxHtml(false)}
                        <div id="fixed-presentation-controls" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5"></div>
                    </div>
                    <div>
                        <div class="${SECTION_HEAD} mb-1">2. ${PHYSICAL_STAND_LABEL}s</div>
                        <div id="course-stand-picker" class="flex gap-1.5 overflow-x-auto scrollbar-hide mb-2" role="tablist" aria-label="${PHYSICAL_STAND_LABEL}s"></div>
                        <p class="text-xs text-slate-600 mb-1.5">Type the ${PHYSICAL_STAND_LABEL.toLowerCase()}'s menu in shooting order, e.g. <strong>A, E+F, C&amp;D</strong>: a letter is a single, <strong>+</strong> a pair on report, <strong>&amp;</strong> a sim pair. Tap a pair to switch report / sim.</p>
                        <div id="stand-shot-controls"></div>
                    </div>
                </div>
            </details>
            ` : ''}

            <div id="stand-nav-wrap" class="sticky z-40 -mx-2 px-2 py-1 bg-slate-300/95 backdrop-blur no-print" style="top: var(--header-h, 64px)">
                <div id="stand-nav" class="flex items-center gap-1.5 overflow-x-auto scrollbar-hide px-1 py-1" role="tablist" aria-label="${ROUND_LABEL}s"></div>
            </div>
            ${OPTION ? `
            <section id="option-status" class="${CARD} p-2 no-print"></section>
            ` : ''}

            <div id="lock-banner" class="hidden no-print rounded-xl border border-amber-300 bg-amber-100 text-amber-900 p-3 items-center justify-between gap-2">
                <span class="text-sm font-semibold flex items-center gap-2"><i data-lucide="lock" class="w-4 h-4"></i> Round locked — scores can't be changed</span>
                <button onclick="toggleLock()" class="${BTN_SMALL} bg-amber-900 text-white border-amber-900">Unlock</button>
            </div>

            <section id="scoring-card" class="bg-white rounded-xl shadow-lg border border-slate-200 overflow-visible no-print">
                <div class="bg-slate-600 px-3 py-2.5 text-white flex justify-between items-center rounded-t-xl">
                    <div class="flex items-baseline gap-2">
                        <h2 id="active-stand-title" class="text-xl font-black italic uppercase">${ROUND_LABEL} 1</h2>
                        <span id="active-stand-targets" class="text-xs text-orange-200 font-semibold"></span>
                    </div>
                    <button id="undo-btn" onclick="undo()" class="hidden ${BTN_SMALL} text-white items-center gap-1 bg-slate-700 border-slate-500">
                        <i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i> Undo
                    </button>
                </div>

                <div id="scoring-controls"></div>
                ${standDescriptionControl}
                <div id="scoring-area" class="divide-y divide-slate-300"></div>
            </section>

            <section class="${CARD} overflow-hidden no-print">
                <div class="p-2.5 bg-slate-100 border-b border-slate-300 ${SECTION_HEAD}">Leaderboard</div>
                <div class="overflow-x-auto">
                    <table class="w-full text-xs" id="leaderboard">
                        <thead><tr id="lb-header" class="bg-slate-100 font-bold border-b border-slate-300"></tr></thead>
                        <tbody id="lb-body"></tbody>
                        <tfoot id="lb-footer"></tfoot>
                    </table>
                </div>
                <p class="px-3 py-2 text-[11px] text-slate-700 border-t border-slate-200">&#128293; no misses so far &middot; &#10071; hardest completed ${ROUND_LABEL.toLowerCase()} &middot; shaded row = current ${ROUND_LABEL.toLowerCase()}</p>
            </section>

            <section class="${CARD} p-3 no-print">
                <div class="${SECTION_HEAD} mb-2 flex items-center gap-1"><i data-lucide="sticky-note" class="w-3.5 h-3.5"></i> Round notes</div>
                <div id="weather-section" class="mb-1"></div>
                <label for="field-notes" class="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">Notes</label>
                <textarea id="field-notes" placeholder="Anything else to remember…" class="w-full h-20 bg-white border border-slate-400 rounded-xl p-3 text-sm outline-none focus:ring-1 focus:ring-orange-500 resize-none" oninput="updateField('notes', this.value)"></textarea>
            </section>

            <div id="capture-container">
                <div style="border-bottom: 2pt solid black; padding: 10px 0; display: flex; justify-content: space-between; font-size: 14pt;">
                    <div><strong>GROUND:</strong> <span id="cap-ground"></span></div>
                    <div style="text-align:center; text-transform: uppercase;"><strong><span id="cap-discipline"></span> Leaderboard</strong></div>
                    <div><strong>DATE:</strong> <span id="cap-date"></span></div>
                </div>
                <div id="cap-event-row" style="display:none; text-align:center; font-size: 12pt; font-weight: bold; font-style: italic; padding: 6px 0 10px; margin-bottom: 10px; border-bottom: 1pt solid #ccc;"><strong>EVENT:</strong> <span id="cap-event"></span></div>
                <div style="height: 10px;"></div>
                <table id="cap-grid"></table>
            </div>

            <div id="capture-presentations"></div>

            <div class="hidden print-only" id="print-view">
                <div class="print-header">
                    <div><strong>GROUND:</strong> <span id="p-ground"></span></div>
                    <div style="text-align:center; text-transform: uppercase;"><strong><span id="p-discipline"></span> Scorecard</strong></div>
                    <div style="text-align:right"><strong>DATE:</strong> <span id="p-date"></span></div>
                </div>
                <div id="p-event-row" class="print-event" style="display:none;"><strong>EVENT:</strong> <span id="p-event"></span></div>
                <table id="p-grid"></table>
                <div id="p-weather-row" class="print-notes" style="display:none;"><strong>WEATHER:</strong> <span id="p-weather"></span></div>
                <div class="print-notes"><strong>NOTES:</strong> <span id="p-notes"></span></div>
                <div id="p-presentations"></div>
            </div>
        </main>

        <nav id="stand-nav-bar" class="fixed bottom-0 inset-x-0 z-40 bg-white border-t border-slate-300 shadow-[0_-4px_12px_rgba(15,23,42,0.12)] no-print" style="padding-bottom: env(safe-area-inset-bottom)">
            <div class="max-w-5xl mx-auto p-2 flex gap-2">
                <button onclick="nav(-1)" id="nav-prev" class="flex-1 bg-white border border-slate-300 h-12 rounded-xl text-sm font-bold disabled:opacity-30 inline-flex items-center justify-center gap-1"><i data-lucide="chevron-left" class="w-4 h-4"></i> Prev</button>
                <button onclick="nav(1)" id="nav-next" class="flex-[2] bg-slate-900 text-white h-12 rounded-xl text-sm font-bold disabled:opacity-30 inline-flex items-center justify-center gap-1">Next ${ROUND_LABEL.toLowerCase()} <i data-lucide="chevron-right" class="w-4 h-4"></i></button>
            </div>
        </nav>
        <div id="toast" class="toast hidden" role="status" aria-live="polite"></div>
        <div id="scorecard-viewer" class="hidden fixed inset-0 z-[70] bg-slate-900 flex-col no-print" role="dialog" aria-modal="true" aria-label="Scorecard viewer">
            <div class="flex items-center justify-between gap-2 px-3 py-2 bg-slate-900 border-b border-slate-700" style="padding-top: max(0.5rem, env(safe-area-inset-top));">
                <div class="min-w-0">
                    <div class="text-[11px] text-orange-400 font-black uppercase tracking-widest leading-none">${D.code}</div>
                    <div id="doc-viewer-title" class="text-sm font-bold text-white truncate">Scorecard</div>
                </div>
                <div class="flex items-center gap-2 flex-shrink-0">
                    <button onclick="shareFromViewer()" class="${BTN_SMALL} bg-orange-500 text-white border-orange-500 inline-flex items-center gap-1"><i data-lucide="share-2" class="w-3.5 h-3.5"></i> Share</button>
                    <button onclick="saveFromViewer()" class="desktop-only hidden ${BTN_SMALL} bg-slate-700 text-white border-slate-600 items-center gap-1" title="Save to this computer"><i data-lucide="download" class="w-3.5 h-3.5"></i> Save</button>
                    <button onclick="printFromViewer()" class="${BTN_SMALL} bg-slate-700 text-white border-slate-600 inline-flex items-center gap-1"><i data-lucide="printer" class="w-3.5 h-3.5"></i> Print</button>
                    <button onclick="closeScorecard()" class="${BTN_SMALL} bg-white text-slate-900 border-white">Close</button>
                </div>
            </div>
            <div id="scorecard-viewer-body" class="flex-1 overflow-y-auto p-3 space-y-4 flex flex-col" style="padding-bottom: max(0.75rem, env(safe-area-inset-bottom));"></div>
        </div>
        `;
    }

    function renderHistory() {
        const el = document.getElementById('history-section');
        if (!el) return;
        const store = readHistory();
        const entries = Object.entries(store).sort((a, b) => {
            const dateCmp = (b[1].date || '').localeCompare(a[1].date || '');
            if (dateCmp !== 0) return dateCmp;
            return (b[1]._updatedAt || 0) - (a[1]._updatedAt || 0);
        });
        const currentKey = state._roundKey;
        const badge = document.getElementById('history-count-badge');
        if (badge) badge.textContent = entries.length > 99 ? '99+' : String(entries.length);

        const rows = entries.map(([k, r]) => {
            const isCurrent = k === currentKey;
            const shooterCount = (r.shooters || []).length;
            let totalHits = 0, totalShot = 0;
            (r.shooters || []).forEach(sh => {
                const shHits = (r.hits || {})[sh.id] || {};
                Object.values(shHits).forEach(arr => (arr || []).forEach(h => {
                    if (h !== null && h !== undefined) totalShot++;
                    if (h === true) totalHits++;
                }));
                const opt = (r.optionHits || {})[sh.id];
                if (opt && opt.hit !== null && opt.hit !== undefined) {
                    totalShot++;
                    if (opt.hit === true) totalHits++;
                }
            });
            const g = (r.ground || '').trim();
            const ev = (r.event || '').trim();
            const title = g || ev || 'Untitled';
            const subtitle = g && ev ? ev : '';
            const parts = [getUKDate(r.date), `${shooterCount} shooter${shooterCount !== 1 ? 's' : ''}`];
            if (totalShot) parts.push(`${totalHits}/${totalShot} hit`);
            const meta = parts.join(' &middot; ');
            const encKey = escapeHtml(k);
            return `<div class="flex items-center gap-2 px-3 py-2.5 border-t border-slate-100 ${isCurrent ? 'bg-orange-50' : ''}">
                <div class="flex-1 min-w-0">
                    <div class="text-sm font-bold truncate">${escapeHtml(title)}${subtitle ? ` <span class="font-semibold text-slate-500">&middot; ${escapeHtml(subtitle)}</span>` : ''}</div>
                    <div class="text-xs text-slate-500 mt-0.5">${meta}${isCurrent ? ' &middot; <span class="text-orange-700 font-semibold">Open now</span>' : ''}</div>
                </div>
                ${isCurrent ? '' : `<button data-history-action="load" data-history-key="${encKey}" class="${BTN_SMALL} bg-slate-900 text-white border-slate-900">Open</button>`}
                <button data-history-action="delete" data-history-key="${encKey}" class="text-red-500 p-1.5" aria-label="Delete round ${escapeHtml(title)}" title="Delete round"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
            </div>`;
        }).join('');

        const emptyHint = entries.length ? '' : '<p class="text-xs text-slate-500 mt-1">No saved rounds yet. A round is saved here automatically once it has a ground or event name.</p>';
        el.innerHTML = `
            <div class="p-3 border-b border-slate-100">
                <div class="flex items-center justify-between gap-2">
                    <h3 class="${SECTION_HEAD}">Round history</h3>
                    <div class="flex flex-wrap justify-end gap-1.5">
                        <label class="${BTN_SMALL} bg-slate-100 text-slate-700 border-slate-200 cursor-pointer inline-flex items-center gap-1">
                            <i data-lucide="upload" class="w-3.5 h-3.5"></i> Import CSV
                            <input type="file" accept=".csv,text/csv" onchange="handleImportChange(this)" style="display:none">
                        </label>
                        <button onclick="closeHeaderMenus(); newRound()" class="${BTN_SMALL} bg-slate-900 text-white border-slate-900">+ New round</button>
                    </div>
                </div>
                ${PHOTO_IMPORT && !state.isLocked && !state.shooters.some(sh => shooterHasScores(sh.id)) ? `<div class="flex justify-end mt-1.5">
                    <a href="import.html?discipline=${D.id}&into=1" class="${BTN_SMALL} bg-white text-slate-700 border-slate-300 inline-flex items-center gap-1"><i data-lucide="camera" class="w-3.5 h-3.5"></i> Import photos into this round</a>
                </div>` : ''}
                ${emptyHint}
            </div>
            ${entries.length ? `<div class="max-h-72 overflow-y-auto">${rows}</div>` : ''}
            ${entries.length ? `<div class="p-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
                <span class="text-[11px] font-semibold text-slate-500">Danger zone</span>
                <button onclick="deleteHistory()" class="${BTN_SMALL} bg-white text-red-600 border-red-200">Delete all history</button>
            </div>` : ''}`;
        if (window.lucide) lucide.createIcons();
    }

    // A stand's settings (pairs, +1, report/sim) sit under a "Stand settings" disclosure row with a
    // summary. They're open until the stand has a score, then fold; the arrow opens / folds them.
    // standSettingsChoice: { stId, open, started } once the arrow is tapped on that stand; otherwise
    // the settings are open until the stand has a score, then folded. A choice made before the
    // first score lapses when that score comes in (so they still fold); one made after it stays.
    let standSettingsChoice = null;
    const standSettingsOpen = (st) => {
        const started = standProgress(st) !== 'empty';
        const c = standSettingsChoice;
        return c && c.stId === st.id && c.started === started ? c.open : !started;
    };
    window.toggleStandSettings = () => {
        const st = state.stands[state.activeIdx];
        standSettingsChoice = { stId: st.id, open: !standSettingsOpen(st), started: standProgress(st) !== 'empty' };
        renderScoringControls();
        if (window.lucide) lucide.createIcons();
    };
    function renderScoringControls() {
        const el = document.getElementById('scoring-controls');
        if (!D.editable.targetsPerStand && !D.editable.extraClay) { el.innerHTML = ''; return; }
        const st = state.stands[state.activeIdx];
        const settingsOpen = standSettingsOpen(st);
        let html = '';
        {
            // A disclosure row like the Clay presentation heading: arrow, title, then the summary.
            const parts = [];
            if (D.editable.targetsPerStand) parts.push(`${st.targets / 2} pairs`);
            if (D.editable.extraClay && st.extraClay) parts.push('+1 single');
            if (!D.fixedStands) parts.push(st.simPairs ? 'Sim pairs' : 'On report');
            html += `<button type="button" onclick="toggleStandSettings()" aria-expanded="${settingsOpen}" class="w-full bg-slate-500 border-t border-slate-400 px-3 py-2 flex items-center justify-between gap-2 text-xs font-semibold text-white text-left no-print">
                <span class="flex items-center gap-1.5 min-w-0"><i data-lucide="chevron-right" class="w-4 h-4 flex-shrink-0 transition-transform ${settingsOpen ? 'rotate-90' : ''}"></i> Stand settings</span>
                <span class="flex-shrink-0 font-normal text-slate-200 truncate">${parts.join(' · ')}</span>
            </button>`;
            if (!settingsOpen) { el.innerHTML = html; return; }
        }
        if (D.editable.targetsPerStand) {
            const opts = D.targetOptions || [4, 6, 8, 10];
            html += `<div class="bg-slate-500 px-2 pt-2 pb-1 no-print">
                <div class="text-[11px] font-semibold text-white mb-1">Pairs on this ${ROUND_LABEL.toLowerCase()}</div>
                <div class="flex gap-1">${opts.map(o => `
                    <button onclick="setBirds(${o})" aria-pressed="${st.targets === o}" class="flex-1 h-9 rounded-lg text-sm font-bold ${st.targets === o ? 'bg-orange-500 text-white ring-2 ring-white' : 'bg-slate-600 text-white'}">${o / 2}</button>
                `).join('')}</div>
            </div>`;
        }
        if (D.editable.extraClay) {
            html += `<div class="bg-slate-500 px-2 pb-2 pt-1 no-print">
                <button onclick="setExtraClay()" role="switch" aria-checked="${!!st.extraClay}" class="w-full h-9 px-2 rounded-lg text-sm font-semibold flex items-center justify-between ${st.extraClay ? 'bg-orange-500 text-white' : 'bg-slate-600 text-white'}">
                    <span>Extra single clay (+1)</span>
                    <span class="toggle-track ${st.extraClay ? 'is-on' : ''}"><span class="toggle-thumb"></span></span>
                </button>
            </div>`;
        }
        if (!D.fixedStands) {
            const seg = (on, label, val) => `<button onclick="setSimPairs(${val})" aria-pressed="${on}" class="flex-1 h-9 rounded-lg text-sm font-bold ${on ? 'bg-orange-500 text-white ring-2 ring-white' : 'bg-slate-600 text-white'}">${label}</button>`;
            html += `<div class="bg-slate-500 px-2 pb-2 no-print">
                <div class="text-[11px] font-semibold text-white mb-1">Pairs thrown</div>
                <div class="flex gap-1">${seg(!st.simPairs, 'On report', false)}${seg(!!st.simPairs, 'Sim pairs', true)}</div>
            </div>`;
        }
        el.innerHTML = html;
    }

    function renderStandFormatControls() {
        const el = document.getElementById('stand-shot-controls');
        if (!el) return;
        if (!HAS_PRESENTATION_MAP) { el.innerHTML = ''; return; }
        const standRows = [menuStand()].map(stand => {
            const presentations = getStandPresentationMap(stand);
            const clayHtml = shotGroups(stand, getStandFormatMap(stand)).map(shotIdxs => {
                const p = shotIdxs[0];
                const value = getStandFormatMap(stand)[p] || 'single';
                const label = shotIdxs.length === 2 ? `${p + 1}–${p + 2}` : `${p + 1}`;
                const presentationSelects = shotIdxs.map(idx => {
                    const selected = presentations[idx] || '';
                    return `<select onchange="updateStandShotPresentation(${stand.id},${idx},this.value)" ${state.isLocked ? 'disabled' : ''} aria-label="${PHYSICAL_STAND_LABEL} ${stand.id} clay ${idx + 1} presentation" class="w-full h-8 bg-slate-50 border border-slate-200 rounded-md px-1 text-xs font-semibold text-slate-700 disabled:opacity-60">
                        <option value="">–</option>
                        ${Array.from({ length: presentationCountForStand(stand) }, (_, optIdx) => optIdx + 1).map(opt => `<option value="${opt}" ${selected === opt ? 'selected' : ''}>${presentationLabel(opt - 1)}</option>`).join('')}
                    </select>`;
                }).join('');
                return `<div class="pair-stack" style="flex:${shotIdxs.length} 1 0; min-width:${shotIdxs.length === 1 ? 92 : 128}px;">
                    <label class="block text-[11px] font-semibold text-slate-500 mb-0.5">Clay ${label}</label>
                    <select onchange="updateStandShotFormat(${stand.id},${p},this.value)" ${state.isLocked ? 'disabled' : ''} aria-label="${PHYSICAL_STAND_LABEL} ${stand.id} clay ${label} format" class="w-full h-8 bg-slate-900 text-white border border-slate-700 rounded-md px-1 text-xs font-semibold disabled:opacity-60">
                        <option value="single" ${value === 'single' ? 'selected' : ''}>Single</option>
                        <option value="report" ${value === 'report' ? 'selected' : ''}>On report</option>
                        <option value="sim" ${value === 'sim' ? 'selected' : ''}>Sim pair</option>
                    </select>
                    <div class="mt-1 flex gap-1">${presentationSelects}</div>
                </div>`;
            }).join('');
            const groups = standMenuGroups(stand);
            const chips = !standMenuText(stand) ? '' : groups.map(g => g.kind === 'single'
                ? `<span class="inline-flex items-center h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-800">${g.letters[0]}</span>`
                : `<button type="button" onclick="toggleStandMenuPair(${stand.id},${g.idxs[0]})" ${state.isLocked ? 'disabled' : ''} title="Tap to switch between on report and sim pair" class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-sm font-bold ${g.kind === 'sim' ? 'bg-orange-50 border-orange-300 text-orange-800' : 'bg-slate-100 border-slate-300 text-slate-800'}">${g.letters.join(MENU_JOIN[g.kind])} <span class="text-[11px] font-semibold">${g.kind === 'sim' ? 'sim' : 'report'}</span></button>`).join('');
            return `<div>
                <div class="flex items-center gap-2 mb-1.5">
                    <div class="text-xs font-bold uppercase tracking-wider text-orange-600 flex-shrink-0">${PHYSICAL_STAND_LABEL} ${stand.id}</div>
                    <input type="text" value="${escapeHtml(standMenuText(stand))}" onchange="setStandMenu(${stand.id}, this.value)" ${state.isLocked ? 'disabled' : ''} autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="e.g. A, B+C, D&E" aria-label="${PHYSICAL_STAND_LABEL} ${stand.id} menu" class="flex-1 min-w-0 h-9 bg-white border border-slate-400 rounded-lg px-2 text-sm font-bold tracking-wide text-slate-900">
                </div>
                <div id="stand-menu-error-${stand.id}" class="hidden mb-1.5 text-xs font-semibold text-red-700"></div>
                <div class="flex flex-wrap gap-1 mb-1.5">${chips}</div>
                <div class="text-xs font-semibold text-slate-600 mb-1">Clay by clay</div>
                <div class="flex flex-wrap gap-1 w-full">${clayHtml}</div>
            </div>`;
        }).join('');
        el.innerHTML = standRows;
    }

    // Groups a stand's target indices by how they're thrown, so pairs render side by side in
    // one pair-stack and singles get their own. STR/CSP follow the per-stand format map;
    // labelled stands (ESK) pair the doubles (H+L / L+H / H/L); ESP pairs consecutive
    // targets and leaves the +1 extra clay single.
    function shotGroups(stand, formatMap) {
        const total = standTargets(stand);
        const isDouble = (idx) => /[+/]/.test(stand.labels?.[idx] || '');
        const groups = [];
        for (let p = 0; p < total;) {
            let size;
            if (singleTargetsOn()) size = 1;
            else if (HAS_PRESENTATION_MAP) size = (formatMap[p] || 'single') !== 'single' ? 2 : 1;
            else if (stand.labels) size = isDouble(p) && isDouble(p + 1) ? 2 : 1;
            else size = stand.extraClay && p === total - 1 ? 1 : 2;
            size = Math.min(size, total - p);
            groups.push(Array.from({ length: size }, (_, offset) => p + offset));
            p += size;
        }
        return groups;
    }

    // 'empty' | 'partial' | 'done' across the whole squad, for the stand nav markers.
    function standProgress(stand) {
        let shot = 0, done = state.shooters.length > 0;
        state.shooters.forEach(sh => {
            const stats = shooterStandStats(sh.id, stand);
            shot += stats.shot;
            if (!stats.completed) done = false;
        });
        return done ? 'done' : (shot > 0 ? 'partial' : 'empty');
    }

    // Setup auto-collapses once the first target is recorded and re-opens for a fresh round;
    // in between, the user's own open/close choice is left alone.
    let lastAnyShot = null;
    // Phone score strips (SCROLL_SCORE_ROWS): keep each shooter's sideways scroll across
    // re-renders, and nudge the next group into view when a tap completes the current one.
    let lastTap = null;
    let lastStripStandId = null;
    // The shooter who's up (and their next pair) are magnified; when that changes after a score tap
    // or a stand change, their row scrolls to the middle of the screen.
    let lastShootingKey = null;
    let lastCurrentPairKey = null;
    // A pair the user tapped to select ({ stId, shId, first }), current instead of the automatic one
    // until it's complete; pickScroll centres it in its strip on the next render. UI only.
    let pickedGroup = null;
    let pickScroll = null;
    let pickTimer = null;
    let curPadObserver = null;
    let scrollAnchor = null;   // { shId, top }: the tapped row's screen position before the re-render
    // Shooters who've finished the stand fold to one line (name, score, hit/miss dots); tapping
    // opens them for a look or a correction. Keys `${standId}:${shooterId}`, UI only.
    const openShooterRows = new Set();
    window.toggleShooterRow = (shId) => {
        const key = `${state.stands[state.activeIdx].id}:${shId}`;
        if (openShooterRows.has(key)) openShooterRows.delete(key); else openShooterRows.add(key);
        render();
    };
    let centreCurrentNext = false;   // after a pick ends: slide each row's current pair to the middle
    const lastStripStart = {};   // shooter id → the room before the first group at the last render
    let centreShooterNext = false;

    function updateStripFade(strip) {
        const max = strip.scrollWidth - strip.clientWidth;
        strip.classList.toggle('fade-left', strip.scrollLeft > 2);
        strip.classList.toggle('fade-right', max > 2 && strip.scrollLeft < max - 2);
    }

    // Scroll that puts `el` in the middle of `strip`. The spacers before the first group (only in
    // the row with the current pair) and after the last (strip-centre, --strip-start / --strip-end)
    // let those groups reach the middle too.
    function stripLeftToCentre(strip, el) {
        const max = strip.scrollWidth - strip.clientWidth;
        return Math.max(0, Math.min(max, Math.round(el.offsetLeft + el.offsetWidth / 2 - strip.clientWidth / 2)));
    }

    // Scroll so `row` sits in the middle of the space between the sticky stand nav and the bottom bar.
    function centreShootingRow(row) {
        const topEl = document.getElementById('stand-nav-wrap');
        const barEl = document.getElementById('stand-nav-bar');
        // Where the sticky stand nav ends once it's stuck (it may not be stuck yet near the top).
        const headerH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')) || 0;
        const top = topEl ? headerH + topEl.offsetHeight : 0;
        const bottom = barEl ? barEl.getBoundingClientRect().top : window.innerHeight;
        const r = row.getBoundingClientRect();
        const delta = Math.round(r.top + r.height / 2 - (top + bottom) / 2);
        if (Math.abs(delta) < 8) return;
        const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollBy({ top: delta, behavior: smooth ? 'smooth' : 'auto' });
    }

    // Left alone for 10 s, the page brings the shooter who's up (and their next pair) back to the
    // middle. It keeps checking every second until it has done so (a blocked check doesn't give up),
    // and waits while a text field has focus, a dialog/viewer is showing, the round is locked or the
    // rotate cover shows. Any touch, scroll or key restarts the 10 s.
    function setupIdleRecentre() {
        let last = Date.now(), done = false, recentring = false;
        const touch = () => { last = Date.now(); done = false; };
        ['pointerdown', 'touchstart', 'keydown', 'wheel'].forEach(ev => window.addEventListener(ev, touch, { passive: true, capture: true }));
        window.addEventListener('scroll', () => { if (!recentring) touch(); }, { passive: true, capture: true });
        const shown = (el) => el.getClientRects().length > 0 && !el.closest('details:not([open])');
        const blocked = () => {
            if (document.visibilityState !== 'visible' || state.isLocked) return 'hidden/locked';
            const a = document.activeElement;
            if (a && /^(INPUT|TEXTAREA)$/.test(a.tagName) && shown(a)) return 'typing';
            if ([...document.querySelectorAll('[role="dialog"], #deck-picker')].some(shown)) return 'dialog';
            if (document.getElementById('rotate-block')?.getClientRects().length) return 'rotated';
            return '';
        };
        setInterval(() => {
            if (done || Date.now() - last < 10000) return;
            const row = document.querySelector('#scoring-area .shooting-row');
            if (!row || blocked()) return;
            done = true;
            recentring = true;
            centreShootingRow(row);
            const strip = row.querySelector('[data-score-strip]');
            const pair = row.querySelector('.pair-current');
            if (strip && pair && strip.classList.contains('strip-centre')) {
                const target = stripLeftToCentre(strip, pair);
                if (Math.abs(target - strip.scrollLeft) > 1) strip.scrollTo({ left: target, behavior: 'smooth' });
            }
            setTimeout(() => { recentring = false; }, 1200);
        }, 1000);
    }

    function positionScoreStrips(sArea, st, prevStripScroll) {
        const sameStand = lastStripStandId === st.id;
        const tap = lastTap;
        lastTap = null;
        const pick = pickScroll;
        pickScroll = null;
        const centreCurrent = centreCurrentNext;
        centreCurrentNext = false;
        lastStripStandId = st.id;
        sArea.querySelectorAll('[data-score-strip]').forEach(strip => {
            const shId = Number(strip.dataset.scoreStrip);
            const groups = Array.from(strip.children);
            // Rows of one or two groups just stretch; from three groups on (even three pairs that
            // exactly fill the row) the next group scrolls to the middle, the first one included.
            if (groups.length < 3) { updateStripFade(strip); return; }
            const firstGroup = groups[0];
            const lastGroup = groups[groups.length - 1];
            // Only the row with the current pair gets room before its first group (so that pair can
            // sit in the middle); other rows keep their first pair at the left edge. A remembered
            // scroll is shifted by any change in that room so the row doesn't jump.
            const current = strip.querySelector('.pair-current');
            const start = current ? Math.max(0, Math.round((strip.clientWidth - firstGroup.offsetWidth) / 2 - 4)) : 0;
            const before = lastStripStart[shId];
            const startShift = start - (before?.start ?? 0);
            lastStripStart[shId] = { start, width: strip.clientWidth };
            strip.style.setProperty('--strip-start', `${start}px`);
            strip.style.setProperty('--strip-end', `${Math.max(0, (strip.clientWidth - lastGroup.offsetWidth) / 2 - 4)}px`);
            strip.classList.add('strip-centre');
            let left;
            // A remembered scroll only counts if the row was laid out at this width last time.
            if (sameStand && prevStripScroll[shId] !== undefined && before && before.width === strip.clientWidth) {
                left = Math.max(0, prevStripScroll[shId] + startShift);
            } else {
                // New stand (or first render): open on this shooter's first unfinished group.
                const next = groups.find(g => !g.hasAttribute('data-done'));
                left = stripLeftToCentre(strip, strip.querySelector('.pair-current') || next || firstGroup);   // a finished row opens at pair 1
            }
            strip.scrollLeft = left;
            if (centreCurrent && current) {
                const target = stripLeftToCentre(strip, current);
                if (Math.abs(target - strip.scrollLeft) > 1) strip.scrollTo({ left: target, behavior: 'smooth' });
            }
            if (pick && pick.shId === shId) {
                const picked = groups.find(g => Number(g.dataset.first) === pick.first);
                const target = picked ? stripLeftToCentre(strip, picked) : left;
                if (Math.abs(target - strip.scrollLeft) > 1) strip.scrollTo({ left: target, behavior: 'smooth' });
            }
            if (tap && tap.shId === shId && tap.stId === st.id) {
                const tapped = groups.find(g => Number(g.dataset.first) <= tap.idx && tap.idx <= Number(g.dataset.last));
                // Once the tapped group is complete, slide on to this shooter's current pair, else
                // their next unfinished group (after a correction to an earlier pair).
                const next = tapped?.hasAttribute('data-done')
                    ? (strip.querySelector('.pair-current') || groups.find(g => !g.hasAttribute('data-done')) || null)
                    : null;
                if (next) {
                    const target = stripLeftToCentre(strip, next);
                    if (Math.abs(target - strip.scrollLeft) > 1) strip.scrollTo({ left: target, behavior: 'smooth' });
                }
            }
            updateStripFade(strip);
            strip.addEventListener('scroll', () => updateStripFade(strip), { passive: true });
        });
    }

    function render() {
        if (!state.stands.length) return;
        if (state.activeIdx >= state.stands.length) state.activeIdx = state.stands.length - 1;
        const st = state.stands[state.activeIdx];

        const lockBtn = document.getElementById('lock-btn');
        document.getElementById('lock-icon').setAttribute('data-lucide', state.isLocked ? 'lock' : 'unlock');
        document.getElementById('lock-label').textContent = state.isLocked ? 'Locked' : 'Lock';
        lockBtn.setAttribute('aria-pressed', state.isLocked ? 'true' : 'false');
        lockBtn.setAttribute('aria-label', state.isLocked ? 'Unlock scores' : 'Lock scores');
        lockBtn.title = state.isLocked ? 'Unlock scores' : 'Lock scores';
        lockBtn.classList.toggle('lock-on', !!state.isLocked);
        const lockBanner = document.getElementById('lock-banner');
        lockBanner.classList.toggle('hidden', !state.isLocked);
        lockBanner.classList.toggle('flex', !!state.isLocked);
        document.getElementById('scoring-card').classList.toggle('is-locked', !!state.isLocked);
        document.getElementById('undo-btn').style.display = history ? 'inline-flex' : 'none';

        let sTotalShot = 0, sTotalPossible = 0;
        state.stands.forEach(s => {
            const total = standTargets(s);
            sTotalPossible += total * state.shooters.length;
            state.shooters.forEach(sh => {
                if (state.hits[sh.id]?.[s.id]) sTotalShot += state.hits[sh.id][s.id].filter(h => h !== null).length;
            });
        });
        if (OPTION) {
            sTotalPossible += state.shooters.length;
            state.shooters.forEach(sh => {
                const opt = state.optionHits?.[sh.id];
                if (opt && opt.hit !== null && opt.hit !== undefined) sTotalShot++;
            });
        }
        document.getElementById('progress-bar').style.width = sTotalPossible > 0 ? `${(sTotalShot / sTotalPossible) * 100}%` : '0%';

        renderHistory();

        // Setup values
        document.getElementById('field-ground').value = state.ground || '';
        document.getElementById('field-date').value = state.date || '';
        document.getElementById('field-event').value = state.event || '';
        document.getElementById('field-registered').checked = !!state.registered;
        const cpsaHint = document.getElementById('cpsa-ground-hint');   // drop a stale "not in the list" note
        if (cpsaHint && !cpsaHint.classList.contains('hidden') && cpsaHint.dataset.ground !== (state.ground || '').trim()) showCpsaHint(null);
        document.getElementById('field-notes').value = state.notes || '';
        const wxEl = document.getElementById('weather-section');
        if (wxEl) wxEl.innerHTML = window.ClayWeather ? ClayWeather.sectionHtml(state.weather) : '';
        const totalTargets = scheduledRoundTargets() + (OPTION ? 1 : 0);
        if (EXTENDABLE) {
            const sel = document.getElementById('field-stand-count');
            // Options are rebuilt each render: the target count depends on the format (Double Rise = pairs).
            sel.innerHTML = Array.from({ length: MAX_EXTENDED - D.fixedStands.length + 1 }, (_, k) => {
                const n = D.fixedStands.length + k;
                const t = Array.from({ length: n }, (_, i) => fixedTemplate(i).targets).reduce((a, b) => a + b, 0);
                return HAS_PRESENTATION_MAP ? `<option value="${n}">${n} ${PHYSICAL_STAND_LABEL.toLowerCase()}s</option>` : `<option value="${n}">${n} ${ROUND_LABEL.toLowerCase()}s · ${t} targets</option>`;
            }).join('');
            sel.value = String(state.stands.length);
            sel.disabled = !!state.isLocked;
            const vSel = document.getElementById('field-variant');
            if (vSel) {
                vSel.value = variantId();
                vSel.disabled = !!state.isLocked || state.shooters.some(sh => shooterHasScores(sh.id));
                vSel.title = vSel.disabled && !state.isLocked ? 'The format can only be changed before any target is scored' : '';
            }
        } else if (D.editable.standCount) {
            document.getElementById('field-stand-count').value = state.stands.length;
            const pairsSel = document.getElementById('field-default-pairs');
            if (pairsSel) { pairsSel.value = String(defaultPairsTargets()); pairsSel.disabled = !!state.isLocked; }
        } else {
            document.getElementById('field-format').innerText = `${state.stands.length} ${ROUND_LABEL.toLowerCase()}s · ${totalTargets} targets`;
        }
        const anyShot = sTotalShot > 0;
        const intoLink = document.getElementById('import-into-link');
        if (intoLink) intoLink.classList.toggle('hidden', !PHOTO_IMPORT || anyShot || !!state.isLocked || state.shooters.some(sh => shooterHasScores(sh.id)));
        const setupPanel = document.getElementById('setup-panel');
        if (anyShot !== lastAnyShot) {
            setupPanel.open = !anyShot;
            const coursePanel = document.getElementById('course-panel');
            if (coursePanel) coursePanel.open = !anyShot;
            lastAnyShot = anyShot;
        }
        const nameParts = [(state.ground || '').trim(), (state.event || '').trim()].filter(Boolean);
        document.getElementById('setup-summary').textContent = [
            nameParts.length ? nameParts.join(' · ') : 'Unnamed round',
            getUKDate(state.date),
            `${state.shooters.length} shooter${state.shooters.length !== 1 ? 's' : ''}`,
            `${totalTargets} targets`
        ].join(' · ');

        // Squad
        document.getElementById('squad-count').textContent = `(${state.shooters.length}/${MAX_SHOOTERS})`;
        document.getElementById('add-shooter-btn').disabled = state.shooters.length >= MAX_SHOOTERS;
        const list = document.getElementById('squad-list'); list.innerHTML = '';
        if (squadOrdering && (state.shooters.length < 2 || state.isLocked)) squadOrdering = false;
        const orderBtn = document.getElementById('squad-order-btn');
        orderBtn.classList.toggle('hidden', state.shooters.length < 2);
        orderBtn.disabled = !!state.isLocked;
        orderBtn.querySelector('span').textContent = squadOrdering ? 'Done' : 'Order';
        orderBtn.className = orderBtn.className.replace(/ ?(bg-orange-500 text-white border-orange-500|bg-white text-slate-800 border-slate-400)/, '') + (squadOrdering ? ' bg-orange-500 text-white border-orange-500' : ' bg-white text-slate-800 border-slate-400');
        document.getElementById('squad-head').classList.toggle('hidden', squadOrdering);
        const help = document.getElementById('squad-order-help');
        help.classList.toggle('hidden', !squadOrdering);
        help.textContent = squadOrdering ? `Shooting order: number 1 shoots first.${ROTATE ? ` First up then moves one place each ${ROUND_LABEL.toLowerCase()}.` : ''} Scores stay with each shooter.` : '';
        if (squadOrdering) {
            state.shooters.forEach((s, i) => {
                const div = document.createElement('div');
                div.className = 'bg-white p-2 rounded-xl border-2 border-orange-300 flex items-center gap-2';
                const btn = 'w-11 h-11 flex-shrink-0 flex items-center justify-center rounded-lg border border-slate-400 bg-slate-50 text-slate-800 disabled:opacity-25';
                div.innerHTML = `<span class="w-6 text-center text-sm font-black text-slate-700">${i + 1}</span>
                    <span class="flex-1 min-w-0 truncate text-sm font-bold">${escapeHtml(s.name || `Shooter ${i + 1}`)}</span>
                    <button onclick="moveShooter(${i}, -1)" ${i === 0 ? 'disabled' : ''} class="${btn}" aria-label="Move ${escapeHtml(s.name)} up" title="Move up"><i data-lucide="chevron-up" class="w-6 h-6"></i></button>
                    <button onclick="moveShooter(${i}, 1)" ${i === state.shooters.length - 1 ? 'disabled' : ''} class="${btn}" aria-label="Move ${escapeHtml(s.name)} down" title="Move down"><i data-lucide="chevron-down" class="w-6 h-6"></i></button>`;
                list.appendChild(div);
            });
        } else state.shooters.forEach((s, i) => {
            const div = document.createElement('div');
            div.className = 'bg-slate-50 p-2 rounded-xl border border-slate-300 squad-grid-item';
            div.innerHTML = `<span class="text-xs font-bold text-slate-700 text-center">${i + 1}</span>
                <input type="text" value="${escapeHtml(s.name)}" maxlength="20" placeholder="Name" aria-label="Shooter ${i + 1} name" onchange="updateShooter(${i}, 'name', this.value)" class="bg-white border border-slate-400 rounded-md px-2 py-1.5 text-sm font-semibold w-full min-w-0">
                <input type="text" value="${escapeHtml(s.cpsa)}" maxlength="8" placeholder="CPSA no." aria-label="Shooter ${i + 1} CPSA number" onchange="updateShooter(${i}, 'cpsa', this.value)" class="bg-white border border-slate-400 rounded-md px-2 py-1.5 text-sm w-full min-w-0">
                <select onchange="updateShooter(${i}, 'class', this.value)" aria-label="Shooter ${i + 1} class" class="bg-white border border-slate-400 rounded-md px-1 py-1.5 text-sm font-semibold w-full">${CLASSES.map(c => `<option ${s.class === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
                <button onclick="removeShooter(${s.id})" ${state.shooters.length <= 1 ? 'disabled' : ''} class="text-red-500 flex justify-center items-center h-8 disabled:opacity-20" aria-label="Remove ${escapeHtml(s.name)}" title="Remove shooter"><i data-lucide="x" class="w-5 h-5"></i></button>
                ${(() => {
                    const regs = readRegulars().filter(x => String(x.name || '').trim()).sort(byRegularName);
                    if (!regs.length) return '<span></span>';
                    return `<label class="relative flex justify-center items-center h-8 text-slate-500" title="Change to a regular shooter (keeps scores)">
                        <i data-lucide="user-check" class="w-5 h-5"></i>
                        <select onchange="if (this.value) setShooterToRegular(${i}, this.value)" aria-label="Change shooter ${i + 1} to a regular shooter, keeping their scores" class="absolute inset-0 w-full h-full opacity-0">
                            <option value="">Change to a regular…</option>
                            ${regs.map(x => {
                                const elsewhere = state.shooters.some((o, j) => j !== i && sameName(o.name, x.name));
                                return `<option value="${escapeHtml(x.id)}" ${elsewhere ? 'disabled' : ''}>${escapeHtml(x.name)}${elsewhere ? ' — in squad' : ''}</option>`;
                            }).join('')}
                        </select>
                    </label>`;
                })()}
                <div class="flex gap-2 min-w-0" style="grid-column: 2 / 5;">
                    <input type="text" value="${escapeHtml(s.gun || '')}" maxlength="40" placeholder="Gun (optional)" aria-label="Shooter ${i + 1} gun" onchange="updateShooter(${i}, 'gun', this.value)" class="bg-white border border-slate-300 rounded-md px-2 py-1.5 text-sm w-full min-w-0">
                    <input type="text" value="${escapeHtml(s.cartridges || '')}" placeholder="Cartridges (optional)" aria-label="Shooter ${i + 1} cartridges" onchange="updateShooter(${i}, 'cartridges', this.value)" class="bg-white border border-slate-300 rounded-md px-2 py-1.5 text-sm w-full min-w-0">
                </div>
                ${regularStarHtml(s, i)}`;
            list.appendChild(div);
        });

        // "Add a regular shooter" picker
        const picker = document.getElementById('regular-picker');
        if (picker) {
            const regs = readRegulars().filter(x => String(x.name || '').trim()).sort(byRegularName);
            picker.innerHTML = regs.length
                ? `<select onchange="if (this.value) { addRegularToSquad(this.value); this.value = ''; }" aria-label="Add a regular shooter" class="${FIELD} !h-10 !text-slate-700">
                        <option value="">+ Add a regular shooter…</option>
                        ${regs.map(x => {
                            const inSquad = state.shooters.some(s => sameName(s.name, x.name));
                            const meta = [x.cpsa, x.class].filter(Boolean).join(' · ');
                            return `<option value="${escapeHtml(x.id)}" ${inSquad ? 'disabled' : ''}>${escapeHtml(x.name)}${meta ? ` (${escapeHtml(meta)})` : ''}${inSquad ? ' — in squad' : ''}</option>`;
                        }).join('')}
                    </select>`
                : `<p class="text-xs text-slate-600">Tap ☆ next to a shooter to save them as a regular, then pick them from a list next time.</p>`;
        }

        // Stand nav — each button shows whether the squad has finished that stand.
        const navDiv = document.getElementById('stand-nav'); navDiv.innerHTML = '';
        state.stands.forEach((s, i) => {
            const progress = standProgress(s);
            const isActive = state.activeIdx === i;
            const btn = document.createElement('button');
            btn.className = `stand-nav-btn flex-shrink-0 w-12 h-12 flex items-center justify-center rounded-xl font-black text-sm border-2 transition-all ${isActive ? 'bg-orange-500 border-orange-500 text-white shadow-lg' : (progress === 'done' ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-white border-slate-400 text-slate-800')}`;
            btn.setAttribute('role', 'tab');
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
            btn.setAttribute('aria-label', `${ROUND_LABEL} ${standName(s)}, ${progress === 'done' ? 'complete' : (progress === 'partial' ? 'in progress' : 'not started')}`);
            // Squad hit rate so far on this stand, under the number.
            let navHits = 0, navShot = 0;
            state.shooters.forEach(sh => { const x = shooterStandStats(sh.id, s); navHits += x.hits; navShot += x.shot; });
            const navPct = navShot ? Math.round(navHits / navShot * 100) : null;
            btn.innerHTML = `<span class="flex flex-col items-center leading-none"><span>${HAS_PRESENTATION_MAP ? `R${s.id}` : standName(s)}</span>${navPct === null ? '' : `<span class="text-[11px] font-bold mt-0.5 ${isActive ? 'text-orange-50' : (progress === 'done' ? 'text-emerald-700' : 'text-slate-600')}">${navPct}%</span>`}</span>${progress !== 'empty' ? `<span class="stand-nav-mark stand-nav-${progress}"></span>` : ''}`;
            if (navPct !== null) btn.setAttribute('aria-label', `${btn.getAttribute('aria-label')}, squad ${navPct}% so far`);
            btn.onclick = () => { if (!state.isLocked) { state.activeIdx = i; centreShooterNext = true; render(); save(); } };
            navDiv.appendChild(btn);
            // Scroll only the nav strip (not the page) so the active stand stays visible.
            if (isActive) requestAnimationFrame(() => {
                const left = btn.offsetLeft - navDiv.offsetLeft;
                if (left < navDiv.scrollLeft || left + btn.offsetWidth > navDiv.scrollLeft + navDiv.clientWidth) {
                    navDiv.scrollLeft = left - (navDiv.clientWidth - btn.offsetWidth) / 2;
                }
            });
        });
        const optionStatus = document.getElementById('option-status');
        if (optionStatus) {
            const optLabel = OPTION.label || 'OPT';
            const chips = state.shooters.map(sh => {
                const opt = state.optionHits?.[sh.id];
                const optStandId = getOptionStandId(sh.id);
                const used = opt && opt.hit !== null && opt.hit !== undefined;
                const available = !used && optStandId !== null;
                const text = used
                    ? `used on ${ROUND_LABEL.toLowerCase()} ${opt.standId}`
                    : (available ? `due on ${ROUND_LABEL.toLowerCase()} ${optStandId}` : 'not yet');
                const cls = used
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                    : (available ? 'bg-orange-50 border-orange-300 text-orange-800' : 'bg-slate-50 border-slate-200 text-slate-600');
                const dot = used ? 'bg-emerald-500' : (available ? 'bg-orange-500' : 'bg-slate-300');
                return `<div class="min-w-0 flex items-center gap-1.5 rounded-lg border px-2 py-1 ${cls}">
                    <span class="w-2 h-2 rounded-full flex-shrink-0 ${dot}"></span>
                    <span class="truncate font-bold">${escapeHtml(sh.name)}</span>
                    <span class="flex-shrink-0">${text}</span>
                </div>`;
            }).join('');
            optionStatus.innerHTML = `<div class="flex items-center gap-2">
                <div class="flex-shrink-0 ${SECTION_HEAD}" title="Option target: first miss is re-shot; if straight, taken on ${ROUND_LABEL.toLowerCase()} ${OPTION.fallbackStandId || ''}">${escapeHtml(optLabel)}</div>
                <div class="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1 text-xs">${chips}</div>
            </div>`;
        }

        // Active header
        document.getElementById('active-stand-title').innerText = `${ROUND_LABEL} ${standName(st)}`;
        const total = standTargets(st);
        const optionAvailableHere = OPTION && state.shooters.some(sh => getOptionStandId(sh.id) === st.id);
        document.getElementById('active-stand-targets').innerText = `${total} target${total !== 1 ? 's' : ''}${st.extraClay ? ' incl. +1' : ''}${optionAvailableHere ? ` + ${OPTION.label || 'OPT'}` : ''}`;
        const clayMetaEl = document.getElementById('clay-meta-controls');
        if (clayMetaEl) clayMetaEl.innerHTML = renderClayMetaControls(st);
        const presTextEl = document.getElementById('presentation-text');
        if (presTextEl) {
            if (document.activeElement !== presTextEl) presTextEl.value = presentationTextFor();
            presTextEl.disabled = !!state.isLocked;
            const btn = document.getElementById('presentation-text-btn');
            if (btn) btn.disabled = !!state.isLocked;
        }
        updateClayMetaCount(st);
        const fixedPresentationEl = document.getElementById('fixed-presentation-controls');
        if (fixedPresentationEl) {
            const cs = courseStandView();
            const ms = menuStand();
            fixedPresentationEl.innerHTML = renderClayMetaControls(cs);
            const removeSlot = document.getElementById('presentation-remove-slot');
            if (removeSlot) {
                const pc = presentationCountForStand(cs);
                removeSlot.innerHTML = pc > (D.presentationCount || 0) && !state.isLocked
                    ? `<button onclick="removePresentationOption()" class="${BTN_SMALL} bg-white text-red-700 border-red-300" title="Remove presentation ${presentationLabel(pc - 1)}">− ${escapeHtml(presentationLabel(pc - 1))}</button>` : '';
            }
            document.getElementById('course-stand-picker').innerHTML = physicalStands().map((x, i) => {
                const on = x === ms;
                const menu = standMenuText(x);
                return `<button type="button" role="tab" aria-selected="${on}" onclick="pickCourseStand(${i})" class="flex-shrink-0 min-w-[4.5rem] max-w-[9rem] px-2.5 py-1.5 rounded-lg border text-left ${on ? 'bg-orange-500 border-orange-500 text-white' : 'bg-white border-slate-300 text-slate-800'}">
                    <div class="text-sm font-bold">${PHYSICAL_STAND_LABEL} ${x.id}</div>
                    <div class="text-[11px] font-semibold truncate ${on ? 'text-orange-100' : 'text-slate-500'}">${menu ? escapeHtml(menu) : 'no menu'}</div>
                </button>`;
            }).join('');
            const described = (cs.clayMeta || []).filter(m => !isClayMetaEmpty(m)).length;
            const doneStands = physicalStands().filter(x => standMenuText(x)).length;
            document.getElementById('course-summary').textContent = `${described}/${(cs.clayMeta || []).length} presentations described · ${doneStands}/${state.stands.length} ${PHYSICAL_STAND_LABEL.toLowerCase()}s have a menu`;
        }
        renderScoringControls();
        syncPresentationPanel(st);
        renderStandFormatControls();

        // Scoring rows. Sporting rotates first-up; Compak/Sportrap keep shooter order fixed.
        const n = state.shooters.length;
        const leadIdx = ROTATE ? (state.activeIdx % n) : 0;
        const sArea = document.getElementById('scoring-area');
        const prevStripScroll = {};
        if (lastStripStandId === st.id) {
            sArea.querySelectorAll('[data-score-strip]').forEach(el => { prevStripScroll[el.dataset.scoreStrip] = el.scrollLeft; });
        }
        sArea.innerHTML = '';
        const visibleShooters = Array.from({ length: n }, (_, i) => state.shooters[(i + leadIdx) % n]);
        // "Shooting" = first shooter in order who hasn't finished this stand; none once everyone's done.
        // Trap (alternateShots): one target each in turn, so the shooter who's up is the first in
        // squad order with the fewest shots on this stand. Otherwise each shooter finishes the stand.
        const activeShooterId = (() => {
            const open = visibleShooters.filter(sh => !shooterStandStats(sh.id, st).completed);
            if (!open.length) return null;
            if (!ALTERNATE_SHOTS) return open[0].id;
            const fewest = Math.min(...open.map(sh => shooterStandStats(sh.id, st).shot));
            return open.find(sh => shooterStandStats(sh.id, st).shot === fewest).id;
        })();
        const shootingKey = activeShooterId === null ? null : `${st.id}:${activeShooterId}`;
        const shooterChanged = shootingKey !== lastShootingKey;
        lastShootingKey = shootingKey;
        let shootingRow = null;
        // A pair the user picked on this stand replaces the automatic current pair.
        if (pickedGroup && (pickedGroup.stId !== st.id || !state.shooters.some(x => x.id === pickedGroup.shId))) pickedGroup = null;
        const pick = pickedGroup;
        let renderedPairKey = null;

        for (let i = 0; i < n; i++) {
            const s = visibleShooters[i];
            const hits = state.hits[s.id]?.[st.id] || Array(total).fill(null);
            const optionStandId = getOptionStandId(s.id);
            const optionOnThisStand = OPTION && optionStandId === st.id;
            const optionHit = optionOnThisStand ? getOptionHit(s.id) : null;
            const count = hits.filter(h => h === true).length + (optionHit === true ? 1 : 0);
            // DTL: the peg this shooter stands on for this stand (shooter n starts on peg n, then moves
            // one peg right each stand; CPSA B7 1.00, 1.12). Points on the stand next to the kills.
            const shooterNo = state.shooters.findIndex(x => x.id === s.id);
            const pegTag = (PEG_ROTATION && shooterNo >= 0 && shooterNo < 5
                ? `<span class="bg-slate-800 text-white text-[11px] px-1.5 py-0.5 rounded-full font-bold leading-none">Peg ${((shooterNo + state.activeIdx) % 5) + 1}</span>` : '')
                + (variantId() === 'handicap'
                    ? `<span class="border border-slate-400 text-slate-700 text-[11px] px-1.5 py-0.5 rounded-full font-bold leading-none" title="Handicap by Distance: firing mark for class ${escapeHtml(s.class || 'U')}">${HANDICAP_YARDS[s.class] || 21} yd</span>` : '');
            const ptsHtml = barrelPointsOn() ? `<span class="text-xs not-italic font-bold text-slate-600 ml-1">${standPoints(s.id, st)} pts</span>` : '';
            const possible = total + (optionOnThisStand ? 1 : 0);
            const isShooting = s.id === activeShooterId;
            const row = document.createElement('div');
            row.className = `p-2.5 space-y-1.5 ${isShooting ? `first-up-highlight shooting-row${shooterChanged ? ' shooting-grow' : ''}` : ''} ${state.isLocked ? 'pointer-events-none' : ''}`;
            if (isShooting) shootingRow = row;
            row.dataset.shooterRow = s.id;

            const selectedStandId = HAS_PRESENTATION_MAP ? getShooterRoundStand(s.id, st.id) : st.id;
            const setupStand = HAS_PRESENTATION_MAP ? (state.stands.find(stand => stand.id === selectedStandId) || st) : st;
            const standFormatMap = HAS_PRESENTATION_MAP ? getStandFormatMap(setupStand) : [];
            const standPresentationMap = HAS_PRESENTATION_MAP ? getStandPresentationMap(setupStand) : [];
            const shooterStandSelect = HAS_PRESENTATION_MAP
                ? `<select onchange="updateShooterRoundStand(${s.id},${st.id},this.value)" aria-label="${escapeHtml(s.name)} starts on stand" class="h-7 bg-slate-50 border border-slate-200 rounded-md px-1 text-xs font-semibold text-slate-700">
                    ${physicalStands().map(setup => `<option value="${setup.id}" ${selectedStandId === setup.id ? 'selected' : ''}>${PHYSICAL_STAND_LABEL} ${setup.id}</option>`).join('')}
                </select>`
                : '';
            const formatCaption = { single: 'Single', report: 'On report', sim: 'Sim pair' };
            let pairNo = 0;
            const groups = shotGroups(st, standFormatMap);
            // Alert the shooter who's up when only one group (pair or single) is left on this
            // stand; the option target counts as a group of its own while it's due here.
            const unshot = (idx) => hits[idx] === null || hits[idx] === undefined;
            const groupsLeft = groups.filter(g => g.some(unshot));
            if (optionOnThisStand && (optionHit === null || optionHit === undefined)) groupsLeft.push([null]);
            const lastGroupLeft = isShooting && groupsLeft.length === 1;
            const autoGroup = isShooting && Array.isArray(groupsLeft[0]) && groupsLeft[0][0] !== null ? groupsLeft[0] : null;
            const currentGroup = pick ? (pick.shId === s.id ? (groups.find(g => g[0] === pick.first) || null) : null) : autoGroup;
            const currentPairKey = currentGroup ? `${st.id}:${s.id}:${currentGroup[0]}` : null;
            const pairChanged = !!currentGroup && currentPairKey !== lastCurrentPairKey;
            if (currentGroup) renderedPairKey = currentPairKey;
            const shootingTag = !isShooting ? ''
                : lastGroupLeft
                    ? `<span class="bg-red-600 text-white text-[11px] px-1.5 py-0.5 rounded-full font-black leading-none ring-2 ring-red-200">${groupsLeft[0].length === 2 ? 'Last pair' : 'Last target'}</span>`
                    : '<span class="bg-orange-500 text-white text-[11px] px-1.5 py-0.5 rounded-full font-bold leading-none">Shooting</span>';
            const gridHtml = groups.map(shotIdxs => {
                const isExtra = st.extraClay && shotIdxs.includes(total - 1);
                if (shotIdxs.length === 2) pairNo++;
                // Caption above each stack says what's being thrown: a pair number, the +1, or the STR/CSP format.
                const caption = HAS_PRESENTATION_MAP
                    ? formatCaption[standFormatMap[shotIdxs[0]] || 'single']
                    : (isExtra ? '+1 single' : (st.labels ? '' : (singleTargetsOn() ? `${shotIdxs[0] + 1}` : `${st.simPairs ? 'Sim pair' : 'Pair'} ${pairNo}`)));
                // DTL: H = 1st-barrel kill, 2 = 2nd-barrel kill, M = lost.
                const markOf = (idx) => hits[idx] === true && barrelPointsOn() && isSecondBarrel(s.id, st.id, idx) ? 2 : hits[idx];
                const scoreBtn = (idx, val) => {
                    const selected = markOf(idx) === val;
                    const what = val === 2 ? 'second barrel kill' : (val ? (barrelPointsOn() ? 'first barrel kill' : 'hit') : (barrelPointsOn() ? 'lost' : 'miss'));
                    return `<button onclick="toggleHit(${s.id},${st.id},${idx},${val},this)" aria-pressed="${selected}" aria-label="${escapeHtml(s.name)}, target ${idx + 1}, ${what}" class="${scoreBtnClass(selected, val !== false)}">${val === 2 ? '2' : (val ? 'H' : 'M')}</button>`;
                };
                const presentationBadges = shotIdxs.map(idx => {
                    const value = standPresentationMap[idx];
                    return `<div class="flex-1 min-w-0 h-6 rounded-md bg-slate-100 border border-slate-200 px-1 text-[11px] font-bold text-slate-700 flex items-center justify-center">${value ? presentationLabel(value - 1) : '–'}</div>`;
                }).join('');
                const labels = shotIdxs.map(idx => st.labels?.[idx] ?? '');
                const groupDone = shotIdxs.every(idx => hits[idx] !== null && hits[idx] !== undefined);
                return `<div class="${isExtra ? 'pair-stack pair-extra' : 'pair-stack'}${shotIdxs === currentGroup ? ` pair-current${pairChanged ? ' pair-grow' : ''}` : ''}" data-shots="${shotIdxs.length}" data-first="${shotIdxs[0]}" data-last="${shotIdxs[shotIdxs.length - 1]}" ${groupDone ? 'data-done' : ''} style="flex:${shotIdxs.length} 1 0; min-width:${shotIdxs.length * 40 + 8}px; --shots:${shotIdxs.length};">
                    ${caption ? `<div class="text-[11px] font-bold text-slate-700 text-center leading-none pt-0.5">${caption}</div>` : ''}
                    <div class="flex gap-1">${shotIdxs.map(idx => scoreBtn(idx, true)).join('')}</div>
                    ${barrelPointsOn() ? `<div class="flex gap-1">${shotIdxs.map(idx => scoreBtn(idx, 2)).join('')}</div>` : ''}
                    <div class="flex gap-1">${shotIdxs.map(idx => scoreBtn(idx, false)).join('')}</div>
                    ${HAS_PRESENTATION_MAP ? `<div class="flex gap-1">${presentationBadges}</div>` : ''}
                    ${labels.some(Boolean) ? `<div class="flex gap-1 text-xs font-bold text-slate-600 text-center">${labels.map(l => `<div class="flex-1">${escapeHtml(l)}</div>`).join('')}</div>` : ''}
                </div>`;
            }).join('');
            const finished = shooterStandStats(s.id, st).completed;
            const rowOpened = openShooterRows.has(`${st.id}:${s.id}`);
            if (finished && !isShooting && !currentGroup && !rowOpened) {
                // Scorecard marks: a green / for a hit, a red O for a miss (shape as well as colour,
                // for sunlight and colour blindness); a grey dash if not shot.
                const mark = (path, cls) => `<svg class="w-4 h-4 ${cls}" viewBox="0 0 16 16" aria-hidden="true">${path}</svg>`;
                const dot = (h, second) => second
                    ? mark('<text x="8" y="13" text-anchor="middle" font-size="14" font-weight="900" fill="currentColor">2</text>', 'text-emerald-600')
                    : h === true
                    ? mark('<path d="M11.5 2L4.5 14" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>', 'text-emerald-600')
                    : h === false
                        ? mark('<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="2.75"/>', 'text-red-600')
                        : mark('<path d="M4 8h8" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>', 'text-slate-400');
                const dots = groups.map(g => `<span class="inline-flex gap-0.5">${g.map(idx => dot(hits[idx], barrelPointsOn() && hits[idx] === true && isSecondBarrel(s.id, st.id, idx))).join('')}</span>`).join('')
                    + (optionOnThisStand ? `<span class="inline-flex gap-0.5 items-center">${dot(optionHit)}<span class="text-[11px] font-bold text-orange-700 ml-0.5">${escapeHtml(OPTION.label || 'OPT')}</span></span>` : '');
                row.className = 'p-2.5';
                row.innerHTML = `<button type="button" onclick="toggleShooterRow(${s.id})" aria-expanded="false" aria-label="${escapeHtml(s.name)}, ${count} of ${possible}. Show the scores" class="w-full text-left px-1 space-y-1.5">
                    <span class="flex justify-between items-center gap-2">
                        <span class="flex items-center gap-1.5 min-w-0">
                            <span class="text-sm font-black uppercase truncate max-w-[160px] tracking-tight">${escapeHtml(s.name)}</span>
                            ${i === 0 && ROTATE ? '<span class="border border-slate-300 text-slate-600 text-[11px] px-1.5 py-0.5 rounded-full font-semibold leading-none">First up</span>' : ''}${pegTag}
                        </span>
                        <span class="flex items-center gap-1.5 flex-shrink-0">
                            <span class="text-xl font-black italic text-slate-900">${count}<span class="text-slate-600 text-xs not-italic font-bold ml-0.5">/${possible}</span>${ptsHtml}</span>
                            <i data-lucide="chevron-down" class="w-4 h-4 text-slate-500"></i>
                        </span>
                    </span>
                    <span class="flex flex-wrap items-center gap-x-2 gap-y-1" aria-hidden="true">${dots}</span>
                </button>`;
                sArea.appendChild(row);
                continue;
            }
            const foldBtn = finished && rowOpened && !isShooting && !currentGroup
                ? `<button type="button" onclick="toggleShooterRow(${s.id})" aria-expanded="true" aria-label="Fold ${escapeHtml(s.name)}'s scores" title="Fold" class="pointer-events-auto w-8 h-8 -my-1 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"><i data-lucide="chevron-up" class="w-4 h-4"></i></button>`
                : '';
            const optionHtml = optionOnThisStand ? (() => {
                const optLabel = OPTION.label || 'OPT';
                const optBtn = (val) => `<button onclick="toggleOptionHit(${s.id},${st.id},${val})" aria-pressed="${optionHit === val}" aria-label="${escapeHtml(s.name)}, option target, ${val ? 'hit' : 'miss'}" class="${scoreBtnClass(optionHit === val, val)}">${val ? 'H' : 'M'}</button>`;
                return `<div class="pair-stack pair-extra" data-shots="1" ${optionHit !== null ? 'data-done' : ''} style="flex:1 1 0; min-width:48px; --shots:1;">
                    <div class="flex gap-1">${optBtn(true)}</div>
                    <div class="flex gap-1">${optBtn(false)}</div>
                    <div class="flex gap-1 text-xs font-bold text-orange-700 text-center"><div class="flex-1">${escapeHtml(optLabel)}</div></div>
                </div>`;
            })() : '';

            row.innerHTML = `<div class="flex justify-between items-center gap-2 px-1">
                <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <span class="text-sm font-black uppercase truncate max-w-[160px] tracking-tight">${escapeHtml(s.name)}</span>
                    ${i === 0 && ROTATE ? '<span class="border border-slate-300 text-slate-600 text-[11px] px-1.5 py-0.5 rounded-full font-semibold leading-none">First up</span>' : ''}${pegTag}
                    ${shootingTag}
                    ${shooterStandSelect}
                </div>
                <div class="flex items-center gap-1 flex-shrink-0"><div class="text-xl font-black italic text-slate-900">${count}<span class="text-slate-600 text-xs not-italic font-bold ml-0.5">/${possible}</span>${ptsHtml}</div>${foldBtn}</div>
            </div>
            <div ${scrollScoreRows() ? `data-score-strip="${s.id}" class="score-groups${currentGroup ? ' has-current' : ''} score-strip scrollbar-hide flex flex-wrap gap-1 w-full"` : `class="score-groups${currentGroup ? ' has-current' : ''} flex flex-wrap gap-1 w-full"`}>${gridHtml}${optionHtml}</div>`;
            sArea.appendChild(row);
        }
        lastCurrentPairKey = renderedPairKey;
        // A tap can fold things above the scores (Round setup, stand settings, Clay presentation, a
        // finished shooter's row); keep the tapped shooter's row where it was on screen.
        if (scrollAnchor) {
            const anchorRow = sArea.querySelector(`[data-shooter-row="${scrollAnchor.shId}"]`);
            if (anchorRow) {
                const shift = Math.round(anchorRow.getBoundingClientRect().top - scrollAnchor.top);
                if (shift) window.scrollBy({ top: shift, behavior: 'instant' });
            }
            scrollAnchor = null;
        }
        const tapNow = lastTap;
        // Room for the enlarged pair: half of the 50% growth above and below it (offsetHeight is the
        // unscaled height), plus a few pixels for its shadow. A ResizeObserver keeps it right when
        // the pair's size settles later (on first open the styles may still be loading).
        if (curPadObserver) curPadObserver.disconnect();
        const setCurPad = (cur) => {
            const groupsEl = cur.closest('.score-groups');
            cur.dataset.measured = `${cur.offsetWidth}x${cur.offsetHeight}`;
            if (!groupsEl || !cur.offsetHeight) return;
            let scale = 1.5;
            // Rows that wrap instead of scrolling (Skeet, Sportrap, trap): keep the enlarged group
            // inside the row and clear of its neighbours, growing less than 150% if there isn't room
            // and nudging it sideways.
            if (!cur.closest('[data-score-strip]')) {
                cur.style.setProperty('--cur-shift', '0px');
                const g = groupsEl.getBoundingClientRect(), r = cur.getBoundingClientRect();
                // Bounded by the row's edges and by the groups either side on the same line, so a
                // tap on a neighbour never lands on the enlarged group.
                const sameLine = (el) => el && Math.abs(el.getBoundingClientRect().top - (r.top + r.height / 2 - el.getBoundingClientRect().height / 2)) < r.height / 2;
                const prev = cur.previousElementSibling, next = cur.nextElementSibling;
                const left = sameLine(prev) ? prev.getBoundingClientRect().right + 3 : g.left + 2;
                const right = sameLine(next) ? next.getBoundingClientRect().left - 3 : g.right - 2;
                const w = cur.offsetWidth;
                scale = Math.max(1, Math.min(1.5, (right - left) / w));
                const centre = r.left + r.width / 2, half = w * scale / 2;
                const shift = centre - half < left ? left - (centre - half) : (centre + half > right ? right - (centre + half) : 0);
                cur.style.setProperty('--cur-scale', String(scale));
                cur.style.setProperty('--cur-shift', `${Math.round(shift)}px`);
            }
            groupsEl.style.setProperty('--cur-pad', `${Math.ceil(cur.offsetHeight * (scale - 1) / 2) + 6}px`);
        };
        // When the pair's size settles, also redo its strip's spacers and centre it again.
        const recentreStrip = (cur) => {
            const strip = cur.closest('[data-score-strip]');
            if (!strip || !strip.classList.contains('strip-centre')) return;
            const groups = Array.from(strip.children);
            const start = Math.max(0, Math.round((strip.clientWidth - groups[0].offsetWidth) / 2 - 4));
            strip.style.setProperty('--strip-start', `${start}px`);
            strip.style.setProperty('--strip-end', `${Math.max(0, (strip.clientWidth - groups[groups.length - 1].offsetWidth) / 2 - 4)}px`);
            lastStripStart[strip.dataset.scoreStrip] = { start, width: strip.clientWidth };
            strip.scrollLeft = stripLeftToCentre(strip, cur);
            updateStripFade(strip);
        };
        curPadObserver = window.ResizeObserver ? new ResizeObserver(entries => entries.forEach(e => {
            // Only act on a real change from the size measured at render.
            const cur = e.target;
            if (`${cur.offsetWidth}x${cur.offsetHeight}` === cur.dataset.measured) return;
            setCurPad(cur);
            recentreStrip(cur);
        })) : null;
        sArea.querySelectorAll('.score-groups.has-current .pair-current').forEach(cur => {
            setCurPad(cur);
            if (curPadObserver) curPadObserver.observe(cur);
        });
        if (scrollScoreRows()) positionScoreStrips(sArea, st, prevStripScroll);
        lastTap = null;
        if (shootingRow && shooterChanged && (tapNow || centreShooterNext)) centreShootingRow(shootingRow);
        centreShooterNext = false;

        // Leaderboard
        const lbHeader = document.getElementById('lb-header');
        lbHeader.innerHTML = `<th class="p-2 border-b text-left w-14 text-slate-800">${ROUND_LABEL}</th>`;
        const perf = state.shooters.map(sh => {
            let totalH = 0, totalAtt = 0;
            state.stands.forEach(stnd => {
                if (state.hits[sh.id]?.[stnd.id]) {
                    totalH += state.hits[sh.id][stnd.id].filter(h => h === true).length;
                    totalAtt += state.hits[sh.id][stnd.id].filter(h => h !== null).length;
                }
            });
            const opt = state.optionHits?.[sh.id];
            if (opt && opt.hit !== null && opt.hit !== undefined) {
                if (opt.hit === true) totalH++;
                totalAtt++;
            }
            const pct = totalAtt > 0 ? Math.round((totalH / totalAtt) * 100) : null;
            return { ...sh, t: totalH, pts: barrelPointsOn() ? getShooterPoints(sh.id) : null, att: totalAtt, pct, isStraight: totalH === totalAtt && totalH > 0 };
        }).sort((a, b) => (barrelPointsOn() ? b.pts - a.pts : 0) || b.t - a.t);
        perf.forEach(sh => {
            lbHeader.innerHTML += `<th class="p-1.5 border-b border-l border-slate-200 text-center align-bottom"><div class="break-words leading-tight min-w-[56px]">${sh.isStraight ? '&#128293;<br>' : ''}${escapeHtml(sh.name)}</div></th>`;
        });

        const lbBody = document.getElementById('lb-body'); lbBody.innerHTML = '';
        const completedDifficulties = state.stands.map(completedStandDifficulty).filter(Boolean);
        const hardId = completedDifficulties.slice().sort((a, b) => a.avg - b.avg)[0]?.id;

        state.stands.forEach((stand, idx) => {
            let row = `<td class="p-2 font-semibold border-b border-slate-200 text-slate-800 whitespace-nowrap">${standName(stand)}${stand.extraClay ? '+1' : ''} ${stand.id === hardId ? '&#10071;' : ''}</td>`;
            perf.forEach(sh => {
                const base = state.hits[sh.id]?.[stand.id]?.filter(h => h === true).length || 0;
                const opt = getOptionHitForStand(sh.id, stand.id) === true ? 1 : 0;
                const ptsCell = barrelPointsOn() && state.hits[sh.id]?.[stand.id]?.some(h => h !== null && h !== undefined)
                    ? `<div class="text-[11px] font-semibold text-slate-600 leading-none mt-0.5">${standPoints(sh.id, stand)} pts</div>` : '';
                row += `<td class="p-2 text-center border-b border-l border-slate-200 font-black text-sm">${base + opt}${ptsCell}</td>`;
            });
            const tr = document.createElement('tr');
            tr.className = state.activeIdx === idx ? 'bg-orange-50' : '';
            tr.innerHTML = row;
            lbBody.appendChild(tr);
        });

        const f = document.getElementById('lb-footer');
        const scheduledClays = scheduledRoundTargets() + (OPTION ? 1 : 0);
        let fRow = `<tr class="bg-slate-600 text-white font-black"><td class="p-2 text-xs">Total<br><span class="text-[11px] text-slate-100 font-semibold">of ${scheduledClays}</span></td>`;
        perf.forEach(sh => {
            const pctHtml = sh.pct === null ? '' : `<div class="text-xs text-slate-100 font-semibold leading-none mt-0.5">${sh.pct}%</div>`;
            const ptsHtml = barrelPointsOn() ? `<div class="text-xs text-orange-200 font-bold leading-none mt-0.5">${sh.pts} pts</div>` : '';
            fRow += `<td class="p-2 text-center text-lg border-l border-slate-500">${sh.t}${ptsHtml}${pctHtml}</td>`;
        });
        f.innerHTML = fRow + '</tr>';

        document.getElementById('nav-prev').disabled = state.isLocked || state.activeIdx === 0;
        document.getElementById('nav-next').disabled = state.isLocked || state.activeIdx === state.stands.length - 1;

        if (window.lucide) lucide.createIcons();
        updateWakeLock();
    }

    // Keep the screen on while a round is being shot: some targets scored, some still to shoot,
    // round not locked, page visible. Phones drop the lock when the page is hidden, so it's asked
    // for again on return. Browsers without the Screen Wake Lock API are simply left alone.
    let wakeLock = null, wakeLockPending = false;
    function wantWakeLock() {
        if (document.visibilityState !== 'visible' || state.isLocked || !state.shooters.length) return false;
        let shot = 0, left = false;
        for (const st of state.stands) for (const sh of state.shooters) {
            const stats = shooterStandStats(sh.id, st);
            shot += stats.shot;
            if (!stats.completed) left = true;
        }
        return shot > 0 && left;
    }
    async function updateWakeLock() {
        if (!('wakeLock' in navigator) || wakeLockPending) return;
        const want = wantWakeLock();
        if (want && !wakeLock) {
            wakeLockPending = true;
            try {
                const lock = await navigator.wakeLock.request('screen');
                wakeLock = lock;
                lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
            } catch (e) { wakeLock = null; }
            wakeLockPending = false;
            if (!wantWakeLock()) updateWakeLock();
        } else if (!want && wakeLock) {
            const lock = wakeLock;
            wakeLock = null;
            lock.release().catch(() => {});
        }
    }
    document.addEventListener('visibilitychange', () => updateWakeLock());

    // Service workers are only allowed on http(s) origins. Under `file://` the origin is
    // "null" and the browser rejects registration outright — skip it entirely so we don't
    // spam the console when the file is opened directly (double-click / preview).
    if ('serviceWorker' in navigator && (location.protocol === 'http:' || location.protocol === 'https:')) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('./service_worker.js').catch(err => console.warn('SW registration failed', err));
        });
    }

    window.ClayScorerCloud = {
        getDiscipline: () => ({
            id: D.id,
            name: D.name,
            code: D.code,
            storageKey: D.storageKey
        }),
        getCurrentState: () => cloneData(state),
        getHistory: () => cloneData(readHistory()),
        saveCurrent: () => save(),
        replaceHistory,
        loadRound: (key) => window.loadRound(key),
        refreshCurrentRoundFromHistory,
        // Regular shooters (synced by server-sync.js): replace without re-stamping updatedAt.
        getRegularsStore: () => readRegularsStore(),
        replaceRegulars(store) {
            try { localStorage.setItem(REGULARS_KEY, JSON.stringify({ items: Array.isArray(store.items) ? store.items : [], updatedAt: store.updatedAt || 0 })); } catch (e) {}
            renderRegularsDialog();
            render();
        }
    };

    // Weather for the round (assets/weather.js). Stored only when there's something to keep.
    window.ClayScorerWeatherHost = {
        get: () => (state.weather ? JSON.parse(JSON.stringify(state.weather)) : null),
        set(w) {
            if (w && ((w.entries && w.entries.length) || w.place)) state.weather = w; else delete state.weather;
            render(); save();
        },
        round: () => ({ date: state.date || '', ground: state.ground || '', event: state.event || '' })
    };

    // Read-only snapshot of the current round for assets/presentation.js (the slide deck).
    // Targets are listed in card order with how they were thrown, per shooter, because on
    // Sportrap/Compak each shooter's round follows the format of the stand they started on.
    window.ClayScorerDeck = {
        getData() {
            const kindOf = (stand, formatMap, group) => {
                if (group.length === 2) {
                    if (pairsVariant()) return 'sim pair';
                    if (HAS_PRESENTATION_MAP) return formatMap[group[0]] === 'sim' ? 'sim pair' : 'report pair';
                    if (stand.labels) return 'double';
                    return stand.simPairs ? 'sim pair' : 'report pair';
                }
                if (!D.fixedStands && stand.extraClay && group[0] === standTargets(stand) - 1) return '+1 single';
                return 'single';
            };
            const shooters = shootersByTotal().map(sh => {
                const stands = state.stands.map(st => {
                    const setupStand = HAS_PRESENTATION_MAP ? (state.stands.find(x => x.id === getShooterRoundStand(sh.id, st.id)) || st) : st;
                    const formatMap = HAS_PRESENTATION_MAP ? getStandFormatMap(setupStand) : [];
                    const total = standTargets(st);
                    const hits = Array.from({ length: total }, (_, i) => {
                        const v = state.hits[sh.id]?.[st.id]?.[i];
                        return v === true || v === false ? v : null;
                    });
                    const groups = shotGroups(st, formatMap).map(g => ({ idx: g, kind: kindOf(st, formatMap, g) }));
                    // Each clay's described presentation (type + distance band), or null.
                    const presMap = HAS_PRESENTATION_MAP ? getStandPresentationMap(setupStand) : null;
                    const clays = hits.map((_, i) => {
                        let meta;
                        if (presMap) meta = presMap[i] ? setupStand.clayMeta?.[presMap[i] - 1] : null;
                        else if (!D.fixedStands) meta = st.clayMeta?.[i >= st.targets ? 2 : i % 2];
                        else meta = st.clayMeta?.[i];
                        return meta && (meta.presentation || meta.distance) ? { presentation: meta.presentation || '', distance: meta.distance || '' } : null;
                    });
                    return { standId: standName(st), hits, groups, clays };
                });
                const opt = state.optionHits?.[sh.id];
                return {
                    id: sh.id, name: sh.name || 'Shooter', cpsa: sh.cpsa || '', cls: sh.class || '',
                    gun: sh.gun || '', cartridges: sh.cartridges || '',
                    stands,
                    option: OPTION && opt && (opt.hit === true || opt.hit === false) ? { standId: opt.standId, hit: opt.hit } : null
                };
            });
            return {
                discipline: { id: D.id, name: disciplineTitle(), code: D.code },
                standLabel: ROUND_LABEL,
                optionLabel: OPTION ? (OPTION.label || 'OPT') : null,
                ground: state.ground || '', event: state.event || '', date: state.date || '',
                registered: !!state.registered,
                // The deck shows stand ids as labels, so it gets the display name (Olympic Skeet's "4D").
                stands: state.stands.map(st => ({ id: standName(st), targets: standTargets(st), extraClay: !!st.extraClay, ...(st.simPairs ? { sim: true } : {}) })),
                shooters,
                deckTitle: state.deckTitle || '',
                notes: state.notes || '',
                deckTone: state.deckTone || '',
                deckAi: state.deckAi || null,
                weather: window.ClayWeather ? ClayWeather.summary(state.weather) : '',
                weatherEntries: window.ClayWeather && state.weather?.entries ? state.weather.entries.map(e => ClayWeather.norm(e)) : [],
                filenameStem: filenameStem()
            };
        },
        setDeckTitle(title) {
            const t = String(title || '').trim();
            if (t) state.deckTitle = t; else delete state.deckTitle;
            save();
        },
        // Presentation tone and "Write with AI" lines: stored with the round only once set.
        setDeckTone(tone) {
            if (['gentle', 'savage'].includes(tone)) state.deckTone = tone; else delete state.deckTone;   // cheeky = default, not stored
            save();
        },
        setDeckAi(ai) {
            if (ai && ai.text) state.deckAi = ai; else delete state.deckAi;
            save();
        },
        notify: (m, tone) => notify(m, tone),
        pdfFromCanvases: (canvases, wPt, hPt) => pdfFromCanvases(canvases, wPt, hPt),
        shareFiles: (files) => shareOrDownload(files),
        saveFiles: (files) => downloadFiles(files)
    };

    document.addEventListener('DOMContentLoaded', () => {
        state = makeDefaultState();
        mountSkeleton();
        setupPortraitScoring();
        setupIdleRecentre();
        // The stand nav sticks just under the header. Observe rather than measure once: the Tailwind
        // CDN styles the header after this runs, so its first measured height is unstyled.
        const header = document.getElementById('app-header');
        const syncHeaderHeight = () => document.documentElement.style.setProperty('--header-h', `${header.offsetHeight}px`);
        syncHeaderHeight();
        if (window.ResizeObserver) new ResizeObserver(syncHeaderHeight).observe(header);
        else window.addEventListener('resize', syncHeaderHeight);
        // Only show the offline pill when there's actually no connection — scoring works either way.
        const syncOnlineStatus = () => {
            const el = document.getElementById('offline-status');
            if (!el) return;
            el.classList.toggle('hidden', navigator.onLine);
            el.classList.toggle('inline-flex', !navigator.onLine);
        };
        syncOnlineStatus();
        window.addEventListener('online', syncOnlineStatus);
        window.addEventListener('offline', syncOnlineStatus);
        // History rows are re-rendered as innerHTML, so we delegate clicks from the stable parent.
        document.getElementById('history-section').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-history-action]');
            if (!btn) return;
            const key = btn.dataset.historyKey;
            const action = btn.dataset.historyAction;
            if (action === 'load') window.loadRound(key);
            else if (action === 'delete') window.deleteRound(key);
        });
        document.addEventListener('click', (e) => {
            if (e.target.closest('#history-dropdown, #cloud-dropdown, #export-dropdown, #history-menu-btn, #cloud-menu-btn, #export-menu-btn')) return;
            window.closeHeaderMenus();
        });
        document.addEventListener('click', (e) => {
            if (e.target.closest('[data-clay-meta-control]')) return;
            closeClayMetaControls();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                window.closeRegulars();
                window.closeScorecard();
                window.closeHeaderMenus();
                closeClayMetaControls();
            }
        });
        load();
        // Make sure a loaded named round is present in the history dict — otherwise a
        // previous session's typing (which no longer writes history on every keystroke)
        // could leave state named but history empty until the user next mutates something.
        if (isNamedRound(state)) save();
        render();
        applyPendingImport();
    });
})();
