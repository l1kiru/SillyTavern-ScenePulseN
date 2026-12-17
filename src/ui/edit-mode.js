import { log } from '../logger.js';

// The field renders confirmed memory. A submitted edit is shown in the
// save status until the ordinary SillyTavern write is confirmed.
export function mkEditable(el, canEdit, submit) {
    let originalText;
    el.classList.add('sp-editable');
    el.addEventListener('click', e => {
        e.stopPropagation();
        if (!el.closest('#sp-panel')?.classList.contains('sp-edit-mode') ||
            el.contentEditable === 'true' || !canEdit()) return;
        originalText = el.textContent;
        el.contentEditable = 'true';
        el.classList.add('sp-editing');
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    });

    function finish({ commit = true } = {}) {
        if (el.contentEditable !== 'true') return;
        const value = el.textContent.trim();
        el.contentEditable = 'false';
        el.classList.remove('sp-editing');
        el.textContent = originalText;
        if (commit && canEdit()) {
            void Promise.resolve(submit(value)).then(queued => {
                if (queued) log('Snapshot field edit prepared');
            });
        }
    }

    el.addEventListener('blur', () => finish());
    el.addEventListener('keydown', e => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        if (e.key === 'Escape') e.stopPropagation();
        finish({ commit: e.key === 'Enter' });
    });
}
