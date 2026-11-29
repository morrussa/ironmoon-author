local script = (arg and arg[0] or ""):gsub("\\", "/")
local root = script:match("^(.*)/tests/lua_storage_test%.lua$") or "."
package.path = root .. "/?.lua;" .. package.path
local json = require("backend.json")
local storage = require("backend.storage")
local ffi = require("ffi")
local windows = ffi.os == "Windows"
local count, files = 0, {}

local function wide(text)
    local size = ffi.C.MultiByteToWideChar(65001, 8, text, #text, nil, 0)
    assert(size > 0)
    local out = ffi.new("unsigned short[?]", size + 1)
    assert(ffi.C.MultiByteToWideChar(65001, 8, text, #text, out, size) == size)
    return out
end

local function utf8(text)
    local size = ffi.C.WideCharToMultiByte(65001, 0, text, -1, nil, 0, nil, nil)
    local out = ffi.new("char[?]", size)
    assert(ffi.C.WideCharToMultiByte(65001, 0, text, -1, out, size, nil, nil) > 0)
    return ffi.string(out)
end

local function from_ansi(text)
    if not windows then return text end
    local size = ffi.C.MultiByteToWideChar(0, 0, text, #text, nil, 0)
    local out = ffi.new("unsigned short[?]", size + 1)
    ffi.C.MultiByteToWideChar(0, 0, text, #text, out, size)
    return utf8(out)
end

local function native(text)
    return storage.native_path(text)
end

local temporary, executable
if windows then
    ffi.cdef[[
        unsigned long GetTempPathW(unsigned long, unsigned short*);
        unsigned int GetTempFileNameW(const unsigned short*, const unsigned short*, unsigned int, unsigned short*);
        int CreateDirectoryW(const unsigned short*, void*);
        int RemoveDirectoryW(const unsigned short*);
        unsigned long GetModuleFileNameW(void*, unsigned short*, unsigned long);
        unsigned long GetFullPathNameW(const unsigned short*, unsigned long, unsigned short*, unsigned short**);
        int SetEnvironmentVariableW(const unsigned short*, const unsigned short*);
        int QueryPerformanceCounter(int64_t*);
        int QueryPerformanceFrequency(int64_t*);
    ]]
    local base, name, full = ffi.new("unsigned short[32768]"), ffi.new("unsigned short[32768]"), ffi.new("unsigned short[32768]")
    assert(ffi.C.GetTempPathW(32768, base) > 0)
    assert(ffi.C.GetTempFileNameW(base, wide("las"), 0, name) ~= 0)
    assert(ffi.C.DeleteFileW(name) ~= 0 and ffi.C.CreateDirectoryW(name, nil) ~= 0)
    temporary = utf8(name):gsub("\\", "/")
    assert(ffi.C.GetModuleFileNameW(nil, full, 32768) > 0)
    executable = utf8(full)
    assert(ffi.C.GetFullPathNameW(wide(from_ansi(root)), 32768, full, nil) > 0)
    root = utf8(full):gsub("\\", "/")
else
    ffi.cdef[[char* mkdtemp(char*); int rmdir(const char*);]]
    local template = (os.getenv("TMPDIR") or "/tmp") .. "/lua-storage-XXXXXX"
    local buffer = ffi.new("char[?]", #template + 1, template)
    assert(ffi.C.mkdtemp(buffer) ~= nil)
    temporary, executable = ffi.string(buffer), arg[-1] or "luajit"
end

local function fixture(name, text)
    local path = temporary .. "/" .. name
    files[#files + 1] = path
    if windows then
        local handle = ffi.C.CreateFileW(wide(path), 0x40000000, 0, nil, 2, 0x80, nil)
        assert(handle ~= ffi.cast("void*", -1))
        local wrote = ffi.new("unsigned long[1]")
        local ok = ffi.C.WriteFile(handle, text, #text, wrote, nil)
        ffi.C.CloseHandle(handle)
        assert(ok ~= 0 and wrote[0] == #text)
    else
        local file = assert(io.open(path, "wb")); assert(file:write(text)); assert(file:close())
    end
    return path
end

local function read(path)
    local file = assert(io.open(native(path), "rb"))
    local text = assert(file:read("*a")); file:close()
    return text
end

local function equal(a, b)
    assert(json.encode(a) == json.encode(b), "Values or JSON shapes differ")
end

local function rejected(fn, fragment)
    local ok, message = pcall(fn)
    assert(not ok, "Expected rejection")
    if fragment then assert(tostring(message):find(fragment, 1, true), tostring(message)) end
end

local function test(name, fn)
    fn()
    count = count + 1
    print("PASS " .. name)
end

local calls = 0
local function quote(value)
    if windows then
        assert(not value:find('[%%!"]'), "Test shell path needs escaping")
        return '"' .. native(value) .. '"'
    end
    return "'" .. value:gsub("'", "'\\''") .. "'"
end

local function cli(arguments, input)
    calls = calls + 1
    local request = fixture("request-" .. calls .. ".json", input or "")
    local output = fixture("output-" .. calls .. ".txt", "")
    local errors = fixture("stderr-" .. calls .. ".txt", "")
    local command = quote(executable) .. " " .. quote(root .. "/tools/author_storage.lua")
    local variables = {}
    for i, value in ipairs(arguments) do
        if windows then
            -- cmd expands its Unicode environment before launching the child,
            -- preserving even non-ACP argv (including not-yet-created paths).
            local name = "LUA_STORAGE_TEST_ARG_" .. calls .. "_" .. i
            assert(ffi.C.SetEnvironmentVariableW(wide(name), wide(value)) ~= 0)
            variables[#variables + 1] = name
            command = command .. ' "%' .. name .. '%"'
        else command = command .. " " .. quote(value) end
    end
    command = command .. " < " .. quote(request) .. " > " .. quote(output) .. " 2> " .. quote(errors)
    if windows then command = '"' .. command .. '"' end
    local status = os.execute(command)
    for _, name in ipairs(variables) do ffi.C.SetEnvironmentVariableW(wide(name), nil) end
    assert(read(errors) == "", read(errors))
    return read(output), status
end

local function request(value)
    local text, status = cli({"--request"}, type(value) == "string" and value or json.encode(value))
    return json.decode(text), status
end

local sample = json.decode([=[{
    "地图 🌙": "原句\n保持\t引号\"反斜杠\\\r\u0000123",
    "array": [null, false, [], {}, [1, 2, -0.25, 1e-308]],
    "object": {"0": 0, "end": true, "": null},
    "empty": [], "nothing": null, "negativeZero": -0,
    "emoji": "\ud83d\ude00", "maxExact": 9007199254740991
}]=])

local ok, failure = xpcall(function()
    test("native source round trip retains nulls, Unicode, controls and empty shapes", function()
        local text = storage.encode(sample)
        local prefix = "local null, array = ...\n"
        assert(text:sub(1, #prefix) == prefix)
        local value = storage.decode(text, "inline")
        equal(sample, value)
        assert(json.is_null(value.nothing) and json.is_array(value.empty))
        assert(not json.is_array(value.array[4]) and json.is_array(value.array[3]))
        assert(1 / value.negativeZero == -math.huge)
        for _, item in ipairs({json.null, json.array(), {}, false, true, 0, "", "文字😀"}) do
            equal(item, storage.decode(storage.encode(item)))
        end
    end)

    test("deterministic keys and bounded numeric-array rows", function()
        assert(storage.encode({b = 2, a = 1}) == storage.encode({a = 1, b = 2}))
        assert(storage.encode(storage.decode(storage.encode(sample))) == storage.encode(sample))
        local values = json.array()
        for i = 1, 128 * 128 * 6 do values[i] = (i * 31) % 8192 end
        local text = storage.encode(values)
        local lines = 0
        for line in text:gmatch("[^\n]+") do assert(#line <= 100); lines = lines + 1 end
        assert(lines < #values / 2, "Numeric arrays should not have one line per tile")
        equal(values, storage.decode(text))
    end)

    test("Lua files reload via loadfile without JSON or scalar formatting", function()
        local path = fixture("native.lua", storage.encode(sample))
        equal(sample, assert(loadfile(native(path), "t"))(json.null, json.array))
        local original_loadfile, original_decode, original_encode, original_format = loadfile, json.decode, json.encode, string.format
        local loads, first, second = 0
        loadfile = function(name, mode)
            assert(mode == "t"); loads = loads + 1
            return original_loadfile(name, mode)
        end
        json.decode = function() error("Lua must not pass through JSON decoding") end
        json.encode = function() error("Load validation must not serialize JSON") end
        string.format = function() error("Load validation must not format scalars") end
        local loaded, err = pcall(function()
            first = storage.load(path)
            fixture("native.lua", "local null, array = ...; return array {null, 42}")
            second = storage.load(path)
            assert(loads == 2)
        end)
        loadfile, json.decode, json.encode, string.format = original_loadfile, original_decode, original_encode, original_format
        assert(loaded, err)
        equal(sample, first); equal(json.array({json.null, 42}), second)
    end)

    test("legacy JSON and project manifest imports preserve all shapes", function()
        local encoded = json.encode(sample)
        equal(sample, storage.load(fixture("legacy.json", "\239\187\191" .. encoded)))
        equal(sample, storage.load(fixture("project.rpgreactor", encoded)))
        equal(sample, storage.decode(encoded, "data.json"))
        equal(sample, storage.decode(encoded, "project.rpgreactor"))
        rejected(function() storage.load(fixture("ambiguous.txt", encoded)) end, "extension")
        rejected(function() storage.load(fixture("not-lua.lua", encoded)) end)
    end)

    test("serializer explicitly rejects unsupported values, sparse arrays and cycles", function()
        local cycle = {}; cycle.self = cycle
        local cases = {function() end, coroutine.create(function() end), ffi.new("int", 3), cycle,
            {[2] = true}, {[1] = 2, text = 3}, {[0] = true}, {[1.5] = true}, {[true] = 1},
            json.array({[2] = 3}), json.array({name = 1}), setmetatable({}, {}),
            setmetatable({bad = true}, getmetatable(json.null)), "\255", {["\255"] = "bad"},
            0 / 0, math.huge, -math.huge, 9007199254740992}
        for _, value in ipairs(cases) do rejected(function() storage.encode(value) end) end
        rejected(function() storage.encode(nil) end, "nil")
        local shared = {text = "shared by value"}
        equal({a = shared, b = shared}, storage.decode(storage.encode({a = shared, b = shared})))
        local nested = {}; local at = nested
        for i = 1, 130 do at.child = {}; at = at.child end
        rejected(function() storage.encode(nested) end, "nesting")
    end)

    test("native loading rejects bad data, extra returns and binary chunks", function()
        for i, text in ipairs({"return function() end", "return nil", "return",
            "return {}, {}", "return {[2]=3}", "local a={}; a.self=a; return a", "return 0/0",
            "return require('game')", "return {", string.dump(function() return {} end)}) do
            rejected(function() storage.decode(text) end)
            rejected(function() storage.load(fixture("invalid-" .. i .. ".lua", text)) end)
        end
        equal(sample, storage.decode("\239\187\191" .. storage.encode(sample)))
    end)

    test("UTF-8 Chinese and emoji filenames load through native LuaJIT", function()
        equal(sample, storage.load(fixture("中文作者.lua", storage.encode(sample))))
        local path = fixture("作者🌙.lua", storage.encode(sample))
        equal(sample, storage.load(path))
        equal(sample, assert(loadfile(storage.native_path(path), "t"))(json.null, json.array))
        equal(sample, storage.load(fixture("导入🌙.json", json.encode(sample))))
    end)

    test("exists inspects Unicode paths and directories without loading content", function()
        assert(storage.exists(fixture("存在🌙.lua", "not valid Lua")))
        assert(storage.exists(fixture("空文件.json", "")))
        assert(storage.exists(temporary))
        assert(not storage.exists(temporary .. "/不存在🌙.lua"))
        assert(not storage.exists(temporary .. "/missing-parent/no.lua"))
        rejected(function() storage.exists("bad\0.lua") end)
        rejected(function() storage.exists("\255.lua") end)
    end)

    test("JSON CLI supports encode, read and keyed read_many including Unicode paths", function()
        local response, status = request({method = "encode", value = sample})
        assert(status == 0 and response.ok)
        equal(sample, storage.decode(response.text))
        local lua_path = fixture("CLI🌙.lua", response.text)
        local legacy = fixture("CLI旧.json", json.encode({empty = json.array(), nothing = json.null}))
        response, status = request({method = "read", path = lua_path})
        assert(status == 0 and response.ok); equal(sample, response.value)
        response, status = request({method = "read_many", paths = json.array({lua_path, legacy})})
        assert(status == 0 and response.ok)
        equal(sample, response.values[lua_path]); equal(storage.load(legacy), response.values[legacy])
        response = request({method = "read_many", paths = json.array()})
        assert(response.ok and json.encode(response.values) == "{}")
        for _, value in ipairs({false, json.null}) do
            response = request({method = "read", path = fixture("scalar.lua", storage.encode(value))})
            assert(response.ok); equal(value, response.value)
        end
    end)

    test("CLI errors are JSON and do not stop a persistent JSON-lines session", function()
        for _, input in ipairs({"{broken", "[]", "null", '{"method":"encode"}',
            '{"method":"missing"}', '{"method":"read","path":"relative.lua"}',
            '{"method":"read_many","paths":{}}',
            json.encode({method = "read", path = temporary .. "/missing.lua"}),
            json.encode({method = "read", path = temporary .. "/不存在🌙.lua"}),
            json.encode({method = "read", path = fixture("错误.lua", "return {")})}) do
            local response, status = request(input)
            assert(status ~= 0 and response.ok == false and type(response.error) == "string")
            assert(response.error ~= "Cannot encode author storage response", response.error)
        end
        local output, status = cli({"--serve"}, '{"method":"encode","value":[]}\n{bad}\n\n{"method":"encode","value":false}\n')
        assert(status == 0)
        local responses = {}
        for line in output:gmatch("[^\r\n]+") do responses[#responses + 1] = json.decode(line) end
        assert(#responses == 3 and responses[1].ok and not responses[2].ok and responses[3].ok)
        equal(json.array(), storage.decode(responses[1].text))
        assert(storage.decode(responses[3].text) == false)
    end)

    test("explicit migration preserves source and never overwrites existing output", function()
        local original = json.encode(sample)
        local source = fixture("迁移源😀.json", original)
        local destination = temporary .. "/迁移目标🌙.lua"; files[#files + 1] = destination
        local output, status = cli({"--convert", source, destination})
        assert(status == 0 and json.decode(output).ok)
        equal(sample, storage.load(destination)); assert(read(source) == original)
        local before = read(destination)
        output, status = cli({"--convert", source, destination})
        assert(status ~= 0 and not json.decode(output).ok)
        assert(read(destination) == before and read(source) == original)
        local invalid = fixture("invalid.json", '{"oops":}')
        rejected(function() storage.convert(invalid, destination) end)
        assert(read(destination) == before and read(invalid) == '{"oops":}')
        rejected(function() storage.convert(source, source) end)
        assert(read(source) == original)
        local absent = temporary .. "/not-created.lua"; files[#files + 1] = absent
        rejected(function() storage.convert(invalid, absent) end)
        assert(io.open(native(absent), "rb") == nil)
        local empty = fixture("empty.lua", "")
        rejected(function() storage.convert(source, empty) end)
        assert(read(empty) == "")
    end)

    if arg[1] == "--benchmark" then
        local data = {maps = json.array()}
        for map = 1, 8 do
            local cells = json.array()
            for i = 1, 128 * 128 do cells[i] = (i * 31 + map) % 8192 end
            data.maps[map] = {name = "地图" .. map .. "🌙", width = 128, height = 128, cells = cells,
                events = json.array({json.null, {text = "保留原句\n和 Unicode", options = json.array()}})}
        end
        local json_text, lua_text = json.encode(data), storage.encode(data)
        local legacy = fixture("benchmark.json", json_text)
        local source = fixture("benchmark.lua", lua_text)
        equal(data, storage.load(legacy)); equal(data, storage.load(source))
        local clock = os.clock
        if windows then
            local ticks, frequency = ffi.new("int64_t[1]"), ffi.new("int64_t[1]")
            assert(ffi.C.QueryPerformanceFrequency(frequency) ~= 0)
            local hz = tonumber(frequency[0])
            clock = function()
                assert(ffi.C.QueryPerformanceCounter(ticks) ~= 0)
                return tonumber(ticks[0]) / hz
            end
        end
        local function measure(path)
            collectgarbage("collect")
            local start = clock()
            local value = storage.load(path)
            local elapsed = (clock() - start) * 1000
            assert(#value.maps == 8 and #value.maps[8].cells == 128 * 128)
            return elapsed
        end
        -- Both paths are warmed equally. Every measured Lua call still invokes
        -- loadfile, compiles source, runs it, and validates the entire result.
        for i = 1, 3 do measure(legacy); measure(source) end
        local json_ms, lua_ms = {}, {}
        for i = 1, 9 do
            if i % 2 == 1 then json_ms[i] = measure(legacy); lua_ms[i] = measure(source)
            else lua_ms[i] = measure(source); json_ms[i] = measure(legacy) end
        end
        table.sort(json_ms); table.sort(lua_ms)
        print(string.format("BENCHMARK 8x128x128 cells, 9 rounds, warm filesystem cache, GC before each sample"))
        print(string.format("BENCHMARK JSON %d bytes: storage.load median %.3f ms (%.3f..%.3f)",
            #json_text, json_ms[5], json_ms[1], json_ms[9]))
        print(string.format("BENCHMARK Lua %d bytes: storage.load + validation median %.3f ms (%.3f..%.3f); %.2fx faster",
            #lua_text, lua_ms[5], lua_ms[1], lua_ms[9], json_ms[5] / lua_ms[5]))
    end
end, debug.traceback)

for _, path in ipairs(files) do
    if windows then ffi.C.DeleteFileW(wide(path)) else os.remove(path) end
end
if windows then ffi.C.RemoveDirectoryW(wide(temporary)) else ffi.C.rmdir(temporary) end
if not ok then io.stderr:write(tostring(failure), "\n"); os.exit(1) end
print("LUA STORAGE PASS: " .. count)
