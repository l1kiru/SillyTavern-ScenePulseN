import assert from 'node:assert/strict';
import {
    applyPendingMetadata, captureMetadataWrite, confirmPendingMetadata,
    getMetadataWriteNotice, persistMetadata,
} from '../src/chat-metadata-write.js';

const original = {
    chatMetadata: { integrity: 'test-chat', scenepulse: { snapshots: { 1: { location: 'Home' } } } },
    chat: [{ mes: 'Ask', is_user: true }, { mes: 'Reply', send_date: '2026-01-01T12:00:03Z' }],
};
const cleared = { snapshots: {}, swipeSnapshots: {}, memoryClearRevision: 1 };
let ctx, disk, failRead;
function reset() {
    ctx = {
        ...structuredClone(original), characterId: 0, chatId: 'fixture', characters: [{ avatar: 'synthetic.png' }],
        getRequestHeaders: () => ({}),
        async saveMetadata() { throw new Error('Pulse initiated a save'); },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.toastr = { warning() {}, info() {} };
    disk = structuredClone(original);
    failRead = false;
}
function nativeSave() {
    disk = structuredClone({ chatMetadata: ctx.chatMetadata, chat: ctx.chat });
}
globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/chats/export');
    assert.equal(JSON.parse(options.body).file, 'fixture.jsonl');
    if (failRead) return new Response('{}', { status: 503 });
    return Response.json({
        result: [{ chat_metadata: disk.chatMetadata }, ...disk.chat].map(x => JSON.stringify(x)).join('\n'),
    });
};
const queueClear = () => persistMetadata(captureMetadataWrite(), cleared, { sameHistory: true, replace: true });

reset();
const old = captureMetadataWrite();
disk.chat.push({ mes: 'New reply from B' });
assert.equal(await persistMetadata(old, cleared), true);
assert.equal(await applyPendingMetadata(), false);
assert.deepEqual(ctx.chatMetadata, original.chatMetadata);

reset();
failRead = true;
assert.equal(await queueClear(), true);
assert.equal(await applyPendingMetadata(), false);
assert.deepEqual(disk, original);

reset();
assert.equal(await queueClear(), true);
assert.ok(getMetadataWriteNotice().includes('waiting'));
assert.deepEqual(ctx.chatMetadata, original.chatMetadata);
assert.deepEqual(disk, original);
const branch = {
    ...ctx, chatId: 'child',
    chatMetadata: { ...ctx.chatMetadata, main_chat: 'fixture', integrity: 'test-branch' },
};
const parent = ctx;
ctx = branch;
assert.equal(await applyPendingMetadata(), false);
assert.deepEqual(ctx.chatMetadata.scenepulse, original.chatMetadata.scenepulse);
ctx = parent;
assert.equal(await applyPendingMetadata(), true);
assert.equal(await confirmPendingMetadata(), false);
assert.match(getMetadataWriteNotice(), /could not confirm/);
assert.deepEqual(ctx.chatMetadata.scenepulse, cleared);
nativeSave();
failRead = true;
assert.equal(await confirmPendingMetadata(), false);
assert.deepEqual(ctx.chatMetadata.scenepulse, cleared);
ctx.chat.push({ mes: 'Next user line', is_user: true });
nativeSave();
assert.deepEqual(disk.chatMetadata.scenepulse, cleared);
failRead = false;
assert.equal(await confirmPendingMetadata(), true);
assert.equal(getMetadataWriteNotice(), 'Scene saved.');

reset();
assert.equal(await queueClear(), true);
disk.chat.push({ mes: 'New reply from B' });
assert.equal(await applyPendingMetadata(), false);
assert.deepEqual(ctx.chatMetadata, original.chatMetadata);
assert.equal(disk.chat.length, 3);
assert.match(getMetadataWriteNotice(), /changed/);

reset();
assert.equal(await queueClear(), true);
ctx.chat[1].extra = { bias: null };
assert.equal(await applyPendingMetadata(ctx, { editMessageId: 1 }), true);
nativeSave();
assert.equal(await confirmPendingMetadata(), true);
assert.deepEqual(disk.chatMetadata.scenepulse, cleared);

reset();
assert.equal(await queueClear(), true);
ctx.chat[1].mes = 'New content';
assert.equal(await applyPendingMetadata(ctx, { editMessageId: 1 }), false);
assert.deepEqual(ctx.chatMetadata, original.chatMetadata);
console.log('Metadata drafts, known conflicts and unconfirmed clears verified');
