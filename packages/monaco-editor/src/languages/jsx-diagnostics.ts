/**
 * Type and syntax errors in `tsx` / `jsx` models.
 *
 * Monaco validates models whose language is `typescript` or `javascript`. A
 * TSX/JSX model has been switched away from that for highlighting (see
 * `createModelFor`), so Monaco lets go of it. This does the same work for it,
 * with the same worker, options and timing.
 */

import type { editor, IDisposable } from 'monaco-editor';
import type { MonacoNamespace, MonacoTextModel } from '../types';

/** Monaco waits this long after the last edit, too. */
const DELAY_MS = 500;

/**
 * Per language: the TypeScript service it goes by, and the file names it can
 * be checked under. The worker picks the script kind by the file name, so in
 * a `.ts` file JSX would be a syntax error.
 */
const LANGUAGES: Record<string, { service: 'typescript' | 'javascript'; file: RegExp }> = {
    tsx: { service: 'typescript', file: /\.tsx$/ },
    jsx: { service: 'javascript', file: /\.jsx?$/ }
};

/** Models that are checked for syntax only. */
const withoutSemantics = new WeakSet<MonacoTextModel>();

/** Leave type errors out for this TSX/JSX model. Call it before the model gets that language. */
export function skipSemanticValidation(model: MonacoTextModel): void {
    withoutSemantics.add(model);
}

interface MessageChain {
    messageText: string;
    next?: MessageChain[];
}

interface Diagnostic {
    start?: number;
    length?: number;
    code: number;
    /** `ts.DiagnosticCategory`: warning, error, suggestion, message. */
    category: 0 | 1 | 2 | 3;
    messageText: string | MessageChain;
    reportsUnnecessary?: unknown;
    reportsDeprecated?: unknown;
}

function flatten(message: string | MessageChain, indent = 0): string {
    if (typeof message === 'string') return message;
    const lines = [`${'  '.repeat(indent)}${message.messageText}`];
    for (const next of message.next ?? []) lines.push(flatten(next, indent + 1));
    return lines.join('\n');
}

function toMarker(monaco: MonacoNamespace, model: MonacoTextModel, d: Diagnostic): editor.IMarkerData {
    const start = model.getPositionAt(d.start ?? 0);
    const end = model.getPositionAt((d.start ?? 0) + (d.length || 1));
    const { Warning, Error, Hint, Info } = monaco.MarkerSeverity;
    const tags = [];
    if (d.reportsUnnecessary) tags.push(monaco.MarkerTag.Unnecessary);
    if (d.reportsDeprecated) tags.push(monaco.MarkerTag.Deprecated);
    return {
        severity: [Warning, Error, Hint, Info][d.category],
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
        message: flatten(d.messageText),
        code: String(d.code),
        tags
    };
}

export function registerJsxDiagnostics(monaco: MonacoNamespace, ts: any): void {
    /** Per watched model, what stops watching it. */
    const watched = new Map<MonacoTextModel, () => void>();

    const optionsFor = (service: string) => ts[`${service}Defaults`].getDiagnosticsOptions();

    /** `isCurrent` turns false once the answer is no longer about what the model shows. */
    async function validate(model: MonacoTextModel, language: string, isCurrent: () => boolean): Promise<void> {
        const { service } = LANGUAGES[language];
        const none: Diagnostic[] = [];
        let found: Diagnostic[][];
        try {
            const getClient = await (service === 'typescript' ? ts.getTypeScriptWorker() : ts.getJavaScriptWorker());
            const client = await getClient(model.uri);
            if (!isCurrent()) return;
            const uri = model.uri.toString();
            const { noSyntaxValidation, noSemanticValidation, noSuggestionDiagnostics } = optionsFor(service);
            found = await Promise.all([
                noSyntaxValidation ? none : client.getSyntacticDiagnostics(uri),
                noSemanticValidation || withoutSemantics.has(model) ? none : client.getSemanticDiagnostics(uri),
                noSuggestionDiagnostics ? none : client.getSuggestionDiagnostics(uri)
            ]);
        } catch {
            // No worker (yet), or the model went away under it. The next edit tries again.
            return;
        }
        if (!isCurrent()) return;

        const ignored: number[] = optionsFor(service).diagnosticCodesToIgnore ?? [];
        monaco.editor.setModelMarkers(
            model,
            language,
            found.flat().filter((d) => !ignored.includes(d.code)).map((d) => toMarker(monaco, model, d))
        );
    }

    function unwatch(model: MonacoTextModel): void {
        watched.get(model)?.();
        watched.delete(model);
    }

    function watch(model: MonacoTextModel): void {
        const language = model.getLanguageId();
        const entry = LANGUAGES[language];
        if (!entry?.file.test(model.uri.path)) return;

        let timer: ReturnType<typeof setTimeout> | undefined;
        /** Goes up with every check, and with everything that outdates one. */
        let run = 0;
        const onlyVisible = () => Boolean(optionsFor(entry.service).onlyVisible);
        const check = () => {
            if (onlyVisible() && !model.isAttachedToEditor()) return;
            const mine = ++run;
            void validate(model, language, () => run === mine);
        };
        const subscriptions: IDisposable[] = [
            model.onDidChangeContent(() => {
                run++;
                clearTimeout(timer);
                timer = setTimeout(check, DELAY_MS);
            }),
            model.onDidChangeAttached(() => {
                if (!onlyVisible()) return;
                if (model.isAttachedToEditor()) return check();
                run++;
                monaco.editor.setModelMarkers(model, language, []);
            })
        ];
        watched.set(model, () => {
            run++;
            clearTimeout(timer);
            for (const s of subscriptions) s.dispose();
            monaco.editor.setModelMarkers(model, language, []);
        });
        check();
    }

    function recheck(service: string): void {
        for (const model of monaco.editor.getModels()) {
            if (LANGUAGES[model.getLanguageId()]?.service !== service) continue;
            unwatch(model);
            watch(model);
        }
    }

    monaco.editor.onDidCreateModel(watch);
    monaco.editor.onWillDisposeModel(unwatch);
    monaco.editor.onDidChangeModelLanguage(({ model }) => {
        unwatch(model);
        watch(model);
    });
    // Monaco's own check of a new `typescript` model can answer after the
    // model was switched, and nothing would ever take those markers away.
    monaco.editor.onDidChangeMarkers((uris) => {
        for (const uri of uris) {
            const model = monaco.editor.getModel(uri);
            const service = model && LANGUAGES[model.getLanguageId()]?.service;
            if (service && monaco.editor.getModelMarkers({ owner: service, resource: uri }).length > 0) {
                monaco.editor.setModelMarkers(model, service, []);
            }
        }
    });
    for (const service of ['typescript', 'javascript']) {
        ts[`${service}Defaults`].onDidChange(() => recheck(service));
        ts[`${service}Defaults`].onDidExtraLibsChange(() => recheck(service));
    }
    monaco.editor.getModels().forEach(watch);
}
