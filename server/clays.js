/* Clay presentation text → clay fields, for the scorer's "Fill in clays" button.
 *
 * The browser sends one stand's free text (ESP) or the course text (STR/CSP) plus the labels of
 * the clays it can describe ("Clay 1", "Clay 2", "Extra" / "A", "B"… / "1/A"…). Claude returns,
 * per clay, only what the text states, using the app's own option values (structured JSON), plus
 * the parts it couldn't place. The browser shows a review and fills only empty fields.
 * Nothing is stored here.
 *
 * Needs ANTHROPIC_API_KEY. CLAY_TEXT_MODEL picks the model (default claude-opus-5-5).
 * CLAY_TEXT_MOCK=1 returns a canned reading (tests and screenshots; no API call, no cost).
 */
import Anthropic from '@anthropic-ai/sdk';

const MODEL = process.env.CLAY_TEXT_MODEL || 'claude-opus-5-5';
const MOCK = process.env.CLAY_TEXT_MOCK === '1';
const MAX_TEXT = 4000;
let client = null;

export const clayTextAvailable = () => MOCK || !!process.env.ANTHROPIC_API_KEY;

export class ClayTextError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

// Must match CLAY_META_OPTIONS in assets/scorer.js.
const OPTIONS = {
    presentation: ['Crosser', 'Teal', 'Rabbit', 'Driven', 'Overhead', 'Looper', 'Chondelle', 'Battue', 'Crow', 'Rabbue'],
    lateral: ['LR', 'RL'],
    depth: ['Away', 'Towards'],
    distance: ['0-5', '5-10', '10-15', '15-20', '20-30', '30+'],
    starting: ['Low', 'Mid', 'High'],
    travelling: ['Up', 'Level', 'Down'],
    claySize: ['Std110', 'Midi90', 'Mini70'],
    clayFace: ['Edge', 'Belly', 'Top'],
    clayVisibility: ['Full', 'Part'],
    colour: ['Orange', 'Black', 'Pink', 'Green']
};
const FIELDS = Object.keys(OPTIONS);

const SYSTEM = `You turn a clay pigeon shooter's free-text description of a stand's (or a course's) clays into structured fields. UK CPSA disciplines: English Sporting (ESP), Sportrap (STR), Compak Sporting (CSP).

You get the discipline, the labels of the clays to fill in, and the text.
- English Sporting: "Clay 1" is the first clay of every pair on the stand and "Clay 2" the second; "Extra" is a +1 single clay. "First bird", "1st", "lead" mean Clay 1; "second", "2nd", "follow-up" mean Clay 2. "A pair of crossers" or "both" describes Clay 1 and Clay 2. If the text describes one clay with no position, it is Clay 1 unless it clearly says both.
- Sportrap / Compak: each label is a trap (A, B, C… or 1/A, 2/B…). Match the text's letters or numbers to the labels.

For every clay return each field's value only when the text states it or a clay shooter would read it as certainly meant; otherwise "".
- presentation: Crosser, Teal (springing teal, rising steeply), Rabbit (rolling along the ground), Driven (an incomer / driven bird flying in towards the shooter: "incomer" means Driven), Overhead, Looper (curling arc), Chondelle (chandelle: rises and curves), Battue (thin clay that turns over and drops), Crow (fast, flies flat), Rabbue (rabbit-battue variant). Don't call a bird Driven or Teal just from a direction word.
- lateral: LR (left to right) or RL (right to left). depth: Away (going away, outgoing) or Towards (incoming, towards you). Quartering = one of each, if the side is stated.
- distance: metre band; convert yards (1 yd = 0.91 m) and words only when a number or clear phrase is given ("close" alone is not enough). 0-5, 5-10, 10-15, 15-20, 20-30, 30+.
- starting: where it starts (Low, Mid, High). travelling: Up (rising), Level, Down (dropping, falling).
- claySize: Std110 (standard), Midi90 (midi), Mini70 (mini). Battue clays are not a size.
- clayFace: Edge (edge-on), Belly (showing its underside / belly), Top (showing its top / dome). clayVisibility: Full or Part (only if stated).
- colour: Orange, Black, Pink, Green.

"unmatched": short quotes of any parts of the text that describe the clays but don't fit these fields or labels (e.g. speeds, "fast", a trap letter that isn't listed, "springs from behind the bush"). Leave out filler words. Return one entry in "clays" per label given, in the same order, with the label exactly as given.`;

const STR = { type: 'string' };
const SCHEMA = {
    type: 'object', additionalProperties: false, required: ['clays', 'unmatched'],
    properties: {
        clays: {
            type: 'array',
            items: {
                type: 'object', additionalProperties: false, required: ['label', ...FIELDS],
                properties: { label: STR, ...Object.fromEntries(FIELDS.map(f => [f, { type: 'string', enum: [...OPTIONS[f], ''] }])) }
            }
        },
        unmatched: { type: 'array', items: STR }
    }
};

// Keeps only known labels and allowed values, one entry per label in the browser's order.
function clean(json, labels) {
    const byLabel = new Map((json.clays || []).filter(c => c && typeof c.label === 'string').map(c => [c.label.trim().toLowerCase(), c]));
    const clays = labels.map(label => {
        const c = byLabel.get(label.toLowerCase()) || {};
        const out = { label };
        FIELDS.forEach(f => { out[f] = OPTIONS[f].includes(c[f]) ? c[f] : ''; });
        return out;
    });
    const unmatched = (json.unmatched || []).filter(u => typeof u === 'string' && u.trim()).map(u => u.trim().slice(0, 200)).slice(0, 20);
    return { clays, unmatched };
}

export async function interpretClayText({ discipline, text, labels }) {
    if (typeof text !== 'string' || !text.trim()) throw new ClayTextError(400, 'Type a description first.');
    if (text.length > MAX_TEXT) throw new ClayTextError(400, `That description is too long (over ${MAX_TEXT} characters).`);
    if (!Array.isArray(labels) || !labels.length || labels.length > 20 || !labels.every(l => typeof l === 'string' && l.trim() && l.length <= 20)) throw new ClayTextError(400, 'No clays to fill in.');
    const names = { sporting: 'English Sporting', sportrap: 'Sportrap', compak: 'Compak Sporting' };
    if (!names[discipline]) throw new ClayTextError(400, 'This discipline has no clay descriptions.');
    if (MOCK) return { ...mockResult(labels), model: 'mock' };

    client = client || new Anthropic();
    try {
        const stream = client.beta.messages.stream({
            model: MODEL, max_tokens: 8000,
            betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
            output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
            system: SYSTEM,
            messages: [{ role: 'user', content: `Discipline: ${names[discipline]}\nClay labels: ${JSON.stringify(labels)}\n\nText:\n<text>\n${text}\n</text>` }]
        });
        const message = await stream.finalMessage();
        if (message.stop_reason === 'refusal') throw new ClayTextError(422, 'The description couldn’t be read. Describe the clays yourself.');
        if (message.stop_reason === 'max_tokens') throw new ClayTextError(422, 'The reading ran out of room. Try a shorter description.');
        const out = message.content.filter(b => b.type === 'text').map(b => b.text).join('');
        let json;
        try { json = JSON.parse(out); } catch { throw new ClayTextError(502, 'The reading came back garbled. Try again.'); }
        return { ...clean(json, labels), model: message.model };
    } catch (err) {
        if (err instanceof ClayTextError) throw err;
        if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw new ClayTextError(503, 'The server’s Anthropic API key was rejected. Ask the administrator to check ANTHROPIC_API_KEY.');
        if (err instanceof Anthropic.RateLimitError) throw new ClayTextError(429, 'The reader is busy. Try again in a minute.');
        if (err instanceof Anthropic.BadRequestError) throw new ClayTextError(400, `The description couldn’t be read: ${err.message}`);
        if (err instanceof Anthropic.APIError) throw new ClayTextError(502, `Reading the description failed (${err.status ?? 'network'}). Try again.`);
        throw err;
    }
}

// CLAY_TEXT_MOCK=1: a fixed reading (first clay a left-to-right crosser at 20–30 m, second a rabbit).
function mockResult(labels) {
    const blank = Object.fromEntries(FIELDS.map(f => [f, '']));
    return {
        clays: labels.map((label, i) => ({
            label, ...blank,
            ...(i === 0 ? { presentation: 'Crosser', lateral: 'LR', distance: '20-30' } : {}),
            ...(i === 1 ? { presentation: 'Rabbit', lateral: 'RL' } : {})
        })),
        unmatched: ['(mock reading)']
    };
}
