-- Native Lua author data. JSON remains an import/IPC format, never a Lua payload.
local json = require("backend.json")
local M = {}
local ffi = require("ffi")
local windows = ffi.os == "Windows"

if windows then
    ffi.cdef[[
        int MultiByteToWideChar(unsigned int, unsigned long, const char*, int, unsigned short*, int);
        int WideCharToMultiByte(unsigned int, unsigned long, const unsigned short*, int, char*, int, const char*, int*);
        unsigned int GetACP(void);
        unsigned long GetShortPathNameW(const unsigned short*, unsigned short*, unsigned long);
        unsigned long GetFileAttributesW(const unsigned short*);
        unsigned long GetLastError(void);
        void* CreateFileW(const unsigned short*, unsigned long, unsigned long, void*, unsigned long, unsigned long, void*);
        int ReadFile(void*, void*, unsigned long, unsigned long*, void*);
        int WriteFile(void*, const void*, unsigned long, unsigned long*, void*);
        int CloseHandle(void*);
        int DeleteFileW(const unsigned short*);
        const unsigned short* GetCommandLineW(void);
        unsigned short** CommandLineToArgvW(const unsigned short*, int*);
        void* LocalFree(void*);
    ]]
else
    ffi.cdef[[
        int open(const char*, int, ...);
        intptr_t write(int, const void*, size_t);
        int close(int);
        int unlink(const char*);
        int access(const char*, int);
    ]]
end

local function check_path(path)
    assert(type(path) == "string" and #path > 0 and not path:find("\0", 1, true), "Expected a nonempty path without NUL")
    json.validate_utf8(path)
end

local function path_kind(path)
    check_path(path)
    local lower = path:gsub("\\", "/"):lower()
    if lower:sub(-4) == ".lua" then return "lua" end
    if lower:sub(-5) == ".json" then return "json" end
    if lower:match("([^/]+)$") == "project.rpgreactor" then return "json" end
    error("Unsupported author file extension: " .. path, 0)
end

local function wide(path)
    local count = ffi.C.MultiByteToWideChar(65001, 8, path, #path, nil, 0)
    assert(count > 0, "Invalid UTF-8 path")
    local out = ffi.new("unsigned short[?]", count + 1)
    assert(ffi.C.MultiByteToWideChar(65001, 8, path, #path, out, count) == count, "Cannot convert UTF-8 path")
    return out
end

local function ansi(value)
    local used = ffi.new("int[1]")
    local utf8_acp = ffi.C.GetACP() == 65001
    local flags, fallback = utf8_acp and 0 or 1024, nil
    if not utf8_acp then fallback = used end
    local count = ffi.C.WideCharToMultiByte(0, flags, value, -1, nil, 0, nil, fallback)
    if count == 0 or used[0] ~= 0 then return nil end
    local out = ffi.new("char[?]", count)
    if ffi.C.WideCharToMultiByte(0, flags, value, -1, out, count, nil, fallback) == 0 or used[0] ~= 0 then return nil end
    return ffi.string(out)
end

function M.native_path(path)
    check_path(path)
    if not windows then return path end
    local unicode = wide(path)
    local native = ansi(unicode)
    if native then return native end
    -- LuaJIT uses narrow CRT fopen. An existing NTFS alias keeps loadfile native
    -- for names (e.g. emoji) outside the system code page.
    local count = ffi.C.GetShortPathNameW(unicode, nil, 0)
    if count > 0 then
        local short = ffi.new("unsigned short[?]", count)
        if ffi.C.GetShortPathNameW(unicode, short, count) > 0 then native = ansi(short) end
    end
    assert(native, "LuaJIT loadfile cannot address this Windows path; no usable short filename: " .. path)
    return native
end

function M.exists(path)
    check_path(path)
    if windows then
        if ffi.C.GetFileAttributesW(wide(path)) ~= 0xffffffff then return true end
        local code = tonumber(ffi.C.GetLastError())
        if code == 2 or code == 3 then return false end
        error("Cannot inspect author path (Windows " .. code .. "): " .. path, 0)
    end
    if ffi.C.access(path, 0) == 0 then return true end
    local code = ffi.errno()
    if code == 2 or code == 20 then return false end
    error("Cannot inspect author path (errno " .. code .. "): " .. path, 0)
end

function M.utf8_args(arguments)
    local result = {}
    for key, value in pairs(arguments) do result[key] = value end
    if not windows then return result end
    local shell = ffi.load("shell32")
    local count = ffi.new("int[1]")
    local argv = shell.CommandLineToArgvW(ffi.C.GetCommandLineW(), count)
    assert(argv ~= nil, "Cannot read Windows command line")
    for i = 1, #arguments do
        local value = argv[count[0] - #arguments + i - 1]
        local size = ffi.C.WideCharToMultiByte(65001, 0, value, -1, nil, 0, nil, nil)
        local bytes = ffi.new("char[?]", size)
        ffi.C.WideCharToMultiByte(65001, 0, value, -1, bytes, size, nil, nil)
        result[i] = ffi.string(bytes)
    end
    ffi.C.LocalFree(argv)
    return result
end

local function read_text(path)
    if not windows then
        local file, err = io.open(path, "rb")
        assert(file, err)
        local text, read_error = file:read("*a")
        file:close()
        assert(text, read_error)
        return text
    end
    local handle = ffi.C.CreateFileW(wide(path), 0x80000000, 7, nil, 3, 0x80, nil)
    assert(handle ~= ffi.cast("void*", -1), "Cannot read author file (Windows " .. tonumber(ffi.C.GetLastError()) .. "): " .. path)
    local buffer, count, chunks = ffi.new("char[65536]"), ffi.new("unsigned long[1]"), {}
    while true do
        local ok = ffi.C.ReadFile(handle, buffer, 65536, count, nil)
        if ok == 0 then
            local code = tonumber(ffi.C.GetLastError())
            ffi.C.CloseHandle(handle)
            error("Cannot read author file (Windows " .. code .. "): " .. path, 0)
        end
        if count[0] == 0 then break end
        chunks[#chunks + 1] = ffi.string(buffer, count[0])
    end
    ffi.C.CloseHandle(handle)
    return table.concat(chunks)
end

local function validate_scalar(item)
    local kind = type(item)
    if kind == "number" then
        assert(item == item and math.abs(item) < math.huge, "Author numbers must be finite")
        assert(item % 1 ~= 0 or math.abs(item) <= 9007199254740991, "Author integer exceeds exact JSON transport range")
    elseif kind == "string" then
        json.validate_utf8(item)
    elseif kind == "table" then
        if not json.is_null(item) then return false end
        assert(next(item) == nil, "Author null must not contain fields")
    else
        assert(kind == "boolean", "Unsupported author value: " .. kind)
    end
    return true
end

local function scalar_source(item)
    if json.is_null(item) then return "null" end
    local kind = type(item)
    if kind == "string" then
        return '"' .. item:gsub('[%z\1-\31\127\\"]', function(c)
            if c == '"' then return '\\"' elseif c == "\\" then return "\\\\" end
            if c == "\n" then return "\\n" elseif c == "\r" then return "\\r" elseif c == "\t" then return "\\t" end
            return string.format("\\%03d", c:byte())
        end) .. '"'
    elseif kind == "boolean" then return tostring(item)
    else return string.format("%.17g", item) end
end

local function shape(item, depth, active, render)
    assert(depth <= 128, "Author data nesting is too deep")
    if validate_scalar(item) then return true end
    assert(not active[item], "Author data contains a cycle")
    assert(getmetatable(item) == nil or json.is_array(item), "Unsupported author table metatable")
    local count, highest, numeric = 0, 0, true
    for key in pairs(item) do
        count = count + 1
        if type(key) ~= "number" or key % 1 ~= 0 or key < 1 then numeric = false
        else highest = math.max(highest, key) end
    end
    local array = json.is_array(item) or numeric and count > 0
    local keys
    if array then
        assert(numeric and highest == count, "Author array has holes or object keys")
    else
        keys = {}
        for key in pairs(item) do
            assert(type(key) == "string", "Author object keys must be strings")
            json.validate_utf8(key)
            keys[#keys + 1] = key
        end
        if render then table.sort(keys) end
    end
    active[item] = true
    return nil, array, array and count or keys
end

local function validate(item, depth, active)
    local leaf, array, entries = shape(item, depth, active)
    if leaf then return end
    if array then
        for i = 1, entries do validate(item[i], depth + 1, active) end
    else
        for _, key in ipairs(entries) do validate(item[key], depth + 1, active) end
    end
    active[item] = nil
end

function M.encode(value)
    local active = {}
    local function encode(item, depth)
        local leaf, array, entries = shape(item, depth, active, true)
        if leaf then return scalar_source(item) end
        local indent, child_indent = string.rep("    ", depth), string.rep("    ", depth + 1)
        local out, opening = {}, array and "array {" or "{"
        if array then
            local row, width = {}, #child_indent
            local function flush()
                if #row > 0 then out[#out + 1] = child_indent .. table.concat(row, ", ") .. ","; row, width = {}, #child_indent end
            end
            for i = 1, entries do
                local text = encode(item[i], depth + 1)
                if text:find("\n", 1, true) then
                    flush()
                    out[#out + 1] = child_indent .. text .. ","
                else
                    if #row == 16 or width + #text + 2 > 100 then flush() end
                    row[#row + 1], width = text, width + #text + 2
                end
            end
            flush()
        else
            for _, key in ipairs(entries) do
                out[#out + 1] = child_indent .. "[" .. scalar_source(key) .. "] = " .. encode(item[key], depth + 1) .. ","
            end
        end
        active[item] = nil
        if #out == 0 then return opening .. "}" end
        return opening .. "\n" .. table.concat(out, "\n") .. "\n" .. indent .. "}"
    end
    return "local null, array = ...\nreturn " .. encode(value, 0) .. "\n"
end

local function diagnostic(err, name)
    -- Native Windows chunk names use the local code page. Replace that prefix
    -- before returning UTF-8 diagnostics over JSON.
    local message = tostring(err)
    return name .. (message:match("^.-(:%d+:.*)$") or ": " .. message)
end

local function execute(chunk, name)
    -- Only the two data constructors are supplied. This is not a security
    -- sandbox: author Lua remains trusted local source, not downloaded code.
    setfenv(chunk, {})
    local function single(...)
        assert(select("#", ...) == 1, "Author source must return exactly one value")
        return ...
    end
    local ok, value = pcall(function() return single(chunk(json.null, json.array)) end)
    if not ok then error(diagnostic(value, name), 0) end
    validate(value, 0, {})
    return value
end

function M.decode(text, name)
    assert(type(text) == "string", "Author source must be text")
    name = name or "author.lua"
    assert(type(name) == "string" and not name:find("\0", 1, true), "Expected a source name without NUL")
    json.validate_utf8(name)
    local lower = name:gsub("\\", "/"):lower()
    if lower:sub(-5) == ".json" or lower:match("([^/]+)$") == "project.rpgreactor" then return json.decode(text) end
    if text:sub(1, 3) == "\239\187\191" then text = text:sub(4) end
    local chunk, err = loadstring(text, "@" .. name, "t")
    if not chunk then error(diagnostic(err, name), 0) end
    return execute(chunk, name)
end

function M.load(path)
    if path_kind(path) == "json" then return json.decode(read_text(path)) end
    local native = M.native_path(path)
    local chunk, err = loadfile(native, "t")
    if not chunk then
        -- Open failures contain a native filename, unlike syntax diagnostics.
        local message = tostring(err):gsub(native:gsub("(%W)", "%%%1"), function() return path end)
        error(diagnostic(message, path), 0)
    end
    return execute(chunk, path)
end

local function write_new(path, text)
    if windows then
        local unicode = wide(path)
        local handle = ffi.C.CreateFileW(unicode, 0x40000000, 0, nil, 1, 0x80, nil) -- CREATE_NEW
        assert(handle ~= ffi.cast("void*", -1), "Cannot create destination; it may already exist (Windows "
            .. tonumber(ffi.C.GetLastError()) .. "): " .. path)
        local count, offset, failed = ffi.new("unsigned long[1]"), 0
        while offset < #text do
            if ffi.C.WriteFile(handle, ffi.cast("const char*", text) + offset, math.min(65536, #text - offset), count, nil) == 0
                or count[0] == 0 then failed = true; break end
            offset = offset + tonumber(count[0])
        end
        if ffi.C.CloseHandle(handle) == 0 then failed = true end
        if failed then ffi.C.DeleteFileW(unicode); error("Failed writing new author file: " .. path, 0) end
    else
        local create, exclusive = ffi.os == "OSX" and 0x200 or 0x40, ffi.os == "OSX" and 0x800 or 0x80
        local descriptor = ffi.C.open(path, 1 + create + exclusive, ffi.new("int", 420)) -- 0644, O_EXCL
        assert(descriptor >= 0, "Cannot create destination; it may already exist (errno " .. ffi.errno() .. "): " .. path)
        local offset, failed = 0
        while offset < #text do
            local count = tonumber(ffi.C.write(descriptor, ffi.cast("const char*", text) + offset, #text - offset))
            if count <= 0 then failed = true; break end
            offset = offset + count
        end
        if ffi.C.close(descriptor) ~= 0 then failed = true end
        if failed then ffi.C.unlink(path); error("Failed writing new author file: " .. path, 0) end
    end
end

function M.convert(source, destination)
    assert(path_kind(source) == "json", "Conversion source must be legacy JSON")
    assert(path_kind(destination) == "lua", "Conversion destination must end in .lua")
    local text = M.encode(M.load(source))
    M.decode(text, destination) -- Compile and validate before creating anything.
    write_new(destination, text)
    return destination
end

return M
