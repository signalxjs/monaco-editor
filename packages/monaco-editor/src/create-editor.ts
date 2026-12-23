/**
 * Imperative editor creation. The sigx component in `component.tsx` builds on
 * top of this. The TSX/JSX file-extension dance (creating the model with `.tsx`
 * URI so Monaco's TS worker treats it as TSX, then optionally swapping to a
 * separate language id for highlighting) is preserved from the original
 * `@sigx/live-code` implementation — it's a Monaco gotcha, not sigx-specific.
 */

import { skipSemanticValidation } from './languages/jsx-diagnostics';
import { loadMonaco } from './loader';
import type { MonacoEditor, MonacoEditorConstructionOptions, MonacoNamespace, MonacoTextModel } from './types';

let modelCounter = 0;

export interface CreateEditorOptions {
    container: HTMLElement;
    value: string;
    /** Language id. May be a generic id ('typescript') or a JSX/TSX flavor. */
    language?: string;
    /** Theme id. Themes registered via `configureMonaco({ themes })` are valid. */
    theme?: string;
    readOnly?: boolean;
    minimap?: boolean;
    lineNumbers?: 'on' | 'off' | 'relative';
    fontSize?: number;
    /**
     * Show type errors. `false` leaves only syntax errors, for code whose
     * types the editor does not know. For `tsx` and `jsx`; for `typescript`
     * and `javascript`, Monaco has one setting for all editors: the language
     * pack's `diagnosticsOptions`. Defaults to `true`.
     */
    semanticValidation?: boolean;
    /**
     * Override / extend Monaco's construction options. Merged on top of the
     * defaults derived from the simpler shorthand fields above.
     */
    monacoOptions?: MonacoEditorConstructionOptions;
    /** Fires on every content change with the new value. */
    onChange?: (value: string) => void;
}

/**
 * Pick the correct file extension and Shiki-friendly language id for a given
 * input language. Required so Monaco's TypeScript worker picks the right
 * script kind (TS vs TSX vs JS vs JSX).
 */
export function resolveLanguage(lang: string): {
    extension: string;
    initialLangId: string;
    finalLangId: string;
    needsLanguageSwap: boolean;
} {
    if (lang === 'typescriptreact' || lang === 'tsx') {
        return { extension: '.tsx', initialLangId: 'typescript', finalLangId: 'tsx', needsLanguageSwap: true };
    }
    if (lang === 'javascriptreact' || lang === 'jsx') {
        return { extension: '.jsx', initialLangId: 'javascript', finalLangId: 'jsx', needsLanguageSwap: true };
    }
    if (lang === 'javascript') {
        return { extension: '.js', initialLangId: 'javascript', finalLangId: 'javascript', needsLanguageSwap: false };
    }
    if (lang === 'typescript') {
        return { extension: '.ts', initialLangId: 'typescript', finalLangId: 'typescript', needsLanguageSwap: false };
    }
    return { extension: '', initialLangId: lang, finalLangId: lang, needsLanguageSwap: false };
}

/**
 * Create a Monaco text model for `value` in `lang`, applying the TSX/JSX
 * language swap described above. Shared by `createEditor` and
 * `createDiffEditor`.
 */
export function createModelFor(
    monaco: MonacoNamespace,
    value: string,
    lang: string,
    semanticValidation = true
): MonacoTextModel {
    const { extension, initialLangId, finalLangId, needsLanguageSwap } = resolveLanguage(lang);

    const modelUri = monaco.Uri.parse(
        `file:///playground-${++modelCounter}${extension || ''}`
    );

    const model = monaco.editor.createModel(value, initialLangId, modelUri);

    if (!semanticValidation) skipSemanticValidation(model);

    // Swap to the highlight-friendly language id (e.g. 'tsx') *after* the model
    // has been registered with the TS worker for IntelliSense.
    if (needsLanguageSwap) {
        monaco.editor.setModelLanguage(model, finalLangId);
    }
    return model;
}

export async function createEditor(options: CreateEditorOptions): Promise<MonacoEditor> {
    const monaco = await loadMonaco();

    // A model passed through `monacoOptions` belongs to the caller; the one
    // created here belongs to the editor.
    const ownModel = options.monacoOptions?.model
        ? null
        : createModelFor(monaco, options.value, options.language ?? 'typescript', options.semanticValidation);

    const baseOptions: MonacoEditorConstructionOptions = {
        model: ownModel,
        theme: options.theme ?? 'vs-dark',
        readOnly: options.readOnly ?? false,
        minimap: { enabled: options.minimap ?? false },
        lineNumbers: options.lineNumbers ?? 'on',
        fontSize: options.fontSize ?? 14,
        automaticLayout: true,
        scrollBeyondLastLine: false,
        padding: { top: 12, bottom: 12 },
        tabSize: 2,
        wordWrap: 'on',
        renderWhitespace: 'none',
        smoothScrolling: true,
        cursorBlinking: 'smooth',
        // Keep suggestion / hover widgets inside the editor container — fixes
        // z-index issues when the editor lives inside a modal.
        fixedOverflowWidgets: true
    };

    let editor: MonacoEditor;
    try {
        editor = monaco.editor.create(options.container, {
            ...baseOptions,
            ...options.monacoOptions
        });
    } catch (err) {
        // Nothing owns the model yet: don't leak it.
        ownModel?.dispose();
        throw err;
    }

    // Monaco does not dispose a model it was given. Left alive, it stays in
    // the TypeScript program and clashes with the next editor's code. By now
    // this editor has let go of it, so "attached" means another one shows it.
    editor.onDidDispose(() => {
        if (ownModel && !ownModel.isAttachedToEditor()) ownModel.dispose();
    });

    if (options.onChange) {
        editor.onDidChangeModelContent(() => {
            options.onChange!(editor.getValue());
        });
    }

    return editor;
}
