import assert from 'node:assert/strict';
import { installChatDisk } from './helpers/chat-disk.mjs';
import { applyPendingMetadata, cancelPendingMetadata, confirmPendingMetadata, getMetadataWriteNotice } from '../src/chat-metadata-write.js';

const ctx = {
    chatId: 'parent',
    chatMetadata: { integrity: 'parent' },
    chat: [
        { name: 'User', mes: 'Start', is_user: true, send_date: 1 },
        { name: 'Synthetic', mes: 'First', send_date: 4, gen_started: 2, gen_finished: 3 },
        { name: 'Synthetic', mes: 'Second', send_date: 7, gen_started: 5, gen_finished: 6 },
    ],
    extensionSettings: {},
};
globalThis.SillyTavern = { getContext: () => ctx };
const { captureSnapshotEdit, getTrackerData, queueSnapshotEdit, rememberChatForBranch, stageSnapshot } = await import('../src/settings.js');

stageSnapshot(1, { location: 'Inherited' });
const original = ctx.chatMetadata;
ctx.chatMetadata = { ...structuredClone(original), integrity: 'child', main_chat: 'parent' };
ctx.chatId = 'child';
rememberChatForBranch();
stageSnapshot(2, { location: 'Own' });
const disk = installChatDisk(ctx);
const realFetch = globalThis.fetch;
const target = id => captureSnapshotEdit(id, getTrackerData().snapshots[id]._spMeta);
const loc = (id, value) => queueSnapshotEdit(target(id), snap => { snap.location = value; });
const locations = () => Object.values(getTrackerData().snapshots).map(snap => snap.location);

globalThis.fetch = async () => new Response(null, { status: 503 });
assert.equal(await loc(2, 'Rejected'), true);
assert.equal(await applyPendingMetadata(),false);
cancelPendingMetadata();
assert.deepEqual(locations(), ['Inherited', 'Own']);
assert.ok(!JSON.stringify(ctx.chatMetadata).includes('Rejected'));

globalThis.fetch = realFetch;
assert.equal(await loc(1, 'Edited'), true);
assert.deepEqual(locations(), ['Inherited', 'Own']);
assert.equal(await loc(1, 'Second edit with another pending'), true);
assert.equal(await loc(1, 'Edited'), true);
assert.deepEqual(locations(), ['Inherited', 'Own']);
assert.equal(await applyPendingMetadata(), true);
assert.deepEqual(locations(), ['Inherited', 'Own']);
assert.equal(ctx.chatMetadata.scenepulse.swipeSnapshots[1][0].location, 'Edited');
assert.equal(ctx.chatMetadata.scenepulse.snapshots[2].location, 'Own');

globalThis.fetch = async () => new Response(null, { status: 503 });
disk.commit();
assert.equal(await confirmPendingMetadata(), false);
assert.deepEqual(locations(), ['Inherited', 'Own']);
assert.match(getMetadataWriteNotice(), /could not confirm/);
globalThis.fetch = realFetch;
assert.equal(await confirmPendingMetadata(), true);
assert.deepEqual(locations(), ['Edited', 'Own']);
assert.equal(disk.header.scenepulse.snapshots[1].location, 'Edited');
assert.equal(original.scenepulse.snapshots[1].location, 'Inherited');

assert.equal(await loc(2, 'Cancelled'), true);
cancelPendingMetadata();
assert.doesNotMatch(getMetadataWriteNotice(), /waiting/);
assert.equal(await applyPendingMetadata(), false);
assert.deepEqual(locations(), ['Edited', 'Own']);
assert.equal(disk.forced, 0);
console.log('Snapshot edits isolate an unsaved draft and confirm only the targeted field.');
