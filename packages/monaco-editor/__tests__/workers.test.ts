// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWorker {
    constructor(public url: string, public options: WorkerOptions) {}
}

/** Load a fresh copy of the loader with Monaco "already on the page". */
async function load(basePath: string, languages: { id: string; workerLabel: string; workerUrl: string }[] = []) {
    vi.resetModules();
    const { configureMonaco, configureMonacoLoader, loadMonaco } = await import('../src/loader');
    configureMonacoLoader({ strategy: 'prebundled', basePath });
    configureMonaco({ languages });
    await loadMonaco();
    return (self as any).MonacoEnvironment;
}

beforeEach(() => {
    vi.stubGlobal('Worker', FakeWorker);
    const link = document.createElement('link');
    link.setAttribute('data-monaco-prebundled', 'true');
    document.head.appendChild(link);
    (window as any).monaco = { languages: { register() {} } };
});

afterEach(() => {
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
    delete (window as any).monaco;
    delete (self as any).MonacoEnvironment;
});

describe('prebundled workers', () => {
    // Monaco 0.58 wraps the editor worker in a `blob:` URL unless getWorker
    // hands it one, and `worker-src 'self'` blocks that.
    it.each([
        ['editorWorkerService', 'editor'],
        ['typescript', 'ts'],
        ['css', 'css'],
        ['html', 'html'],
        ['json', 'json']
    ])('starts the %s worker from its own file', async (label, file) => {
        const env = await load('/monaco-bundle');
        const worker = env.getWorker('workerMain.js', label) as FakeWorker;
        expect(worker).toBeInstanceOf(FakeWorker);
        expect(worker.url).toBe(`/monaco-bundle/${file}.worker.min.js`);
        expect(worker.options.name).toBe(label);
    });

    it('starts the worker a language pack names', async () => {
        const env = await load('/monaco-bundle', [{ id: 'x', workerLabel: 'x', workerUrl: '/x.worker.js' }]);
        expect(env.getWorker('workerMain.js', 'x').url).toBe('/x.worker.js');
    });

    it('treats an absolute URL on the page origin as its own', async () => {
        const env = await load(`${location.origin}/assets`);
        expect(env.getWorker('workerMain.js', 'json').url).toBe(`${location.origin}/assets/json.worker.min.js`);
    });

    it('leaves a bundle on another origin to Monaco, which needs the blob', async () => {
        const env = await load('https://cdn.example.com/monaco');
        expect(env.getWorker).toBeUndefined();
        expect(env.getWorkerUrl('workerMain.js', 'editorWorkerService')).toBe('https://cdn.example.com/monaco/editor.worker.min.js');
    });
});
