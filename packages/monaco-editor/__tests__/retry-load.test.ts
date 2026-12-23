// @vitest-environment happy-dom
/** A failed load of Monaco is tried again on the next call (#106). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonacoLoaderConfig } from '../src/loader';

type Outcome = 'load' | 'error';

/** What the network does with each script, in order; `load` when there is no entry. */
let scripts: Outcome[];
let stylesheets: Outcome[];
let requested: string[];
/** What `require(['vs/editor/editor.main'])` does, in order. */
let amd: Outcome[];

const monaco = { languages: { register: vi.fn() }, editor: { defineTheme() {} } };

/** Like Monaco's AMD loader: a module that failed keeps failing until `reset()`. */
function amdRequire() {
    let failed = false;
    return Object.assign(
        (_modules: string[], done: (m: unknown) => void, fail: (e: unknown) => void) => {
            if (!failed) failed = amd.shift() === 'error';
            if (failed) fail({ moduleId: 'vs/editor/editor.main' });
            else done(monaco);
        },
        { config: vi.fn(), reset: () => { failed = false; } }
    );
}

async function page(config: MonacoLoaderConfig) {
    vi.resetModules();
    const loader = await import('../src/loader');
    loader.configureMonacoLoader(config);
    return loader;
}

beforeEach(() => {
    [scripts, stylesheets, requested, amd] = [[], [], [], []];
    monaco.languages.register.mockClear();
    const append = document.head.appendChild.bind(document.head);
    vi.spyOn(document.head, 'appendChild').mockImplementation(((el: HTMLElement) => {
        const isScript = el instanceof HTMLScriptElement;
        const url = isScript ? el.src : (el as HTMLLinkElement).href;
        const outcome = (isScript ? scripts : stylesheets).shift() ?? 'load';
        requested.push(new URL(url).pathname.split('/').pop()!);
        // Keep happy-dom from fetching it.
        el.removeAttribute(isScript ? 'src' : 'href');
        append(el);
        setTimeout(() => {
            if (isScript && outcome === 'load') {
                if (url.endsWith('loader.js')) (window as any).require ??= amdRequire();
                else (window as any).monaco = monaco;
            }
            el.dispatchEvent(new Event(outcome));
        });
        return el;
    }) as typeof document.head.appendChild);
});

afterEach(() => {
    vi.restoreAllMocks();
    document.head.innerHTML = '';
    for (const key of ['monaco', 'require', 'MonacoEnvironment']) delete (window as any)[key];
});

const PREBUNDLED: MonacoLoaderConfig = { strategy: 'prebundled', basePath: '/monaco-bundle' };
const CDN: MonacoLoaderConfig = { strategy: 'cdn', cdnUrl: 'https://cdn.test/monaco' };

describe('loadMonaco after a failure', () => {
    it.each([
        ['prebundled', PREBUNDLED, 'monaco.min.js'],
        ['cdn', CDN, 'loader.js']
    ])('requests the %s script again', async (_name, config, file) => {
        const { loadMonaco, isMonacoLoaded } = await page(config);
        scripts = ['error'];
        await expect(loadMonaco()).rejects.toThrow('Failed to load');
        expect(isMonacoLoaded()).toBe(false);
        // The element that failed is gone.
        expect(document.querySelectorAll('script')).toHaveLength(0);

        await expect(loadMonaco()).resolves.toBe(monaco);
        expect(requested.filter((f) => f === file)).toHaveLength(2);
    });

    it('starts the AMD loader of the CDN afresh when a module failed', async () => {
        const { loadMonaco } = await page(CDN);
        amd = ['error'];
        await expect(loadMonaco()).rejects.toThrow('Failed to load Monaco from https://cdn.test/monaco');
        await expect(loadMonaco()).resolves.toBe(monaco);
        // Its script can't run twice: it declares a global constant.
        expect(requested.filter((f) => f === 'loader.js')).toHaveLength(1);
    });

    it.each([
        ['prebundled', PREBUNDLED, 'monaco.min.css'],
        ['cdn', CDN, 'editor.main.css']
    ])('requests the %s stylesheet again if that failed too, and only then', async (_name, config, file) => {
        const { loadMonaco } = await page(config);
        scripts = ['error', 'error'];
        stylesheets = ['error'];
        await expect(loadMonaco()).rejects.toThrow();
        await expect(loadMonaco()).rejects.toThrow();
        await loadMonaco();
        expect(requested.filter((f) => f === file)).toHaveLength(2);
        expect(document.querySelectorAll('link')).toHaveLength(1);
    });

    it('shares one attempt between calls made at the same time', async () => {
        const { loadMonaco } = await page(PREBUNDLED);
        scripts = ['error'];
        const both = await Promise.allSettled([loadMonaco(), loadMonaco()]);
        expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
        await Promise.all([loadMonaco(), loadMonaco()]);
        await loadMonaco();
        expect(requested.filter((f) => f === 'monaco.min.js')).toHaveLength(2);
    });

    it('sets up a language pack once, also when the one after it failed', async () => {
        const { loadMonaco, configureMonaco } = await page(PREBUNDLED);
        const first = vi.fn();
        const second = vi.fn().mockRejectedValueOnce(new Error('pack failed'));
        configureMonaco({ languages: [{ id: 'first', setup: first }, { id: 'second', setup: second }] });

        await expect(loadMonaco()).rejects.toThrow('pack failed');
        await loadMonaco();
        // Twice would give every completion of the first one twice.
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(2);
    });
});
