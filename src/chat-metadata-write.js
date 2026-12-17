// SillyTavern 1.19.1 writes the whole chat, including all metadata.
// Pulse prepares metadata for a native save. The server provides no revision check.
import { getBuildTimings } from './generation/build-timing.js';
import { t } from './i18n.js';

// The host reloads on login. Also guard account switches in a live context.
const session = ctx => ctx.userProfile?.handle ?? ctx.currentUser?.handle ?? ctx.extensionSettings;
const observed = new WeakMap();
const context = () => SillyTavern.getContext();
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);

function encode(value) {
    return JSON.stringify(value, (_, item) => plain(item)
        ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
        : item);
}

function metadataOutsidePulse(metadata) {
    const { scenepulse, ...rest } = metadata;
    return rest;
}

export function observeChatMetadata(ctx = context()) {
    const header = ctx.chatMetadata;
    if (!plain(header) || observed.has(header)) return;
    observed.set(header, { original: structuredClone(header), epoch: 0, queue: [], attempts: 0 });
}

export function captureMetadataWrite(ctx = context(), { allowCurrent = true } = {}) {
    const header = ctx.chatMetadata;
    const group = ctx.groupId != null && ctx.groupId !== '';
    const avatar = group ? null : ctx.characters?.[ctx.characterId]?.avatar;
    if (!plain(header) || !ctx.chatId || (!group && !avatar)) return null;
    observeChatMetadata(ctx);
    const state = observed.get(header);
    const original = state.original;
    return {
        header, state, baseline:encode(header.scenepulse), session:session(ctx), history: encode(ctx.chat), epoch: state.epoch, integrity: header.integrity, chatId: ctx.chatId, group, groupId: ctx.groupId, avatar,
        scene: [state.nativeScene ?? encode(original.scenepulse), ...(state.branchScene === undefined ? [] : [state.branchScene]),
            ...(allowCurrent ? [encode(header.scenepulse)] : [])],
        metadata: encode(metadataOutsidePulse(original)),
    };
}

function currentFor(ticket) {
    const ctx = context();
    if (ticket && ticket.session===session(ctx) && !ticket.rejected && ctx.chatId === ticket.chatId && ctx.groupId === ticket.groupId
        && (ticket.group || ctx.characters?.[ctx.characterId]?.avatar === ticket.avatar)
        && ctx.chatMetadata === ticket.header && ctx.chatMetadata.integrity === ticket.integrity && ticket.state.epoch === ticket.epoch) return ctx;
    return null;
}

export function isMetadataWriteCurrent(ticket) {
    return Boolean(currentFor(ticket));
}

async function readJsonl(ticket, file=ticket.chatId) {
    const ctx = currentFor(ticket);
    if (!ctx) throw new Error('chat changed');
    const response = await fetch('/api/chats/export', {
        method: 'POST',
        headers: ctx.getRequestHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({
            file: file + '.jsonl',
            avatar_url: ticket.avatar,
            is_group: ticket.group,
            format: 'jsonl',
            exportfilename: 'ScenePulse.jsonl',
        }),
    });
    if (!response.ok) throw Object.assign(new Error('read failed'), {status:response.status});
    const { result } = await response.json();
    const [header, ...chat] = result.trimEnd().split(/\r?\n/).map(line => JSON.parse(line));
    if (!plain(header?.chat_metadata) || !chat.length || !chat.every(message => plain(message) && typeof message.mes === 'string')) {
        throw new Error('unreadable chat');
    }
    return { metadata: header.chat_metadata, chat };
}

export async function readParentChat(ticket,name) {
    if (typeof name !== 'string' || !name || /[\\/]/.test(name) || name===ticket.chatId) throw conflict();
    try {
        const {metadata,chat}=await readJsonl(ticket,name);
        const live=currentFor(ticket);
        if (!live || !metadata.integrity) throw conflict();
        return {...live,chatId:name,chatMetadata:metadata,chat};
    } catch(error) {
        if (error.status===404 && currentFor(ticket)) return null;
        throw error;
    }
}

export async function waitForSavedReply(ticket) {
    for (const delay of [0,150,350,750,1500,2500]) {
        if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
        if (!currentFor(ticket)) return false;
        try {
            const disk=await readJsonl(ticket);
            const live=currentFor(ticket);
            verifyHistory(ticket,disk,live);
            return true;
        } catch(error) {
            if (error.conflict) return false;
        }
    }
    return false;
}

export function unchangedTarget(ticket,id,swipe) {
    const source=ticket.baseline && JSON.parse(ticket.baseline);
    const slot=data=>data?.swipeSnapshots?.[id] ? data.swipeSnapshots[id][swipe] : data?.snapshots?.[id];
    const current=slot(ticket.header.scenepulse);
    const pending=pendingScene();
    return equal(slot(source),current) && (!pending || equal(slot(pending),current));
}

function download(draft) {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], {type:'application/json'}));
    link.href=url;
    link.download='ScenePulse-unsaved.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
}

// The no-model path is ST's own message editor. ST may normalize fields
// such as extra.bias before the event. Text, identity and variants must
// still be unchanged, and all other rows must equal the server.
function sameMessages(server, visible, edited) {
    if (encode(server) === encode(visible)) return true;
    if (!Number.isInteger(edited)) return false;
    const normalize = rows => rows.map((row,id) => {
        if (id !== edited || !plain(row.extra) || row.extra.bias !== null) return row;
        const {bias, ...extra} = row.extra;
        const copy = {...row, extra};
        if (!Object.keys(extra).length) delete copy.extra;
        return copy;
    });
    return encode(normalize(server)) === encode(normalize(visible));
}

export async function verifyMetadataSource(ticket, { editMessageId } = {}) {
    try {
        const disk = await readJsonl(ticket);
        const ctx = currentFor(ticket);
        if (!ctx || !sameMessages(disk.chat, ctx.chat, editMessageId)
            || !ticket.scene.includes(encode(disk.metadata.scenepulse))) return null;
        const diskOther = encode(metadataOutsidePulse(disk.metadata));
        if (diskOther !== encode(metadataOutsidePulse(ctx.chatMetadata)) && diskOther !== ticket.metadata) return null;
        return ctx;
    } catch {
        return null;
    }
}

const notices = {
    saving: () => t('Saving scene…'),
    retry: () => t('Save failed. Changes remain in this tab only.'),
    saved: () => t('Scene saved.'),
    waiting: () => t('ScenePulse is waiting to save. Unsaved changes are lost on reload.'),
    unconfirmed: () => t('ScenePulse could not confirm the chat save. Check the chat before switching devices.'),
    conflict: () => t('The server chat or memory changed, or could not be read. Reopen the chat before applying ScenePulse changes.'),
};
const notice = new WeakMap();

function updateNotice(header, message) {
    if (message) notice.set(header, message);
    else notice.delete(header);
    refreshMetadataNotice();
}

export function refreshMetadataNotice(ctx = context()) {
    const panel = globalThis.document?.getElementById('sp-panel');
    if (!panel) return;
    const message = notice.get(ctx.chatMetadata);
    let status = document.getElementById('sp-chat-save-status');
    if (!status && message) {
        status = document.createElement('div');
        status.id = 'sp-chat-save-status';
        status.className = 'sp-chat-save-status';
        status.setAttribute('role', 'status');
        panel.querySelector('#sp-panel-body')?.before(status);
    }
    if (status) {
        status.hidden = !message;
        status.textContent = notices[message]?.() ?? '';
        const state = observed.get(ctx.chatMetadata);
        if (state?.queue.length) status.append(' (' + state.queue.length + ')');
        if (['retry','unconfirmed','conflict'].includes(message) && state?.queue.length) {
            for (const [label,action] of [
                [t('Retry'), () => {state.attempts=0; void flushMetadata(ctx);}],
                [t('Download'), () => download(state.queue.at(-1).data)],
                ...(!state.confirmation ? [[t('Cancel'), () => cancelPendingMetadata(ctx)]] : []),
            ]) {
                const b=document.createElement('button');
                b.type='button'; b.textContent=label;
                b.onclick=()=>{if(context().chatMetadata===ctx.chatMetadata)action();};
                status.append(' ',b);
            }
        }
    }
}

export function getMetadataWriteNotice(ctx = context()) {
    const message = notice.get(ctx.chatMetadata);
    const count=observed.get(ctx.chatMetadata)?.queue.length;
    return (notices[message]?.() ?? '')+(count?' ('+count+')':'');
}


const dirty = new Set();
export function resumeMetadata(ctx=context()) {
    for (const state of dirty) {
        const batch=state.queue[0];
        if (!batch || batch.ticket.session!==session(ctx)) {
            clearTimeout(state.timer);
            if (batch) {
                notice.delete(batch.ticket.header);
                observed.delete(batch.ticket.header);
            }
            state.epoch++;
            state.queue=[];
            state.confirmation=null;
            dirty.delete(state);
            continue;
        }
        const ticket=batch.ticket;
        if (ticket.header===ctx.chatMetadata || !ticket.integrity || ticket.integrity!==ctx.chatMetadata?.integrity ||
            ticket.chatId!==ctx.chatId || ticket.groupId!==ctx.groupId ||
            (!ticket.group && ticket.avatar!==ctx.characters?.[ctx.characterId]?.avatar) || state.running) continue;
        if (ticket.history!==encode(ctx.chat)) continue;
        observed.delete(ticket.header);
        observed.set(ctx.chatMetadata,state);
        for (const entry of state.queue) entry.ticket.header=ctx.chatMetadata;
        updateNotice(ctx.chatMetadata,'waiting');
    }
    return flushMetadata(ctx);
}
const delays = [2000,5000,15000];
const conflict = () => Object.assign(new Error('Chat changed'), {conflict:true});
const equal = (a,b) => encode(a) === encode(b);
const copy = value => structuredClone(value);

if (typeof window !== 'undefined') window.addEventListener?.('beforeunload',event=>{
    if (!dirty.size) return;
    event.preventDefault();
    event.returnValue='';
});

// Arrays and complete generated snapshots are indivisible. Independent slots,
// settings and archive entries can commute. Never merge across a clear.
function merge(base, local, remote, path=[], manual=false) {
    if (equal(base,remote) || equal(local,remote)) return local;
    if (equal(base,local)) return remote;
    if (!path.length && (base?.memoryClearRevision !== remote?.memoryClearRevision ||
        base?.memoryClearRevision !== local?.memoryClearRevision)) throw conflict();
    if (!plain(local) || !plain(remote) || (base!==undefined && !plain(base)) ||
        (!manual && path[0]==='snapshots' && path.length===2) ||
        (!manual && path[0]==='swipeSnapshots' && path.length===3)) throw conflict();
    const entries=[];
    for (const key of new Set([...Object.keys(local),...Object.keys(remote)])) {
        const get = obj=>obj && Object.hasOwn(obj,key) ? obj[key] : undefined;
        const value=merge(get(base),get(local),get(remote),[...path,key],manual);
        if (value!==undefined) entries.push([key,value]);
    }
    return Object.fromEntries(entries);
}

function schedule(ticket, ms) {
    const {state}=ticket;
    clearTimeout(state.timer);
    state.timer=setTimeout(()=>{
        const ctx=currentFor(ticket);
        if (ctx) void flushMetadata(ctx);
    },ms);
    state.timer.unref?.();
}

export function pendingScene(ctx=context()) {
    return observed.get(ctx.chatMetadata)?.queue.at(-1)?.data;
}

export async function persistMetadata(ticket,data,{
    owns=()=>true, validate=()=>true, sameHistory=false, replace=false, edit=false, repair,
}={}) {
    const ctx=currentFor(ticket);
    if (!ctx || !owns() || !validate() || (sameHistory && ticket.history!==encode(ctx.chat))) return false;
    const {state,header}=ticket;
    if (replace) {
        if (state.running) await state.running;
        if (!currentFor(ticket) || ticket.history!==encode(context().chat) || state.confirmation) return false;
        state.queue=[];
        ticket.epoch=++state.epoch;
    }
    const previous=state.queue.at(-1);
    if (previous?.requireHistory && previous.ticket.history!==ticket.history) {
        updateNotice(header,'conflict');
        return false;
    }
    if (previous && (previous.repair || repair)) {
        globalThis.toastr?.warning?.(notices.waiting(),'ScenePulse');
        return false;
    }
    let live=copy(header.scenepulse);
    // Each entry describes the cumulative desired scene. Keep one immutable
    // batch in flight and fold subsequent input into a single tail.
    let desired=copy(data);
    try {
        if (previous && data===header.scenepulse) {
            desired=merge(previous.live,previous.data,live);
            // Settings callers mutate their current object before notifying us.
            // Keep those changes out of a host save already in progress.
            if (state.confirmation) {
                live=JSON.parse(state.confirmation.expected);
                header.scenepulse=copy(live);
            }
        }
    } catch {updateNotice(header,'conflict');return false;}
    const batch={ticket,data:desired,live,validate,repair,edit,started:Date.now()};
    if (previous && previous!==state.active && previous!==state.confirmation?.batch) {
        batch.started=previous.started;
        batch.requireHistory=previous.requireHistory;
        batch.edit=edit && previous.edit;
        const priorValidate=previous.validate;
        batch.validate=()=>priorValidate() && validate();
        batch.repair=repair ?? previous.repair;
        state.queue.pop();
    }
    state.queue.push(batch);
    state.attempts=0;
    dirty.add(state);
    updateNotice(header,'waiting');
    schedule(ticket,edit ? Math.max(0,Math.min(1000,batch.started+3000-Date.now())) : 0);
    return true;
}

function fail(batch,error) {
    const {ticket}=batch;
    if (!currentFor(ticket)) return false;
    const {state,header}=ticket;
    const status=error.conflict ? 'conflict' : state.confirmation ? 'unconfirmed' : 'retry';
    updateNotice(header,status);
    if (!error.conflict && state.attempts<delays.length) schedule(ticket,delays[state.attempts++]);
    else globalThis.toastr?.warning?.(notices[status](),'ScenePulse');
    return false;
}

function finish(ctx,state,batch,disk) {
    const header=ctx.chatMetadata;
    for (const snapshot of Object.values(disk.metadata.scenepulse?.snapshots ?? {})) {
        const id=snapshot?._spMeta?.timing?.generationId;
        if (!id) continue;
        const timing=getBuildTimings().find(row=>row.generationId===id && row.status==='pending_save');
        if (timing) timing.status='ok';
    }
    state.original=copy(disk.metadata);
    state.nativeScene=encode(disk.metadata.scenepulse);
    delete state.branchScene;
    state.confirmation=null;
    state.attempts=0;
    if (state.queue[0]===batch) state.queue.shift();
    if (state.queue.length) {
        const tail=state.queue[0];
        try {
            tail.data=merge(batch.data,tail.data,disk.metadata.scenepulse,[],tail.edit);
            tail.live=copy(disk.metadata.scenepulse);
        } catch {return fail(tail,conflict());}
        updateNotice(header,'waiting');
        schedule(state.queue[0].ticket,0);
    } else {
        dirty.delete(state);
        updateNotice(header,'saved');
    }
    globalThis.document?.dispatchEvent?.(new Event('sp-metadata-confirmed'));
    return true;
}

function verifyHistory(ticket,disk,ctx,editMessageId) {
    if (!ctx || disk.metadata.integrity!==ticket.integrity ||
        !equal(metadataOutsidePulse(disk.metadata),metadataOutsidePulse(ctx.chatMetadata))) throw conflict();
    if (!sameMessages(disk.chat,ctx.chat,editMessageId)) {
        if (disk.chat.length<ctx.chat.length && equal(disk.chat,ctx.chat.slice(0,disk.chat.length)))
            throw new Error('Waiting for reply');
        throw conflict();
    }
}

async function applyBatch(ctx,batch,editMessageId) {
    const {ticket}=batch;
    const {state,header}=ticket;
    const disk=await readJsonl(ticket);
    const live=currentFor(ticket);
    verifyHistory(ticket,disk,live,editMessageId);
    if ((batch.requireHistory && ticket.history!==encode(live.chat)) || !batch.validate() || state.queue[0]!==batch) throw conflict();
    const remote=disk.metadata.scenepulse;
    let desired=merge(batch.live,batch.data,header.scenepulse);
    if (!ticket.scene.includes(encode(remote)) && !equal(remote,state.original.scenepulse))
        desired=merge(state.original.scenepulse,desired,remote,[],batch.edit);
    if (equal(remote,desired) && !batch.repair) {
        header.scenepulse=copy(desired);
        return finish(ctx,state,batch,disk);
    }
    const previousView=copy(header.scenepulse);
    batch.repair?.apply(live,desired);
    header.scenepulse=copy(desired);
    state.confirmation={batch,expected:encode(desired),previousView,prior:encode(remote)};
    updateNotice(header,'saving');
    return true;
}

// The same checks guard a native host write and a scheduled extension write.
export async function applyPendingMetadata(ctx=context(),{editMessageId}={}) {
    const state=observed.get(ctx.chatMetadata);
    const batch=state?.queue[0];
    if (!batch || state.active || state.confirmation || !currentFor(batch.ticket)) return false;
    clearTimeout(state.timer);
    state.active=batch;
    try {return await applyBatch(ctx,batch,editMessageId);}
    catch(error){return fail(batch,error);}
    finally {state.active=null;}
}

export async function confirmPendingMetadata(ctx=context()) {
    const state=observed.get(ctx.chatMetadata);
    const check=state?.confirmation;
    if (!check) return false;
    if (check.read) return check.read;
    const {batch}=check;
    check.read=(async()=>{
        try {
            const disk=await readJsonl(batch.ticket);
            if (state.confirmation!==check || !currentFor(batch.ticket)) return false;
            if (batch.repair && encode(disk.metadata.scenepulse)===check.prior &&
                encode(disk.chat)===batch.ticket.history) batch.repair.rollback(ctx);
            verifyHistory(batch.ticket,disk,currentFor(batch.ticket));
            if (encode(disk.metadata.scenepulse)!==check.expected) {
                if (encode(disk.metadata.scenepulse)!==check.prior) {
                    // History matches, but another writer won. Never leave our
                    // speculative scene available to the next native save.
                    ctx.chatMetadata.scenepulse=copy(disk.metadata.scenepulse);
                    state.confirmation=null;
                    throw conflict();
                }
                if (state.running) {
                    if (encode(ctx.chatMetadata.scenepulse)===check.expected)
                        ctx.chatMetadata.scenepulse=check.previousView;
                    state.confirmation=null;
                }
                throw new Error('Unconfirmed');
            }
            if (batch.repair && !batch.repair.matches(disk.chat)) throw conflict();
            return finish(ctx,state,batch,disk);
        } catch(error){return fail(batch,error);}
    })();
    try {return await check.read;} finally {check.read=null;}
}

export async function flushMetadata(ctx=context()) {
    const state=observed.get(ctx.chatMetadata);
    if (!state?.queue.length) return true;
    if (state.running) return state.running;
    const batch=state.queue[0];
    if (!currentFor(batch.ticket)) return false;
    clearTimeout(state.timer);
    state.running=(async()=>{
        try {
            if (state.confirmation) {
                if (await confirmPendingMetadata(ctx)) return true;
                return false;
            }
            if (!await applyPendingMetadata(ctx)) return false;
            if (!state.confirmation) return true;
            const live=currentFor(batch.ticket);
            if (!live || state.confirmation.batch!==batch) return false;
            try {await live.saveChat();} catch { /* response may have been lost */ }
            return await confirmPendingMetadata(ctx);
        } catch(error){return fail(batch,error);}
    })();
    try {return await state.running;} finally {state.running=null;}
}

export function getUnconfirmedEditView(ctx=context()) {
    return observed.get(ctx.chatMetadata)?.confirmation?.previousView;
}

// A structural event invalidates outstanding generation tickets. Keep
// accepted edits in RAM and validate their individual targets before writing.
// Whole-scene operations require the original history to be restored.
export function revalidatePendingMetadata(ctx=context()) {
    const state=observed.get(ctx.chatMetadata);
    if (!state) return;
    state.epoch++;
    for (const batch of state.queue) {
        batch.ticket.epoch=state.epoch;
        if (!batch.edit && batch!==state.confirmation?.batch) batch.requireHistory=true;
    }
    if (state.queue.length && !state.confirmation) {
        updateNotice(ctx.chatMetadata,'waiting');
        schedule(state.queue[0].ticket,1000);
    }
}

export function cancelPendingMetadata(ctx=context()) {
    const state=observed.get(ctx.chatMetadata);
    if (!state) return;
    if (state.confirmation) {
        updateNotice(ctx.chatMetadata,'unconfirmed');
        return;
    }
    state.epoch++;
    clearTimeout(state.timer);
    const pending=state.queue.length;
    state.queue=[];
    state.confirmation=null;
    dirty.delete(state);
    if(pending)updateNotice(ctx.chatMetadata,null);
}

export function saveEditedMetadata(data,options={}) {
    const ctx=context();
    return persistMetadata(captureMetadataWrite(ctx,{allowCurrent:false}),
        data ?? ctx.chatMetadata?.scenepulse,{edit:true,...options});
}

export function noteNativeSnapshot(ctx=context()) {
    observeChatMetadata(ctx);
    const state=observed.get(ctx.chatMetadata);
    if (state) {
        state.nativeScene=encode(ctx.chatMetadata.scenepulse);
        state.epoch++;
        for(const batch of state.queue) batch.ticket.epoch=state.epoch;
    }
}

// Host owns this write. Check its result after the render event has returned.
export function trackNativeSave(ctx,previousView) {
    const ticket=captureMetadataWrite(ctx);
    if (!ticket) return;
    const {state,header}=ticket;
    if (state.queue.length) return;
    const data=copy(header.scenepulse);
    const batch={ticket,data,live:previousView,started:Date.now(),validate:()=>true};
    state.queue.push(batch);
    state.confirmation={batch,expected:encode(data),prior:encode(previousView),previousView};
    dirty.add(state);
    updateNotice(header,'saving');
    schedule(ticket,500);
}
