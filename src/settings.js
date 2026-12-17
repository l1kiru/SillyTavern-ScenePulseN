import { finalizedRows, captureBranchSource, hasBranchBoundary, matchesSnapshotOccurrence, reconcileBranchMemory, stampBranchSnapshot } from './branch-memory.js';
import { trackNativeSave, unchangedTarget, pendingScene, readParentChat, verifyMetadataSource, captureMetadataWrite, persistMetadata, isMetadataWriteCurrent, observeChatMetadata, noteNativeSnapshot, saveEditedMetadata, getUnconfirmedEditView } from './chat-metadata-write.js';
// ScenePulse — Settings & Data Access Module
// Extracted from index.js lines 413-453, 786-895

import { MODULE_NAME, DEFAULTS, normalizePromptMode, normalizeParallelMaxConcurrent } from './constants.js';
import { log, warn } from './logger.js';
import { esc } from './utils.js';
import { buildDynamicSchema, buildDynamicPrompt } from './schema.js';
import { assemblePrompt } from './prompts/assembler.js';
import { t } from './i18n.js';
import { consolidateQuests } from './generation/delta-merge.js';
import {
    customPanelScope,
    getActiveCustomFieldSpecs,
    getActiveProfile,
    isBuiltInCharacterFieldKey,
    isCanonicalCharacterFieldKey,
    isValidCustomFieldKey,
    migrateLegacySettingsToProfile,
    migrateOrphanRootData,
    normalizeCustomFieldValue,
} from './profiles.js';
import { currentChatKey, currentChatFingerprint, fingerprintChat, buildActiveFingerprintIndex, FINGERPRINT_VERSION } from './message-fingerprint.js';
import { customPanelActivationKey, normalizePanelActivationMode, normalizePanelActivationStrategy, normalizeSceneTags } from './panel-activation-policy.js';
import { loadPanelLibrary, syncPinnedLibraryPanels } from './panel-library.js';
import { characterMatchesAudience, normalizeAudience } from './character-audience.js';

// Minimal inline user-name check for the one-shot migration below.
// Duplicates the logic in normalize.isUserName to avoid a circular import
// (normalize.js already imports getLatestSnapshot from this file). The
// migration runs once per chat at boot; duplication is acceptable for a
// one-liner that happens at module-boundary rather than in a hot path.
function _isUserName(name) {
    if (!name || typeof name !== 'string') return false;
    const norm = name.toLowerCase().trim();
    if (!norm) return false;
    if (norm === '{{user}}' || norm === 'user' || norm === 'you' || norm === 'player' || norm === 'me') return true;
    try {
        const n1 = (SillyTavern.getContext()?.name1 || '').toLowerCase().trim();
        if (n1 && norm === n1) return true;
    } catch {}
    return false;
}

let _settingsCache = null;

export function getSettings(){
if(_settingsCache) return _settingsCache;
const{extensionSettings}=SillyTavern.getContext();if(!extensionSettings[MODULE_NAME])extensionSettings[MODULE_NAME]=structuredClone(DEFAULTS);const s=extensionSettings[MODULE_NAME];for(const k of Object.keys(DEFAULTS))if(!Object.hasOwn(s,k))s[k]=DEFAULTS[k];// v6.9.10: relaxed custom panel filter. Previously stripped panels
    if(Object.hasOwn(s,'functionToolEnabled')){delete s.functionToolEnabled;try{SillyTavern.getContext().saveSettingsDebounced()}catch{}}
    const oldPromptMode=s.promptMode;s.promptMode=normalizePromptMode(s.promptMode);
    if(oldPromptMode!==s.promptMode){try{SillyTavern.getContext().saveSettingsDebounced()}catch{}}
    s.parallelMaxConcurrent=normalizeParallelMaxConcurrent(s.parallelMaxConcurrent);
// where both name AND all keys were empty, which deleted panels mid-
// edit when the user changed a field type before filling in the key.
// Now only strips panels with zero fields (truly abandoned stubs).
if(s.customPanels?.length){s.customPanels=s.customPanels.filter(cp=>cp.fields?.length>0||cp.name?.trim());
// v6.9.13: assign stable IDs to panels missing them (migration for
// pre-v6.9.13 panels + defensive fallback for future creation bugs)
for(const cp of s.customPanels){if(!cp.id)cp.id='cp_'+Date.now()+'_'+Math.random().toString(36).slice(2,6)}
}
// Overlay localStorage profile selections (these bypass ST's save pipeline)
try{const ls=JSON.parse(localStorage.getItem('sp_profiles')||'{}');
if(ls.connectionProfile!==undefined)s.connectionProfile=ls.connectionProfile;
if(ls.chatPreset!==undefined)s.chatPreset=ls.chatPreset;
if(ls.fallbackProfile!==undefined)s.fallbackProfile=ls.fallbackProfile;
if(ls.fallbackPreset!==undefined)s.fallbackPreset=ls.fallbackPreset;
}catch(e){}
// v6.23.8: one-shot migration to clear stale "0" preset values. These were
// an artifact of pre-v6.23.7 versions where the dropdown's empty-option
// sentinel was sometimes initialized as the literal string "0". On modern
// ST setups "0" silently matches the first preset (typically "Default" —
// 4k context, different model), so SP's fallback path was visibly switching
// the user's preset and triggering "Mandatory prompt exceeds context size"
// toasts. v6.23.7 renamed the dropdown label to "(Same as current)" but
// users still had to manually re-pick to clear the stale stored value.
// Auto-migrate by clearing "0" everywhere it might be persisted.
if(!s._fallbackPresetMigrationDone){
    let migrated=false;
    if(s.fallbackPreset==='0'){s.fallbackPreset='';migrated=true;log('Migrated legacy fallbackPreset="0" → "" (Same as current)')}
    if(s.chatPreset==='0'){s.chatPreset='';migrated=true;log('Migrated legacy chatPreset="0" → "" (Same as current)')}
    if(migrated){
        for(const lsKey of ['sp_profiles','scenepulse_config']){
            try{
                const lsObj=JSON.parse(localStorage.getItem(lsKey)||'{}');
                let dirty=false;
                if(lsObj.fallbackPreset==='0'){lsObj.fallbackPreset='';dirty=true}
                if(lsObj.chatPreset==='0'){lsObj.chatPreset='';dirty=true}
                if(dirty)localStorage.setItem(lsKey,JSON.stringify(lsObj));
            }catch{}
        }
    }
    s._fallbackPresetMigrationDone=true;
    try{SillyTavern.getContext().saveSettingsDebounced()}catch{}
}
_settingsCache = s;
return s}

export function saveSettings(){_settingsCache=null;SillyTavern.getContext().saveSettingsDebounced()}

export function invalidateSettingsCache(){_settingsCache=null;}

/**
 * v6.9.14: get the active custom panels for the CURRENT chat.
 *
 * Each chat owns its own copy of panel definitions in
 * chatMetadata.scenepulse.chatPanels[]. This is the per-chat
 * editing surface — adding/removing/toggling fields here only
 * affects this chat.
 *
 * Fallback: if chatPanels doesn't exist (new chat, legacy chat),
 * returns the global s.customPanels as a read-only fallback.
 * Any edit triggers a migration: deep-clone global into chatPanels.
 *
 * @param {object} [s] - settings object (optional, auto-fetched if omitted)
 * @returns {Array} the active panel array for this chat
 */
export function getActivePanels(s) {
    if (!s) s = getSettings();
    try {
        const cp = SillyTavern.getContext().chatMetadata?.scenepulse?.chatPanels;
        // v6.13.1: if chatPanels exists at all (even as empty []), it
        // is authoritative — empty means the user deleted everything in
        // this chat and that intent must stick across reloads. The prior
        // `cp.length > 0` check incorrectly fell back to profile panels
        // when the user emptied chatPanels, causing deleted panels to
        // resurface on every reload.
        if (Array.isArray(cp)) return cp;
    } catch {}
    // chatPanels truly never set on this chat — seed from active profile.
    // Used by brand-new chats so profile-defined panels appear without
    // requiring an initial edit. Once any edit happens, ensureChatPanels
    // materializes chatPanels and the branch above takes over.
    try {
        const profile = getActiveProfile(s);
        if (profile && Array.isArray(profile.customPanels) && profile.customPanels.length > 0) {
            return syncPinnedLibraryPanels(profile.customPanels, loadPanelLibrary()).panels;
        }
    } catch {}
    return syncPinnedLibraryPanels([], loadPanelLibrary()).panels;
}

/**
 * Ensure the current chat has its own chatPanels copy.
 * If chatPanels doesn't exist, deep-clone from global customPanels.
 * Returns the chat-local array (safe to mutate).
 */
export function ensureChatPanels() {
    const s = getSettings();
    // v6.13.0 (issue #15): when materializing chatPanels for the first
    // time (because the user is about to edit a panel), seed them from
    // the active profile's customPanels. This means a "fresh" edit on
    // a chat that previously read panels through the profile fallback
    // will start with the same set the chat was already showing — no
    // surprise panel disappearance.
    const profile = getActiveProfile(s);
    const seed = (profile && Array.isArray(profile.customPanels)) ? profile.customPanels : (s.customPanels || []);
    try {
        const ctx = SillyTavern.getContext();
        if (!ctx || !ctx.chatMetadata) return seed;
        if (!ctx.chatMetadata.scenepulse) ctx.chatMetadata.scenepulse = { snapshots: {} };
        if (!Array.isArray(ctx.chatMetadata.scenepulse.chatPanels)) {
            ctx.chatMetadata.scenepulse.chatPanels = structuredClone(seed);

        }
        syncPinnedLibraryIntoChat(ctx.chatMetadata.scenepulse.chatPanels);
        return ctx.chatMetadata.scenepulse.chatPanels;
    } catch { return seed; }
}

export function syncPinnedLibraryIntoChat(chatPanels = null, { save = false, library = null } = {}) {
    const target = Array.isArray(chatPanels) ? chatPanels : (() => {
        try {
            const cp = SillyTavern.getContext()?.chatMetadata?.scenepulse?.chatPanels;
            return Array.isArray(cp) ? cp : null;
        } catch {
            return null;
        }
    })();
    if (!Array.isArray(target)) return { changed: false, added: 0, removed: 0, detachedStale: 0, skipped: 0, skippedPanels: [] };
    const synced = syncPinnedLibraryPanels(target, library || loadPanelLibrary());
    const changed = synced.changed === true;
    if (changed) {
        target.splice(0, target.length, ...synced.panels);
        if (save) {
            void saveEditedMetadata();
        }
    }
    return {
        changed,
        added: synced.added,
        removed: synced.removed,
        detachedStale: synced.detachedStale || 0,
        skipped: synced.skipped || 0,
        skippedPanels: Array.isArray(synced.skippedPanels) ? synced.skippedPanels : [],
    };
}

/** Save per-chat panel changes to metadata. No-op if no chat is active. */
export function saveChatPanels() {
    try {
        const ctx = SillyTavern.getContext();
        if (ctx && ctx.chatMetadata) void saveEditedMetadata();
    } catch {}
}

/** Effective manual/automatic panel selection for the current chat. */
export function getPanelActivationStrategy(s=getSettings()) {
    // Automatic routing is only available on this transport. Keep the saved
    // preference, but use manual selection until that transport is enabled.
    if(s?.injectionMethod!=='separate'||s?.parallelFullGeneration!==true)return 'manual';
    return getRequestedPanelActivationStrategy(s);
}

export function getRequestedPanelActivationStrategy(s=getSettings()) {
    try {
        const data=pendingScene() ?? SillyTavern.getContext().chatMetadata?.scenepulse;
        if(data&&Object.hasOwn(data,'panelActivationStrategy')){
            return normalizePanelActivationStrategy(data.panelActivationStrategy);
        }
    } catch {}
    return normalizePanelActivationStrategy(s?.panelActivationStrategy);
}

/** Persist a chat-local override without rewriting panel definitions. */
export function setPanelActivationStrategy(value) {
    const strategy=normalizePanelActivationStrategy(value);
    try {
        const ctx=SillyTavern.getContext();
        if(!ctx?.chatMetadata)return strategy;
        if (!ctx.chatId) {
            (ctx.chatMetadata.scenepulse ??= {snapshots:{}}).panelActivationStrategy=strategy;
            return strategy;
        }
        const draft=structuredClone(pendingScene(ctx) ?? ctx.chatMetadata.scenepulse ?? {snapshots:{}});
        draft.panelActivationStrategy=strategy;
        void saveEditedMetadata(draft);
    } catch {}
    return strategy;
}

/**
 * Remove selected custom-field paths from the current live snapshot only.
 * Historical snapshots are intentionally left untouched.
 */
export function clearLatestCustomPanelValues(specs) {
    const snapshot = getLatestSnapshot();
    if (!snapshot) return false;
    let changed = false;
    const seen = new Set();
    for (const spec of Array.isArray(specs) ? specs : []) {
        const scope = spec?.scope === 'character' ? 'character' : 'global';
        const key = typeof spec?.key === 'string' ? spec.key : '';
        const path = `${scope}:${key}`;
        if (!key || seen.has(path)) continue;
        seen.add(path);
        if (scope === 'character') {
            for (const character of Array.isArray(snapshot.characters) ? snapshot.characters : []) {
                if (character && typeof character === 'object' && Object.hasOwn(character, key)) {
                    delete character[key];
                    changed = true;
                }
            }
        } else if (Object.hasOwn(snapshot, key)) {
            delete snapshot[key];
            changed = true;
        }
    }
    if (changed) {
        void saveEditedMetadata();
    }
    return changed;
}

function _canonicalAudience(audience) {
    const normalized=normalizeAudience(audience);
    return {
        names:[...normalized.names].sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:'base'})),
        genders:[...normalized.genders].sort(),
        keywords:[...normalized.keywords].sort(),
    };
}

function _customFieldValueSignature(spec) {
    const field = spec?.field || {};
    return JSON.stringify([
        field.type || '',
        field.type === 'enum' && Array.isArray(field.options) ? field.options : [],
    ]);
}

function _customFieldStorageSignature(spec) {
    return JSON.stringify([
        _customFieldValueSignature(spec),
        _canonicalAudience(spec?.audience || spec?.panel?.audience || null),
    ]);
}

function _configuredCustomFieldSpecs(panels, { charactersEnabled = true } = {}) {
    const specs=[];
    for(const panel of Array.isArray(panels)?panels:[]){
        if(!panel||panel.enabled===false||!Array.isArray(panel.fields))continue;
        const scope=customPanelScope(panel);
        if(scope==='character'&&!charactersEnabled)continue;
        for(const field of panel.fields){
            const key=typeof field?.key==='string'?field.key:'';
            if(!isValidCustomFieldKey(key)||field.enabled===false)continue;
            // Never treat a built-in property or legacy alias as removable
            // custom data.
            if(scope==='character'&&isBuiltInCharacterFieldKey(key))continue;
            specs.push({scope,key,field,audience:panel.audience||null,panel});
        }
    }
    return specs;
}

/**
 * Clear values whose active storage path or value contract changed.
 */
export function reconcileLatestCustomPanelValues(previousPanels, nextPanels, {
    previousCharactersEnabled = true,
    nextCharactersEnabled = true,
} = {}) {
    const previousSpecs=_configuredCustomFieldSpecs(previousPanels,{charactersEnabled:previousCharactersEnabled});
    const nextSpecs=_configuredCustomFieldSpecs(nextPanels,{charactersEnabled:nextCharactersEnabled});
    const nextByPath=new Map(nextSpecs.map(spec=>[`${spec.scope}:${spec.key}`,spec]));
    const clearAll=[];
    const audienceChanged=[];
    for(const previous of previousSpecs){
        const path=`${previous.scope}:${previous.key}`;
        const next=nextByPath.get(path);
        if(!next||_customFieldValueSignature(previous)!==_customFieldValueSignature(next)){
            clearAll.push(previous);
            continue;
        }
        if(_customFieldStorageSignature(previous)!==_customFieldStorageSignature(next)){
            audienceChanged.push(next);
        }
    }
    let changed=clearLatestCustomPanelValues(clearAll);
    if(audienceChanged.length){
        const snapshot=getLatestSnapshot();
        if(snapshot){
            for(const spec of audienceChanged){
                if(spec.scope!=='character')continue;
                for(const character of Array.isArray(snapshot.characters)?snapshot.characters:[]){
                    if(!character||typeof character!=='object'||!Object.hasOwn(character,spec.key))continue;
                    if(!characterMatchesAudience(character,spec.audience||spec.panel?.audience||null)){
                        delete character[spec.key];
                        changed=true;
                    }
                }
            }
            if(changed)void saveEditedMetadata();
        }
    }
    return changed;
}

function _sortedEntries(value) {
    return Object.entries(value && typeof value === 'object' ? value : {})
        .sort(([a], [b]) => a.localeCompare(b));
}

function _trackerStructureSignature(structure) {
    const charactersEnabled=structure?.panels?.characters!==false;
    const customFields=_configuredCustomFieldSpecs(structure?.customPanels,{
        charactersEnabled,
    }).map(spec=>[
        `${spec.scope}:${spec.key}`,
        _customFieldStorageSignature(spec),
    ]).sort(([a],[b])=>a.localeCompare(b));
    const customActivation=(Array.isArray(structure?.customPanels)?structure.customPanels:[])
        .filter(panel=>panel?.enabled!==false)
        .map(panel=>[
            customPanelActivationKey(panel),
            normalizePanelActivationMode(panel),
            normalizeSceneTags(panel?.activationTags),
            _canonicalAudience(panel?.audience||null),
        ])
        .sort(([a],[b])=>a.localeCompare(b));
    return JSON.stringify({
        profileId:structure?.profileId||null,
        panels:_sortedEntries(structure?.panels),
        fieldToggles:_sortedEntries(structure?.fieldToggles),
        dashCards:_sortedEntries(structure?.dashCards),
        customFields,
        customActivation,
        panelActivationStrategy:normalizePanelActivationStrategy(structure?.panelActivationStrategy),
    });
}

/** Capture the effective request-shaping configuration for the current chat. */
export function captureTrackerStructure() {
    const settings=getSettings();
    const profile=getActiveProfile(settings);
    const view=buildProfileView(settings,profile);
    return {
        profileId:profile?.id||null,
        panels:structuredClone({...DEFAULTS.panels,...(view.panels||{})}),
        fieldToggles:structuredClone(view.fieldToggles||{}),
        dashCards:structuredClone({...DEFAULTS.dashCards,...(view.dashCards||{})}),
        customPanels:structuredClone(getActivePanels(view)),
        panelActivationStrategy:getRequestedPanelActivationStrategy(settings),
    };
}

/**
 * Reconcile one completed structural edit and force the next request to full
 * state. Callers mutate settings first, then pass the pre-edit capture.
 */
export function reconcileTrackerStructureChange(previous, next = captureTrackerStructure()) {
    if(!previous||!next||_trackerStructureSignature(previous)===_trackerStructureSignature(next))return false;
    reconcileLatestCustomPanelValues(previous.customPanels,next.customPanels,{
        previousCharactersEnabled:previous.panels?.characters!==false,
        nextCharactersEnabled:next.panels?.characters!==false,
    });
    forceFullStateRefresh();
    return true;
}

// v6.23.4 BUGFIX: was reading `s.panels` (root) which the v6.16.2+ orphan
// migration drains — so post-migration this returned false even when the
// active profile had panels. v6.22.1's one-shot guard then PERSISTED the
// drained root to disk, breaking interceptor + slash
// commands on every load (Together-mode generation silently skipped).
// Fix: read from the profile-projected view, matching getActivePrompt /
// getActiveSchema's pattern. Profile is the source of truth; root is
// post-migration empty.
export function anyPanelsActive(){
    const s=getSettings();
    let p, panels;
    try {
        const profile = getActiveProfile(s);
        const sView = buildProfileView(s, profile);
        p = sView.panels || DEFAULTS.panels;
        panels = getActivePanels(sView);
    } catch {
        p = s.panels || DEFAULTS.panels;
        panels = getActivePanels(s);
    }
    const hasBuiltInPanel=Object.values(p).some(v=>v!==false);
    const hasCustomPanel=panels.some(cp=>
        cp?.enabled!==false &&
        cp.fields?.length>0 &&
        (customPanelScope(cp)!=='character'||p.characters!==false)
    );
    return hasBuiltInPanel||hasCustomPanel;
}

const branchViews = new WeakMap();
let lastBranchSource;
const branchSources=new WeakMap();
const checkingBranches=new WeakSet();

async function resolveParent(ticket,ctx,visited) {
    const name=ctx.chatMetadata.main_chat;
    if (!name || hasBranchBoundary(ctx.chatMetadata.scenepulse ?? {},ctx)) return;
    if (visited.has(name) || visited.size>32) throw new Error('Invalid branch ancestry');
    visited.add(name);
    const parent=await readParentChat(ticket,name);
    if (!parent) return;
    if (!finalizedRows(parent.chat)) throw new Error('Unfinished parent');
    const tracker=structuredClone(parent.chatMetadata.scenepulse ?? {});
    if (parent.chatMetadata.main_chat) {
        const source=await resolveParent(ticket,parent,visited);
        reconcileBranchMemory(tracker,parent,{source});
    }
    return captureBranchSource(parent,tracker);
}

// A failed read is not proof of missing history. Block destructive projection
// until both the loaded child and its ancestry have been checked.
export async function verifyLoadedBranch(ctx=SillyTavern.getContext()) {
    const header=ctx.chatMetadata;
    if (!header?.main_chat || !header.scenepulse) return true;
    checkingBranches.add(header);
    const ticket=captureMetadataWrite(ctx);
    try {
        if (!ticket || !header.integrity || !await verifyMetadataSource(ticket) ||
            !finalizedRows(ctx.chat)) return false;
        const source=await resolveParent(ticket,ctx,new Set([ctx.chatId]));
        if (!isMetadataWriteCurrent(ticket)) return false;
        const data=structuredClone(header.scenepulse);
        const count=value=>Object.keys(value.swipeSnapshots??{}).length
            ? Object.values(value.swipeSnapshots).reduce((n,b)=>n+Object.keys(b??{}).length,0)
            : Object.keys(value.snapshots??{}).length;
        const before=count(data);
        const changed=reconcileBranchMemory(data,ctx,{source});
        branchSources.set(header,source);
        branchViews.delete(header);
        if (changed) {
            if (!await persistMetadata(ticket,data,{sameHistory:true})) return false;
            if (before>count(data)) globalThis.toastr?.info?.(t('Unverified branch snapshots removed')+' '+(before-count(data)),'ScenePulse');
        }
        checkingBranches.delete(header);
        return true;
    } catch {return false;}
}


export function rememberChatForBranch(ctx = SillyTavern.getContext()) {
    const tracker = getTrackerData();
    const source = captureBranchSource(ctx, tracker);
    if (source) lastBranchSource = source;
}

export function getTrackerData({ forNativeWrite = false } = {}){
    const ctx = SillyTavern.getContext();
    const previous = !forNativeWrite && getUnconfirmedEditView(ctx);
    if (previous) {
        const view = structuredClone(previous);
        _syncActiveSnapshotMirrors(view, { trustedOnly: true });
        return view;
    }
    const header = ctx.chatMetadata;
    if (!header) return { snapshots: {} };
    observeChatMetadata(ctx);
    let m = header;
    if (header.main_chat) {
        let view = branchViews.get(header);
        if (!view || view.source !== header.scenepulse) {
            const data = structuredClone(header.scenepulse ?? {});
            reconcileBranchMemory(data,ctx,{source:branchSources.has(header)?branchSources.get(header):lastBranchSource});
            view = { source: header.scenepulse, data };
            branchViews.set(header, view);
        }
        m = { scenepulse: view.data };
    }
    if(!m.scenepulse)m.scenepulse={snapshots:{}};
    if(!m.scenepulse.snapshots||typeof m.scenepulse.snapshots!=='object')m.scenepulse.snapshots={};
    if(!m.scenepulse.swipeSnapshots||typeof m.scenepulse.swipeSnapshots!=='object')m.scenepulse.swipeSnapshots={};
    // ── v6.8.9 migration: strip legacy activeTasks tier from all snapshots ──
    // The activeTasks quest tier was removed in v6.8.9. Old chats may still
    // have the field persisted in their saved metadata. This migration runs
    // lazily on first read of a chat's tracker data: if any snapshot still
    // contains activeTasks, strip it from the in-memory projection.
    // This read does not save the file. Idempotent — guarded by
    // a per-chat flag so the scan only runs once.
    if(!m.scenepulse._spActiveTasksMigrated){
        let stripped=0;
        const snaps=m.scenepulse.snapshots||{};
        for(const k of Object.keys(snaps)){
            if(snaps[k]&&'activeTasks' in snaps[k]){
                delete snaps[k].activeTasks;
                stripped++;
            }
        }
        m.scenepulse._spActiveTasksMigrated=true;
        if(stripped>0){
            log('Migration v6.8.9: stripped activeTasks from',stripped,'snapshot(s) in this chat');

        }
    }
    // ── v6.8.11 migration: run consolidateQuests over every snapshot ──────
    // Heals existing chats that accumulated quest duplicates before v6.8.11's
    // improved cross-tier dedup landed. Runs in-tier fuzzy dedup AND cross-tier
    // (mainQuests wins over sideQuests) across every snapshot in the chat,
    // then persists the cleaned metadata back to disk. Guarded by a per-chat
    // flag so the scan only runs once even though getTrackerData is hot.
    if(!m.scenepulse._spQuestDedupMigrated){
        let touched=0;
        const snaps=m.scenepulse.snapshots||{};
        for(const k of Object.keys(snaps)){
            const snap=snaps[k];
            if(!snap)continue;
            const beforeMain=Array.isArray(snap.mainQuests)?snap.mainQuests.length:0;
            const beforeSide=Array.isArray(snap.sideQuests)?snap.sideQuests.length:0;
            consolidateQuests(snap);
            const afterMain=Array.isArray(snap.mainQuests)?snap.mainQuests.length:0;
            const afterSide=Array.isArray(snap.sideQuests)?snap.sideQuests.length:0;
            if(afterMain!==beforeMain||afterSide!==beforeSide)touched++;
        }
        m.scenepulse._spQuestDedupMigrated=true;
        if(touched>0){
            log('Migration v6.8.11: consolidated quest duplicates in',touched,'snapshot(s) in this chat');

        }
    }
    // ── v6.22.1 migration: backfill the wiki archive ─────────────────────
    // Build the persistent character/relationship archive from existing
    // snapshots if the chat predates v6.22.1. Idempotent: _backfillWikiArchive
    // skips if archive is already populated. Runs once per chat load (the
    // first non-empty result fingerprint will then short-circuit).
    if(!m.scenepulse._spWikiArchiveBackfilled){
        try { _backfillWikiArchive(m.scenepulse); } catch(e) { warn('Wiki archive backfill:', e?.message); }
        m.scenepulse._spWikiArchiveBackfilled = true;

    }
    // ── v6.8.14 migration: strip {{user}} from characters/relationships/charactersPresent ──
    // Heals chats where the model emitted the user as a character entry
    // before v6.8.14's normalize/filterForView guards landed. Walks every
    // stored snapshot once, drops any matching entry from all three arrays,
    // and persists the cleaned metadata. Guarded by a per-chat flag so the
    // scan only runs once even though getTrackerData is hot.
    if(!m.scenepulse._spUserStripMigrated){
        let touched=0;
        const snaps=m.scenepulse.snapshots||{};
        for(const k of Object.keys(snaps)){
            const snap=snaps[k];
            if(!snap)continue;
            let changed=false;
            if(Array.isArray(snap.characters)){
                const before=snap.characters.length;
                snap.characters=snap.characters.filter(c=>!_isUserName(c?.name));
                if(snap.characters.length!==before)changed=true;
            }
            if(Array.isArray(snap.relationships)){
                const before=snap.relationships.length;
                snap.relationships=snap.relationships.filter(r=>!_isUserName(r?.name));
                if(snap.relationships.length!==before)changed=true;
            }
            if(Array.isArray(snap.charactersPresent)){
                const before=snap.charactersPresent.length;
                snap.charactersPresent=snap.charactersPresent.filter(n=>!_isUserName(n));
                if(snap.charactersPresent.length!==before)changed=true;
            }
            if(changed)touched++;
        }
        m.scenepulse._spUserStripMigrated=true;
        if(touched>0){
            log('Migration v6.8.14: stripped {{user}} entries from',touched,'snapshot(s) in this chat');

        }
    }
    // ── v6.8.15 migration: fold deleted character fields into surviving ones ──
    // Schema trim dropped stateOfDress, physicalState, and 6 fertility sub-
    // fields. Walk every stored character entry once: fold stateOfDress into
    // outfit (with separator), fold physicalState into posture, fold the
    // structured fertility fields into fertNotes as free-text. Delete the old
    // keys after folding so storage stops carrying the stale shape forward.
    // Guarded by a per-chat flag.
    if(!m.scenepulse._spCharTrimMigrated){
        let touched=0;
        const snaps=m.scenepulse.snapshots||{};
        for(const k of Object.keys(snaps)){
            const snap=snaps[k];
            if(!snap||!Array.isArray(snap.characters))continue;
            let changed=false;
            for(const ch of snap.characters){
                if(!ch||typeof ch!=='object')continue;
                // stateOfDress → outfit
                if(ch.stateOfDress){
                    const dress=String(ch.stateOfDress);
                    const outfit=String(ch.outfit||'');
                    if(!outfit.toLowerCase().includes(dress.toLowerCase())){
                        ch.outfit=outfit?`${outfit} (${dress})`:dress;
                    }
                    delete ch.stateOfDress;
                    changed=true;
                }
                // physicalState → posture
                if(ch.physicalState){
                    const phys=String(ch.physicalState);
                    const posture=String(ch.posture||'');
                    if(!posture.toLowerCase().includes(phys.toLowerCase())){
                        ch.posture=posture?`${posture}; ${phys}`:phys;
                    }
                    delete ch.physicalState;
                    changed=true;
                }
                // Fold structured fertility into fertNotes as free text
                const legacyBits=[];
                if(ch.fertReason){legacyBits.push(String(ch.fertReason));delete ch.fertReason;changed=true}
                if(ch.fertCyclePhase){legacyBits.push('phase: '+ch.fertCyclePhase);delete ch.fertCyclePhase;changed=true}
                if(Number(ch.fertCycleDay)>0){legacyBits.push('day '+ch.fertCycleDay);delete ch.fertCycleDay;changed=true}
                else if('fertCycleDay' in ch){delete ch.fertCycleDay;changed=true}
                if(ch.fertWindow&&ch.fertWindow!=='N/A'){legacyBits.push('window: '+ch.fertWindow);delete ch.fertWindow;changed=true}
                else if('fertWindow' in ch){delete ch.fertWindow;changed=true}
                if(ch.fertPregnancy&&ch.fertPregnancy!=='N/A'&&ch.fertPregnancy!=='not pregnant'){legacyBits.push(String(ch.fertPregnancy));delete ch.fertPregnancy;changed=true}
                else if('fertPregnancy' in ch){delete ch.fertPregnancy;changed=true}
                if(Number(ch.fertPregWeek)>0){legacyBits.push('week '+ch.fertPregWeek);delete ch.fertPregWeek;changed=true}
                else if('fertPregWeek' in ch){delete ch.fertPregWeek;changed=true}
                if(legacyBits.length){
                    const existing=String(ch.fertNotes||'');
                    const fold=legacyBits.join(', ');
                    ch.fertNotes=existing?`${existing}; ${fold}`:fold;
                }
                // Ensure the new notableDetails field exists (empty by default)
                if(!('notableDetails' in ch)){ch.notableDetails='';changed=true}
            }
            if(changed)touched++;
        }
        m.scenepulse._spCharTrimMigrated=true;
        if(touched>0){
            log('Migration v6.8.15: trimmed character schema in',touched,'snapshot(s) in this chat');

        }
    }
    // ── v6.8.18 migration: initialize aliases=[] on every stored character ──
    // The aliases field is new in v6.8.18. Existing chats need an empty array
    // written in so the merge path can rely on its presence and the UI can
    // render it without defensive null checks at every access. Also strips
    // the canonical name from any aliases list that accidentally contains
    // it (defense for future edge cases). Guarded by a per-chat flag.
    if(!m.scenepulse._spAliasesInitMigrated){
        let touched=0;
        const snaps=m.scenepulse.snapshots||{};
        for(const k of Object.keys(snaps)){
            const snap=snaps[k];
            if(!snap||!Array.isArray(snap.characters))continue;
            let changed=false;
            for(const ch of snap.characters){
                if(!ch||typeof ch!=='object')continue;
                if(!Array.isArray(ch.aliases)){ch.aliases=[];changed=true;continue}
                const canonLow=(ch.name||'').toLowerCase().trim();
                const seen=new Set();
                const cleaned=[];
                for(const a of ch.aliases){
                    const s=String(a||'').trim();
                    if(!s)continue;
                    const sl=s.toLowerCase();
                    if(sl===canonLow){changed=true;continue}
                    if(seen.has(sl)){changed=true;continue}
                    seen.add(sl);
                    cleaned.push(s);
                }
                if(cleaned.length!==ch.aliases.length){ch.aliases=cleaned;changed=true}
            }
            if(changed)touched++;
        }
        m.scenepulse._spAliasesInitMigrated=true;
        if(touched>0){
            log('Migration v6.8.18: initialized character aliases in',touched,'snapshot(s) in this chat');

        }
    }
    // ── v6.8.30 migration: canonicalize paren-aliased name references ──
    // Heals chats where the LLM emitted inconsistent name references across
    // arrays, e.g. characters[] has `{name: "Officer Jane", aliases: ["The
    // Entity", "Lilith"]}` but relationships[] has `{name: "Officer Jane
    // (The Entity)"}` and charactersPresent has `"Officer Jane (The Entity/
    // Lilith)"`. The mismatched references caused filterForView to drop the
    // real character and build an empty stub from the relationship entry.
    //
    // For every snapshot: strip paren-aliases from character name fields
    // (folding them into aliases), build an alias → canonical map, then
    // rewrite relationships[].name and charactersPresent through the map.
    // Deduplicates relationships that collapse to the same canonical name.
    if(!m.scenepulse._spNameCanonMigrated){
        let touched=0;
        const snaps=m.scenepulse.snapshots||{};
        // Inline helper: strip a trailing parenthetical from a name when it
        // looks alias-like (short, no sentence punctuation, capitalized
        // parts). Returns { base, aliases } where base is the canonical
        // name and aliases is the split list (empty if no strip happened).
        const _splitParenAliases=(rawName)=>{
            if(typeof rawName!=='string')return{base:rawName,aliases:[]};
            const mm=rawName.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
            if(!mm)return{base:rawName,aliases:[]};
            const base=mm[1].trim();
            const inside=mm[2].trim();
            if(!base||inside.length>60||/[.!?]/.test(inside)||/'s\s/.test(inside)||/\bof the\b/i.test(inside)){
                return{base:rawName,aliases:[]};
            }
            const parts=inside.split(/[/,;]/).map(s=>s.trim()).filter(Boolean);
            if(parts.length===0)return{base:rawName,aliases:[]};
            const looksLikeNames=parts.every(p=>/^[A-Z]/.test(p)||p.length<=15);
            if(!looksLikeNames)return{base:rawName,aliases:[]};
            return{base,aliases:parts};
        };
        for(const k of Object.keys(snaps)){
            const snap=snaps[k];
            if(!snap)continue;
            let changed=false;
            // Step 1: strip paren-aliases from character names
            if(Array.isArray(snap.characters)){
                for(const ch of snap.characters){
                    if(!ch||typeof ch!=='object')continue;
                    const{base,aliases:parenAliases}=_splitParenAliases(ch.name);
                    if(parenAliases.length>0&&base!==ch.name){
                        ch.name=base;
                        if(!Array.isArray(ch.aliases))ch.aliases=[];
                        const seen=new Set(ch.aliases.map(a=>(a||'').toString().toLowerCase().trim()));
                        const canonLow=base.toLowerCase().trim();
                        for(const a of parenAliases){
                            const al=a.toLowerCase();
                            if(al===canonLow)continue;
                            if(seen.has(al))continue;
                            seen.add(al);
                            ch.aliases.push(a);
                        }
                        changed=true;
                    }
                }
            }
            // Step 2: build alias → canonical map from the cleaned characters
            const aliasMap=new Map();
            if(Array.isArray(snap.characters)){
                for(const ch of snap.characters){
                    const canon=(ch?.name||'').trim();
                    const canonLow=canon.toLowerCase();
                    if(!canonLow)continue;
                    aliasMap.set(canonLow,canon);
                    if(Array.isArray(ch.aliases)){
                        for(const a of ch.aliases){
                            const al=(a||'').toString().toLowerCase().trim();
                            if(al&&al!==canonLow&&!aliasMap.has(al))aliasMap.set(al,canon);
                        }
                    }
                }
            }
            // Step 3: canonicalize a raw name against the alias map
            const _canonicalizeName=(raw)=>{
                if(!raw||typeof raw!=='string')return raw;
                const low=raw.toLowerCase().trim();
                if(!low)return raw;
                if(aliasMap.has(low))return aliasMap.get(low);
                const mm=raw.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
                if(mm){
                    const base=mm[1].trim();
                    if(base&&aliasMap.has(base.toLowerCase()))return aliasMap.get(base.toLowerCase());
                    const parts=mm[2].split(/[/,;]/).map(s=>s.trim()).filter(Boolean);
                    for(const p of parts){
                        const pl=p.toLowerCase();
                        if(aliasMap.has(pl))return aliasMap.get(pl);
                    }
                }
                return raw;
            };
            // Step 4: rewrite relationships[] and dedup
            if(Array.isArray(snap.relationships)){
                const byCanon=new Map();
                const out=[];
                let rewrote=0;
                for(const rel of snap.relationships){
                    if(!rel||typeof rel!=='object'){out.push(rel);continue}
                    const orig=rel.name;
                    const canon=_canonicalizeName(orig);
                    if(canon!==orig){rel.name=canon;rewrote++}
                    const key=(canon||'').toLowerCase().trim();
                    if(key&&byCanon.has(key)){
                        const existing=out[byCanon.get(key)];
                        for(const[fk,fv]of Object.entries(rel)){
                            if(fk==='name')continue;
                            if(typeof fv==='number'){
                                if(fv!==0&&(existing[fk]==null||existing[fk]===0))existing[fk]=fv;
                            }else if(fv!==undefined&&fv!==null&&fv!==''){
                                if(!existing[fk])existing[fk]=fv;
                            }
                        }
                    }else{
                        byCanon.set(key,out.length);
                        out.push(rel);
                    }
                }
                if(rewrote>0||out.length!==snap.relationships.length){
                    snap.relationships=out;
                    changed=true;
                }
            }
            // Step 5: rewrite charactersPresent + dedup
            if(Array.isArray(snap.charactersPresent)){
                const seen=new Set();
                const out=[];
                let rewrote=0;
                for(const n of snap.charactersPresent){
                    const canon=_canonicalizeName(n);
                    if(canon!==n)rewrote++;
                    const k=(canon||'').toLowerCase().trim();
                    if(!k||seen.has(k))continue;
                    seen.add(k);
                    out.push(canon);
                }
                if(rewrote>0||out.length!==snap.charactersPresent.length){
                    snap.charactersPresent=out;
                    changed=true;
                }
            }
            if(changed)touched++;
        }
        m.scenepulse._spNameCanonMigrated=true;
        if(touched>0){
            log('Migration v6.8.30: canonicalized paren-aliased name references in',touched,'snapshot(s) in this chat');

        }
    }
    // v6.27.22: migrate each legacy per-message snapshot into the swipe
    // currently selected for that message. We cannot infer which sibling an
    // old snapshot belonged to, so we deliberately assign it to only one
    // swipe instead of copying potentially wrong thoughts to every sibling.
    if(!m.scenepulse._spSwipeSnapshotsMigrated){
        const ctx=SillyTavern.getContext();
        for(const[id,snap]of Object.entries(m.scenepulse.snapshots)){
            if(!snap)continue;
            const swipeId=String(Math.max(0,Number(ctx.chat?.[Number(id)]?.swipe_id??0)||0));
            if(!m.scenepulse.swipeSnapshots[id])m.scenepulse.swipeSnapshots[id]={};
            if(!m.scenepulse.swipeSnapshots[id][swipeId])m.scenepulse.swipeSnapshots[id][swipeId]=snap;
        }
        m.scenepulse._spSwipeSnapshotsMigrated=true;

    }
    // v6.28.0: establish a provenance baseline for the active branch of
    // existing chats. Inactive legacy swipes remain explicitly "legacy"
    // because their historical ancestor branch cannot be inferred safely.
    if(m.scenepulse._spFingerprintBaselineVersion!==FINGERPRINT_VERSION){
        const ctx=SillyTavern.getContext();let touched=0;
        for(const[id,bucket]of Object.entries(m.scenepulse.swipeSnapshots||{})){
            const swipeId=String(_activeSwipeIdForContext(ctx,id));const snap=bucket?.[swipeId];
            if(!snap||snap._spMeta?.fingerprintVersion===FINGERPRINT_VERSION)continue;
            if(!snap._spMeta||typeof snap._spMeta!=='object')snap._spMeta={};
            snap._spMeta.sourceFingerprint=currentChatFingerprint(Number(id),Number(swipeId));
            snap._spMeta.parentFingerprint=currentChatFingerprint(Number(id)-1);
            snap._spMeta.fingerprintVersion=FINGERPRINT_VERSION;touched++;
        }
        m.scenepulse._spFingerprintBaselineDone=true;
        m.scenepulse._spFingerprintBaselineVersion=FINGERPRINT_VERSION;

    }
    _syncActiveSnapshotMirrors(m.scenepulse);
    return m.scenepulse;
}

function _activeSwipeIdForContext(ctx,id){
    return Math.max(0,Number(ctx?.chat?.[Number(id)]?.swipe_id??0)||0);
}

function _snapshotFor(data,id,swipeId){
    const key=String(id);
    const bucket=data.swipeSnapshots?.[key];
    if(bucket&&typeof bucket==='object')return bucket[String(swipeId)]??null;
    return data.snapshots?.[key]??null;
}

function _syncActiveSnapshotMirrors(data, { trustedOnly = false } = {}){
    const ctx=SillyTavern.getContext();
    data.snapshots={};
    const branchIndex = (trustedOnly || ctx.chatMetadata?.main_chat) ? buildActiveFingerprintIndex(ctx.chat) : null;
    for(const[id,bucket]of Object.entries(data.swipeSnapshots||{})){
        if(!bucket||typeof bucket!=='object')continue;
        const active=String(_activeSwipeIdForContext(ctx,id));
        if ((Array.isArray(ctx.chat) && !ctx.chat[Number(id)]) || !bucket[active]) continue;
        if (branchIndex && getSnapshotStatus(id, Number(active), bucket[active], branchIndex.get(Number(id))) === 'stale') continue;
        data.snapshots[id]=bucket[active];
    }
}

export function getExportableSnapshots() {
    const view = { ...getTrackerData() };
    _syncActiveSnapshotMirrors(view, { trustedOnly: true });
    return view.snapshots;
}

export function getActiveSwipeId(id){
    return _activeSwipeIdForContext(SillyTavern.getContext(),id);
}

export function getSnapshotEntryForMessage(id){
    const messageId=Number(id);const data=getTrackerData();const ctx=SillyTavern.getContext();
    if(!Number.isFinite(messageId)||!ctx.chat?.[messageId])return null;
    const swipeId=_activeSwipeIdForContext(ctx,messageId);
    const snapshot=_snapshotFor(data,messageId,swipeId);
    return{id:messageId,swipeId,snapshot,status:getSnapshotStatus(messageId,swipeId,snapshot)};
}

export function getLatestSnapshotEntry(){
    const data=getTrackerData();
    const ctx=SillyTavern.getContext();
    if(Array.isArray(ctx.chat)){
        for(let id=ctx.chat.length-1;id>=0;id--){
            const message=ctx.chat[id];
            if(!message||message.is_user||message.is_system)continue;
            const swipeId=_activeSwipeIdForContext(ctx,id);
            const snapshot=_snapshotFor(data,id,swipeId);
            if(!snapshot)continue;
            const status = getSnapshotStatus(id, swipeId, snapshot);
            if (ctx.chatMetadata?.main_chat && status === 'stale') continue;
            return { id, swipeId, snapshot, status };
        }
        return null;
    }
    const ids=Object.keys(data.snapshots||{}).map(Number).filter(Number.isFinite).sort((a,b)=>b-a);
    if(!ids.length)return null;
    const id=ids[0];
    const swipeId=_activeSwipeIdForContext(ctx,id);
    const snapshot=_snapshotFor(data,id,swipeId);
    return{id,swipeId,snapshot,status:getSnapshotStatus(id,swipeId,snapshot)};
}

/**
 * Timeline scrub = which *stored* scene is open — never a chat message that
 * has no active-swipe snapshot (cancel + new swipe used to set scrub to that
 * id and trigger a false "not the current scene" Jump-to-older-message).
 *
 * @param {{entry?: {id?: number, snapshot?: object|null, status?: string}|null, mirrorIds: number[], currentScrub: number}} args
 * @returns {number} message id, or -1 when nothing is open
 */
export function resolveScrubMesIdx({entry,mirrorIds,currentScrub}){
    const ids=Array.isArray(mirrorIds)?mirrorIds.filter(Number.isFinite):[];
    const idSet=new Set(ids);
    const status=entry?.status??'missing';
    if(status==='stale'&&Number.isFinite(entry?.id))return entry.id;
    if(entry?.snapshot&&status!=='missing'&&Number.isFinite(entry.id))return entry.id;
    const cur=Number(currentScrub);
    // Preserve intentional historical scrub when the swipe target itself is missing.
    if(Number.isFinite(cur)&&idSet.has(cur)&&(entry==null||cur!==entry.id))return cur;
    if(ids.length)return ids[ids.length-1];
    return -1;
}

// ── v6.8.18: manual character merge across all snapshots ───────────────────
// Walks every stored snapshot in the current chat and merges `srcName` into
// `tgtName`: renames the source character entry, unions aliases, preserves
// target fields (target wins on defined values), same for relationships, and
// rewrites charactersPresent. Saves metadata once at the end.
//
// The walk is in-place on the stored data — this is a destructive operation
// intended to be triggered by a confirmed user action in the UI. Returns a
// summary object with counts of what was touched.
export function mergeCharactersAcrossSnapshots(srcName, tgtName) {
    if (!srcName || !tgtName) return { ok: false, reason: 'missing names' };
    const srcLow = srcName.toLowerCase().trim();
    const tgtLow = tgtName.toLowerCase().trim();
    if (!srcLow || !tgtLow) return { ok: false, reason: 'empty names' };
    if (srcLow === tgtLow) return { ok: false, reason: 'same name' };

    const data = getTrackerData();
    const snaps = [];
    const seen = new Set();
    for (const bucket of Object.values(data.swipeSnapshots || {})) {
        if (!bucket || typeof bucket !== 'object') continue;
        for (const snap of Object.values(bucket)) {
            if (snap && !seen.has(snap)) { seen.add(snap); snaps.push(snap); }
        }
    }
    // Legacy/corrupt metadata may still contain an unbucketed mirror.
    for (const snap of Object.values(data.snapshots || {})) {
        if (snap && !seen.has(snap)) { seen.add(snap); snaps.push(snap); }
    }
    let snapsTouched = 0, charsMerged = 0, relsMerged = 0, presentFixed = 0;

    for (const snap of snaps) {
        if (!snap) continue;
        let changed = false;

        // ── Characters ──
        if (Array.isArray(snap.characters)) {
            const srcIdx = snap.characters.findIndex(c => (c?.name || '').toLowerCase().trim() === srcLow);
            const tgtIdx = snap.characters.findIndex(c => (c?.name || '').toLowerCase().trim() === tgtLow);
            if (srcIdx !== -1 && tgtIdx !== -1) {
                // Merge src into tgt: target fields win on defined, src fields fill
                // in gaps. Aliases union + push the source name into the target
                // alias list.
                const src = snap.characters[srcIdx];
                const tgt = snap.characters[tgtIdx];
                const merged = { ...src, ...tgt };
                const aliasSet = new Set();
                const aliasOut = [];
                const add = (v) => {
                    const s = String(v || '').trim();
                    if (!s) return;
                    const sl = s.toLowerCase();
                    if (sl === tgtLow) return;
                    if (aliasSet.has(sl)) return;
                    aliasSet.add(sl);
                    aliasOut.push(s);
                };
                if (Array.isArray(tgt.aliases)) tgt.aliases.forEach(add);
                if (Array.isArray(src.aliases)) src.aliases.forEach(add);
                add(src.name);
                merged.aliases = aliasOut;
                snap.characters[tgtIdx] = merged;
                snap.characters.splice(srcIdx, 1);
                charsMerged++;
                changed = true;
            } else if (srcIdx !== -1) {
                // Target doesn't exist in this snapshot — rename the source entry
                const src = snap.characters[srcIdx];
                src.name = tgtName;
                if (!Array.isArray(src.aliases)) src.aliases = [];
                const aliasSet = new Set(src.aliases.map(a => (a || '').toLowerCase().trim()));
                const srcLow2 = srcName.toLowerCase().trim();
                if (srcLow2 && !aliasSet.has(srcLow2)) {
                    src.aliases.push(srcName);
                }
                changed = true;
            }
        }

        // ── Relationships ──
        if (Array.isArray(snap.relationships)) {
            const srcIdx = snap.relationships.findIndex(r => (r?.name || '').toLowerCase().trim() === srcLow);
            const tgtIdx = snap.relationships.findIndex(r => (r?.name || '').toLowerCase().trim() === tgtLow);
            if (srcIdx !== -1 && tgtIdx !== -1) {
                // Merge src into tgt: prefer non-zero numeric, non-empty string
                const src = snap.relationships[srcIdx];
                const tgt = snap.relationships[tgtIdx];
                const merged = { ...tgt };
                for (const [fk, fv] of Object.entries(src)) {
                    if (fk === 'name') continue;
                    if (typeof fv === 'number') {
                        if (fv !== 0 && (merged[fk] == null || merged[fk] === 0)) merged[fk] = fv;
                    } else if (fv !== undefined && fv !== null && fv !== '') {
                        if (!merged[fk]) merged[fk] = fv;
                    }
                }
                snap.relationships[tgtIdx] = merged;
                snap.relationships.splice(srcIdx, 1);
                relsMerged++;
                changed = true;
            } else if (srcIdx !== -1) {
                snap.relationships[srcIdx].name = tgtName;
                changed = true;
            }
        }

        // ── charactersPresent ──
        if (Array.isArray(snap.charactersPresent)) {
            const before = snap.charactersPresent.length;
            const seen = new Set();
            const out = [];
            for (const n of snap.charactersPresent) {
                const low = (n || '').toLowerCase().trim();
                const final = low === srcLow ? tgtName : n;
                const finalLow = (final || '').toLowerCase().trim();
                if (!finalLow || seen.has(finalLow)) continue;
                seen.add(finalLow);
                out.push(final);
            }
            if (out.length !== before || !out.every((v, i) => v === snap.charactersPresent[i])) {
                snap.charactersPresent = out;
                presentFixed++;
                changed = true;
            }
        }

        if (changed) snapsTouched++;
    }

    if (snapsTouched > 0) {
        void saveEditedMetadata();
    }
    log('Manual merge:', srcName, '→', tgtName,
        '| snaps touched=', snapsTouched,
        'chars merged=', charsMerged,
        'rels merged=', relsMerged,
        'present fixed=', presentFixed);
    return { ok: true, snapsTouched, charsMerged, relsMerged, presentFixed };
}

export function getLatestSnapshot(){const e=getLatestSnapshotEntry();return e?.status==='stale'?null:(e?.snapshot??null)}

/**
 * v6.8.50: determine whether THIS turn should use delta mode or force
 * a full-state refresh. Called by both the interceptor (prompt building)
 * and the engine/pipeline (delta merge gating) to ensure they agree.
 *
 * Returns `true` for delta, `false` for forced-full. The decision is:
 *   1. deltaMode must be enabled in settings.
 *   2. A previous snapshot must exist (first turn is always full).
 *   3. The counter `_spMeta.deltaTurnsSinceFull` must be BELOW the
 *      configured `deltaRefreshInterval`. If >= threshold, this turn
 *      is forced-full to re-establish ground truth.
 *   4. If `deltaRefreshInterval` is 0, periodic refresh is disabled
 *      and delta mode is always used (no forced full).
 *
 * The counter is NOT incremented here — it's incremented when the
 * snapshot is saved (in engine.js / pipeline.js), so repeated calls
 * within the same turn return the same answer.
 */
const _fullRefreshByChat = new Map();
function fullRefreshState(key=currentChatKey()) {
    if(!_fullRefreshByChat.has(key))_fullRefreshByChat.set(key,{required:false,epoch:0});
    return _fullRefreshByChat.get(key);
}

export function shouldUseDelta(snapshot = getLatestSnapshot()) {
    const s = getSettings();
    if (!s.deltaMode) return false;
    if (fullRefreshState().required) return false;
    if (!snapshot) return false;
    const interval = typeof s.deltaRefreshInterval === 'number' ? s.deltaRefreshInterval : 15;
    if (interval <= 0) return true; // periodic refresh disabled
    const turnsSinceFull = (snapshot._spMeta?.deltaTurnsSinceFull ?? 0);
    return turnsSinceFull < interval;
}

/**
 * v6.8.50: force the next generation to use full-state mode regardless
 * of the delta mode setting. Called by /sp-refresh and the "Refresh
 * Full State" UI button. The flag auto-clears after one generation
 * cycle because shouldUseDelta() returns false, the snapshot gets
 * deltaTurnsSinceFull=0, and subsequent turns resume delta mode
 * normally.
 */
export function forceFullStateRefresh() {
    const state=fullRefreshState();
    state.required=true;
    state.epoch++;
}

/**
 * Consume the force-full flag after a concrete request has captured its
 * delta/full decision. Mid-flight structural edits can re-arm the flag for
 * the *following* turn. If this full run fails, call
 * rearmForceFullAfterFailedFullRun(false) so the debt is not lost.
 */
export function clearForceFullState() {
    const chatKey=currentChatKey();
    const state=fullRefreshState(chatKey);
    state.required=false;
    return {chatKey,epoch:++state.epoch};
}

/**
 * Restore force-full after a terminal failure of a whole-tracker full run.
 * No-op when the failed run was delta (preserves mid-flight re-arms).
 */
export function rearmForceFullAfterFailedFullRun(ranAsDelta, ticket=null) {
    if (ranAsDelta) return;
    if(ticket){
        const state=fullRefreshState(ticket.chatKey);
        if(state.epoch===ticket.epoch)state.required=true;
        return;
    }
    forceFullStateRefresh();
}

// v6.22.1: Wiki Permanence Archive — guarantees the Character Wiki shows
// EVERY character ever observed in this chat, even if their snapshot got
// pruned out of the rolling buffer (maxSnapshots > 0) or if the model
// stopped emitting them in characters[]. Lives at data._spArchive,
// mirroring the same shape as a single snapshot's character/relationship
// records but keyed by lowercase canonical name. Latest write per name
// wins; entries are NEVER deleted.
//
// The wiki module reads this as a third-tier fallback after _findLatest
// (snapshots) misses. See src/ui/character-wiki.js.
function _ensureArchive(data){
    if(!data._spArchive || typeof data._spArchive !== 'object'){
        data._spArchive = { characters: {}, relationships: {}, aliasOwners: {}, ambiguousAliases: {}, builtAt: new Date().toISOString() };
    }
    if(!data._spArchive.characters || typeof data._spArchive.characters !== 'object') data._spArchive.characters = {};
    if(!data._spArchive.relationships || typeof data._spArchive.relationships !== 'object') data._spArchive.relationships = {};
    if(!data._spArchive.aliasOwners || typeof data._spArchive.aliasOwners !== 'object') data._spArchive.aliasOwners = {};
    if(!data._spArchive.ambiguousAliases || typeof data._spArchive.ambiguousAliases !== 'object') data._spArchive.ambiguousAliases = {};
    return data._spArchive;
}
function _updateWikiArchive(data, snap){
    if(!snap || typeof snap !== 'object') return;
    const arc = _ensureArchive(data);
    if(Array.isArray(snap.characters)){
        for(const ch of snap.characters){
            const nm = (ch?.name || '').toLowerCase().trim();
            if(!nm || nm === '?') continue;
            // Latest write wins. Stash a deep copy so future delta merges
            // mutating the original snapshot don't bleed into the archive.
            const incoming = { ...structuredClone(ch), _spArchivedAt: new Date().toISOString() };
            const prior = arc.characters[nm];
            if (prior && typeof prior === 'object') {
                for (const key of Object.keys(prior)) {
                    if (key.startsWith('_sp')) continue;
                    const val = incoming[key];
                    if (val === undefined || val === null || val === '') incoming[key] = prior[key];
                }
            }
            arc.characters[nm] = incoming;
            // Index by aliases too so the wiki can look up by old placeholder.
            // Always reassign — if the model reveals "Karen had alias Stranger",
            // the alias key should resolve to the Karen entry, not whatever
            // earlier record happened to be saved under "stranger".
            if(Array.isArray(ch.aliases)){
                const currentAliases = new Set(ch.aliases.map(a => String(a||'').toLowerCase().trim()).filter(Boolean));
                for(const a of ch.aliases){
                    const al = String(a||'').toLowerCase().trim();
                    if(!al || arc.ambiguousAliases[al]) continue;
                    const owner = arc.aliasOwners[al];
                    if(owner && owner !== nm && !currentAliases.has(owner)){
                        arc.ambiguousAliases[al] = true;
                        delete arc.aliasOwners[al];
                        delete arc.characters[al];
                        continue;
                    }
                    arc.aliasOwners[al] = nm;
                }
            }
        }
    }
    if(Array.isArray(snap.relationships)){
        for(const rel of snap.relationships){
            const nm = (rel?.name || '').toLowerCase().trim();
            if(!nm) continue;
            arc.relationships[nm] = { ...structuredClone(rel), _spArchivedAt: new Date().toISOString() };
        }
    }
}

/**
 * Backfill the wiki archive from existing snapshots if missing. Runs once
 * per chat metadata load (idempotent — does nothing if archive already
 * present and non-empty). Called from getTrackerData().
 */
function _backfillWikiArchive(data){
    if(!data || typeof data !== 'object') return;
    if(data._spArchive && data._spArchive.characters &&
       Object.keys(data._spArchive.characters).length > 0) return;
    if(!data.snapshots || typeof data.snapshots !== 'object') return;
    const keys = Object.keys(data.snapshots).map(Number).sort((a,b)=>a-b);
    if(!keys.length) return;
    _ensureArchive(data);
    for(const k of keys) _updateWikiArchive(data, data.snapshots[String(k)]);
    log('Wiki archive backfilled from', keys.length, 'snapshots,',
        Object.keys(data._spArchive.characters).length, 'characters');
}

/**
 * Read the wiki archive for the current chat. Used by character-wiki.js
 * as a fallback when a character is no longer present in any snapshot's
 * characters[] array (pruned, dropped by model, etc.).
 *
 * @returns {{characters: Object<string, object>, relationships: Object<string, object>}}
 */
function addPrunedFacts(view,data,ctx) {
    const index=buildActiveFingerprintIndex(ctx.chat);
    for(const [id,bucket] of Object.entries(data._spWikiSources??{})) {
        const row=ctx.chat[id];
        const facts=bucket?.[row?.swipe_id??0];
        if (!row || !facts?.fingerprint || facts.fingerprint!==index.get(Number(id)) ||
            !matchesSnapshotOccurrence(facts,row,row.swipe_id??0)) continue;
        _updateWikiArchive(view,facts);
    }
}

export function getWikiArchive(){
    const data = getTrackerData();
    if (!SillyTavern.getContext().chatMetadata?.main_chat) return _ensureArchive(data);
    // Build from the current path; the stored aggregate may describe another swipe.
    const view = {};
    addPrunedFacts(view,data,SillyTavern.getContext());
    for (const key of Object.keys(data.snapshots).sort((a, b) => Number(a) - Number(b))) {
        _updateWikiArchive(view, data.snapshots[key]);
    }
    return _ensureArchive(view);
}

/** Freeze the active character custom-field contracts for one request. */
export function captureCharacterCustomFieldSpecs() {
    const settings=getSettings();
    const view=buildProfileView(settings,getActiveProfile(settings));
    if(view.panels?.characters===false)return[];
    return getActiveCustomFieldSpecs(getActivePanels(view),'character')
        .map(spec=>({
            key:spec.key,
            field:structuredClone(spec.field),
            audience:structuredClone(spec.panel?.audience||spec.audience||null),
            panelId:customPanelActivationKey(spec.panel),
            activationMode:normalizePanelActivationMode(spec.panel),
        }));
}

export function sanitizeCharacterCustomFields(snapshot, {
    customFieldSpecs = null,
    preserveAliases = false,
} = {}) {
    if (!snapshot || !Array.isArray(snapshot.characters)) return;
    const specs = new Map(
        (customFieldSpecs??captureCharacterCustomFieldSpecs())
            .map(spec=>[spec.key,spec]),
    );
    for (const character of snapshot.characters) {
        if (!character || typeof character !== 'object') continue;
        for (const key of Object.keys(character)) {
            if (
                isCanonicalCharacterFieldKey(key)
                || (preserveAliases&&isBuiltInCharacterFieldKey(key))
                || (preserveAliases&&key==='_spKey')
                || key === '_isPrimary'
            ) continue;
            const spec = specs.get(key);
            const field = spec?.field || spec;
            if (spec?.audience && !characterMatchesAudience(character, spec.audience)) {
                delete character[key];
                continue;
            }
            const normalized = field ? normalizeCustomFieldValue(field, character[key]) : { ok: false };
            if (!normalized.ok) delete character[key];
            else character[key] = normalized.value;
        }
    }
}

function prepareSnapshot(id, result, swipeId, customFieldSpecs, queued=false) {
    const data = structuredClone((queued && pendingScene()) || getTrackerData({ forNativeWrite: true }));
    const j = structuredClone(result);
    // Persist only configured character custom fields whose values satisfy the
    // same type/range/enum contract used by the dynamic schema and inline UI.
    sanitizeCharacterCustomFields(j,{customFieldSpecs});
    // v6.16.2: stamp savedAt on every snapshot at write time so the inspector's
    // sparkline can correlate crash-log timestamps to turn IDs (Panel B
    // backfill). Live under _spMeta to avoid colliding with model-emitted
    // top-level fields.
    if(j && typeof j === 'object'){
        if(!j._spMeta || typeof j._spMeta !== 'object') j._spMeta = {};
        j._spMeta.savedAt = new Date().toISOString();
        j._spMeta.sourceFingerprint = currentChatFingerprint(id, swipeId);
        j._spMeta.parentFingerprint = currentChatFingerprint(Number(id)-1);
        j._spMeta.fingerprintVersion = FINGERPRINT_VERSION;
        stampBranchSnapshot(j, SillyTavern.getContext(), Number(id), Number(swipeId));
    }
    const key=String(id);const swipeKey=String(Math.max(0,Number(swipeId)||0));
    if(!data.swipeSnapshots[key]||typeof data.swipeSnapshots[key]!=='object')data.swipeSnapshots[key]={};
    data.swipeSnapshots[key][swipeKey]=j;
    // Backward-compatible mirror. Only the active swipe may occupy the old
    // numeric slot, preventing a delayed result from replacing visible data.
    if(getActiveSwipeId(id)===Number(swipeKey))data.snapshots[key]=j;
    // v6.22.1: update the wiki archive BEFORE pruning, so even if this
    // save triggers a prune of the oldest snapshot, every character it
    // contained is still in the archive forever.
    try { _updateWikiArchive(data, j); } catch(e) { warn('Wiki archive update failed:', e?.message); }
    // Prune: user-configurable max snapshots (0 = unlimited)
    const keys=Object.keys(data.swipeSnapshots||{}).map(Number).sort((a,b)=>a-b);
    const s=getSettings();
    const MAX_STORED=s.maxSnapshots||0;
    if(MAX_STORED>0&&keys.length>MAX_STORED){
        const toRemove=keys.slice(0,keys.length-MAX_STORED);
        for (const k of toRemove) {
            for(const [slot,snap] of Object.entries(data.swipeSnapshots[k]??{})) {
                if (!snap?._spMeta?.sourceFingerprint || !(snap.characters?.length || snap.relationships?.length)) continue;
                const bucket=((data._spWikiSources??={})[k]??={});
                bucket[slot]={
                    fingerprint:snap._spMeta.sourceFingerprint,
                    _spMeta:{branchOrigin:snap._spMeta.branchOrigin},
                    characters:snap.characters, relationships:snap.relationships,
                };
            }
            delete data.snapshots[k];
            delete data.swipeSnapshots[k];
        }
        log('Pruned',toRemove.length,'old snapshots, keeping',MAX_STORED,
            '(wiki archive preserves all characters)');
    }
    const header = SillyTavern.getContext().chatMetadata;
    if (header.main_chat) {
        for (const key of ['chatPanels', 'activeProfileId', 'persona', 'panelActivationStrategy']) {
            if (Object.hasOwn(header.scenepulse ?? {}, key)) data[key] = structuredClone(header.scenepulse[key]);
            else delete data[key];
        }
        // Only active, proven snapshots contribute to a child's archive.
        delete data.relationshipGraph;
        delete data._spArchive;
        addPrunedFacts(data,data,SillyTavern.getContext());
        for (const current of Object.values(data.snapshots)) _updateWikiArchive(data, current);
    }
    return data;
}

// Used during ST's normal reply save. This only stages the metadata.
export function stageSnapshot(id, result, swipeId = getActiveSwipeId(id), { customFieldSpecs = null, native=false } = {}) {
    const ctx = SillyTavern.getContext();
    if (checkingBranches.has(ctx.chatMetadata)) return false;
    const previous=native ? structuredClone(ctx.chatMetadata.scenepulse ?? {snapshots:{},swipeSnapshots:{}}) : null;
    ctx.chatMetadata.scenepulse = prepareSnapshot(id, result, swipeId, customFieldSpecs);
    noteNativeSnapshot(ctx);
    rememberChatForBranch(ctx);
    if (native) trackNativeSave(ctx,previous);
    return true;
}

export async function saveSnapshot(id, result, swipeId = getActiveSwipeId(id), {
    customFieldSpecs = null, ticket = captureMetadataWrite(), owns, validate, repair,
} = {}) {
    if (!isMetadataWriteCurrent(ticket) || checkingBranches.has(ticket.header)) return false;
    if (!unchangedTarget(ticket,id,swipeId)) {
        globalThis.toastr?.warning?.(t('Snapshot changed during generation. Keeping the newer version.'),'ScenePulse');
        return false;
    }
    const data = prepareSnapshot(id, result, swipeId, customFieldSpecs, true);
    return persistMetadata(ticket, data, { owns, validate, repair });
}

export function getSnapshotFor(id,swipeId=getActiveSwipeId(id)){const data=getTrackerData();return _snapshotFor(data,id,Math.max(0,Number(swipeId)||0))}

export function getSnapshotStatus(id,swipeId=getActiveSwipeId(id),snapshot,currentFingerprint){
    const snap=snapshot===undefined?getSnapshotFor(id,swipeId):snapshot;
    if(!snap)return'missing';
    const stored=snap._spMeta?.sourceFingerprint;
    if(!stored||snap._spMeta?.fingerprintVersion!==FINGERPRINT_VERSION)return'legacy';
    const current=currentFingerprint??currentChatFingerprint(id,swipeId);
    return current&&current===stored?'current':'stale';
}

export function getTrustedSnapshotFor(id,swipeId=getActiveSwipeId(id)){
    const snap=getSnapshotFor(id,swipeId);
    return getSnapshotStatus(id,swipeId,snap)==='stale'?null:snap;
}

export function getSnapshotProvenance(ids=null){
    const data=getTrackerData();const ctx=SillyTavern.getContext();const index=buildActiveFingerprintIndex(ctx.chat);const out=[];
    const wanted=Array.isArray(ids)&&ids.length?new Set(ids.map(Number)):null;
    for(const id of Object.keys(data.swipeSnapshots||{}).map(Number).filter(Number.isFinite).sort((a,b)=>a-b)){
        if(wanted&&!wanted.has(id))continue;
        const swipeId=getActiveSwipeId(id);const snapshot=_snapshotFor(data,id,swipeId);if(!snapshot)continue;
        const current=index.get(id)||'';const status=getSnapshotStatus(id,swipeId,snapshot,current);
        let reason='';
        if(status==='stale')reason=snapshot._spMeta?.parentFingerprint!==(index.get(id-1)||'')?'ANCESTOR_CHANGED':'SOURCE_CHANGED';
        out.push({id,swipeId,status,reason,storedFingerprint:snapshot._spMeta?.sourceFingerprint||'',currentFingerprint:current,snapshot});
    }
    return out;
}

export function hasStaleSnapshotBefore(id){
    const data=getTrackerData();const limit=Number(id);const ctx=SillyTavern.getContext();const index=buildActiveFingerprintIndex(ctx.chat);
    for(const k of Object.keys(data.swipeSnapshots||{}).map(Number)){
        if(!Number.isFinite(k)||k>=limit)continue;
        const swipeId=getActiveSwipeId(k);const snap=_snapshotFor(data,k,swipeId);
        if(snap&&getSnapshotStatus(k,swipeId,snap,index.get(k)||'')==='stale')return true;
    }
    return false;
}

export function getPrevSnapshot(id){const data=getTrackerData();const ctx=SillyTavern.getContext();const index=buildActiveFingerprintIndex(ctx.chat);const sorted=Object.keys(data.swipeSnapshots||{}).map(Number).filter(Number.isFinite).sort((a,b)=>b-a);for(const k of sorted){if(k>=Number(id))continue;const swipeId=getActiveSwipeId(k);const snap=_snapshotFor(data,k,swipeId);if(snap&&getSnapshotStatus(k,swipeId,snap,index.get(k)||'')!=='stale')return snap}return null}

/**
 * Recreate the surviving swipes' old indices after ST compacts the arrays.
 * The missing slot is unknown. In an active deletion the replacement stands
 * in as the active reply for checking its own row only. Descendants then
 * cannot be checked and are dropped.
 */
function chatBeforeSwipeReindex(chat, id, deleted) {
    const message = chat[id];
    if (!Array.isArray(message?.swipes) || !Number.isInteger(deleted)
        || deleted < 0 || deleted > message.swipes.length || message.swipes[message.swipe_id] !== message.mes) return null;
    const previous = {
        ...message,
        swipe_id: message.swipe_id >= deleted ? message.swipe_id + 1 : message.swipe_id,
        swipes: message.swipes.slice(),
        swipe_info: Array.isArray(message.swipe_info) ? message.swipe_info.slice() : [],
    };
    previous.swipes.splice(deleted, 0, null);
    previous.swipe_info.splice(deleted, 0, null);
    const previousChat = chat.slice();
    previousChat[id] = previous;
    return previousChat;
}

function filterSwipesBeforeReindex(data, previousChat, id, deleted, activeChanged) {
    const index = buildActiveFingerprintIndex(previousChat);
    let removed = 0;
    for (const [key, swipes] of Object.entries(data.swipeSnapshots || {})) {
        const messageId = Number(key);
        if (messageId < id) continue;
        const message = previousChat?.[messageId];
        for (const [slot, snapshot] of Object.entries(swipes || {})) {
            const swipe = Number(slot);
            const meta = snapshot?._spMeta;
            const exists = Number.isSafeInteger(swipe) && swipe >= 0 &&
                (Array.isArray(message?.swipes) ? typeof message.swipes[swipe] === 'string' : message && swipe === 0);
            const active = message?.swipe_id ?? 0;
            const fingerprint = exists && (swipe === active ? index.get(messageId) : fingerprintChat(previousChat, messageId, swipe));
            if (!exists || (messageId === id && swipe === deleted) || (activeChanged && messageId > id)
                || meta?.fingerprintVersion !== FINGERPRINT_VERSION || meta.sourceFingerprint !== fingerprint
                || meta.parentFingerprint !== (index.get(messageId - 1) ?? '')
                || !matchesSnapshotOccurrence(snapshot, message, swipe)) {
                delete swipes[slot];
                removed++;
            }
        }
        if (!Object.keys(swipes || {}).length) delete data.swipeSnapshots[key];
    }
    return removed;
}

/**
 * Reconcile stored snapshots after SillyTavern mutates the chat.
 * MESSAGE_DELETED passes the new chat length, not the deleted message id, so
 * message deletion is resolved from provenance instead of that event value.
 */
export function reconcileSnapshotsAfterChatMutation({type='message-delete',messageId,swipeId,activeChanged=false}={}){
    const ctx = SillyTavern.getContext();
    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
    const swipeDeletion = type === 'swipe-delete';
    const branchSwipe = swipeDeletion && ctx.chatMetadata?.main_chat;
    if (checkingBranches.has(ctx.chatMetadata)) return {data:getTrackerData(),removed:0,restamped:0,cutoff:null};
    const previous = swipeDeletion && getUnconfirmedEditView(ctx);
    if (previous) {
        // After an unconfirmed edit the read-only fallback still has the old
        // slot numbers. Even identical prose can belong to another variant.
        // Hide that part of the fallback until the native write is confirmed.
        for (const key of Object.keys(previous.swipeSnapshots)) {
            if (Number(key) >= Number(messageId)) {
                delete previous.swipeSnapshots[key];
                delete previous.snapshots[key];
            }
        }
        delete previous._spArchive;
        delete previous.relationshipGraph;
    }
    // Use the native header for swipe deletion. The read-only view may be
    // behind, and migrating after compaction could bless a shifted legacy slot.
    const native = ctx.chatMetadata?.scenepulse;
    const projection = branchViews.get(ctx.chatMetadata);
    const proven = branchSwipe && projection?.source===native && hasBranchBoundary(projection.data,ctx);
    const data = swipeDeletion ? structuredClone(proven ? projection.data : native) : getTrackerData({ forNativeWrite: true });
    if (!data) return { data: getTrackerData(), removed: 0, restamped: 0, cutoff: null };
    let removed=0,restamped=0,cutoff=chat.length;
    let legacyPrefix;
    if (swipeDeletion) {
        const id = Number(messageId);
        const deleted = Number(swipeId);
        const key = String(id);
        const previousChat = chatBeforeSwipeReindex(chat, id, deleted);
        if (branchSwipe) {
            if (!previousChat) return { data: getTrackerData(), removed, restamped, cutoff: null };
            reconcileBranchMemory(data, { ...ctx, chat: previousChat }, { source: lastBranchSource, retainInactive:false });
            if (!hasBranchBoundary(data, ctx)) return { data: getTrackerData(), removed, restamped, cutoff: null };
        } else {
            removed += filterSwipesBeforeReindex(data, previousChat, id, deleted, activeChanged);
            // An unopened legacy file can still contain only per-message
            // mirrors. Leave its unaffected prefix available for migration.
            if (!data._spSwipeSnapshotsMigrated) {
                legacyPrefix = Object.fromEntries(Object.entries(data.snapshots || {}).filter(
                    ([messageKey]) => Number(messageKey) < id && !Object.hasOwn(data.swipeSnapshots || {}, messageKey),
                ));
            }
        }
        const bucket=data.swipeSnapshots?.[key];
        if(bucket&&Number.isInteger(deleted)&&deleted>=0){
            const shifted={};
            for(const[oldKey,snap]of Object.entries(bucket)){
                const oldId=Number(oldKey);
                if(oldId===deleted){removed++;continue}
                shifted[String(oldId>deleted?oldId-1:oldId)]=snap;
            }
            if(Object.keys(shifted).length)data.swipeSnapshots[key]=shifted;
            else delete data.swipeSnapshots[key];
        }
        if (branchSwipe && activeChanged) {
            for(const oldId of Object.keys(data.swipeSnapshots||{}).map(Number)){
                if(oldId>id){delete data.swipeSnapshots[String(oldId)];removed++}
            }
        }
        // A removed swipe renumbers siblings. If the visible text did not
        // change, descendants remain valid but their numeric swipe component
        // changed; otherwise only sibling snapshots on this message survive.
        // Pruned facts have the same swipe coordinates as retained scenes.
        for (const [raw,bucket] of Object.entries(data._spWikiSources??{})) {
            const n=Number(raw);
            if (n<id) continue;
            const shifted={};
            for (const [slot,fact] of Object.entries(bucket)) {
                const old=Number(slot);
                if (!previousChat?.[n] || !chat[n] || (n===id && old===deleted) || (n>id && activeChanged) ||
                    fact.fingerprint!==fingerprintChat(previousChat,n,old) ||
                    !matchesSnapshotOccurrence(fact,previousChat[n],old)) continue;
                const next=n===id && old>deleted ? old-1 : old;
                shifted[next]={...fact,fingerprint:currentChatFingerprint(n,next)};
            }
            data._spWikiSources[raw]=shifted;
        }
        const restampThrough=activeChanged?id:Infinity;
        const anchors = branchSwipe && data._spBranchBoundary.legacyAnchors;
        if (anchors) {
            data._spBranchBoundary.legacyAnchors = Object.fromEntries(
                Object.entries(anchors).filter(([key]) => Number(key.split(':')[0]) < id),
            );
        }
        for(const[rawId,swipes]of Object.entries(data.swipeSnapshots||{})){
            const snapshotId=Number(rawId);
            if(snapshotId<id||snapshotId>restampThrough||!chat[snapshotId])continue;
            for(const[rawSwipe,snap]of Object.entries(swipes||{})){
                if(!snap||typeof snap!=='object')continue;
                if(!snap._spMeta||typeof snap._spMeta!=='object')snap._spMeta={};
                snap._spMeta.sourceFingerprint=currentChatFingerprint(snapshotId,Number(rawSwipe));
                snap._spMeta.parentFingerprint=currentChatFingerprint(snapshotId-1);
                snap._spMeta.fingerprintVersion=FINGERPRINT_VERSION;restamped++;
                if (anchors) {
                    const oldSwipe = snapshotId === id && Number(rawSwipe) >= deleted ? Number(rawSwipe) + 1 : Number(rawSwipe);
                    const anchor = anchors[rawId + ':' + oldSwipe];
                    if (anchor) {
                        data._spBranchBoundary.legacyAnchors[rawId + ':' + rawSwipe] = {
                            occurrence: anchor.occurrence, fingerprint: snap._spMeta.sourceFingerprint,
                        };
                    }
                }
            }
        }
    }else{
        // The first active snapshot whose cumulative fingerprint no longer
        // matches marks the earliest affected point. Everything after it was
        // generated with deleted context and must not be shifted or reused.
        const index=buildActiveFingerprintIndex(chat);
        for(const rawId of Object.keys(data.swipeSnapshots||{})){
            const id=Number(rawId);
            if(!Number.isFinite(id)){delete data.swipeSnapshots[rawId];removed++;continue}
            if(id>=chat.length)continue;
            const active=_activeSwipeIdForContext(ctx,id);const snap=_snapshotFor(data,id,active);
            if(snap&&getSnapshotStatus(id,active,snap,index.get(id)||'')==='stale')cutoff=Math.min(cutoff,id);
        }
        for(const rawId of Object.keys(data.swipeSnapshots||{})){
            const id=Number(rawId);
            if(!Number.isFinite(id)||id>=cutoff){delete data.swipeSnapshots[rawId];removed++}
        }
    }

    _syncActiveSnapshotMirrors(data);
    if (legacyPrefix) Object.assign(data.snapshots, legacyPrefix);
    if (branchSwipe) {
        // Verify the new slots too. Drop obsolete aggregates and let ST
        // carry this header in its own pending chat save.
        delete data._spArchive;
        delete data.relationshipGraph;
        reconcileBranchMemory(data, ctx);
    }
    if (ctx.chatMetadata?.main_chat && !swipeDeletion && !checkingBranches.has(ctx.chatMetadata)) {
        ctx.chatMetadata.scenepulse=structuredClone(data);
        noteNativeSnapshot(ctx);
    }
    if (swipeDeletion) {
        ctx.chatMetadata.scenepulse = data;
        noteNativeSnapshot(ctx);
        rememberChatForBranch(ctx);
    }
    return{data,removed,restamped,cutoff:type==='message-delete'?cutoff:null};
}

export function clearAllSnapshots(ticket) {
    const data = structuredClone(pendingScene() ?? getTrackerData());
    data.snapshots = {};
    data.swipeSnapshots = {};
    delete data._spArchive;
    delete data._spWikiSources;
    delete data.relationshipGraph;
    data.memoryClearRevision = (Number(data.memoryClearRevision) || 0) + 1;
    return persistMetadata(ticket, data, { sameHistory: true, replace: true });
}

// Capture the displayed snapshot by message, swipe and object identity.
export function captureSnapshotEdit(messageId, viewMeta) {
    const ctx = SillyTavern.getContext();

    const entry = getSnapshotEntryForMessage(messageId);
    if (!entry?.snapshot || entry.status === 'stale' || (entry.snapshot._spMeta !== viewMeta && (!viewMeta?.sourceFingerprint || entry.snapshot._spMeta?.sourceFingerprint !== viewMeta.sourceFingerprint))) return null;
    return { header: ctx.chatMetadata, messageId: entry.id, swipeId: entry.swipeId, snapshot: entry.snapshot };
}

export function isSnapshotEditCurrent(target) {
    const ctx = SillyTavern.getContext();
    if (!target || target.header !== ctx.chatMetadata) return false;
    const entry = getSnapshotEntryForMessage(target.messageId);
    const meta=target.snapshot?._spMeta;
    const same=entry?.snapshot===target.snapshot || (meta?.sourceFingerprint &&
        entry?.snapshot?._spMeta?.sourceFingerprint===meta.sourceFingerprint &&
        entry.snapshot._spMeta.savedAt===meta.savedAt);
    return !!same && entry.swipeId===target.swipeId && entry.status!=='stale';
}

export function queueSnapshotEdit(target, mutate) {
    if (!isSnapshotEditCurrent(target)) return false;
    const previousView = structuredClone(getTrackerData());
    const draft = structuredClone(pendingScene() ?? previousView);
    const snap = _snapshotFor(draft, target.messageId, target.swipeId);
    if (!snap || mutate(snap) === false) return false;
    (snap._spMeta ??= {}).userEdited = true;
    // JSONL may have deserialized the mirror and the canonical slot as two
    // separate objects. Keep both representations of this selected swipe in sync.
    draft.snapshots[String(target.messageId)] = snap;
    return saveEditedMetadata(draft, {
        draft, previousView, sameHistory: true, // The coordinator has already verified the session, file, integrity
        // and full history when rebinding a reopened chat.
        validate: () => isSnapshotEditCurrent({...target,header:SillyTavern.getContext().chatMetadata}),
    });
}

// v6.13.0 (issue #15): schema/prompt now resolved through the active
// profile rather than directly off `s`. Existing legacy settings were
// migrated into a "Default" profile on first load, so behavior is
// preserved for users with custom schema/prompt overrides.

export function getActiveSchema(){
    const s=getSettings();
    if(migrateLegacySettingsToProfile(s)) saveSettings();
    // v6.16.2: also clean up shadowed root data (Panel C). Auto-runs once
    // post-upgrade; idempotent so re-entry is harmless.
    if(migrateOrphanRootData(s) > 0) saveSettings();
    const profile = getActiveProfile(s);
    // Build a "view" object that mirrors the legacy settings shape but
    // sources panels/fieldToggles/dashCards/customPanels from the profile.
    const sView = buildProfileView(s, profile);
    if (profile.schema) {
        try {
            const value=JSON.parse(profile.schema);
            if(sView.panels?.storyIdeas===false){
                delete value.properties?.plotBranches;
                if(Array.isArray(value.required))value.required=value.required.filter(key=>key!=='plotBranches');
            }
            return { name: profile.name || 'Custom', description: profile.description || '', strict: false, value };
        }
        catch (e) {
            // v6.27.13: a corrupt profile.schema used to fall through silently
            // to the dynamic build, which produced a tracker-mostly-empty
            // experience the user couldn't diagnose. Surface the failure once
            // per profile load so the user can fix or re-import their schema.
            warn('Profile schema parse failed — falling back to dynamic build:', e?.message || e);
            try {
                if (!profile._schemaWarnShown) {
                    profile._schemaWarnShown = true;
                    toastr.warning(t('Custom schema in profile "{profile}" is invalid JSON. The dynamic schema is being used until you fix it in the prompt editor.', { profile: profile.name || t('Untitled') }), 'ScenePulse', { timeOut: 12000 });
                }
            } catch {}
        }
    }
    return { name: 'ScenePulse', description: 'Scene tracker.', strict: false, value: buildDynamicSchema(sView) };
}

export function getActivePrompt(opts){
    const s=getSettings();
    if(migrateLegacySettingsToProfile(s)) saveSettings();
    if(migrateOrphanRootData(s) > 0) saveSettings();
    const profile = getActiveProfile(s);
    // v6.18.0: route through the slot-aware assembler so per-slot overrides
    // in profile.promptOverrides take effect. Legacy profile.systemPrompt
    // (full-text override) still wins inside the assembler. Settings UI
    // preview and slash-command preview keep using buildDynamicPrompt(s)
    // (no profile) so they always render the slot defaults.
    const baseView = buildProfileView(s, profile);
    const hasRuntimeIds=Array.isArray(opts?.runtimeActivePanelIds);
    const hasRuntimePanels=Array.isArray(opts?.runtimeCustomPanels);
    const sView = hasRuntimeIds||hasRuntimePanels
        ? {
            ...baseView,
            ...(hasRuntimeIds?{runtimeActivePanelIds:[...opts.runtimeActivePanelIds]}:{}),
            ...(hasRuntimePanels?{runtimeCustomPanels:structuredClone(opts.runtimeCustomPanels)}:{}),
        }
        : baseView;
    return assemblePrompt(sView, profile, opts);
}

// Construct a settings-shaped view where panels/fieldToggles/dashCards
// come from the active profile but everything else comes from `s`. The
// dynamic builders read these fields by name; the cleanest path is to
// shadow them rather than refactor every call site in schema.js.
//
// customPanels in this view comes from the profile too — but the
// per-chat chatPanels override (chatMetadata.scenepulse.chatPanels)
// still wins via getActivePanels(). That preserves the "this chat's
// edits are local" semantics that have shipped since v6.9.14.
//
// v6.25.1: exported (was `_buildProfileView`) so the prompt editor's
// "Preview the assembled prompt" can construct a profile-projected view
// for in-progress draft slot edits. Pre-v6.25.1 the preview called
// assemblePrompt with raw root settings — post-v6.22.1 root.panels is
// permanently empty, so all panel-driven field-spec sections were
// silently dropped from the preview, leaving "## FIELD SPECIFICATIONS"
// with nothing under it. Same v6.23.4-class read-from-wrong-source bug.
export function buildProfileView(s, profile) {
    if (!profile) return s;
    return {
        ...s,
        panels: profile.panels && Object.keys(profile.panels).length ? profile.panels : s.panels,
        fieldToggles: profile.fieldToggles && Object.keys(profile.fieldToggles).length ? profile.fieldToggles : s.fieldToggles,
        dashCards: profile.dashCards && Object.keys(profile.dashCards).length ? profile.dashCards : s.dashCards,
        customPanels: Array.isArray(profile.customPanels) && profile.customPanels.length ? profile.customPanels : s.customPanels,
    };
}

// ── Language ──
const _LOCALE_MAP={ru:'Russian',ja:'Japanese',ko:'Korean','zh-cn':'Chinese (Simplified)','zh-tw':'Chinese (Traditional)',es:'Spanish','pt-br':'Portuguese',fr:'French',de:'German',it:'Italian',ar:'Arabic',tr:'Turkish',th:'Thai',vi:'Vietnamese',pl:'Polish',uk:'Ukrainian',id:'Indonesian',nl:'Dutch',cs:'Czech',ro:'Romanian',hu:'Hungarian',sv:'Swedish',fi:'Finnish',da:'Danish',no:'Norwegian',el:'Greek',he:'Hebrew',hi:'Hindi',ms:'Malay'};
export function getLanguage(){
    const s=getSettings();
    if(s.language)return s.language==='English'?'':s.language;
    try{const lsLang=localStorage.getItem('language');if(lsLang)return _LOCALE_MAP[lsLang]||''}catch{}
    return'';
}

// ── External Access ──
export function getConnectionProfiles(){try{const o=document.querySelectorAll('#connection_profiles option, #connection_profile option');if(o.length)return Array.from(o).filter(x=>x.value).map(x=>({id:x.value,name:x.textContent.trim()}))}catch(e){warn('Profiles:',e)}return[]}

export function getResolvedConnectionProfileId(settings=getSettings(),ctx=_getContextSafe()){
    const local=String(settings?.connectionProfile||'').trim();
    if(local)return local;
    try{
        return String(ctx?.extensionSettings?.connectionManager?.selectedProfile||'').trim();
    }catch{
        return '';
    }
}

export function getChatPresets(){try{for(const sel of['#settings_preset_openai','#preset_openai_select','#settings_preset_chat']){const o=document.querySelectorAll(`${sel} option`);if(o.length>1)return Array.from(o).filter(x=>x.value).map(x=>({id:x.value,name:x.textContent.trim()}))}}catch(e){warn('Presets:',e)}return[]}

function _getContextSafe(){
    try{return typeof SillyTavern!=='undefined'?SillyTavern.getContext():null}catch{return null}
}

export function hasSelectedChat(ctx=_getContextSafe()){
    try{return !!(ctx?.chatId||ctx?.chat_id||ctx?.groupId||ctx?.selected_group)}catch{return false}
}

export function getLastAssistantMessageIndex(ctx=_getContextSafe()){
    const chat=ctx?.chat;
    if(!Array.isArray(chat))return-1;
    for(let i=chat.length-1;i>=0;i--){if(chat[i]&&!chat[i].is_user&&!chat[i].is_system)return i}
    return-1;
}

export function canGenerateScene(ctx=_getContextSafe(),mesIdx=undefined,{requireSelectedChat=true}={}){
    if(mesIdx===undefined)mesIdx=getLastAssistantMessageIndex(ctx);
    const chat=ctx?.chat;
    if(requireSelectedChat&&!hasSelectedChat(ctx))return false;
    const id=Number(mesIdx);
    if(!Array.isArray(chat)||!Number.isInteger(id)||id<0||id>=chat.length)return false;
    const target=chat[id];
    if(!target||target.is_user||target.is_system)return false;
    return true;
}

// Explicit editor actions use the same conflict check as tracker writes.
export function ensureChatSaved() {
    return saveEditedMetadata();
}
