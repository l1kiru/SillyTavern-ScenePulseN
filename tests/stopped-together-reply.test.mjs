import assert from 'node:assert/strict';
import { currentChatKey, currentChatFingerprint } from '../src/message-fingerprint.js';
import { captureStoppedTogetherReply, cleanStoppedTogetherReply } from '../src/generation/stopped-together-reply.js';
import { SP_MARKER_START as START, SP_MARKER_END as END } from '../src/generation/tracker-markers.js';

function fixture(text, { type = 'normal', swipe = 0, frozenSwipe = swipe, stopped = true, previous = '' } = {}) {
    const memory = { snapshots: { '0': { location: 'Confirmed' } } };
    const message = { name: 'Companion', mes: 'Before native finalization', swipe_id: swipe, swipes: ['Older prose'] };
    const processor = { messageId: 1, result: text, type, continueMessage: previous, abortController: new AbortController() };
    if (stopped) processor.abortController.abort();
    const ctx = { chat: [{ name: 'User', mes: 'Start', is_user: true }, message], chatId: 'fixture',
        chatMetadata: { scenepulse: memory }, streamingProcessor: processor };
    globalThis.SillyTavern = { getContext: () => ctx };
    const inline = { mesIdx: 1, swipeId: frozenSwipe, generationType: type,
        chatKey: currentChatKey(), parentFingerprint: currentChatFingerprint(0), metadataTicket: { header: ctx.chatMetadata } };
    return { ctx, message, inline, memory };
}

function verify(text, expected, options, replaceContext = () => {}, finalized = text, shouldClean = true) {
    const { ctx, message, inline, memory } = fixture(text, options);
    const captured = captureStoppedTogetherReply(inline);
    message.mes = finalized;
    message.swipes[message.swipe_id] = finalized;
    replaceContext(ctx, message);
    assert.equal(cleanStoppedTogetherReply(1, inline.generationType), shouldClean, text);
    if (shouldClean) {
        assert(captured);
        assert.equal(message.mes, expected);
        assert.equal(message.swipes[message.swipe_id], expected);
        if (message.swipe_id) assert.equal(message.swipes[0], 'Older prose');
    } else {
        assert.equal(message.mes, finalized);
    }
    assert.equal(cleanStoppedTogetherReply(1, inline.generationType), false);
    assert.deepEqual(memory, { snapshots: { '0': { location: 'Confirmed' } } });
}

const prose = 'A sentence. An unfinished second sentence with';
const block = START + '{"location":"Draft';
verify(prose + '\n' + block, prose);
verify(prose + block, prose, { type: 'swipe', swipe: 1, frozenSwipe: 0 });
verify(prose + START, prose);
verify(prose + '<!--SP_TRACKER_START--', prose);
verify(prose + START + '{"text":"marker ' + END + ' in a string', prose);
verify(prose + START + '{"text":"quoted \\" value"}' + END + ' then more prose', prose + ' then more prose');
verify(prose + '\n{{//SP_TRACKER_START}}\n{"location":"Draft', prose);
verify(prose + '\n' + START + '\n```json\n{"location":"Draft', prose);


const bareFence = '\n```\n';
const fencedTracker = START + bareFence + '{"location":"Draft';
verify(prose + '\n' + fencedTracker, prose);
verify(prose + '\n' + fencedTracker + '"}\n```\n' + END + '\nMore prose', prose + '\nMore prose');
verify(prose + '\r\n' + START + '\r\n``` \t\r\n {"location":"Draft', prose);

for (const text of [
    prose,
    prose + bareFence + '{"location":"ordinary example"}\n```\nUnfinished prose',
    prose + '\n````\n' + fencedTracker,
    prose + '\n' + START + bareFence,
    prose + '\n' + START + bareFence + '[{"location":"ordinary example"}]',
    prose + '\n' + START + '\n```js\n{"location":"ordinary example"}',
    prose + '<!--SP_',
    prose + '\n' + START + ' is printed on a card',
    prose + '\n{"time": "midnight", "story": "This is ordinary information',
    prose + '\n```json\n{"time":"midnight"',
    prose + '\n```html\n' + block,
    prose + '\n> ' + block + '\nOrdinary text',
    prose + ' `' + block,
]) verify(text, text, {}, () => {}, text, false);

verify(prose + block, null, { stopped: false }, () => {}, prose + block, false);
verify(prose + block, null, { type: 'continue', previous: 'Old prose\n' + START }, () => {}, prose + block, false);
verify(prose + block, null, {}, ctx => { ctx.chatMetadata = { ...ctx.chatMetadata }; }, prose + block, false);
verify(prose + block, null, {}, ctx => { ctx.chat[0].mes = 'Edited prior line'; }, prose + block, false);
verify(prose + block, null, {}, ctx => { ctx.chat[1] = { ...ctx.chat[1] }; }, prose + block, false);
verify(prose + block, null, {}, (_, message) => { message.swipe_id++; }, prose + block, false);
verify(prose + block, null, {}, ctx => { ctx.streamingProcessor = { ...ctx.streamingProcessor }; }, prose + block, false);
verify(prose + block, null, {}, () => {}, prose + ' {"location":"ambiguous without mark', false);
verify(prose + '\n' + fencedTracker, null, {}, () => {}, prose + bareFence + '{"location":"Draft', false);
console.log('stopped-together-reply: marker handling, owner, prose and memory preserved');
