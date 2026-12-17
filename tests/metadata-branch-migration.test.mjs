import assert from 'node:assert/strict';
import { verifyLoadedBranch, getTrackerData, getWikiArchive, stageSnapshot, clearAllSnapshots } from '../src/settings.js';
import { captureMetadataWrite, flushMetadata } from '../src/chat-metadata-write.js';
import { fingerprintChat } from '../src/message-fingerprint.js';

const settings={scenepulse:{maxSnapshots:1}};
const files=new Map();
let ctx, failure;
const makeRow=(n)=>({name:'Guide',mes:'Line '+n,send_date:n*10,gen_started:n*10+1,gen_finished:n*10+2});
const chat=[makeRow(1)];
const old={location:'Home',characters:[{name:'Alice'}],_spMeta:{
    fingerprintVersion:2,parentFingerprint:'',sourceFingerprint:fingerprintChat(chat,0)}};
const raw={snapshots:{0:old},swipeSnapshots:{0:{0:old}},_spSwipeSnapshotsMigrated:true};
function serialize(header,rows) {
    return [{chat_metadata:header},...rows].map(o=>JSON.stringify(o)).join('\n');
}
const parent=serialize({integrity:'parent',scenepulse:raw},chat);
files.set('parent.jsonl',parent);
function open(name) {
    const [header,...rows]=files.get(name+'.jsonl').split('\n').map(s=>JSON.parse(s));
    ctx={chatId:name,characters:[{avatar:'Guide.png'}],characterId:0,extensionSettings:settings,
        chatMetadata:header.chat_metadata,chat:rows,getRequestHeaders:()=>({}),
        saveChat:async()=>files.set(name+'.jsonl',serialize(header.chat_metadata,rows))};
}
globalThis.SillyTavern={getContext:()=>ctx};
globalThis.fetch=async (url,{body})=>{
    const {file}=JSON.parse(body);
    if(failure && file==='parent.jsonl')return new Response(null,{status:failure});
    return files.has(file)?Response.json({result:files.get(file)}):new Response(null,{status:404});
};
const child=serialize({integrity:'child',main_chat:'parent',scenepulse:raw},chat);
files.set('child.jsonl',child);
open('child');
failure=503;
assert.equal(await verifyLoadedBranch(),false);
assert.equal(stageSnapshot(0,{location:'do not replace'}),false);
assert.equal(files.get('child.jsonl'),child);
failure=0;
files.set('parent.jsonl',serialize({integrity:'parent',scenepulse:raw},[{...chat[0],swipes:['Line 1',null]}]));
assert.equal(await verifyLoadedBranch(),false);
assert.equal(files.get('child.jsonl'),child);
files.set('parent.jsonl',parent);
assert.ok(await verifyLoadedBranch());
assert.ok(await flushMetadata());
open('child');
assert.equal(getTrackerData().snapshots[0].location,'Home');
ctx.chat.push(makeRow(2));
stageSnapshot(1,{location:'New',characters:[{name:'Bob'}]});
await ctx.saveChat();
open('child');
assert.deepEqual(Object.keys(getTrackerData().snapshots),['1']);
assert.deepEqual(Object.keys(getWikiArchive().characters).sort(),['alice','bob']);
assert.equal(files.get('parent.jsonl'),parent);
assert.ok(await clearAllSnapshots(captureMetadataWrite()));
assert.ok(await flushMetadata());
open('child');
assert.deepEqual(Object.keys(getWikiArchive().characters),[]);
files.set('orphan.jsonl',serialize({integrity:'child2',main_chat:'missing',scenepulse:raw},chat));
open('orphan');
assert.ok(await verifyLoadedBranch());
assert.ok(await flushMetadata());
open('orphan');
assert.deepEqual(ctx.chatMetadata.scenepulse.swipeSnapshots,{});
assert.equal(files.get('parent.jsonl'),parent);
console.log('branch migration, skipped unsafe reads, Wiki and cleanup passed');
