import { buildActiveFingerprintIndex, fingerprintChat, FINGERPRINT_VERSION, messageFingerprintPayload } from './message-fingerprint.js';

const BRANCH_VERSION = 1;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const indexKey = key => /^(0|[1-9]\d*)$/.test(key) && Number.isSafeInteger(Number(key));

function validSwipe(message, swipe) {
    if (!record(message) || typeof message.mes !== 'string' || !Number.isSafeInteger(swipe) || swipe < 0) return false;
    if (message.swipes == null) return swipe === 0;
    if (!Array.isArray(message.swipes)) return false;
    if (typeof message.swipes[swipe] === 'string') return true;
    // In non-stream mode the awaited MESSAGE_RENDERED event precedes ST
    // finalizing swipes[]. Only the live, finalized message can supply it
    // here. A JSONL read has string dates and cannot take this exception.
    return swipe === message.swipe_id && swipe === message.swipes.length - 1 &&
        message.swipes[swipe] === undefined && message.gen_finished instanceof Date;
}

function chatScope(ctx) {
    const groupId = ctx?.groupId;
    if (groupId != null && groupId !== '') return `group:${groupId}`;
    const characterId = ctx?.characterId;
    const avatar = ctx?.characters?.[characterId]?.avatar;
    if (typeof avatar === 'string' && avatar) return `character:${avatar}`;
    return characterId == null ? '' : `character-index:${characterId}`;
}

function occurrenceValue(value) {
    if (value instanceof Date) return value.toJSON();
    return typeof value === 'string' || Number.isFinite(value) ? value : null;
}

function occurrence(message, swipe, requireGeneration) {
    const active = message.swipe_id ?? 0;
    const info = swipe === active ? message : message.swipe_info?.[swipe];
    const sent = occurrenceValue(info?.send_date);
    const started = occurrenceValue(info?.gen_started);
    const finished = occurrenceValue(info?.gen_finished);
    const groupGeneration = occurrenceValue(info?.extra?.gen_id);
    if (requireGeneration ? !(started && finished) && !groupGeneration : !sent && !groupGeneration) return '';
    return JSON.stringify([sent, started, finished, groupGeneration, message.original_avatar ?? null]);
}

// A fingerprint includes text and slot number. A generation witness, when
// present, also distinguishes two different replies with identical text.
export function matchesSnapshotOccurrence(snapshot, message, swipe) {
    const witness = snapshot?._spMeta?.branchOrigin?.occurrence;
    return !witness || witness === occurrence(message, swipe, true);
}

function rowWitness(message, swipe) {
    const identity = occurrence(message, swipe, false);
    return identity ? JSON.stringify([identity, messageFingerprintPayload(message, swipe)]) : '';
}

function getBoundary(data, ctx) {
    const boundary = data?._spBranchBoundary;
    if (!ctx?.chatMetadata?.integrity || boundary?.version !== BRANCH_VERSION ||
        boundary.integrity !== ctx.chatMetadata.integrity || !Number.isSafeInteger(boundary.inheritedMessages) ||
        boundary.inheritedMessages < 0) return null;
    return boundary;
}

/** Whether a detached projection can be staged on the child during a native save. */
export function hasBranchBoundary(data, ctx) {
    return getBoundary(data, ctx) !== null;
}

function savedSlotKeys(tracker) {
    const keys = new Set();
    const buckets = tracker?.swipeSnapshots;
    for (const [id, bucket] of Object.entries(buckets ?? {})) {
        if (!record(bucket)) continue;
        for (const [swipe, snapshot] of Object.entries(bucket)) {
            if (record(snapshot)) keys.add(id + ':' + swipe);
        }
    }
    for (const [id, snapshot] of Object.entries(tracker?.snapshots ?? {})) {
        if (!Object.hasOwn(buckets ?? {}, id) && tracker?._spSwipeSnapshotsMigrated !== true && record(snapshot)) {
            keys.add(id + ':0');
        }
    }
    return keys;
}

/**
 * Capture witnesses from a positively loaded parent while it is still active.
 * For a parent that is itself a branch, pass its filtered tracker so an old
 * copied tail can never become proof for the next generation of children.
 */
export function finalizedRows(chat) {
    return Array.isArray(chat) && chat.length>0 && chat.every(row=>
        validSwipe(row,row?.swipe_id??0) && (!row.swipes || (
            row.swipes.every(text=>typeof text==='string') &&
            row.swipes[row.swipe_id??0]===row.mes)));
}

export function captureBranchSource(ctx, tracker) {
    const scope = chatScope(ctx);
    const chatId = ctx?.chatId;
    const header = ctx?.chatMetadata;
    if (!scope || typeof chatId !== 'string' || !chatId || !Array.isArray(ctx?.chat) ||
        !header || (header.main_chat && !tracker)) return null;
    const sourceTracker = tracker ?? header.scenepulse;
    const rows = ctx.chat.map(message => {
        const length = Array.isArray(message?.swipes) ? message.swipes.length : 1;
        return Array.from({ length }, (_, swipe) => rowWitness(message, swipe));
    });
    return { chatId, scope, rows, slots: savedSlotKeys(sourceTracker) };
}

function sourceMatchesParent(ctx, source) {
    return source && source.chatId === ctx.chatMetadata.main_chat && source.scope === chatScope(ctx) &&
        source.chatId !== ctx.chatId;
}

function matchingPrefix(ctx, source) {
    const { chat } = ctx;
    let id = 0;
    while (id < chat.length && id < source.rows.length) {
        const swipe = chat[id]?.swipe_id ?? 0;
        const witness = rowWitness(chat[id], swipe);
        if (!witness || source.rows[id][swipe] !== witness) break;
        id++;
    }
    return id;
}

/**
 * Bind a newly produced snapshot to this chat and to the native generation
 * occurrence. Same prose or the same swipe index can belong to a new turn.
 * This writes to the snapshot object supplied by the caller only.
 */
export function stampBranchSnapshot(snapshot, ctx, id, swipe) {
    const owner = ctx?.chatMetadata?.integrity;
    const message = ctx?.chat?.[id];
    if (typeof owner !== 'string' || !owner || !record(snapshot) || !validSwipe(message, swipe)) return;
    if (!record(snapshot._spMeta)) snapshot._spMeta = {};
    snapshot._spMeta.branchOrigin = {
        version: BRANCH_VERSION,
        integrity: owner,
        occurrence: occurrence(message, swipe, true),
    };
}

/**
 * Project a detached tracker onto the loaded branch. This function neither
 * writes to ST nor changes the header or messages from which it reads.
 */
export function reconcileBranchMemory(data, ctx, { source, retainInactive=true } = {}) {
    const metadata = ctx?.chatMetadata;
    const chat = ctx?.chat;
    if (!metadata?.main_chat || !Array.isArray(chat) || !record(data)) return false;
    if (!['snapshots', 'swipeSnapshots', '_spArchive', 'relationshipGraph'].some(k => Object.hasOwn(data, k))) return false;

    const owner = typeof metadata.integrity === 'string' ? metadata.integrity : '';
    const boundary = getBoundary(data, ctx);
    const hasSource = !boundary && sourceMatchesParent(ctx, source);
    const sourcePrefix = hasSource ? matchingPrefix(ctx, source) : 0;
    const mirrors = record(data.snapshots) ? data.snapshots : {};
    const buckets = record(data.swipeSnapshots) ? data.swipeSnapshots : {};
    const kept = {};
    const active = {};
    const fingerprints = buildActiveFingerprintIndex(chat);
    const firstChoice = chat.findIndex(m => m?.swipes?.length > 1);
    const invalidAt = chat.findIndex(m => !validSwipe(m, m?.swipe_id ?? 0));
    const end = invalidAt === -1 ? chat.length : invalidAt;
    let inheritedMessages = boundary?.inheritedMessages ?? sourcePrefix;
    const legacyAnchors = {};
    let established = !!boundary || sourcePrefix > 0;

    for (const key of new Set([...Object.keys(buckets), ...Object.keys(mirrors)])) {
        const id = Number(key);
        if (!indexKey(key) || id >= end) continue;
        const message = chat[id];
        if (message.is_user || message.is_system) continue;
        const selected = message.swipe_id ?? 0;
        let bucket = buckets[key];
        if (!Object.hasOwn(buckets, key) && !data._spSwipeSnapshotsMigrated) {
            bucket = { [selected]: mirrors[key] };
        }
        if (!record(bucket)) continue;
        for (const [slot, snapshot] of Object.entries(bucket)) {
            const swipe = Number(slot);
            if (!indexKey(slot) || !validSwipe(message, swipe) || !record(snapshot)) continue;
            const meta = snapshot._spMeta;
            if (meta != null && !record(meta)) continue;
            const hasFingerprint = meta && ['fingerprintVersion', 'sourceFingerprint', 'parentFingerprint'].some(k => Object.hasOwn(meta, k));
            const fingerprint = swipe === selected ? fingerprints.get(id) : fingerprintChat(chat, id, swipe);
            const validFingerprint = hasFingerprint && meta.fingerprintVersion===FINGERPRINT_VERSION &&
                meta.parentFingerprint===(fingerprints.get(id-1)??'') && meta.sourceFingerprint===fingerprint;
            if (!hasFingerprint && (swipe!==0 || (firstChoice!==-1 && firstChoice<=id))) continue;

            const origin = meta?.branchOrigin;
            const validOrigin = origin?.version === BRANCH_VERSION &&
                typeof origin.integrity === 'string' && origin.integrity && typeof origin.occurrence === 'string';
            const witnessed = validOrigin && origin.occurrence &&
                origin.occurrence === occurrence(message, swipe, true);
            const own = validOrigin && owner && origin.integrity === owner &&
                (!origin.occurrence || witnessed);
            // A different earlier swipe can temporarily hide the entire suffix.
            // Retain proven slots without exposing them via the active mirror.
            if (hasFingerprint && !validFingerprint) {
                if (retainInactive && firstChoice!==-1 && firstChoice<id && meta.fingerprintVersion===FINGERPRINT_VERSION &&
                    (witnessed || (boundary?.legacyAnchors?.[key+':'+slot]?.occurrence &&
                        boundary.legacyAnchors[key+':'+slot].occurrence===occurrence(message,swipe,false)))) {
                    (kept[key]??={})[slot]=snapshot;
                }
                continue;
            }
            const consistentOrigin = !validOrigin || !origin.occurrence || witnessed;
            const slotKey = key + ':' + slot;
            const observed = id < sourcePrefix && source.slots.has(slotKey) &&
                rowWitness(message, swipe) === source.rows[id][swipe] && consistentOrigin;
            const identity = occurrence(message, swipe, false);
            const anchor = boundary?.legacyAnchors?.[slotKey];
            const anchored = identity && anchor?.occurrence === identity && anchor.fingerprint === fingerprint;
            const insideBoundary = boundary && id < boundary.inheritedMessages && (witnessed || anchored);
            const inherited = insideBoundary || observed || (!boundary && hasFingerprint && witnessed && (!hasSource || id<sourcePrefix));
            if (!own && !inherited) continue;
            established = true;
            if (inherited && !own && !boundary) {
                inheritedMessages = Math.max(inheritedMessages, id + 1);
                if (!witnessed) legacyAnchors[slotKey] = { occurrence: identity, fingerprint };
            }
            (kept[key] ??= {})[slot] = snapshot;
            if (swipe === selected) active[key] = snapshot;
        }
    }

    const newBoundary = owner && established && !boundary;
    const changed = JSON.stringify(data.swipeSnapshots) !== JSON.stringify(kept) ||
        JSON.stringify(data.snapshots) !== JSON.stringify(active);
    const hasCache = Object.hasOwn(data, '_spArchive') || Object.hasOwn(data, 'relationshipGraph');
    if (!changed && !newBoundary && !(hasCache && !boundary)) return false;
    data.swipeSnapshots = kept;
    data.snapshots = active;
    if (newBoundary) {
        data._spBranchBoundary = { version: BRANCH_VERSION, integrity: owner, inheritedMessages, legacyAnchors };
    }
    delete data._spArchive;
    delete data.relationshipGraph;
    return true;
}
