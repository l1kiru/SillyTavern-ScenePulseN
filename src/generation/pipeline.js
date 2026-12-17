import { estimateTokens } from '../token-count.js';
// src/generation/pipeline.js — Shared extraction→normalize→save→updatePanel pipeline
// Eliminates duplication between index.js GENERATION_ENDED, message.js onCharMsg, and engine.js

import { log, warn } from '../logger.js';
import { characterNameKey } from '../character-identity.js';
import {
    setCurrentSnapshotMesIdx, setLastGenSource, setLastRawResponse, setLastDeltaPayload,
    setLastDeltaSavings, _lastDeltaSavings, setLastExtractionFailure,
    getActivePromptInjectionRun, getLastPromptInjectionMetrics,
} from '../state.js';
import { getSettings, getActiveSchema, getPrevSnapshot, getActiveSwipeId, saveSnapshot, stageSnapshot, getSnapshotEntryForMessage, shouldUseDelta, hasStaleSnapshotBefore, sanitizeCharacterCustomFields, getActivePanels, getPanelActivationStrategy, buildProfileView } from '../settings.js';
import { getActiveProfile } from '../profiles.js';
import { hasAutomaticPanels } from '../panel-activation-policy.js';
import { preserveInactivePanelState, resolvePanelActivation } from './panel-activation.js';
import { normalizeTracker } from '../normalize.js';
import { mergeDelta, preserveOffSceneEntities } from './delta-merge.js';
import { updatePanel } from '../ui/update-panel.js';
import { spPostGenShow, spSetGenerating } from '../ui/mobile.js';
import { addMesButton } from '../ui/message.js';
import { stopStreamingHider } from './streaming.js';
import { validateCharacterAudienceRequirements, validateExtraction } from './validation.js';
import { recordExtractionFailure } from './extraction.js';
import { buildRequestSchema } from '../schema.js';
import { classifyTimeChange } from '../temporal-check.js';
import { currentChatFingerprint, currentChatKey, validateOperationOwner } from '../message-fingerprint.js';
import { isOperationCurrent } from './scene-build-controller.js';
import { finishSceneSourceTrace } from '../scene-source-trace.js';
import { serializePromptInjectionMeta, promptInjectionOwnerMatches } from './prompt-injection.js';

/**
 * Process extracted tracker data through the full pipeline:
 * delta merge → normalize → log summary → attach metadata → save snapshot → update panel → save chat
 *
 * @param {number} mesIdx - Message index
 * @param {object} extracted - Raw extracted tracker data
 * @param {string} source - Generation source identifier (e.g., 'auto:together')
 * @param {object} opts - Options
 * @param {number} opts.promptTokens - Estimated prompt tokens
 * @param {number} opts.completionTokens - Estimated completion tokens
 * @param {number} opts.elapsed - Generation time in seconds
 * @param {boolean} opts.stopHider - Whether to stop the streaming hider
 * @param {boolean} opts.unlockGen - Whether to set generating=false
 * @returns {object|null} - Normalized tracker data, or null on failure
 */
export async function processExtraction(mesIdx, extracted, source, opts = {}) {
    const s = getSettings();
    const {
        promptTokens = 0,
        completionTokens = 0,
        elapsed = 0,
        narrativeTokens = null,
        trackerTokens = null,
    } = opts;
    const sceneOpId = opts.sceneBuildOperationId || opts.operationId || null;
    if (sceneOpId && !isOperationCurrent(sceneOpId)) {
        warn('Pipeline: scene build not current; discarding result for', mesIdx, sceneOpId);
        return null;
    }

    setLastGenSource(source);
    setLastRawResponse(JSON.stringify(extracted, null, 2));
    // ponytail: session Σ removed — extension cannot show accurate provider usage.

    // Delta merge — v6.8.50: use shouldUseDelta() which respects the
    // periodic full-state refresh counter.
    const targetSwipeId = opts.swipeId ?? getActiveSwipeId(mesIdx);
    if(opts.owner){const ownerCheck=validateOperationOwner(opts.owner,{requireSource:!!opts.owner.sourceFingerprint});if(!ownerCheck.valid){warn('Pipeline: owner changed; discarding result for',mesIdx,ownerCheck.code);return null}}
    if (opts.expectedSwipeId !== undefined && getActiveSwipeId(mesIdx) !== opts.expectedSwipeId) {
        warn('Pipeline: active swipe changed before extraction; discarding result for', mesIdx, '/', opts.expectedSwipeId);
        return null;
    }
    if (opts.expectedChatKey !== undefined && currentChatKey() !== opts.expectedChatKey) {
        warn('Pipeline: chat changed before extraction; discarding result for', mesIdx);
        return null;
    }
    if (opts.expectedParentFingerprint !== undefined && currentChatFingerprint(mesIdx - 1) !== opts.expectedParentFingerprint) {
        warn('Pipeline: parent context changed before extraction; discarding result for', mesIdx);
        return null;
    }
    if (opts.expectedSourceFingerprint !== undefined && currentChatFingerprint(mesIdx, targetSwipeId) !== opts.expectedSourceFingerprint) {
        warn('Pipeline: source message changed before extraction; discarding result for', mesIdx);
        return null;
    }
    const prevSnap = Object.hasOwn(opts, 'baseSnapshot') ? opts.baseSnapshot : getPrevSnapshot(mesIdx);
    const _together = String(source || '').startsWith('auto:together') || String(source || '').includes('together');
    const _frozenDelta = opts.frozenDeltaMode;
    const _useDelta = (_frozenDelta !== undefined && _together)
        ? !!_frozenDelta
        : (!hasStaleSnapshotBefore(mesIdx) && shouldUseDelta(prevSnap));
    const _frozenSchema = opts.frozenRequestSchema;
    const requestSchema = (_frozenSchema?.value || _frozenSchema)
        ? (_frozenSchema.value || _frozenSchema)
        : buildRequestSchema(getActiveSchema(), { mode: _useDelta ? 'delta' : 'full' }).value;
    if(!Object.hasOwn(requestSchema.properties||{},'plotBranches'))delete extracted.plotBranches;
    const _validation=validateExtraction(extracted,{schema:requestSchema});
    if(!_validation.valid){
        warn('Pipeline: rejecting invalid tracker payload:',_validation.errors.join('; '));
        recordExtractionFailure('SEMANTIC_INVALID','Tracker JSON failed schema validation',JSON.stringify(extracted),mesIdx,{stage:'validate',owner:opts.owner,validationErrors:_validation.errors});
        return null;
    }
    const droppedKeys=Object.keys(extracted).filter(k=>!k.startsWith('_')&&!Object.hasOwn(requestSchema.properties||{},k));
    for(const k of droppedKeys)delete extracted[k];
    if(droppedKeys.length)log('Pipeline: dropped fields outside request schema:',droppedKeys.join(', '));
    const responseCharacterNames = (extracted.characters || []).map(c => c.name);
    if (_useDelta && prevSnap) {
        setLastDeltaPayload(extracted);
        const fullEstimate = estimateTokens(JSON.stringify(prevSnap));
        if (fullEstimate > 0) {
            setLastDeltaSavings(Math.max(0, Math.round((1 - (completionTokens / fullEstimate)) * 100)));
        }
        extracted = mergeDelta(prevSnap, extracted);
        log('Pipeline: delta merge applied');
    } else {
        setLastDeltaPayload(null);
        setLastDeltaSavings(0);
        // Full-state mode (no prev OR periodic-refresh / deltaMode=off):
        // preserve off-scene characters/relationships from the previous snapshot.
        // The LLM only returns characters in the current scene; without this
        // block, every periodic full-state refresh (default every 15 turns)
        // permanently drops the off-scene roster from the saved snapshot.
        // Shared with engine.js through preserveOffSceneEntities. (Issue #11)
        preserveOffSceneEntities(extracted, prevSnap);
    }

    let panelActivation=null;
    try{
        const root=getSettings();
        const view=buildProfileView(root,getActiveProfile(root));
        const panels=getActivePanels(view);
        if(getPanelActivationStrategy(root)==='automatic'&&hasAutomaticPanels(panels)){
            panelActivation=resolvePanelActivation({
                panels,
                sceneTags:extracted?.sceneTags,
                resolvedTags:extracted?.resolvedTags,
                previousState:prevSnap?._spMeta?.panelActivation||prevSnap?._spMeta?.parallel?.activation||null,
            });
            preserveInactivePanelState(prevSnap,extracted,panels,panelActivation.inactivePanelIds);
        }
    }catch(e){warn('Pipeline: automatic panel freeze skipped:',e?.message||e)}

    const rosterKeys = new Set((extracted.charactersPresent ?? responseCharacterNames).map(characterNameKey));
    const currentScene = { ...extracted, characters: (extracted.characters || []).filter(c =>
        [c.name, ...(c.aliases || [])].some(name => rosterKeys.has(characterNameKey(name))),
    ) };
    const _audienceValidation=validateCharacterAudienceRequirements(currentScene,{
        schema:requestSchema,
        customFieldSpecs:opts.frozenCharacterCustomFieldSpecs,
        mode:_useDelta?'delta':'full',
        activePanelIds:panelActivation?.activePanelIds||null,
    });
    if(!_audienceValidation.valid){
        warn('Pipeline: rejecting audience-incomplete tracker payload:',_audienceValidation.errors.join('; '));
        recordExtractionFailure('SEMANTIC_INVALID','Tracker JSON failed character audience validation',JSON.stringify(extracted),mesIdx,{stage:'validate',owner:opts.owner,validationErrors:_audienceValidation.errors});
        return null;
    }
    _validation.warnings.push(..._audienceValidation.warnings);

    // Drop unknown/type-invalid character custom values before normalization
    // so arbitrary properties cannot crowd configured fields out of its cap.
    sanitizeCharacterCustomFields(extracted,{
        customFieldSpecs:opts.frozenCharacterCustomFieldSpecs,
        preserveAliases:true,
    });
    const norm = normalizeTracker(extracted,{schema:requestSchema});
    setCurrentSnapshotMesIdx(mesIdx);

    // Attach validation warnings for Inspector
    if (_validation.warnings.length) norm._validationWarnings = _validation.warnings;

    // v6.24.0: Temporal validation. Detects LLM-emitted time regressions and
    // implausible jumps; rewrites in-place when the model contradicts its own
    // `elapsed` field or goes backward without a flashback signal. User edits
    // (`_spMeta.userEdited`), group chats, cold start, and previously-rewritten
    // anchors all skip cleanly. Pure call — see src/temporal-check.js.
    let _isGroupChat = false;
    try { _isGroupChat = !!SillyTavern.getContext().groupId; } catch {}
    const _tc = classifyTimeChange({ prev: prevSnap, next: norm, isGroupChat: _isGroupChat });
    if (_tc.action === 'rewrite') {
        const _from = _tc.signals.nextTime;
        warn('TemporalCheck: rewriting time', _from, '→', _tc.newTime, '(' + _tc.reason + ')');
        norm.time = _tc.newTime;
        norm._temporal = {
            action: 'rewrite',
            rewrittenFrom: _from,
            rewrittenTo: _tc.newTime,
            reason: _tc.reason,
            _v: 1,
        };
    }

    // Log summary
    _logSummary(norm, source);

    // Attach metadata (persists per-snapshot for historical browsing)
    // v6.8.50: track deltaTurnsSinceFull for the periodic refresh counter.
    const _prevCounter = (prevSnap?._spMeta?.deltaTurnsSinceFull ?? 0);
    // Attach metadata to the NORMALIZED data (not raw extracted) so the
    // saved snapshot matches what the panel displays. This aligns with
    // engine.js which also saves normalized data.
    norm._spMeta = {
        promptTokens,
        completionTokens,
        elapsed,
        source,
        injectionMethod: s.injectionMethod || 'inline',
        deltaSavings: _lastDeltaSavings || 0,
        deltaMode: _useDelta,
        deltaTurnsSinceFull: _useDelta ? _prevCounter + 1 : 0,
    };
    if(panelActivation)norm._spMeta.panelActivation=panelActivation;
    else if(prevSnap?._spMeta?.panelActivation)norm._spMeta.panelActivation=structuredClone(prevSnap._spMeta.panelActivation);
    if (narrativeTokens != null) norm._spMeta.narrativeTokens = narrativeTokens;
    if (trackerTokens != null) norm._spMeta.trackerTokens = trackerTokens;
    if (_together) {
        const chatKey = currentChatKey();
        const plan = getActivePromptInjectionRun();
        const ownerTarget = { chatKey, messageId: mesIdx, swipeId: targetSwipeId };
        const isRecover = String(source || '').includes('swipe-recover');
        let meta = null;
        const planVerified = plan
            && plan.status === 'verified'
            && plan.verification?.main === 'verified';
        if (planVerified && promptInjectionOwnerMatches(plan, ownerTarget)) {
            meta = serializePromptInjectionMeta(plan, 'verified');
        } else if (!isRecover) {
            const rt = getLastPromptInjectionMetrics();
            // Runtime metrics are only written after a successful verify commit.
            if (rt?.tokens?.totalInput > 0
                && rt.integrity?.main === 'verified'
                && promptInjectionOwnerMatches(rt, ownerTarget)) {
                meta = {
                    v: 1,
                    status: 'verified',
                    apiKind: rt.apiKind,
                    registeredRole: rt.registeredRole,
                    effectiveRole: rt.effectiveRole,
                    tokens: rt.tokens,
                    integrity: rt.integrity,
                    output: { dedicatedReserve: 0, sharesMainResponse: true },
                };
            }
        }
        if (meta) norm._spMeta.promptInjection = meta;
    }
    if (s.sceneSourceTrace === true && source.startsWith('auto:together')) {
        const trace = finishSceneSourceTrace(opts.owner, { forceEmpty: true });
        if (trace) norm._spMeta.sceneSourceTrace = trace;
    }
    // Save normalized snapshot (consistent with engine.js path)
    if (sceneOpId && !isOperationCurrent(sceneOpId)) {
        warn('Pipeline: scene build not current before save; discarding', mesIdx, sceneOpId);
        return null;
    }
    if (source === 'auto:together') {
        if (!stageSnapshot(mesIdx, norm, targetSwipeId, { customFieldSpecs: opts.frozenCharacterCustomFieldSpecs, native:true })) return null;
    } else if (!await saveSnapshot(mesIdx, norm, targetSwipeId, {
        customFieldSpecs: opts.frozenCharacterCustomFieldSpecs,
        ticket: opts.metadataTicket, repair: opts.repair,
        validate: () => !opts.owner || validateOperationOwner(opts.owner).valid,
    })) {
        return null;
    }
    setLastExtractionFailure(null);

    // Update panel
    // Presentation failure must not invalidate a saved extraction or trigger recovery.
    try {
        // Native Together stores a copy with the final swipe provenance.
        // Use that snapshot for the editable view as well.
        const saved = source === 'auto:together' ? getSnapshotEntryForMessage(mesIdx)?.snapshot : null;
        updatePanel(saved ? normalizeTracker(saved, { schema: requestSchema }) : norm);
        spPostGenShow();
    } catch (e) { warn('Pipeline: snapshot saved, panel update failed:', e?.message || e); }

    if (opts.stopHider) stopStreamingHider();
    if (opts.unlockGen) spSetGenerating(false);

    // Add message button
    const el = document.querySelector(`.mes[mesid="${mesIdx}"]`);
    if (el) addMesButton(el);

    return norm;
}

function _logSummary(norm, source) {
    log('=== PIPELINE SUMMARY === source=', source);
    log('  chars:', norm.characters?.length || 0, 'rels:', norm.relationships?.length || 0);
    log('  quests: main=', norm.mainQuests?.length || 0, 'side=', norm.sideQuests?.length || 0);
    log('  ideas:', norm.plotBranches?.length || 0, 'northStar:', JSON.stringify(norm.northStar || '').substring(0, 50));
    log('  scene: topic=' + (norm.sceneTopic ? '✓' : '✗'), 'mood=' + (norm.sceneMood ? '✓' : '✗'), 'tension=' + (norm.sceneTension ? '✓' : '✗'));
    if (norm.characters?.length) {
        for (const c of norm.characters) log('  char:', c.name, 'role=', c.role ? '✓' : '✗', 'thought=', c.innerThought ? '✓' : '✗');
    }
    if (norm.relationships?.length) {
        for (const r of norm.relationships) log('  rel:', r.name, 'aff=', r.affection, 'trust=', r.trust, 'desire=', r.desire, 'compat=', r.compatibility);
    }
}
