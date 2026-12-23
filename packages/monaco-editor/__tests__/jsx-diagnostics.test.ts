import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createModelFor } from '../src/create-editor';
import { typescriptLanguagePack } from '../src/languages/typescript';

/**
 * Type and syntax errors in `tsx` / `jsx` models (#103). Monaco validates
 * `typescript` and `javascript` models only, and these have been switched away
 * from that, so the language pack validates them.
 */

type Listener = (e: any) => void;
const event = () => {
    const listeners = new Set<Listener>();
    const on = (l: Listener) => {
        listeners.add(l);
        return { dispose: () => listeners.delete(l) };
    };
    return { on, fire: (e?: any) => [...listeners].forEach((l) => l(e)), listeners };
};

function setup(packOptions = {}) {
    const created = event(), willDispose = event(), languageChanged = event(), markersChanged = event();
    const markers = new Map<string, any[]>();
    const models: any[] = [];

    function model(path: string, language: string, value = 'const bad: string = 5;') {
        const changed = event(), attached = event();
        const m = {
            uri: { path, toString: () => `file://${path}` },
            language, value, version: 1, disposed: false, isAttached: true,
            changed, attached,
            getLanguageId: () => m.language,
            getVersionId: () => m.version,
            isDisposed: () => m.disposed,
            isAttachedToEditor: () => m.isAttached,
            onDidChangeContent: changed.on,
            onDidChangeAttached: attached.on,
            getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
            type(v: string) { m.value = v; m.version++; changed.fire(); },
            dispose() { willDispose.fire(m); m.disposed = true; models.splice(models.indexOf(m), 1); }
        };
        models.push(m);
        created.fire(m);
        return m;
    }

    /** What the worker finds: a type error while the text says `bad`, a syntax error at `(((`. */
    const client = {
        getSyntacticDiagnostics: vi.fn(async (uri: string) => find(uri, '(((', 1005, "')' expected.")),
        getSemanticDiagnostics: vi.fn(async (uri: string) => find(uri, 'bad', 2322, {
            messageText: 'Type A is not assignable to type B.',
            next: [{ messageText: 'Because of C.' }]
        })),
        getSuggestionDiagnostics: vi.fn(async (uri: string) => find(uri, 'unused', 6133, 'never read', 2))
    };
    const find = (uri: string, text: string, code: number, messageText: unknown, category = 1) => {
        const start = models.find((m) => m.uri.toString() === uri)!.value.indexOf(text);
        return start < 0 ? [] : [{ start, length: text.length, code, messageText, category }];
    };
    const worker = () => vi.fn(async () => async () => client);
    const defaults = () => {
        const options = event(), libs = event();
        let current: any = {};
        return {
            options, libs,
            setCompilerOptions() {},
            setDiagnosticsOptions(o: any) { current = o; options.fire(); },
            getDiagnosticsOptions: () => current,
            onDidChange: options.on,
            onDidExtraLibsChange: libs.on
        };
    };
    const typescript = {
        ScriptTarget: {}, ModuleKind: {}, JsxEmit: {}, ModuleResolutionKind: {},
        typescriptDefaults: defaults(), javascriptDefaults: defaults(),
        getTypeScriptWorker: worker(), getJavaScriptWorker: worker()
    };
    const monaco = {
        typescript,
        Uri: { parse: (s: string) => ({ path: s.replace('file://', '') }) },
        MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
        MarkerTag: { Unnecessary: 1, Deprecated: 2 },
        languages: { register() {}, registerCompletionItemProvider() {}, registerHoverProvider() {} },
        editor: {
            getModels: () => [...models],
            onDidCreateModel: created.on,
            onWillDisposeModel: willDispose.on,
            onDidChangeModelLanguage: languageChanged.on,
            onDidChangeMarkers: markersChanged.on,
            getModel: (uri: any) => models.find((m) => m.uri === uri) ?? null,
            getModelMarkers: ({ owner, resource }: any) => markers.get(`${owner} ${resource.path}`) ?? [],
            setModelMarkers(m: any, owner: string, list: any[]) {
                markers.set(`${owner} ${m.uri.path}`, list);
                markersChanged.fire([m.uri]);
            },
            createModel: (value: string, language: string, uri: any) => model(uri.path, language, value),
            setModelLanguage: (m: any, language: string) => setLanguage(m, language)
        }
    };
    const setLanguage = (m: any, language: string) => {
        const oldLanguage = m.language;
        m.language = language;
        languageChanged.fire({ model: m, oldLanguage });
    };
    void typescriptLanguagePack(packOptions).setup!(monaco as any);
    /** Every marker on the model, whoever set it. */
    const shown = (m: any) => [...markers].filter(([k]) => k.endsWith(` ${m.uri.path}`)).flatMap(([, v]) => v);
    return { monaco, typescript, client, model, setLanguage, shown };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const settle = () => vi.advanceTimersByTimeAsync(0);
const pause = () => vi.advanceTimersByTimeAsync(500);

describe('errors in tsx and jsx models', () => {
    it('shows a type error where it is, once the model is switched to tsx', async () => {
        const t = setup();
        const m = t.model('/a.tsx', 'typescript');
        t.setLanguage(m, 'tsx');
        await settle();
        expect(t.shown(m)).toEqual([expect.objectContaining({
            severity: 8,
            code: '2322',
            message: 'Type A is not assignable to type B.\n  Because of C.',
            startLineNumber: 1, startColumn: 7, endLineNumber: 1, endColumn: 10
        })]);
    });

    it('shows syntax errors, and fades unused code', async () => {
        const t = setup();
        const m = t.model('/a.tsx', 'tsx', 'foo((( unused');
        await settle();
        expect(t.shown(m).map((x) => [x.code, x.severity])).toEqual([['1005', 8], ['6133', 1]]);
    });

    it('checks again after a pause in typing, not at every key', async () => {
        const t = setup();
        const m = t.model('/a.tsx', 'tsx');
        await settle();
        const calls = t.client.getSemanticDiagnostics.mock.calls.length;
        m.type('ba'); m.type('b'); m.type('good');
        await vi.advanceTimersByTimeAsync(400);
        expect(t.client.getSemanticDiagnostics).toHaveBeenCalledTimes(calls);
        await pause();
        expect(t.client.getSemanticDiagnostics).toHaveBeenCalledTimes(calls + 1);
        expect(t.shown(m)).toEqual([]);
    });

    it('drops an answer about text that has changed meanwhile', async () => {
        const t = setup();
        const m = t.model('/a.tsx', 'tsx');
        m.type('good');
        await settle();
        expect(t.shown(m)).toEqual([]);
    });

    it('leaves typescript and javascript models to Monaco', async () => {
        const t = setup();
        const models = [t.model('/a.ts', 'typescript'), t.model('/b.tsx', 'typescript'), t.model('/c.js', 'javascript')];
        await pause();
        expect(t.client.getSemanticDiagnostics).not.toHaveBeenCalled();
        for (const m of models) expect(t.shown(m)).toEqual([]);
    });

    it('takes its markers back when the model gets another language', async () => {
        const t = setup();
        const m = t.model('/a.tsx', 'tsx');
        await settle();
        expect(t.shown(m)).toHaveLength(1);
        t.setLanguage(m, 'typescript');
        expect(t.shown(m)).toEqual([]);
        m.type('bad again');
        await pause();
        expect(t.shown(m)).toEqual([]);
    });

    it('lets go of a disposed model', async () => {
        const t = setup();
        const m = t.model('/a.tsx', 'tsx');
        await settle();
        m.type('bad');
        m.dispose();
        const calls = t.client.getSemanticDiagnostics.mock.calls.length;
        await pause();
        expect(t.client.getSemanticDiagnostics).toHaveBeenCalledTimes(calls);
        expect(m.changed.listeners.size).toBe(0);
        expect(m.attached.listeners.size).toBe(0);
    });

    it('skips a model whose file name the worker would read as another language', async () => {
        // Its JSX would be a syntax error in a `.ts` file, and its types in a `.js` one.
        const t = setup();
        const models = [t.model('/a.ts', 'tsx'), t.model('/b', 'tsx'), t.model('/c.js', 'tsx'), t.model('/d.ts', 'jsx')];
        await pause();
        for (const m of models) expect(t.shown(m)).toEqual([]);
    });

    it('checks jsx with the JavaScript worker and options', async () => {
        const t = setup();
        t.typescript.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true });
        const m = t.model('/a.jsx', 'jsx', 'bad(((');
        await settle();
        expect(t.typescript.getJavaScriptWorker).toHaveBeenCalled();
        expect(t.typescript.getTypeScriptWorker).not.toHaveBeenCalled();
        expect(t.shown(m).map((x) => x.code)).toEqual(['1005']);
    });

    it('follows the diagnostics options, also when they change', async () => {
        const t = setup({ diagnosticsOptions: { noSemanticValidation: true } });
        const m = t.model('/a.tsx', 'tsx');
        await settle();
        expect(t.shown(m)).toEqual([]);
        t.typescript.typescriptDefaults.setDiagnosticsOptions({});
        await settle();
        expect(t.shown(m)).toHaveLength(1);
        t.typescript.typescriptDefaults.setDiagnosticsOptions({ diagnosticCodesToIgnore: [2322] });
        await settle();
        expect(t.shown(m)).toEqual([]);
    });

    it('checks again when types are added', async () => {
        const t = setup();
        t.model('/a.tsx', 'tsx');
        await settle();
        const calls = t.client.getSemanticDiagnostics.mock.calls.length;
        t.typescript.typescriptDefaults.libs.fire();
        await settle();
        expect(t.client.getSemanticDiagnostics).toHaveBeenCalledTimes(calls + 1);
    });

    it('with onlyVisible, checks a model while an editor shows it', async () => {
        const t = setup();
        t.typescript.typescriptDefaults.setDiagnosticsOptions({ onlyVisible: true });
        const m = t.model('/a.tsx', 'tsx');
        m.isAttached = false;
        t.typescript.typescriptDefaults.libs.fire();
        await settle();
        expect(t.shown(m)).toEqual([]);
        m.isAttached = true; m.attached.fire();
        await settle();
        expect(t.shown(m)).toHaveLength(1);
        m.isAttached = false; m.attached.fire();
        expect(t.shown(m)).toEqual([]);
    });

    it('checks one editor for syntax only, and the one next to it fully', async () => {
        const t = setup();
        const code = 'bad(((';
        const syntaxOnly = createModelFor(t.monaco as any, code, 'tsx', false);
        const full = createModelFor(t.monaco as any, code, 'tsx');
        await settle();
        const codes = (m: any) => t.shown(m).map((x) => x.code);
        expect(codes(syntaxOnly)).toEqual(['1005']);
        expect(codes(full)).toEqual(['1005', '2322']);
        // …also when the options for all editors change.
        t.typescript.typescriptDefaults.setDiagnosticsOptions({ noSyntaxValidation: true });
        await settle();
        expect(codes(syntaxOnly)).toEqual([]);
        expect(codes(full)).toEqual(['2322']);
    });

    it('drops an answer for a model disposed meanwhile', async () => {
        const t = setup();
        const m = t.model('/a.tsx', 'tsx');
        m.dispose();
        await settle();
        expect(t.shown(m)).toEqual([]);
    });

    it("removes the markers of Monaco's own check when it answers after the switch", async () => {
        const t = setup();
        const m = t.model('/a.tsx', 'typescript');
        t.setLanguage(m, 'tsx');
        await settle();
        t.monaco.editor.setModelMarkers(m, 'typescript', [{ code: 'late' }]);
        expect(t.shown(m).map((x) => x.code)).toEqual(['2322']);
        // Those of a real typescript model stay.
        const ts = t.model('/b.ts', 'typescript');
        t.monaco.editor.setModelMarkers(ts, 'typescript', [{ code: 'own' }]);
        expect(t.shown(ts)).toHaveLength(1);
    });

    it('stays quiet when the worker is not there', async () => {
        const t = setup();
        t.typescript.getTypeScriptWorker.mockRejectedValueOnce('TypeScript not registered!');
        const m = t.model('/a.tsx', 'tsx');
        await settle();
        expect(t.shown(m)).toEqual([]);
        m.type('bad');
        await pause();
        expect(t.shown(m)).toHaveLength(1);
    });

    it('does nothing with skipJsxProviders', async () => {
        const t = setup({ skipJsxProviders: true });
        const m = t.model('/a.tsx', 'tsx');
        await pause();
        expect(t.shown(m)).toEqual([]);
    });
});
