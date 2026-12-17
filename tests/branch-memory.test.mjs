import assert from 'node:assert/strict';
import { captureBranchSource, hasBranchBoundary, reconcileBranchMemory, stampBranchSnapshot } from '../src/branch-memory.js';
import { fingerprintChat, FINGERPRINT_VERSION } from '../src/message-fingerprint.js';

const date = n => new Date(n * 1000).toISOString();
const user = (mes, n) => ({ name: 'User', mes, is_user: true, send_date: date(n) });
const times = n => ({ send_date: date(n + 2), gen_started: date(n), gen_finished: date(n + 1) });
const reply = (n, mes, ...rest) => ({
    name: 'Ada', mes, swipe_id: 0, swipes: [mes, ...rest],
    ...times(n), swipe_info: [mes, ...rest].map((_, swipe) => times(n + 10 * swipe)),
});
const original = [reply(10, 'Arrival'), user('Choose', 20), reply(30, 'Red', 'Blue'), user('Continue', 50), reply(60, 'Tower', 'River')];
const context = (chat, { id = 'child', parentId = 'parent', owner = id } = {}) => ({
    chat: structuredClone(chat), chatId: id, characterId: 0, characters: [{ avatar: 'Ada.png' }],
    chatMetadata: { ...(parentId ? { main_chat: parentId } : {}), integrity: owner },
});
const snap = (ctx, id, swipe, location, { stamp = false } = {}) => {
    const value = {
        location,
        _spMeta: {
            fingerprintVersion: FINGERPRINT_VERSION,
            parentFingerprint: fingerprintChat(ctx.chat, id - 1),
            sourceFingerprint: fingerprintChat(ctx.chat, id, swipe),
        },
    };
    if (stamp) stampBranchSnapshot(value, ctx, id, swipe);
    return value;
};
const caches = { _spArchive: { characters: { future: {} } }, relationshipGraph: { future: true } };
const parent = context(original, { id: 'parent', parentId: null });
const fixture = (stamp = false) => {
    const swipes = {
        0: { 0: snap(parent, 0, 0, 'Lobby', { stamp }) },
        2: { 0: snap(parent, 2, 0, 'Red', { stamp }), 1: snap(parent, 2, 1, 'Blue', { stamp }) },
        4: { 0: snap(parent, 4, 0, 'Tower', { stamp }), 1: snap(parent, 4, 1, 'River', { stamp }) },
    };
    return {
        ...structuredClone(caches),
        chatPanels: [{ id: 'p' }],
        persona: { avatarId: 'test.png' },
        snapshots: { 0: swipes[0][0], 2: swipes[2][0], 4: swipes[4][0] },
        swipeSnapshots: swipes,
        _spSwipeSnapshotsMigrated: true,
    };
};
const choose = (ctx, id, swipe) => {
    const message = ctx.chat[id];
    Object.assign(message, { mes: message.swipes[swipe], swipe_id: swipe }, message.swipe_info[swipe]);
};
const noCaches = data => {
    assert.ok(!Object.hasOwn(data, '_spArchive'));
    assert.ok(!Object.hasOwn(data, 'relationshipGraph'));
};

{
    const data = fixture();
    const expected = structuredClone(data);
    for (const ctx of [parent, { chatMetadata: { main_chat: 'parent' } }]) {
        assert.equal(reconcileBranchMemory(data, ctx), false);
        assert.deepEqual(data, expected);
    }
}

// First visit just after stock branching. Stage the verified projection in the
// header for a later native save, leaving the file and the parent untouched now.
{
    const ctx = context(original.slice(0, 3));
    choose(ctx, 2, 1);
    ctx.chatMetadata.scenepulse = fixture();
    const before = structuredClone(ctx);
    const source = captureBranchSource(parent, ctx.chatMetadata.scenepulse);
    const data = structuredClone(ctx.chatMetadata.scenepulse);
    assert.equal(reconcileBranchMemory(data, ctx, { source }), true);
    assert.deepEqual(ctx, before);
    assert.equal(hasBranchBoundary(data, ctx), true);
    assert.equal(data._spBranchBoundary.inheritedMessages, 3);
    assert.deepEqual(data.chatPanels, before.chatMetadata.scenepulse.chatPanels);
    assert.deepEqual(data.persona, before.chatMetadata.scenepulse.persona);
    assert.deepEqual(Object.keys(data.swipeSnapshots), ['0', '2']);
    assert.equal(data.snapshots[2].location, 'Blue');
    assert.equal(data.swipeSnapshots[2][0].location, 'Red');
    assert.equal(data.swipeSnapshots[2][1].location, 'Blue');
    noCaches(data);
    assert.equal(reconcileBranchMemory(structuredClone(data), ctx), false);

    // The ordinary native saves after a reply with tracking off serialize the
    // already staged header. A second tab only receives that new JSONL.
    choose(ctx, 2, 0);
    ctx.chat.push(user('Continue', 100), reply(110, 'Tower', 'River'));
    const reopened = context(JSON.parse(JSON.stringify(ctx.chat)));
    const loaded = JSON.parse(JSON.stringify(data));
    assert.equal(fingerprintChat(reopened.chat, 4), fingerprintChat(original, 4));
    assert.equal(reconcileBranchMemory(loaded, reopened), true);
    assert.equal(loaded.snapshots[2].location, 'Red');
    assert.equal(loaded.swipeSnapshots[4], undefined);
    assert.equal(loaded._spBranchBoundary.inheritedMessages, 3);
}

// Even if the new browser loads the raw copied header without previous UI
// staging, parent records created by this patch carry generation witnesses.
{
    const cold = context(original.slice(0, 3));
    const raw = fixture(true);
    const initial = structuredClone(raw);
    reconcileBranchMemory(initial, cold);
    assert.equal(initial.snapshots[2].location, 'Red');
    assert.equal(initial.snapshots[4], undefined);

    cold.chat.push(user('Continue', 100), reply(110, 'Tower', 'River'));
    assert.equal(fingerprintChat(cold.chat, 4), fingerprintChat(parent.chat, 4));
    const afterOldNativeSave = structuredClone(raw);
    reconcileBranchMemory(afterOldNativeSave, cold);
    assert.equal(afterOldNativeSave.snapshots[2].location, 'Red');
    assert.equal(afterOldNativeSave.snapshots[4], undefined);
    assert.equal(afterOldNativeSave.swipeSnapshots[4], undefined);
    assert.equal(afterOldNativeSave._spBranchBoundary.inheritedMessages, 3);
    assert.equal(raw.snapshots[4].location, 'Tower');
    noCaches(afterOldNativeSave);
}

{
    const fullyReplayed = context(original);
    fullyReplayed.chat[3] = user('Continue', 900);
    fullyReplayed.chat[4] = reply(910, 'Tower', 'River');
    const raw = fixture();
    const detached = structuredClone(raw);
    reconcileBranchMemory(detached, fullyReplayed);
    assert.deepEqual(detached.snapshots, {});
    assert.equal(hasBranchBoundary(detached, fullyReplayed), false);
    assert.equal(raw.snapshots[4].location, 'Tower');
    // The same text may be used, but a previously observed parent exposes
    // the first different occurrence rather than accepting the entire text.
    const proven = structuredClone(raw);
    reconcileBranchMemory(proven, fullyReplayed, { source: captureBranchSource(parent, raw) });
    assert.equal(proven.snapshots[2].location, 'Red');
    assert.equal(proven.snapshots[4], undefined);
}

// A child owns later snapshots independently of the captured parent. Copying
// the child again gives a fresh boundary and does not reuse the old UUID.
{
    const child = context(original.slice(0, 3));
    const raw = fixture(true);
    reconcileBranchMemory(raw, child);
    assert.equal(raw._spBranchBoundary.inheritedMessages, 3);
    child.chat.push(user('Continue', 100), reply(110, 'Tower', 'River'));
    const own = snap(child, 4, 0, 'Child', { stamp: true });
    raw.swipeSnapshots[4] = { 0: own };
    raw.snapshots[4] = own;
    child.chatMetadata.scenepulse = raw;
    assert.equal(reconcileBranchMemory(raw, child), false);
    assert.equal(raw.snapshots[4].location, 'Child');
    assert.equal(raw._spBranchBoundary.inheritedMessages, 3);

    const nested = context(child.chat, { id: 'nested', parentId: 'child' });
    const nestedSource = captureBranchSource(child, raw);
    const copied = structuredClone(raw);
    reconcileBranchMemory(copied, nested, { source: nestedSource });
    assert.equal(copied._spBranchBoundary.integrity, 'nested');
    assert.equal(copied._spBranchBoundary.inheritedMessages, 5);
    assert.equal(copied.snapshots[4].location, 'Child');

    // A previously copied tail hidden from the child must not be exported as
    // evidence merely because the child has since repeated the prose.
    delete child.chatMetadata.scenepulse.swipeSnapshots[4];
    delete child.chatMetadata.scenepulse.snapshots[4];
    const nestedRaw = structuredClone(raw);
    nestedRaw.swipeSnapshots[4] = fixture().swipeSnapshots[4];
    nestedRaw.snapshots[4] = fixture().snapshots[4];
    reconcileBranchMemory(nestedRaw, nested, { source: captureBranchSource(child, raw) });
    assert.equal(nestedRaw.snapshots[4], undefined);
}

// Distinguish variants with identical visible prose. In a non-streamed native
// swipe generation the active swipe cell does not yet contain its final text.
{
    const assistant = reply(10, 'Same', 'Same');
    const ctx = context([assistant]);
    const a = snap(ctx, 0, 0, 'First', { stamp: true });
    choose(ctx, 0, 1);
    delete ctx.chat[0].swipes[1];
    ctx.chat[0].gen_finished = new Date(ctx.chat[0].gen_finished);
    const b = snap(ctx, 0, 1, 'Second', { stamp: true });
    assert.equal(b._spMeta.branchOrigin.integrity, 'child');
    const maps = { snapshots: { 0: a }, swipeSnapshots: { 0: { 0: a, 1: b } } };
    reconcileBranchMemory(maps, ctx);
    assert.equal(maps.snapshots[0], b);
    assert.equal(maps._spBranchBoundary.inheritedMessages, 0);
    const unsupportedReload = context(JSON.parse(JSON.stringify(ctx.chat)));
    const clone = structuredClone(maps);
    reconcileBranchMemory(clone, unsupportedReload);
    assert.equal(clone.swipeSnapshots[0], undefined);
    ctx.chat[0].swipes[1] = 'Same';
    choose(ctx, 0, 0);
    reconcileBranchMemory(maps, ctx);
    assert.equal(maps.snapshots[0], a);
    assert.equal(maps.swipeSnapshots[0][1], b);
}

// A native deletion can leave old buckets in the file until a later Pulse
// write. Reusing a previously allowed index must not re-activate those rows.
{
    const ctx = context(original.slice(0, 3));
    const data = fixture();
    reconcileBranchMemory(data, ctx, { source: captureBranchSource(parent, data) });
    ctx.chat[2] = reply(290, 'Red', 'Blue');
    assert.equal(fingerprintChat(ctx.chat, 2), fingerprintChat(parent.chat, 2));
    reconcileBranchMemory(data, ctx);
    assert.equal(data.snapshots[2], undefined);
    assert.equal(data.swipeSnapshots[2], undefined);
    assert.equal(data.snapshots[0].location, 'Lobby');
}

// Preserve legacy single-path memory when the parent was seen. No fingerprint
// is fabricated for a multi-swipe legacy record or its uncertain descendants.
{
    const old = { location: 'Legacy' };
    const legacy = { snapshots: { 0: old, 2: old, 4: old, 7: old }, ...structuredClone(caches) };
    const ctx = context(original.slice(0, 3));
    reconcileBranchMemory(legacy, ctx, { source: captureBranchSource(parent, legacy) });
    assert.deepEqual(legacy.snapshots, { 0: old });
    assert.deepEqual(legacy.swipeSnapshots, { 0: { 0: old } });
    assert.equal(legacy._spBranchBoundary.inheritedMessages, 3);
    assert.ok(!old._spMeta);
    const reopened = structuredClone(legacy);
    assert.equal(reconcileBranchMemory(reopened, context(ctx.chat)), false);
    assert.deepEqual(reopened.snapshots, { 0: old });
}

{
    const ctx = context(original);
    const data = fixture(true);
    choose(ctx, 2, 1);
    reconcileBranchMemory(data, ctx);
    assert.equal(data.snapshots[2].location, 'Blue');
    assert.equal(data.snapshots[4], undefined);
    const wrongCharacter = structuredClone(ctx);
    wrongCharacter.characters[0].avatar = 'Different.png';
    const old = fixture();
    reconcileBranchMemory(old, wrongCharacter, { source: captureBranchSource(parent, old) });
    assert.deepEqual(old.snapshots, {});
}

console.log('branch-memory: passed');
