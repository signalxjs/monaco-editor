# Changelog

Notable changes to `@sigx/monaco-editor`. Versions before 0.10.0 are described in the [GitHub releases](https://github.com/signalxjs/monaco-editor/releases).

## [Unreleased]

## [0.11.1]

### Fixed

- After Monaco fails to load, the next editor tries again ([#106](https://github.com/signalxjs/monaco-editor/issues/106)). It used to fail until the page was reloaded, both with the prebundled files and from the CDN.
- `loadMonaco()` rejects with an error that names the address when a file from the CDN fails. It used to reject with a bare event.

## [0.11.0]

### Added

- `semanticValidation: false` for `createEditor`, `createDiffEditor`, `<MonacoEditor>` and `<MonacoDiffEditor>` leaves type errors out of one `tsx` or `jsx` editor. Syntax errors still show.

### Fixed

- **`tsx` and `jsx` editors show type and syntax errors** ([#103](https://github.com/signalxjs/monaco-editor/issues/103)), as `typescript` and `javascript` editors do, and with the same `diagnosticsOptions`. Before, the first such editor on a page showed none, and later ones could show errors that stayed after the code was fixed.

  Your `tsx` editors may show new red lines, also about imports whose types the editor doesn't have ("Cannot find module"). Add the types with `configureMonaco({ extraLibs })`, or set `semanticValidation: false`.

## [0.10.0]

### Changed

- **Monaco 0.58.0** (was 0.55.1), in the prebundled files and as the default of the CDN strategy. A `version` or `cdnUrl` you set yourself still wins. See [Monaco's changelog](https://github.com/microsoft/monaco-editor/blob/main/CHANGELOG.md) for 0.56 to 0.58.
- Markdown in hovers and suggestions no longer loads remote images. Allow the origins you need with `monacoOptions={{ markdownImages: { allowedOrigins: [...] } }}`.
- **Shiki 4** (was 3) for `@sigx/monaco-editor/shiki`. If your app installs `shiki` or `@shikijs/*` itself, update them to 4.
- An editor now disposes the text model it made. A model you took from `editor.getModel()` stops working when its editor is disposed, unless another editor shows it. A model you passed in or set yourself is left alone.

### Fixed

- Unmounting `<MonacoEditor>` and mounting it again with the same TypeScript code no longer shows a false "Cannot redeclare block-scoped variable" error.
- `<MonacoEditor>` no longer leaves an editor behind when it unmounts while Monaco is still loading.
- With the prebundled files on another origin than the page, the TypeScript, CSS, HTML and JSON workers now start. Before, the browser refused them.

[Unreleased]: https://github.com/signalxjs/monaco-editor/compare/v0.11.1...HEAD
[0.11.1]: https://github.com/signalxjs/monaco-editor/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/signalxjs/monaco-editor/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/signalxjs/monaco-editor/compare/v0.9.0...v0.10.0
