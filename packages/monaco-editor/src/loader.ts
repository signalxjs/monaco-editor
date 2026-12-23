/**
 * Monaco loader.
 *
 * Two strategies:
 *   - 'prebundled': loads `<basePath>/monaco.min.js` via a `<script>` tag and
 *     reads `window.monaco`. Vite never sees it; cold start is fast.
 *   - 'cdn': loads Monaco's AMD loader from unpkg / a custom CDN.
 *
 * `loadMonaco()` is idempotent and returns the cached instance after the first
 * call. Configure with `configureMonacoLoader()` and `configureMonaco()` before
 * the first load, or supply config via the `__MONACO_LOADER_CONFIG__` global
 * (the Vite plugin sets this).
 */

import type * as Monaco from 'monaco-editor';
import { MONACO_VERSION } from './monaco-version';
import type { LanguagePack, ThemePack, ExtraLib, MonacoNamespace } from './types';

export type { MonacoNamespace, MonacoEditor } from './types';

export interface MonacoLoaderConfig {
    strategy: 'prebundled' | 'cdn';
    /** Base URL where prebundled `monaco.min.js`, workers, and CSS live. */
    basePath?: string;
    /** Optional CDN URL override. Defaults to unpkg. */
    cdnUrl?: string;
    /** Monaco version to fetch from CDN. */
    version?: string;
}

export interface MonacoSetup {
    /** Language packs to register before first editor creation. */
    languages?: LanguagePack[];
    /** Themes to define against the Monaco instance. */
    themes?: ThemePack[];
    /** Extra `.d.ts` content to inject into Monaco's TS service. */
    extraLibs?: ExtraLib[];
}

declare const __MONACO_LOADER_CONFIG__: MonacoLoaderConfig | undefined;

let monacoInstance: typeof Monaco | null = null;
let loadingPromise: Promise<typeof Monaco> | null = null;
/** Monaco's AMD loader is on the page (CDN only). */
let amdLoaderReady = false;
/** Language packs whose `setup` has run. */
const packsSetUp = new WeakSet<LanguagePack>();
let pendingSetup: Required<MonacoSetup> = { languages: [], themes: [], extraLibs: [] };

function getDefaultConfig(): MonacoLoaderConfig {
    if (typeof __MONACO_LOADER_CONFIG__ !== 'undefined') {
        return __MONACO_LOADER_CONFIG__;
    }
    if (typeof window !== 'undefined' && (window as any).__MONACO_LOADER_CONFIG__) {
        return (window as any).__MONACO_LOADER_CONFIG__;
    }
    return { strategy: 'prebundled', basePath: '/monaco-bundle' };
}

let loaderConfig: MonacoLoaderConfig = getDefaultConfig();

/** Override the load strategy / base path / CDN URL. Must be called before `loadMonaco()`. */
export function configureMonacoLoader(config: Partial<MonacoLoaderConfig>): void {
    loaderConfig = { ...loaderConfig, ...config };
    if (monacoInstance) {
        console.warn(
            '[@sigx/monaco-editor] Loader configuration changed after Monaco was loaded. ' +
            'Reload the page for the change to take effect.'
        );
    }
}

/**
 * Register language packs, themes, and extra libs to apply when Monaco loads.
 * Calls after load apply immediately to the live instance.
 */
export function configureMonaco(setup: MonacoSetup): void {
    pendingSetup = {
        languages: [...pendingSetup.languages, ...(setup.languages ?? [])],
        themes: [...pendingSetup.themes, ...(setup.themes ?? [])],
        extraLibs: [...pendingSetup.extraLibs, ...(setup.extraLibs ?? [])]
    };
    if (monacoInstance) {
        void applySetup(monacoInstance, setup);
    }
}

/** Default worker mappings for the prebundled bundle script. */
function defaultWorkerMap(basePath: string): Record<string, string> {
    return {
        typescript: `${basePath}/ts.worker.min.js`,
        javascript: `${basePath}/ts.worker.min.js`,
        css: `${basePath}/css.worker.min.js`,
        scss: `${basePath}/css.worker.min.js`,
        less: `${basePath}/css.worker.min.js`,
        html: `${basePath}/html.worker.min.js`,
        handlebars: `${basePath}/html.worker.min.js`,
        razor: `${basePath}/html.worker.min.js`,
        json: `${basePath}/json.worker.min.js`
    };
}

/**
 * Start a worker from its file. Browsers refuse a worker script on another
 * origin, so that one is imported by a small `blob:` script on this origin.
 */
function startWorker(url: string, name: string): Worker {
    const { href, origin } = new URL(url, document.baseURI);
    if (origin === location.origin) return new Worker(url, { name, type: 'module' });

    // A static import: messages posted before the script has loaded wait for it.
    const blobUrl = URL.createObjectURL(
        new Blob([`import ${JSON.stringify(href)};`], { type: 'text/javascript' })
    );
    const worker = new Worker(blobUrl, { name, type: 'module' });
    // The worker has loaded once it answers, and never will after an error.
    const revoke = (): void => URL.revokeObjectURL(blobUrl);
    worker.addEventListener('message', revoke, { once: true });
    worker.addEventListener('error', revoke, { once: true });
    return worker;
}

function setupPrebundledWorkers(basePath: string, languages: LanguagePack[]): void {
    if (typeof self === 'undefined') return;

    const workerMap = defaultWorkerMap(basePath);
    for (const lang of languages) {
        if (lang.workerLabel && lang.workerUrl) {
            workerMap[lang.workerLabel] = lang.workerUrl;
        }
    }

    const workerUrl = (label: string): string => workerMap[label] ?? `${basePath}/editor.worker.min.js`;

    (self as any).MonacoEnvironment = {
        getWorkerUrl: (_workerId: string, label: string): string => workerUrl(label),
        // From a URL alone, Monaco 0.58 starts the editor worker through a
        // `blob:` script, which a `worker-src 'self'` policy blocks, and
        // cannot start a language worker from another origin at all.
        getWorker: (_workerId: string, label: string): Worker => startWorker(workerUrl(label), label)
    };
}

function setupCdnWorkers(cdnBase: string): void {
    if (typeof self === 'undefined') return;
    (self as any).MonacoEnvironment = {
        getWorkerUrl(_workerId: string, _label: string): string {
            return `data:text/javascript;charset=utf-8,${encodeURIComponent(
                `importScripts('${cdnBase}/min/vs/base/worker/workerMain.js');`
            )}`;
        }
    };
}

/** Add a stylesheet once. One that fails is taken out, so that a retry adds it again. */
function addStylesheet(href: string, marker: string): void {
    if (document.querySelector(`link[${marker}]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.setAttribute(marker, 'true');
    link.onerror = () => link.remove();
    document.head.appendChild(link);
}

function addScript(src: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = () => resolve();
        script.onerror = () => {
            script.remove();
            reject(new Error(`[@sigx/monaco-editor] Failed to load script ${src}`));
        };
        document.head.appendChild(script);
    });
}

async function loadFromPrebundled(basePath: string, languages: LanguagePack[]): Promise<typeof Monaco> {
    setupPrebundledWorkers(basePath, languages);

    addStylesheet(`${basePath}/monaco.min.css`, 'data-monaco-prebundled');

    if ((window as any).monaco) {
        return (window as any).monaco as typeof Monaco;
    }

    await addScript(`${basePath}/monaco.min.js`);
    const monaco = (window as any).monaco as typeof Monaco;
    if (!monaco) throw new Error('[@sigx/monaco-editor] window.monaco not defined after script load');
    return monaco;
}

async function loadFromCdn(version: string, cdnUrl?: string): Promise<typeof Monaco> {
    const baseUrl = cdnUrl || `https://unpkg.com/monaco-editor@${version}`;

    setupCdnWorkers(baseUrl);

    addStylesheet(`${baseUrl}/min/vs/editor/editor.main.css`, 'data-monaco-cdn');
    // It can't run twice on a page: it declares a global constant.
    if (!amdLoaderReady) {
        await addScript(`${baseUrl}/min/vs/loader.js`);
        amdLoaderReady = true;
    }

    const req = (window as any).require;
    req.config({ paths: { vs: `${baseUrl}/min/vs` } });
    return new Promise((resolve, reject) => {
        req(['vs/editor/editor.main'], resolve, (cause: unknown) => {
            // This loader remembers a module that failed, and would fail again.
            req.reset?.();
            const error = new Error(`[@sigx/monaco-editor] Failed to load Monaco from ${baseUrl}`);
            reject(Object.assign(error, { cause }));
        });
    });
}

/**
 * Apply a partial setup to a live Monaco instance: register languages, define
 * themes, add extra libs. Idempotent at the Monaco level (re-registering a
 * language is a no-op aside from updating extension/alias metadata), and a
 * pack's `setup` runs once: a second run would register its providers twice.
 */
async function applySetup(monaco: MonacoNamespace, setup: MonacoSetup): Promise<void> {
    for (const lang of setup.languages ?? []) {
        monaco.languages.register({
            id: lang.id,
            extensions: lang.extensions,
            aliases: lang.aliases
        });
        if (lang.setup && !packsSetUp.has(lang)) {
            await lang.setup(monaco);
            packsSetUp.add(lang);
        }
    }

    for (const theme of setup.themes ?? []) {
        monaco.editor.defineTheme(theme.name, theme.data);
    }

    if (setup.extraLibs?.length) {
        // Monaco 0.55 exposes `monaco.typescript`; older versions use `monaco.languages.typescript`.
        const ts: any = (monaco as any).typescript ?? (monaco as any).languages?.typescript;
        if (ts?.typescriptDefaults) {
            for (const lib of setup.extraLibs) {
                ts.typescriptDefaults.addExtraLib(lib.content, lib.filePath);
            }
        }
    }
}

/**
 * Lazy-load Monaco using the configured strategy. Idempotent; after a failure,
 * the next call tries again.
 */
export async function loadMonaco(): Promise<typeof Monaco> {
    if (monacoInstance) return monacoInstance;
    if (loadingPromise) return loadingPromise;

    loadingPromise = (async () => {
        let monaco: typeof Monaco;
        switch (loaderConfig.strategy) {
            case 'prebundled':
                if (!loaderConfig.basePath) {
                    throw new Error('[@sigx/monaco-editor] prebundled strategy requires basePath');
                }
                monaco = await loadFromPrebundled(loaderConfig.basePath, pendingSetup.languages);
                break;
            case 'cdn': {
                const version = loaderConfig.version ?? MONACO_VERSION;
                monaco = await loadFromCdn(version, loaderConfig.cdnUrl);
                break;
            }
            default:
                throw new Error(`[@sigx/monaco-editor] unknown strategy: ${(loaderConfig as any).strategy}`);
        }

        await applySetup(monaco, pendingSetup);
        monacoInstance = monaco;
        return monaco;
    })();
    loadingPromise.catch(() => {
        loadingPromise = null;
    });

    return loadingPromise;
}

export function isMonacoLoaded(): boolean {
    return monacoInstance !== null;
}

export function getMonaco(): typeof Monaco {
    if (!monacoInstance) {
        throw new Error('[@sigx/monaco-editor] Monaco not loaded. Call loadMonaco() first.');
    }
    return monacoInstance;
}

/**
 * Language packs registered through `configureMonaco()` so far, in
 * registration order. Internal: used by `languageForPath`.
 */
export function registeredLanguagePacks(): readonly LanguagePack[] {
    return pendingSetup.languages;
}

/** The loaded Monaco instance, or `null` before `loadMonaco()` has resolved. */
export function peekMonaco(): typeof Monaco | null {
    return monacoInstance;
}

export function getLoaderConfig(): MonacoLoaderConfig {
    return { ...loaderConfig };
}
