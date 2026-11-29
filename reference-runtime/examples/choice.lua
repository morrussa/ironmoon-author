local VM = require("main.rebuilder.event_vm")
local function row(code, parameters, indent)
    return {code=code, parameters=parameters or {}, indent=indent or 0}
end
local program = {
    row(101, {"", 0, 0, 2, ""}), row(401, {"A lantern waits at the gate."}),
    row(102, {{"Light it", "Leave it"}, -2, 0, 2, 0}),
    row(402, {0, "Light it"}), row(121, {1, 1, 0}, 1),
    row(402, {1, "Leave it"}), row(121, {1, 1, 1}, 1),
    row(404), row(0),
}
local switches = {}
local api = {
    resolve=function() return program end,
    execute=function(command, vm, where)
        if command.code == 101 then print(where.text); return "text" end
        if command.code == 102 then return "choice" end
        if command.code == 121 then
            for id=command.parameters[1],command.parameters[2] do
                switches[id] = command.parameters[3] == 0
            end
            return
        end
        error("Unsupported reference action: " .. command.code)
    end,
}
local cursor = VM.new({map=1, event=1, page=1})
assert(VM.run(cursor, api) == "yield")
VM.resume(cursor)
assert(VM.run(cursor, api) == "yield")
cursor = VM.restore(VM.pack(cursor, api), api)
VM.select(cursor, 0)
assert(VM.run(cursor, api) == "done")
assert(switches[1] == true)
print("REFERENCE RUNTIME PASS: choice resumed from a saved cursor; lantern is lit.")
