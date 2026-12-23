# Changelog

Notable changes to `@sigx/monaco-editor`. Versions before 0.10.0 are described in the [GitHub releases](https://github.com/signalxjs/monaco-editor/releases).

## [Unreleased]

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

[Unreleased]: https://github.com/signalxjs/monaco-editor/compare/v0.10.0...HEAD
[0.10.0]: https://github.com/signalxjs/monaco-editor/compare/v0.9.0...v0.10.0
