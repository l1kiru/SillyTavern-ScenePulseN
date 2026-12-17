import assert from 'node:assert/strict';
import { fingerprintChat } from '../src/message-fingerprint.js';

let ctx;
globalThis.SillyTavern = { getContext: () => ctx };

const {
    getExportableSnapshots, getLatestSnapshot, getPrevSnapshot, getSnapshotStatus, stageSnapshot,
    rememberChatForBranch, reconcileSnapshotsAfterChatMutation,
} = await import('../src/settings.js');

const times = n => ({ send_date: n, gen_started: n + 1, gen_finished: n + 2 });

function seedChat() {
    ctx = {
        characterId: 0, characters: [{ avatar: 'Ada.png' }], chatId: 'ordinary',
        chatMetadata: { integrity: 'ordinary' }, extensionSettings: {},
        chat: [
            { name: 'User', is_user: true, mes: 'First' },
            { name: 'Ada', mes: 'Established scene', ...times(1) },
            { name: 'User', is_user: true, mes: 'Continue' },
            {
                name: 'Ada', mes: 'Same text', swipe_id: 1, swipes: ['Same text', 'Same text', 'Other'],
                swipe_info: [times(10), times(20), times(30)], ...times(20),
            },
            { name: 'User', is_user: true, mes: 'Advance' },
            { name: 'Ada', mes: 'Descendant', ...times(40) },
        ],
        saveSettingsDebounced() {},
        saveMetadata() { assert.fail('Pulse must use only the native write'); },
    };
    stageSnapshot(1, { location: 'Confirmed' });
    for (const [swipe, location] of ['First', 'Second', 'Third'].entries()) {
        stageSnapshot(3, { location }, swipe);
    }
    stageSnapshot(5, { location: 'Descendant' });
}

function deleteInactiveFirst() {
    const message = ctx.chat[3];
    message.swipes.splice(0, 1);
    message.swipe_info.splice(0, 1);
    message.swipe_id--;
    const history = structuredClone(ctx.chat);
    reconcileSnapshotsAfterChatMutation({ type: 'swipe-delete', messageId: 3, swipeId: 0 });
    assert.deepEqual(ctx.chat, history);
    const disk = JSON.parse(JSON.stringify(ctx.chatMetadata));
    ctx.chatMetadata = disk;
    ctx.chat = JSON.parse(JSON.stringify(ctx.chat));
    rememberChatForBranch();
    return disk.scenepulse;
}

seedChat();
ctx.chat[2].mes = 'Revised earlier text';
assert.equal(getSnapshotStatus(3, 1), 'stale');
assert.deepEqual(Object.keys(getExportableSnapshots()), ['1']);
const old = ctx.chatMetadata.scenepulse.swipeSnapshots[3][1];
const fingerprint = old._spMeta.sourceFingerprint;
let disk = deleteInactiveFirst();
assert.deepEqual(Object.keys(disk.swipeSnapshots), ['1']);
assert.equal(old._spMeta.sourceFingerprint, fingerprint);
assert.deepEqual(Object.keys(getExportableSnapshots()), ['1']);
assert.equal(getPrevSnapshot(6)?.location, 'Confirmed');

seedChat();
disk = deleteInactiveFirst();
assert.equal(disk.swipeSnapshots[3][0].location, 'Second');
assert.equal(disk.swipeSnapshots[3][1].location, 'Third');
assert.equal(disk.swipeSnapshots[5][0]._spMeta.sourceFingerprint, fingerprintChat(ctx.chat, 5));
assert.equal(getLatestSnapshot()?.location, 'Descendant');

seedChat();
ctx.chat[4].mes = 'Only the descendant is stale';
disk = deleteInactiveFirst();
assert.equal(disk.swipeSnapshots[3][0].location, 'Second');
assert.equal(disk.swipeSnapshots[5], undefined);
assert.equal(getPrevSnapshot(6)?.location, 'Second');

seedChat();
Object.assign(ctx.chat[3], times(21));
disk = deleteInactiveFirst();
assert.equal(disk.swipeSnapshots[3][0], undefined);
assert.equal(disk.swipeSnapshots[3][1].location, 'Third');

seedChat();
delete ctx.chatMetadata.scenepulse.swipeSnapshots[3][1]._spMeta;
disk = deleteInactiveFirst();
assert.equal(disk.swipeSnapshots[3][0], undefined);
assert.equal(disk.swipeSnapshots[3][1].location, 'Third');

console.log('Swipe deletion preserves only compatible mappings and ordinary export excludes stale scenes.');
