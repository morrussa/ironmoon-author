# Lua author storage

`backend/storage.lua` belongs to the editor and depends only on LuaJIT and the
editor's `backend/json.lua` (copied from Rebuilder's strict JSON implementation,
with its UTF-8 checker exposed for reuse without JSON serialization).
It does not import a game module. The frontend and existing author files are not
changed by this module.

## File and API contract

Generated UTF-8 source has this form:

```lua
local null, array = ...
return {
    ["events"] = array {null, {["name"] = "原句"}},
    ["emptyArray"] = array {},
    ["emptyObject"] = {},
}
```

- `storage.load(path)` uses LuaJIT `loadfile(path, "t")` for `.lua`, invokes the
  chunk with `json.null, json.array`, and validates the returned data. Every call
  reloads source; there is no author `require` cache or bytecode.
- `storage.decode(text, name?)` compiles Lua text with LuaJIT; the default name is
  `author.lua`. Names ending in `.json`, or the basename `project.rpgreactor`,
  explicitly select legacy JSON decoding. `load` accepts only those file types.
- `storage.encode(value)` returns deterministic native Lua source with sorted
  string object keys, LF endings, four-space indentation, and compact array rows
  of up to 16 values (target width 100). It does not embed JSON.
- `storage.convert(source, destination)` imports legacy JSON into a new `.lua`
  file. It compiles and validates output before exclusive creation. Existing
  targets, including empty files, are never overwritten; the source is preserved.
- `storage.exists(path)` checks file/directory existence without loading content.
  Missing paths return false; permission and other inspection errors raise.
- `storage.utf8_args(arg)` copies the CLI argument table, recovering positive
  arguments from UTF-16 on Windows (use the actual process `arg` table).
  `storage.native_path(utf8Path)` returns a lossless path for LuaJIT's narrow file
  APIs, including a game root used in `package.path`. Keep UTF-8 paths in IPC and
  pass native paths only to those APIs. Both are identity operations off Windows.

Data supports UTF-8 strings, booleans, finite numbers, `json.null`, string-keyed
objects, and dense arrays. Use `json.array {}` to distinguish empty arrays from
objects; nonempty dense numeric tables also represent arrays. Integer values
must fit the strict JSON transport's exact range, ±9007199254740991. Unsupported
types, nil values, holes, mixed keys, arbitrary metatables, cycles, and nesting
beyond 128 are errors. Shared tables are saved by value, not by identity.

Author chunks must return exactly one data value and receive an empty global
environment plus the two constructors. They remain trusted local Lua source;
this is not a security sandbox. Hand-written game modules stay outside author
data, and the editor does not parse or rewrite their functions.

Paths passed to the API/JSON transport are UTF-8. On Windows, legacy reads and
exclusive writes use wide Win32 APIs. Native `loadfile` uses a lossless system
code-page path or an existing NTFS short filename. If a name is unrepresentable
and short filenames are unavailable, loading fails explicitly; it never opens
a substituted filename. The LuaJIT executable must itself be able to open the
CLI script path. CLI conversion arguments are recovered from UTF-16 argv.

## CLI

Run `luajit <editorRoot>/tools/author_storage.lua --request` from any directory,
with one JSON request on stdin and one JSON response on stdout:

| Request | Success response |
| --- | --- |
| `{"method":"read","path":"<absolute path>"}` | `{"ok":true,"value":...}` |
| `{"method":"encode","value":...}` | `{"ok":true,"text":"<Lua source>"}` |
| `{"method":"encode_many","values":[...]}` | `{"ok":true,"texts":["<Lua source>",...]}` |
| `{"method":"read_many","paths":["<absolute path>"]}` | `{"ok":true,"values":{"<absolute path>":...}}` |

Errors return `{"ok":false,"error":"..."}`; one-shot requests exit 1. A failed
`read_many` returns no partial results. `--serve` accepts the same requests as
JSON lines, ignores blank lines, and continues after individual errors.
JSON requests retain the copied parser's 32 MiB limit.

The desktop `IronmoonAuthorFiles` adapter uses one worker-owned `--serve`
process per editor runtime. Project/database/map loading uses asynchronous
reads, and ordinary saves pre-encode dirty maps and reference records before
entering the existing atomic transaction. Small metadata writes and legacy
synchronous callers reuse that process; the file transaction itself remains
synchronous. A callback on the blocked renderer is never needed to complete it.
Source-byte comparisons reject changes made while asynchronous reads or save
preparation are in flight. This is process reuse and bounded batching, not
a second Lua parser or a second persistence model.

`--convert <source-json> <destination-lua>` is an explicit copy migration, not a
save API. Success returns `{"ok":true,"path":"..."}`; failure exits 1. Parent
directories must exist. There is no implicit migration, deletion, or frontend
integration.

Run `luajit tests/lua_storage_test.lua` from the editor root. Tests use isolated
temporary files, real `loadfile`, and CLI subprocesses.

Add `--benchmark` to measure both complete `storage.load` paths with the same
8×128×128 tile data, including Lua compilation, execution and validation. It
reports nine-round medians after equal warmup, with GC before each sample.
