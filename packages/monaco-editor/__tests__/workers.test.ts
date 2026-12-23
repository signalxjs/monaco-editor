// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWorker extends EventTarget {
    constructor(public url: string, public options: WorkerOptions) { super(); }
}

/** The script behind a worker that was started through a `blob:` URL. */
const blobs = new Map<string, Blob>();
const scriptOf = (worker: FakeWorker): Promise<string> => blobs.get(worker.url)!.text();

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
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
        const url = `blob:${location.origin}/${blobs.size}`;
        blobs.set(url, blob as Blob);
        return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => { blobs.delete(url); });
    const link = document.createElement('link');
    link.setAttribute('data-monaco-prebundled', 'true');
    document.head.appendChild(link);
    (window as any).monaco = { languages: { register() {} } };
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    blobs.clear();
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

    it.each(['editorWorkerService', 'typescript'])('imports the %s worker of a bundle on another origin', async (label) => {
        const env = await load('https://cdn.example.com/monaco');
        const worker = env.getWorker('workerMain.js', label) as FakeWorker;
        const file = label === 'typescript' ? 'ts' : 'editor';
        expect(worker.url).toMatch(/^blob:/);
        expect(worker.options).toEqual({ name: label, type: 'module' });
        expect(await scriptOf(worker)).toBe(`import "https://cdn.example.com/monaco/${file}.worker.min.js";`);
    });

    it('decides per worker, not per bundle', async () => {
        const env = await load('/monaco-bundle', [
            { id: 'x', workerLabel: 'x', workerUrl: 'https://cdn.example.com/x.worker.js' }
        ]);
        expect(await scriptOf(env.getWorker('workerMain.js', 'x'))).toBe('import "https://cdn.example.com/x.worker.js";');
        expect(env.getWorker('workerMain.js', 'json').url).toBe('/monaco-bundle/json.worker.min.js');
    });

    it.each(['message', 'error'])('keeps the blob URL until the first %s', async (type) => {
        const env = await load('https://cdn.example.com/monaco');
        const worker = env.getWorker('workerMain.js', 'json') as FakeWorker;
        expect(blobs.has(worker.url)).toBe(true);
        worker.dispatchEvent(new Event(type));
        expect(blobs.has(worker.url)).toBe(false);
    });
});
