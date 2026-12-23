// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { component, render, signal } from 'sigx';
import { MonacoEditor, createEditor, loadMonaco } from '../src/index';
import { fakeMonaco, type FakeStandaloneEditor } from './fake-monaco';

const monaco = fakeMonaco();

beforeAll(async () => {
    // Monaco is "already on the page" and its stylesheet link already exists.
    const link = document.createElement('link');
    link.setAttribute('data-monaco-prebundled', 'true');
    document.head.appendChild(link);
    (window as any).monaco = monaco;
    await loadMonaco();
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('createEditor', () => {
    it('disposes its model with the editor', async () => {
        const editor = await createEditor({
            container: document.createElement('div'),
            value: 'const a = 1;'
        }) as unknown as FakeStandaloneEditor;
        const model = editor.getModel();
        expect(model.disposed).toBe(false);

        editor.dispose();
        expect(model.disposed).toBe(true);
    });

    it('leaves a model the caller passed in alone', async () => {
        const mine = monaco.editor.createModel('mine', 'plaintext', 'file:///mine');
        const before = monaco.models.length;
        const editor = await createEditor({
            container: document.createElement('div'),
            value: 'ignored',
            monacoOptions: { model: mine as any }
        }) as unknown as FakeStandaloneEditor;
        expect(editor.getModel()).toBe(mine);
        // No unused second model for `value`.
        expect(monaco.models).toHaveLength(before);

        editor.dispose();
        expect(mine.disposed).toBe(false);
    });

    it('disposes its own model, not one set later', async () => {
        const mine = monaco.editor.createModel('mine', 'plaintext', 'file:///mine-2');
        const editor = await createEditor({
            container: document.createElement('div'),
            value: 'a'
        }) as unknown as FakeStandaloneEditor;
        const own = editor.getModel();
        editor.setModel(mine);

        editor.dispose();
        expect(own.disposed).toBe(true);
        expect(mine.disposed).toBe(false);
    });

    it('keeps its model while another editor shows it', async () => {
        const first = await createEditor({
            container: document.createElement('div'),
            value: 'shared'
        }) as unknown as FakeStandaloneEditor;
        const shared = first.getModel();
        monaco.editor.create(document.createElement('div'), { model: shared });

        first.dispose();
        expect(shared.disposed).toBe(false);
    });

    it('disposes its model when the editor cannot be created', async () => {
        const create = monaco.editor.create;
        monaco.editor.create = () => { throw new Error('boom'); };
        try {
            await expect(createEditor({ container: document.createElement('div'), value: 'a' })).rejects.toThrow('boom');
        } finally {
            monaco.editor.create = create;
        }
        expect(monaco.models[monaco.models.length - 1]!.disposed).toBe(true);
    });
});

describe('<MonacoEditor>', () => {
    function mount(ready = vi.fn()) {
        const state = signal({ show: true });
        const App = component(() => () => (state.show
            ? <MonacoEditor value="const a = 1;" onReady={ready} />
            : <span />));
        render(<App />, document.createElement('div'));
        return { state, ready };
    }

    it('leaves no model behind when it is mounted again', async () => {
        const before = monaco.models.length;
        const { state } = mount();
        await flush();
        state.show = false;
        await flush();
        state.show = true;
        await flush();

        const made = monaco.models.slice(before);
        expect(made).toHaveLength(2);
        expect(made.map((m) => m.disposed)).toEqual([true, false]);
    });

    it('disposes an editor that is created after the unmount', async () => {
        const before = monaco.editors.length;
        const { state, ready } = mount();
        // createEditor is still waiting for Monaco here.
        state.show = false;
        await flush();

        const made = monaco.editors.slice(before);
        expect(made.every((e) => e.disposed && e.getModel().disposed)).toBe(true);
        expect(made).toHaveLength(1);
        expect(ready).not.toHaveBeenCalled();
    });
});
