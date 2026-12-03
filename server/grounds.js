/* CPSA grounds list for the Registered competition ground lookup.
 *
 * The server keeps its own copy in DATA_DIR/cpsa-grounds.json ({ updatedAt, items }), rebuilt
 * from https://www.clayshooting.co.uk/directory once a week (checked at start-up and every
 * 6 hours) and on demand (POST /api/cpsa-grounds/refresh, throttled). Until the first download
 * succeeds it serves the list bundled with the app (assets/cpsa-grounds.json). The parsing
 * matches docs/tools/update-cpsa-grounds.py.
 */
import { readFile, writeFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';

const URL_DIRECTORY = 'https://www.clayshooting.co.uk/directory';
export const WEEK = 7 * 24 * 3600 * 1000;
const FORCE_GAP = 10 * 60 * 1000;          // a forced refresh hits the website at most every 10 minutes

const decode = (s) => s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
const text = (frag) => decode(frag.replace(/<[^>]+>/g, '')).trim();

export function parseDirectory(page) {
    const grounds = new Map();
    for (const card of page.split('<div class="gc">').slice(1)) {
        const name = card.match(/<h3><a href="\/clubs\/[^"]+">([\s\S]*?)<\/a><\/h3>/);
        if (!name) continue;
        const where = card.match(/<p class="gc-where">[\s\S]*?<span>([\s\S]*?)<\/span>/);
        const about = card.match(/<p class="gc-about">([\s\S]*?)<\/p>/);
        const g = { name: text(name[1]), county: where ? text(where[1]).split(',')[0].trim() : '' };
        if (about && text(about[1]).includes('CPSA affiliated')) g.cpsa = true;
        if (g.name) grounds.set(g.name.toLowerCase(), g);
    }
    return [...grounds.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

export function createGrounds({ appDir, dataDir }) {
    const file = path.join(dataDir, 'cpsa-grounds.json');
    const bundled = path.join(appDir, 'assets', 'cpsa-grounds.json');
    let current = null;            // { updatedAt, source: 'web' | 'bundled', items }
    let inFlight = null;
    let lastAttempt = 0;

    async function load() {
        if (current) return current;
        try {
            const saved = JSON.parse(await readFile(file, 'utf8'));
            if (Array.isArray(saved.items) && saved.items.length) return (current = { updatedAt: saved.updatedAt, source: 'web', items: saved.items });
        } catch { /* no saved copy yet */ }
        let items = [], updatedAt = 0;
        try { items = JSON.parse(await readFile(bundled, 'utf8')); updatedAt = (await stat(bundled)).mtimeMs; } catch { /* none bundled */ }
        return (current = { updatedAt: Math.round(updatedAt), source: 'bundled', items: Array.isArray(items) ? items : [] });
    }

    // Download and parse the directory; keeps the old list when the page looks wrong.
    function refresh() {
        if (inFlight) return inFlight;
        lastAttempt = Date.now();
        inFlight = (async () => {
            try {
                const res = await fetch(URL_DIRECTORY, { headers: { 'User-Agent': 'ClayScorer ground list' }, signal: AbortSignal.timeout(60_000) });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const items = parseDirectory(await res.text());
                if (items.length < 100) throw new Error(`only ${items.length} grounds found (page layout changed?)`);
                const next = { updatedAt: Date.now(), source: 'web', items };
                await writeFile(`${file}.tmp`, JSON.stringify({ updatedAt: next.updatedAt, items }));
                await rename(`${file}.tmp`, file);
                current = next;
                console.log(`[clayscorer] CPSA grounds list updated: ${items.length} grounds.`);
                return { ok: true };
            } catch (err) {
                console.warn(`[clayscorer] CPSA grounds refresh failed: ${err.message}`);
                return { ok: false, error: err.message };
            } finally { inFlight = null; }
        })();
        return inFlight;
    }

    // Weekly: refresh when the saved list is a week old (or there is none from the web yet).
    async function refreshIfStale() {
        const c = await load();
        if (c.source !== 'web' || Date.now() - c.updatedAt >= WEEK) await refresh();
    }

    // Forced by a user after a failed lookup: at most one download every FORCE_GAP.
    async function forceRefresh() {
        if (Date.now() - lastAttempt < FORCE_GAP) return { ok: false, throttled: true, list: await load() };
        const r = await refresh();
        return { ...r, list: await load() };
    }

    function start() {
        refreshIfStale().catch(() => {});
        setInterval(() => refreshIfStale().catch(() => {}), 6 * 3600 * 1000).unref();
    }

    return { load, forceRefresh, start };
}
