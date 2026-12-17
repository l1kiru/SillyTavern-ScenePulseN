import { currentChatFingerprint, currentChatKey } from '../message-fingerprint.js';
import { SP_MARKER_START, TRACKER_MARKER_PAIRS } from './tracker-markers.js';

const stoppedReplies = new WeakMap();

// Respect quoted closing markers inside a JSON string. If there is no
// unambiguous end, the marked JSON extends to the end of the stopped reply.
function findTrackerEnd(text, offset, closingMarker) {
    let inString = false;
    for (let i = offset; i < text.length; i++) {
        if (inString) {
            if (text[i] === '\\') i++;
            else if (text[i] === '"') inString = false;
        } else if (text[i] === '"') {
            inString = true;
        } else if (text.startsWith(closingMarker, i)) {
            return i + closingMarker.length;
        }
    }
    return text.length;
}

function insideInlineCode(prefix) {
    let openingLength = 0;
    for (const delimiter of prefix.match(/`+/g) ?? []) {
        if (!openingLength) openingLength = delimiter.length;
        else if (openingLength === delimiter.length) openingLength = 0;
    }
    return openingLength > 0;
}

/**
 * Require explicit protocol framing outside Markdown code. Raw JSON and
 * JSON fences by themselves are allowed in ordinary narrative.
 */
export function findTrackerBlock(text) {
    let offset = 0;
    let fence;
    for (const line of text.split('\n')) {
        const delimiter = line.trim().match(/^(`{3,}|~{3,})(.*)$/);
        if (delimiter) {
            const [, ticks, rest] = delimiter;
            if (!fence) fence = ticks;
            else if (ticks[0] === fence[0] && ticks.length >= fence.length && !rest) fence = undefined;
        } else if (!fence && !/^\s*>/.test(line)) {
            for (const [marker, closingMarker] of TRACKER_MARKER_PAIRS) {
                const column = line.indexOf(marker);
                if (column === -1) continue;
                const prefix = line.slice(0, column);
                if (insideInlineCode(prefix) || (marker !== SP_MARKER_START && prefix.trim())) continue;
                const start = offset + column;
                const body = start + marker.length;
                const payload = text.slice(body);
                if (!payload.trim() && marker === SP_MARKER_START) return { marker, start, end: text.length };
                const opening = payload.match(/^\s*(?:```(?:json)?[ \t]*\r?\n\s*)?\{/);
                if (!opening) continue;
                const end = findTrackerEnd(text, body + opening[0].length, closingMarker);
                return { marker, start, end };
            }

            // Stop may interrupt the closing bytes of the opening comment.
            // Require the full distinct protocol name and an exact suffix.
            const partial = line.match(/<!--SP_TRACKER_START-{0,2}$/);
            if (partial && offset + line.length === text.length && !insideInlineCode(line.slice(0, partial.index))) {
                return { marker: SP_MARKER_START, start: offset + partial.index, end: text.length };
            }
        }
        offset += line.length + 1;
    }
    return null;
}

/**
 * ST aborts the processor immediately on Stop, then later finalizes its
 * last tokens. Remember only the exact processor/row/swipe and protocol
 * boundary. ST may rewrite the visible message before the render event.
 */
export function captureStoppedTogetherReply(inline, ctx = SillyTavern.getContext()) {
    const processor = ctx.streamingProcessor;
    if (!inline || !processor?.abortController?.signal?.aborted
        || typeof processor.result !== 'string'
        || inline.mesIdx !== processor.messageId
        || inline.generationType !== processor.type
        || inline.metadataTicket?.header !== ctx.chatMetadata
        || inline.chatKey !== currentChatKey()
        || inline.parentFingerprint !== currentChatFingerprint(inline.mesIdx - 1)) return false;

    const message = ctx.chat?.[processor.messageId];
    if (!message || message.is_user || message.is_system) return false;
    const swipe = message.swipe_id ?? 0;
    if (swipe !== inline.swipeId && !(processor.type === 'swipe' && swipe === inline.swipeId + 1)) return false;

    // A resumed reply can include old marked content. Its boundary does
    // not belong to the stream that was just stopped.
    const previous = processor.continueMessage;
    if (previous && TRACKER_MARKER_PAIRS.some(([marker]) => previous.includes(marker))) return false;
    const block = findTrackerBlock(processor.result);
    if (!block) return false;
    stoppedReplies.set(processor, { inline, message, swipe, marker: block.marker });
    return true;
}

/** Run synchronously on CHARACTER_MESSAGE_RENDERED before ST saves the reply. */
export function cleanStoppedTogetherReply(messageId, type, ctx = SillyTavern.getContext()) {
    const processor = ctx.streamingProcessor;
    const stopped = stoppedReplies.get(processor);
    if (!stopped || processor.messageId !== messageId || processor.type !== type) return false;
    stoppedReplies.delete(processor);

    const { inline, message, swipe, marker } = stopped;
    if (inline.metadataTicket.header !== ctx.chatMetadata
        || inline.chatKey !== currentChatKey()
        || inline.parentFingerprint !== currentChatFingerprint(messageId - 1)
        || ctx.chat?.[messageId] !== message
        || (message.swipe_id ?? 0) !== swipe) return false;

    const original = message.mes;
    if (typeof original !== 'string') return false;
    const block = findTrackerBlock(original);
    if (!block || block.marker !== marker) return false;
    const prefix = original.slice(0, block.start);
    const suffix = original.slice(block.end);
    const narrative = suffix.trim()
        ? prefix + (prefix.endsWith('\n') ? suffix.replace(/^\r?\n/, '') : suffix)
        : prefix.trimEnd();

    message.mes = narrative;
    if (Array.isArray(message.swipes)) message.swipes[swipe] = narrative;
    const textNode = globalThis.document?.querySelector(`.mes[mesid="${messageId}"] .mes_text`);
    if (textNode) {
        delete textNode.dataset.spHasTracker;
        try {
            ctx.updateMessageBlock(messageId, message);
        } catch {
            textNode.textContent = narrative;
        }
    }
    return true;
}
