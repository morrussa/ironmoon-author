-- Editor author service; game-specific definitions come from the selected game.
local script = assert(arg[0]):gsub("\\", "/")
local editor = assert(script:match("^(.*)/tools/backend_cli%.lua$"), "Use an absolute backend CLI path")
package.path = editor .. "/?.lua;" .. package.path
local storage = require("backend.storage")
arg = storage.utf8_args(arg)
local game, mode
for i = 1, #arg do
    if arg[i] == "--game-root" then game = arg[i + 1]
    elseif arg[i] == "--request" or arg[i] == "--serve" then mode = arg[i] end
end
assert(game and mode, "Usage: backend_cli.lua --game-root PATH --request|--serve")
local system_paths = {}
for entry in package.path:gmatch("[^;]+") do
    if entry:match("^%a:[/\\]") or entry:sub(1, 1) == "/" then system_paths[#system_paths + 1] = entry end
end
package.path = storage.native_path(game):gsub("\\", "/") .. "/?.lua;" .. editor .. "/?.lua;"
    .. table.concat(system_paths, ";")
local json = require("backend.json")
local service = require("backend.service")
print = function(...)
    local parts = {}
    for i = 1, select("#", ...) do parts[i] = tostring(select(i, ...)) end
    io.stderr:write(table.concat(parts, "\t"), "\n")
end
io.stdout:setvbuf("no")
local function respond(line)
    local ok, request = pcall(json.decode, line)
    local result = ok and service.handle(request)
        or {id=json.null, ok=false, error={code="invalid_request", message=tostring(request)}}
    local encoded, text = pcall(json.encode, result)
    if not encoded then
        io.stderr:write(tostring(result.error and result.error.message or text), "\n")
        text = json.encode({id=result.id, ok=false,
            error={code="encoding_error", message="Backend diagnostic encoding failed; see stderr."}})
    end
    io.stdout:write(text, "\n")
end
if mode == "--serve" then
    for line in io.lines() do if line ~= "" then respond(line) end end
else respond(io.read("*a")) end
