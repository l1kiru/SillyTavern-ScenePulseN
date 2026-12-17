import assert from 'node:assert/strict';
import { fingerprintChat } from '../src/message-fingerprint.js';

// ST has already compacted both native arrays by the time Pulse reconciles.
// The save immediately after this step serializes chatMetadata, not the view.
let ctx;
globalThis.SillyTavern = { getContext: () => ctx };
const {
    getLatestSnapshot, getTrackerData, rememberChatForBranch, reconcileSnapshotsAfterChatMutation,
    stageSnapshot,
} = await import('../src/settings.js');

function branch(legacy) {
    const times = n => ({ send_date: n, gen_started: n + 1, gen_finished: n + 2 });
    const choice = {
        name: 'Ada', mes: 'Same text', swipe_id: 1, swipes: ['Same text', 'Same text', 'Third'],
        swipe_info: [times(10), times(20), times(30)], ...times(20),
    };
    ctx = {
        characterId: 0, characters: [{ avatar: 'Ada.png' }], chatId: 'source',
        chat: [
            { name: 'User', is_user: true, mes: 'First', send_date: 1 }, choice,
            { name: 'User', is_user: true, mes: 'Next', send_date: 40 },
            { name: 'Ada', mes: 'Later', ...times(50) },
        ],
        chatMetadata: { integrity: 'parent' }, extensionSettings: {},
        saveSettingsDebounced() {},
        saveMetadata() { assert.fail('No independent save'); },
    };
    for (const [i, location] of ['A', 'B', 'C'].entries()) stageSnapshot(1, { location }, i);
    stageSnapshot(3, { location: 'Later' });
    if (legacy) {
        for (const slots of Object.values(ctx.chatMetadata.scenepulse.swipeSnapshots)) {
            for (const snap of Object.values(slots)) delete snap._spMeta.branchOrigin;
        }
    }
    rememberChatForBranch();
    const parent = ctx.chatMetadata;
    ctx.chatId = 'branch';
    ctx.chatMetadata = { ...structuredClone(parent), main_chat: 'source', integrity: 'child' };
    rememberChatForBranch();
    assert.equal(getTrackerData().snapshots[1].location, 'B');
    return parent;
}

function removeSwipe(index) {
    const row = ctx.chat[1];
    const selected = row.swipe_id;
    row.swipes.splice(index, 1);
    row.swipe_info.splice(index, 1);
    const next = Math.min(selected - Number(index < selected), row.swipes.length - 1);
    Object.assign(row, { swipe_id: next, mes: row.swipes[next] }, row.swipe_info[next]);
    const original = structuredClone(ctx.chat);
    reconcileSnapshotsAfterChatMutation({
        type: 'swipe-delete', messageId: 1, swipeId: index, activeChanged: index === selected,
    });
    assert.deepEqual(ctx.chat, original);
    const saved = JSON.parse(JSON.stringify(ctx.chatMetadata));
    ctx.chatMetadata = structuredClone(saved);
    ctx.chat = JSON.parse(JSON.stringify(ctx.chat));
    rememberChatForBranch();
    return saved.scenepulse;
}

for (const legacy of [false, true]) {
    const parent = branch(legacy);
    const saved = removeSwipe(0);
    assert.equal(saved.swipeSnapshots[1][0].location, 'B');
    assert.equal(saved.swipeSnapshots[1][1].location, 'C');
    assert.equal(saved.snapshots[1].location, 'B');
    assert.equal(getTrackerData().snapshots[1].location, 'B');
    assert.equal(getLatestSnapshot().location, 'Later');
    assert.equal(parent.scenepulse.snapshots[1].location, 'B');
    assert.equal(parent.scenepulse.swipeSnapshots[1][0].location, 'A');
    if (legacy) {
        const anchors = saved._spBranchBoundary.legacyAnchors;
        assert.equal(anchors['1:0'].fingerprint, fingerprintChat(ctx.chat, 1, 0));
        assert.equal(anchors['3:0'].fingerprint, fingerprintChat(ctx.chat, 3, 0));
        assert.equal(anchors['1:2'], undefined);
    }
    // A second deletion removes the active variant. Its descendants cannot survive.
    const next = removeSwipe(0);
    assert.equal(next.snapshots[1].location, 'C');
    assert.equal(next.swipeSnapshots[3], undefined);
    assert.equal(getLatestSnapshot().location, 'C');

    branch(legacy);
    assert.equal(removeSwipe(2).snapshots[1].location, 'B');
    assert.equal(removeSwipe(1).snapshots[1].location, 'A');
    assert.equal(getLatestSnapshot().location, 'A');

    // Earlier edits and replacements cannot acquire a fresh fingerprint by reindexing.
    branch(legacy);
    ctx.chat[0].mes = 'Changed';
    assert.deepEqual(removeSwipe(0).snapshots, {});
    branch(legacy);
    ctx.chat[1].swipe_info[1].gen_started++;
    assert.equal(removeSwipe(0).snapshots[1], undefined);
}
branch(false);
stageSnapshot(1, { location: 'Child only' }, 1);
const own = removeSwipe(0).snapshots[1];
assert.equal(own.location, 'Child only');
assert.equal(own._spMeta.branchOrigin.integrity, 'child');
assert.equal(getTrackerData().snapshots[1].location, 'Child only');
console.log('Branch swipe deletion through the native header: passed');
