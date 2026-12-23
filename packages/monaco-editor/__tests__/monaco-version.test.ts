// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { configureMonacoLoader, loadMonaco } from '../src/loader';
import { monacoPrebundledPlugin } from '../src/vite-plugin';

const root = join(process.cwd(), 'packages', 'monaco-editor');
const versionIn = (path: string): string => JSON.parse(readFileSync(join(root, path), 'utf-8')).version;

/** What the package ships in `public/monaco-bundle`. */
const bundled = versionIn('public/monaco-bundle/manifest.json');

describe('CDN strategy default version', () => {
    it('matches both the shipped bundle and the installed monaco-editor', () => {
        expect(versionIn('node_modules/monaco-editor/package.json')).toBe(bundled);
    });

    it('is what the loader fetches', async () => {
        const scripts: string[] = [];
        const append = vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
            if (node instanceof HTMLScriptElement) scripts.push(node.src);
            return node;
        });
        configureMonacoLoader({ strategy: 'cdn' });
        void loadMonaco();
        await vi.waitFor(() => expect(scripts).toHaveLength(1));
        append.mockRestore();

        expect(scripts[0]).toBe(`https://unpkg.com/monaco-editor@${bundled}/min/vs/loader.js`);
    });

    it('is what the Vite plugin injects', () => {
        const transform = monacoPrebundledPlugin({ strategy: 'cdn' }).transformIndexHtml as (html: string) => string;

        expect(transform('<head></head>')).toContain(`"version":"${bundled}"`);
    });
});
