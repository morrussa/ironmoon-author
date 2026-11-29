-- Small JSON IPC boundary for native Lua author files; independent of the game.
local script = (arg and arg[0] or ""):gsub("\\", "/")
local root = script:match("^(.*)/tools/author_storage%.lua$") or "."
package.path = root .. "/?.lua;" .. package.path
local json = require("backend.json")
local storage = require("backend.storage")

-- LuaJIT's Windows argv uses the ANSI code page. Recover the trailing CLI
-- arguments from the original UTF-16 command line for conversion paths.
arg = storage.utf8_args(arg)

local function absolute(path)
    assert(type(path) == "string" and (path:match("^%a:[/\\]") or path:match("^[/\\][/\\]") or
        jit.os ~= "Windows" and path:sub(1, 1) == "/"), "Expected an absolute UTF-8 path")
    return path
end

local function dispatch(request)
    assert(type(request) == "table" and not json.is_null(request) and not json.is_array(request), "Expected a request object")
    if request.method == "read" then
        return {ok = true, value = storage.load(absolute(request.path))}
    elseif request.method == "encode" then
        assert(request.value ~= nil, "Missing encode value; use JSON null explicitly")
        return {ok = true, text = storage.encode(request.value)}
    elseif request.method == "read_many" then
        assert(json.is_array(request.paths), "Expected a paths array")
        local values = {}
        for _, path in ipairs(request.paths) do values[absolute(path)] = storage.load(path) end
        return {ok = true, values = values}
    elseif request.method == "encode_many" then
        assert(json.is_array(request.values), "Expected a values array")
        local texts = json.array()
        for _, value in ipairs(request.values) do texts[#texts+1] = storage.encode(value) end
        return {ok=true,texts=texts}
    end
    error("Unknown author storage method: " .. tostring(request.method), 0)
end

local function respond(action)
    local ok, response = pcall(action)
    if not ok then
        local message = tostring(response)
        -- require may put an ANSI script filename in assertion diagnostics.
        -- Strip only that prefix when it is not valid UTF-8.
        if not pcall(json.encode, message) then message = message:match("^.-:%d+: (.*)$") or "Invalid diagnostic encoding" end
        response = {ok = false, error = message}
    end
    local encoded, text = pcall(json.encode, response)
    if not encoded then text = '{"ok":false,"error":"Cannot encode author storage response"}' end
    io.stdout:write(text, "\n")
    io.stdout:flush()
    return ok and encoded
end

if arg[1] == "--request" and #arg == 1 then
    local ok = respond(function() return dispatch(json.decode(io.read("*a"))) end)
    os.exit(ok and 0 or 1)
elseif arg[1] == "--serve" and #arg == 1 then
    for line in io.lines() do
        if line:find("%S") then respond(function() return dispatch(json.decode(line)) end) end
    end
elseif arg[1] == "--convert" and #arg == 3 then
    local ok = respond(function() return {ok = true, path = storage.convert(arg[2], arg[3])} end)
    os.exit(ok and 0 or 1)
else
    io.stderr:write("Usage: luajit tools/author_storage.lua --request|--serve|--convert source-json destination-lua\n")
    os.exit(2)
end
