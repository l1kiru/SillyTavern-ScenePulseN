import assert from 'node:assert/strict';

// Exports read the last committed JSONL, never the live in-memory chat.
// Call commit() after a fixture changes history to model a normal ST save.
export function installChatDisk(ctx) {
    ctx.characterId ??= 0;
    ctx.characters ??= [];
    const avatar = 'Synthetic.png';
    ctx.characters[ctx.characterId] = { name: ctx.name2 ?? 'Synthetic', avatar };
    ctx.getRequestHeaders = () => ({ 'Content-Type': 'application/json' });
    ctx.chatMetadata.integrity ??= 'test-' + ctx.chatId;
    const file = ctx.chatId + '.jsonl';
    let jsonl;
    let reads = 0;
    const commit = () => {
        const header = { chat_metadata: ctx.chatMetadata, user_name: 'unused', character_name: 'unused' };
        jsonl = [header, ...ctx.chat].map(row => JSON.stringify(row)).join('\n');
    };
    commit();
    let forced = 0;
    ctx.saveMetadata = () => { forced++; };
    ctx.saveChat = async () => commit();
    async function nativeSave() {
        const { flushMetadata, getMetadataWriteNotice } = await import('../../src/chat-metadata-write.js');
        assert.equal(await flushMetadata(ctx),true,'automatic save must be confirmed');
        assert.equal(getMetadataWriteNotice(ctx),'Scene saved.');
    }
    globalThis.fetch = async (url, options) => {
        if (url !== '/api/chats/export' || options?.method !== 'POST') throw new Error('Unexpected test request: ' + url);
        const request = JSON.parse(options.body);
        if (request.file !== file || request.avatar_url !== avatar || request.is_group !== false || request.format !== 'jsonl') {
            return new Response(null, { status: 404 });
        }
        reads++;
        return Response.json({ result: jsonl });
    };
    return {
        commit, nativeSave,
        get forced() { return forced; },
        get reads() { return reads; },
        get header() { return JSON.parse(jsonl.split('\n')[0]).chat_metadata; },
    };
}
