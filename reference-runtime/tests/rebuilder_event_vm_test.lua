package.path = "./?.lua;" .. package.path
local VM = require("main.rebuilder.event_vm")
local passed = 0

local function test(name, fn)
    local ok, message = pcall(fn)
    if not ok then error("FAIL " .. name .. ": " .. tostring(message), 0) end
    passed = passed + 1
    print("PASS " .. name)
end

local function equal(actual, expected)
    assert(actual == expected, "expected " .. tostring(expected) .. ", got " .. tostring(actual))
end

local function rejects(fn, fragment)
    local ok, message = pcall(fn)
    assert(not ok, "expected rejection containing: " .. fragment)
    assert(tostring(message):find(fragment, 1, true), tostring(message))
end

local function row(code, indent, parameters)
    return { code = code, indent = indent or 0, parameters = parameters or {} }
end

local SOURCE = { map = 17, event = "stable-event-id", page = "stable-page-id" }

local function fixture(rows, commons)
    local state = { trace = {}, executions = 0, conditions = 0, flags = {}, revision = "qa-v1", resolves = {} }
    local api = {}
    function api.resolve(source)
        equal(source.map, SOURCE.map)
        equal(source.event, SOURCE.event)
        equal(source.page, SOURCE.page)
        state.resolves[#state.resolves + 1] = source
        if source.common then
            local record = (commons or {})[source.common]
            return record and record.list, state.revision
        end
        return rows, state.revision
    end
    function api.condition(parameters, vm, where)
        state.conditions = state.conditions + 1
        equal(vm.frames[#vm.frames].pc, where.pc)
        equal(where.index, where.pc)
        return state.flags[parameters[1]] == true
    end
    function api.execute(command, vm, where)
        state.executions = state.executions + 1
        equal(vm.frames[#vm.frames].pc, where.pc)
        equal(where.map, SOURCE.map)
        equal(where.event, SOURCE.event)
        equal(where.page, SOURCE.page)
        equal(where.source.common, where.common)
        if command.code == 121 then
            state.trace[#state.trace + 1] = command.parameters[1]
        elseif command.code == 230 then
            return { kind = "wait", ticks = command.parameters[1] }
        elseif command.code == 101 then
            return { kind = "dialogue", text = where.text }
        elseif command.code == 102 then
            return { kind = "choice", labels = command.parameters[1] }
        elseif command.code == 301 then
            return { kind = "battle", troop = command.parameters[2] }
        else error("unsupported executable " .. command.code) end
    end
    return VM.new(SOURCE), api, state
end

-- Exercise an actual scalar/table serialization boundary without game save
-- files, engine globals, or the source project's player-save namespace.
local function encode(value)
    if type(value) == "table" then
        local fields = {}
        for key, item in pairs(value) do
            fields[#fields + 1] = "[" .. encode(key) .. "]=" .. encode(item)
        end
        return "{" .. table.concat(fields, ",") .. "}"
    elseif type(value) == "string" then return string.format("%q", value)
    elseif type(value) == "number" or type(value) == "boolean" then return tostring(value)
    else error("not serializable: " .. type(value)) end
end

local function reload(vm, api)
    local saved = VM.pack(vm, api)
    local decoded = assert(loadstring("return " .. encode(saved)))()
    return VM.restore(decoded, api)
end

local function choice_rows(cancel, default)
    return {
        row(102, 0, { { "first", "second" }, cancel, default }),
        -- Deliberately reordered: numeric parameters, not physical order,
        -- determine which body is selected.
        row(402, 0, { 1, "second" }), row(121, 1, { "second" }),
        row(403), row(121, 1, { "cancel" }),
        row(402, 0, { 0, "first" }), row(121, 1, { "first" }),
        row(404), row(121, 0, { "tail" }), row(0),
    }
end

test("new and unstarted pack contain detached source references only", function()
    local vm, api = fixture({ row(121, 0, { "tail" }), row(0) })
    local saved = VM.pack(vm, api)
    assert(saved.frames[1].signature)
    equal(saved.frames[1].pc, 1)
    equal(saved.source.event, SOURCE.event)
    assert(saved.frames[1].rows == nil and saved.frames[1].list == nil)
    local restored = reload(vm, api)
    saved.source.event = "changed"
    equal(vm.source.event, SOURCE.event)
    equal(VM.run(restored, api), "done")
    equal(VM.run(reload(restored, api), api), "done")
end)

test("terminators and 115 end only the current invocation", function()
    local vm, api, state = fixture({
        row(117, 0, { 1 }), row(117, 0, { 2 }), row(121, 0, { "root" }), row(0),
        row(121, 0, { "unreachable" }),
    }, {
        [1] = { list = { row(115), row(121, 0, { "after-exit" }), row(0) } },
        [2] = { list = { row(0), row(121, 0, { "after-zero" }) } },
    })
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace, ","), "root")
    equal(#vm.frames, 1)
    equal(vm.frames[1].pc, 6)
end)

test("empty lists and nested zero placeholders follow native semantics", function()
    local vm, api = fixture({})
    equal(VM.run(vm, api), "done")
    vm, api = fixture({
        row(111, 0, { "yes" }), row(0, 1), row(411), row(0, 1), row(412), row(0),
    })
    equal(VM.run(vm, api), "done")
end)

test("conditional true false nested else and no-else paths", function()
    for _, outer in ipairs({ false, true }) do
        for _, inner in ipairs({ false, true }) do
            local vm, api, state = fixture({
                row(111, 0, { "outer" }),
                    row(111, 1, { "inner" }), row(121, 2, { "both" }),
                    row(411, 1), row(121, 2, { "outer-only" }), row(412, 1),
                row(411), row(121, 1, { "neither" }), row(412),
                row(111, 0, { "inner" }), row(121, 1, { "inner" }), row(412),
                row(121, 0, { "tail" }), row(0),
            })
            state.flags.outer, state.flags.inner = outer, inner
            equal(VM.run(vm, api), "done")
            local first = outer and (inner and "both" or "outer-only") or "neither"
            equal(table.concat(state.trace, ","), first .. (inner and ",inner" or "") .. ",tail")
        end
    end
end)

test("conditions must be booleans and errors do not advance", function()
    local vm, api = fixture({ row(111, 0, { 0 }), row(412), row(0) })
    api.condition = function() return 0 end
    rejects(function() VM.run(vm, api) end, "must return a boolean")
    equal(vm.frames[1].pc, 1)
end)

test("choice branches use native indexes despite reordered bodies", function()
    for selected = 0, 1 do
        local vm, api, state = fixture(choice_rows(-2, 0))
        equal(VM.run(vm, api), "yield")
        vm = reload(vm, api)
        assert(VM.select(vm, selected))
        vm = reload(vm, api)
        equal(VM.run(vm, api), "done")
        equal(table.concat(state.trace, ","), (selected == 0 and "first" or "second") .. ",tail")
    end
end)

test("choice cancel branch native -2 and cancel-to-choice", function()
    for _, entry in ipairs({
        { cancel = -2, selection = "cancel", expected = "cancel" },
        { cancel = -2, selection = -2, expected = "cancel" },
        { cancel = 1, selection = "cancel", expected = "second" },
        { cancel = 0, selection = "cancel", expected = "first" },
        { cancel = 99, selection = "cancel", expected = "cancel" },
    }) do
        local vm, api, state = fixture(choice_rows(entry.cancel, 0))
        equal(VM.run(vm, api), "yield")
        VM.choose(vm, entry.selection)
        equal(VM.run(reload(vm, api), api), "done")
        equal(table.concat(state.trace, ","), entry.expected .. ",tail")
    end
end)

test("choice default selection and missing settings have explicit defaults", function()
    for _, default in ipairs({ 0, 1 }) do
        local vm, api, state = fixture(choice_rows(-1, default))
        equal(VM.run(vm, api), "yield")
        VM.select(vm, "default")
        equal(VM.run(vm, api), "done")
        equal(table.concat(state.trace, ","), (default == 0 and "first" or "second") .. ",tail")
    end
    local rows = choice_rows(-1, 0)
    rows[1].parameters = { { "first", "second" } }
    local vm, api, state = fixture(rows)
    equal(VM.run(vm, api), "yield")
    equal(vm.pending.cancel, -1)
    equal(vm.pending.default, 0)
    VM.select(vm, "default")
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace, ","), "first,tail")
end)

test("invalid cancel default and result hooks preserve the pending command", function()
    local vm, api = fixture(choice_rows(-1, -1))
    equal(VM.run(vm, api), "yield")
    rejects(function() VM.select(vm, "cancel") end, "disabled")
    rejects(function() VM.select(vm, "default") end, "no default")
    rejects(function() VM.select(vm, 2) end, "invalid choice selection")
    rejects(function() VM.select(vm, 0.5) end, "invalid choice selection")
    rejects(function() VM.resume(vm) end, "no pending leaf")
    rejects(function() VM.battle_result(vm, 0) end, "no pending battle")
    equal(vm.pending.kind, "choice")
    VM.select(vm, 1)
    rejects(function() VM.select(vm, 1) end, "no pending choice")
    equal(VM.run(vm, api), "done")
end)

test("nested choices preserve outer selections across inner yields", function()
    local vm, api, state = fixture({
        row(102, 0, { { "outer" }, -1, 0 }), row(402, 0, { 0 }),
        row(102, 1, { { "inner" }, -2, 0 }), row(402, 1, { 0 }),
        row(121, 2, { "inner-choice" }), row(403, 1), row(121, 2, { "inner-cancel" }),
        row(404, 1), row(121, 1, { "outer" }), row(404), row(0),
    })
    equal(VM.run(vm, api), "yield")
    VM.select(vm, 0)
    equal(VM.run(vm, api), "yield")
    vm = reload(vm, api)
    VM.select(vm, "cancel")
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace, ","), "inner-cancel,outer")
end)

test("battle outcomes select reordered native result markers", function()
    for result = 0, 2 do
        local vm, api, state = fixture({
            row(301, 0, { 0, 9, true, true }),
            row(603), row(121, 1, { "lose" }),
            row(601), row(121, 1, { "win" }),
            row(602), row(121, 1, { "escape" }),
            row(604), row(121, 0, { "tail" }), row(0),
        })
        equal(VM.run(vm, api), "yield")
        vm = reload(vm, api)
        rejects(function() VM.resume(vm) end, "no pending leaf")
        rejects(function() VM.battle_result(vm, 3) end, "invalid battle result")
        VM.battle_result(vm, result)
        equal(VM.run(reload(vm, api), api), "done")
        equal(table.concat(state.trace, ","), ({ "win", "escape", "lose" })[result + 1] .. ",tail")
    end
end)

test("branchless battles and absent outcome bodies still resume", function()
    local vm, api, state = fixture({
        row(301, 0, { 0, 9, false, false }), row(121, 0, { "tail" }), row(0),
    })
    equal(VM.run(vm, api), "yield")
    vm = reload(vm, api)
    VM.battle_result(vm, 0)
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace), "tail")
    vm, api, state = fixture({
        row(301, 0, { 0, 9, true, true }), row(601), row(121, 1, { "win" }),
        row(604), row(121, 0, { "tail" }), row(0),
    })
    equal(VM.run(vm, api), "yield")
    VM.battle_result(vm, 1)
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace), "tail")
end)

test("102 and 301 pause even when the host returns nil or false", function()
    local vm, api = fixture(choice_rows(-1, 0))
    api.execute = function() end
    local status, payload = VM.run(vm, api)
    equal(status, "yield")
    equal(payload.kind, "choice")
    vm = reload(vm, api)
    VM.select(vm, 0)
    equal(VM.run(vm, api), "done")
    vm, api = fixture({ row(301, 0, { 0, 2 }), row(0) })
    api.execute = function() return false end
    status, payload = VM.run(vm, api)
    equal(status, "yield")
    equal(payload, false)
    VM.battle_result(reload(vm, api), 0)
end)

test("nested common calls retain original invoker and resume each tail once", function()
    local commons = {
        [5] = { id = 5, list = {
            row(121, 0, { "a-start" }), row(117, 0, { 6 }),
            row(121, 0, { "a-tail" }), row(0),
        } },
        [6] = { id = 6, list = {
            row(101), row(401, 0, { "native text" }), row(230, 0, { 3 }),
            row(121, 0, { "b-tail" }), row(0),
        } },
    }
    local vm, api, state = fixture({
        row(117, 0, { 5 }), row(121, 0, { "root-tail" }), row(0),
    }, commons)
    local status, payload = VM.run(vm, api)
    equal(status, "yield")
    equal(payload.text, "native text")
    equal(#vm.frames, 3)
    equal(vm.frames[2].source.common, 5)
    equal(vm.frames[3].source.common, 6)
    equal(vm.frames[2].call_pc, 1)
    equal(vm.frames[3].call_pc, 2)
    equal(vm.frames[3].source.event, SOURCE.event)
    vm = reload(vm, api)
    local before = state.executions
    equal(VM.run(vm, api), "yield")
    equal(state.executions, before)
    VM.resume(vm)
    status, payload = VM.run(vm, api)
    equal(status, "yield")
    equal(payload.kind, "wait")
    vm = reload(vm, api)
    VM.resume(vm)
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace, ","), "a-start,b-tail,a-tail,root-tail")
end)

test("saved wait cursor does not execute wait or tail twice", function()
    local vm, api, state = fixture({
        row(121, 0, { "before" }), row(230, 0, { 20 }), row(121, 0, { "tail" }), row(0),
    })
    equal(VM.run(vm, api), "yield")
    equal(vm.frames[1].pc, 3)
    local saved = VM.pack(vm, api)
    equal(saved.pending.pc, 2)
    equal(saved.pending.next_pc, 3)
    for _ = 1, 3 do
        vm = reload(vm, api)
        equal(VM.run(vm, api), "yield")
        equal(state.executions, 2)
    end
    VM.resume(vm)
    equal(VM.run(vm, api, 1), "budget")
    vm = reload(vm, api)
    equal(VM.run(vm, api), "done")
    equal(VM.run(vm, api), "done")
    equal(state.executions, 3)
    equal(table.concat(state.trace, ","), "before,tail")
end)

test("nested break unwinds inner branches and only the closest loop", function()
    local vm, api, state = fixture({
        row(112),
            row(112, 1), row(111, 2, { "break" }), row(113, 3), row(412, 2),
            row(121, 2, { "bad-inner" }), row(413, 1),
            row(121, 1, { "outer" }), row(113, 1),
        row(413), row(121, 0, { "tail" }), row(0),
    })
    state.flags["break"] = true
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace, ","), "outer,tail")
    vm = reload(vm, api)
    equal(#vm.frames[1].branches, 0)
end)

test("loop condition changes are observed on each repeat after wait", function()
    local vm, api, state = fixture({
        row(112), row(230, 1, { 1 }), row(111, 1, { "break" }), row(113, 2),
        row(412, 1), row(121, 1, { "repeat" }), row(413), row(121, 0, { "tail" }), row(0),
    })
    equal(VM.run(vm, api), "yield")
    VM.resume(vm)
    equal(VM.run(vm, api), "yield")
    equal(table.concat(state.trace), "repeat")
    vm = reload(vm, api)
    state.flags["break"] = true
    VM.resume(vm)
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace, ","), "repeat,tail")
    equal(state.conditions, 2)
end)

test("115 from inside nested scopes discards only its common invocation", function()
    local vm, api, state = fixture({
        row(117, 0, { 3 }), row(121, 0, { "tail" }), row(0),
    }, { [3] = { list = {
        row(112), row(111, 1, { "yes" }), row(115, 2), row(412, 1), row(413), row(0),
    } } })
    state.flags.yes = true
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace), "tail")
end)

test("empty loops tick budget zero budget and default budget are bounded", function()
    local vm, api = fixture({ row(112), row(413), row(0) })
    equal(VM.run(vm, api, 0), "budget")
    equal(vm.frames[1].pc, 1)
    equal(VM.run(vm, api, 1), "budget")
    equal(vm.frames[1].pc, 2)
    equal(VM.run(reload(vm, api), api, 1000000), "budget")
    local state
    vm, api, state = fixture({ row(112), row(121, 1, { "tick" }), row(413), row(0) })
    equal(VM.run(vm, api), "budget")
    equal(state.executions, VM.DEFAULT_BUDGET / 2)
    rejects(function() VM.run(vm, api, -1) end, "budget")
    rejects(function() VM.run(vm, api, 0.5) end, "budget")
end)

test("direct and indirect common recursion are rejected before advancing", function()
    local vm, api = fixture({ row(117, 0, { 1 }), row(0) }, {
        [1] = { list = { row(117, 0, { 1 }), row(0) } },
    })
    equal(VM.run(vm, api, 1), "budget")
    equal(#vm.frames, 2)
    vm = reload(vm, api)
    rejects(function() VM.run(vm, api) end, "recursive common-event call 1")
    equal(#vm.frames, 2)
    equal(vm.frames[2].pc, 1)
    vm, api = fixture({ row(117, 0, { 1 }), row(0) }, {
        [1] = { list = { row(117, 0, { 2 }), row(0) } },
        [2] = { list = { row(117, 0, { 1 }), row(0) } },
    })
    equal(VM.run(vm, api, 2), "budget")
    equal(#vm.frames, 3)
    rejects(function() VM.run(vm, api) end, "recursive common-event call 1")
    equal(vm.frames[3].pc, 1)
end)

test("completed common calls may be invoked again without false recursion", function()
    local vm, api, state = fixture({
        row(117, 0, { 1 }), row(117, 0, { 1 }), row(0),
    }, { [1] = { list = { row(121, 0, { "called" }), row(0) } } })
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace, ","), "called,called")
end)

test("200 acyclic common calls exceed old caps and save at the deepest yield", function()
    local commons = {}
    for id = 1, 200 do
        local head = id < 200 and row(117, 0, { id + 1 }) or row(230, 0, { 1 })
        commons[id] = { id = id, list = { head, row(121, 0, { "tail-" .. id }), row(0) } }
    end
    local vm, api, state = fixture({
        row(117, 0, { 1 }), row(121, 0, { "root-tail" }), row(0),
    }, commons)
    local status = "budget"
    local ticks = 0
    while status == "budget" do
        ticks = ticks + 1
        assert(ticks < 20)
        status = VM.run(vm, api, 17)
    end
    equal(status, "yield")
    assert(ticks > 1)
    equal(#vm.frames, 201)
    equal(vm.frames[201].source.common, 200)
    vm = reload(vm, api)
    local forged = VM.pack(vm, api)
    forged.frames[201].source.common = 1
    rejects(function() VM.restore(forged, api) end, "recursive common-event call 1")
    VM.resume(vm)
    while VM.run(vm, api, 17) ~= "done" do end
    equal(#state.trace, 201)
    for id = 1, 200 do equal(state.trace[id], "tail-" .. (201 - id)) end
    equal(state.trace[201], "root-tail")
end)

test("ready blocks before leaf side effects and retries precisely the same row", function()
    local rows = { row(101), row(401, 0, { "hello" }), row(121, 0, { "tail" }), row(0) }
    local vm, api, state = fixture(rows)
    local available, checks = false, 0
    api.ready = function(command, current, where)
        checks = checks + 1
        equal(command, rows[where.pc])
        equal(current.frames[1].pc, where.pc)
        return available
    end
    equal(VM.run(vm, api), "blocked")
    equal(vm.frames[1].pc, 1)
    assert(vm.pending == nil)
    equal(state.executions, 0)
    vm = reload(vm, api)
    equal(VM.run(vm, api), "blocked")
    available = true
    local status, payload = VM.run(vm, api)
    equal(status, "yield")
    equal(payload.text, "hello")
    equal(vm.frames[1].pc, 3)
    equal(checks, 3)
    equal(VM.run(vm, api), "yield")
    equal(checks, 3)
    equal(state.executions, 1)
    VM.resume(vm)
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace), "tail")
end)

test("ready also protects choice and battle setup before branch creation", function()
    for _, rows in ipairs({ choice_rows(-1, 0), { row(301, 0, { 0, 1 }), row(0) } }) do
        local vm, api, state = fixture(rows)
        api.ready = function() return false end
        equal(VM.run(vm, api), "blocked")
        equal(vm.frames[1].pc, 1)
        equal(#vm.frames[1].branches, 0)
        equal(state.executions, 0)
        vm = reload(vm, api)
        api.ready = function() end -- Only explicit false blocks.
        equal(VM.run(vm, api), "yield")
        equal(state.executions, 1)
    end
end)

test("text route shop and plugin metadata coalesce without mutating raw rows", function()
    local route = { list = { { code = 1, parameters = {} }, { code = 0, parameters = {} } }, wait = true }
    local rows = {
        row(108, 0, { "comment" }), row(408, 0, { "continued comment" }),
        row(101, 0, { "", 0, 0, 2 }), row(401, 0, { "line one" }), row(401, 0, { "line two" }),
        row(205, 0, { 0, route }), row(505, 0, { route.list[1] }),
        row(302, 0, { 0, 7, 0, 0, false }), row(605, 0, { 1, 8, 0, 0 }),
        row(357, 0, { "plugin", "command" }), row(657, 0, { "argument = value" }), row(0),
    }
    local vm, api = fixture(rows)
    local observed = {}
    api.execute = function(command, _, where)
        equal(command, rows[where.index])
        observed[#observed + 1] = command.code
        if command.code == 101 then
            equal(where.text, "line one\nline two")
            equal(#where.continuations, 2)
            equal(where.continuations[1], rows[4])
            equal(where.next_pc, 6)
            assert(command.text == nil)
        elseif command.code == 205 then
            equal(command.parameters[2], route)
            equal(where.continuations[1], rows[7])
            equal(where.next_pc, 8)
        elseif command.code == 302 then
            equal(#where.goods, 2)
            equal(where.goods[1], rows[8].parameters)
            equal(where.goods[2], rows[9].parameters)
            assert(command.goods == nil)
        elseif command.code == 357 then
            equal(where.continuations[1], rows[11])
            equal(where.next_pc, 12)
        else error("continuation executed independently") end
    end
    equal(VM.run(vm, api), "done")
    equal(table.concat(observed, ","), "101,205,302,357")
end)

test("choice and battle metadata are skipped atomically before yielding", function()
    local vm, api = fixture({
        row(102, 0, { { "ok" }, -1, 0 }), row(657, 0, { "meta" }),
        row(402, 0, { 0 }), row(404),
        row(301, 0, { 0, 1 }), row(657, 0, { "meta" }), row(601), row(604), row(0),
    })
    equal(VM.run(vm, api), "yield")
    equal(vm.frames[1].pc, 3)
    vm = reload(vm, api)
    VM.select(vm, 0)
    equal(VM.run(vm, api), "yield")
    equal(vm.frames[1].pc, 7)
    vm = reload(vm, api)
    VM.battle_result(vm, 0)
    equal(VM.run(vm, api), "done")
end)

test("unknown executable reaches rejecting host without cursor advancement", function()
    local vm, api, state = fixture({ row(9999), row(0) })
    rejects(function() VM.run(vm, api) end, "unsupported executable 9999")
    equal(state.executions, 1)
    equal(vm.frames[1].pc, 1)
    assert(vm.pending == nil)
end)

test("false is an ordinary yielded payload and all payloads are detached", function()
    local vm, api = fixture({ row(230), row(0) })
    api.execute = function() return false end
    local status, payload = VM.run(vm, api)
    equal(status, "yield")
    equal(payload, false)
    vm = reload(vm, api)
    equal(vm.pending.payload, false)
    VM.resume(vm)
    equal(VM.run(vm, api), "done")
    vm, api = fixture({ row(230), row(0) })
    local host_payload = { kind = "wait", nested = { ticks = 4 } }
    api.execute = function() return host_payload end
    status, payload = VM.run(vm, api)
    host_payload.nested.ticks = 90
    payload.nested.ticks = 99
    equal(vm.pending.payload.nested.ticks, 4)
    local saved = VM.pack(vm, api)
    saved.pending.payload.nested.ticks = 8
    equal(vm.pending.payload.nested.ticks, 4)
end)

test("stale raw contents revision and missing sources are rejected", function()
    local rows = { row(230, 0, { 3 }), row(121, 0, { "tail" }), row(0) }
    local vm, api, state = fixture(rows)
    equal(VM.run(vm, api), "yield")
    local saved = VM.pack(vm, api)
    rows[2].parameters[1] = "changed"
    rejects(function() VM.restore(saved, api) end, "stale source fingerprint")
    rejects(function() VM.pack(vm, api) end, "stale source fingerprint")
    rows[2].parameters[1] = "tail"
    state.revision = "qa-v2"
    rejects(function() VM.restore(saved, api) end, "stale source fingerprint")
    api.resolve = function() return nil end
    rejects(function() VM.restore(saved, api) end, "source not found")
end)

test("equivalent fresh raw tables rebind without trusting saved code", function()
    local rows = { row(230, 0, { 3 }), row(121, 0, { "tail" }), row(0) }
    local vm, api, state = fixture(rows)
    equal(VM.run(vm, api), "yield")
    local saved = VM.pack(vm, api)
    api.resolve = function() return assert(loadstring("return " .. encode(rows)))(), "qa-v1" end
    vm = VM.restore(saved, api)
    VM.resume(vm)
    equal(VM.run(vm, api), "done")
    equal(table.concat(state.trace), "tail")
    saved.list = { row(121, 0, { "injected" }) }
    rejects(function() VM.restore(saved, api) end, "unexpected field list")
end)

test("forged pc branch depth arm and pending configuration are rejected", function()
    local vm, api = fixture(choice_rows(-2, 0))
    equal(VM.run(vm, api), "yield")
    local saved = VM.pack(vm, api)
    saved.pending.default = 1
    rejects(function() VM.restore(saved, api) end, "forged choice configuration")
    saved = VM.pack(vm, api)
    saved.frames[1].pc = 999
    rejects(function() VM.restore(saved, api) end, "invalid frame pc")
    saved = VM.pack(vm, api)
    saved.frames[1].branches = {}
    rejects(function() VM.restore(saved, api) end, "branch depth")
    saved = VM.pack(vm, api)
    saved.frames[1].branches[1].pc = 9
    rejects(function() VM.restore(saved, api) end, "branch opener")
    saved = VM.pack(vm, api)
    saved.pending = nil
    rejects(function() VM.restore(saved, api) end, "missing branch result")
    VM.select(vm, 0)
    saved = VM.pack(vm, api)
    saved.frames[1].pc = 3 -- Physically in the body for selection 1.
    rejects(function() VM.restore(saved, api) end, "unselected branch")
    saved = VM.pack(vm, api)
    saved.frames[1].branches[1].value = 99
    rejects(function() VM.restore(saved, api) end, "invalid saved choice")
end)

test("forged wait continuation and injected frame data are rejected", function()
    local vm, api = fixture({
        row(101), row(401, 0, { "text" }), row(121, 0, { "tail" }), row(0),
    })
    equal(VM.run(vm, api), "yield")
    local saved = VM.pack(vm, api)
    saved.frames[1].pc = 2
    rejects(function() VM.restore(saved, api) end, "inside continuation")
    saved = VM.pack(vm, api)
    saved.pending.next_pc = 4
    rejects(function() VM.restore(saved, api) end, "pending cursor")
    saved = VM.pack(vm, api)
    saved.pending.kind = "battle"
    rejects(function() VM.restore(saved, api) end, "kind does not match")
    saved = VM.pack(vm, api)
    saved.frames[1].list = {}
    rejects(function() VM.restore(saved, api) end, "unexpected field list")
    saved = VM.pack(vm, api)
    saved.frames[1].signature = nil
    rejects(function() VM.restore(saved, api) end, "missing source fingerprint")
    saved = VM.pack(vm, api)
    saved.version = 2
    rejects(function() VM.restore(saved, api) end, "unsupported save version")
    saved = VM.pack(vm, api)
    saved.done = true
    rejects(function() VM.restore(saved, api) end, "invalid completed cursor")
end)

test("forged common ancestry and changed common source are rejected", function()
    local commons = { [2] = { list = { row(230, 0, { 1 }), row(0) } } }
    local vm, api = fixture({ row(117, 0, { 2 }), row(0) }, commons)
    equal(VM.run(vm, api), "yield")
    local saved = VM.pack(vm, api)
    saved.frames[2].call_pc = 2
    rejects(function() VM.restore(saved, api) end, "forged common-event ancestry")
    saved = VM.pack(vm, api)
    saved.frames[2].source.event = "different-event"
    rejects(function() VM.restore(saved, api) end, "invoking event differs")
    saved = VM.pack(vm, api)
    saved.pending.frame = 1
    rejects(function() VM.restore(saved, api) end, "invalid pending frame")
    saved = VM.pack(vm, api)
    commons[2].list[1].parameters[1] = 99
    rejects(function() VM.restore(saved, api) end, "stale source fingerprint")
end)

test("common ancestry must originate in the selected parent branch", function()
    local vm, api = fixture({
        row(102, 0, { { "call", "skip" }, -1, 0 }),
        row(402, 0, { 0 }), row(117, 1, { 2 }),
        row(402, 0, { 1 }), row(404), row(0),
    }, { [2] = { list = { row(230, 0, { 1 }), row(0) } } })
    equal(VM.run(vm, api), "yield")
    VM.select(vm, 0)
    equal(VM.run(vm, api), "yield")
    local saved = VM.pack(vm, api)
    equal(saved.frames[1].pc, 4) -- Any selection is legal at this branch marker.
    saved.frames[1].branches[1].value = 1
    rejects(function() VM.restore(saved, api) end, "invoked from an unselected branch")
end)

test("source data and payloads cannot smuggle Lua objects", function()
    local vm, api = fixture({ row(230), row(0) })
    api.execute = function() return { callback = function() end } end
    rejects(function() VM.run(vm, api) end, "non-serializable function")
    equal(vm.frames[1].pc, 1)
    local cycle = {}
    cycle.self = cycle
    api.execute = function() return cycle end
    rejects(function() VM.run(vm, api) end, "cyclic")
    api.execute = function() return { value = math.huge } end
    rejects(function() VM.run(vm, api) end, "non-finite")
    api.execute = function() return setmetatable({}, {}) end
    rejects(function() VM.run(vm, api) end, "plain table")
end)

test("malformed structural sources are rejected before host side effects", function()
    local cases = {
        { { row(411), row(0) }, "unmatched structural marker" },
        { { row(111), row(0, 1) }, "unclosed structural block" },
        { { row(112), row(121), row(413), row(0) }, "invalid body indent" },
        { { row(113), row(0) }, "break outside loop" },
        { { row(102, 0, { { "a" } }), row(402, 0, { 0 }), row(402, 0, { 0 }), row(404) }, "duplicate result" },
        { { row(111), row(411), row(411), row(412) }, "duplicate else" },
        { { row(117, 0, { 0 }) }, "invalid common-event call" },
    }
    for _, code in ipairs({ 401, 408, 505, 605, 657 }) do
        cases[#cases + 1] = { { row(code, 0, { "orphan" }), row(0) }, "orphan continuation" }
    end
    for _, case in ipairs(cases) do
        local vm, api, state = fixture(case[1])
        rejects(function() VM.run(vm, api) end, case[2])
        equal(state.executions, 0)
    end
end)

test("all reachable mixed-control cursors survive save after every tick", function()
    local rows = {
        row(111, 0, { "flag" }), row(121, 1, { "true" }),
        row(411), row(121, 1, { "false" }), row(412),
        row(102, 0, { { "call", "skip" }, -2, 0 }),
        row(402, 0, { 0 }), row(117, 1, { 8 }),
        row(402, 0, { 1 }), row(121, 1, { "skip" }),
        row(403), row(121, 1, { "cancel" }), row(404),
        row(301, 0, { 0, 4, true, true }),
        row(601), row(230, 1, { 1 }), row(121, 1, { "win" }),
        row(602), row(121, 1, { "escape" }),
        row(603), row(121, 1, { "lose" }), row(604),
        row(121, 0, { "tail" }), row(0),
    }
    local commons = {
        [8] = { list = {
            row(112), row(117, 1, { 9 }), row(113, 1), row(413), row(0),
        } },
        [9] = { list = {
            row(101), row(401, 0, { "common text" }), row(121, 0, { "common" }), row(0),
        } },
    }
    local function play(flag, choice, result, save_each_tick)
        local vm, api, state = fixture(rows, commons)
        state.flags.flag = flag
        for _ = 1, 300 do
            local status = VM.run(vm, api, save_each_tick and 1 or 256)
            if save_each_tick then vm = reload(vm, api) end
            if status == "done" then return table.concat(state.trace, ",") end
            if status == "yield" then
                if vm.pending.kind == "choice" then VM.select(vm, choice)
                elseif vm.pending.kind == "battle" then VM.battle_result(vm, result)
                else VM.resume(vm) end
                if save_each_tick then vm = reload(vm, api) end
            end
        end
        error("mixed fixture did not finish")
    end
    for _, flag in ipairs({ false, true }) do
        for _, choice in ipairs({ 0, 1, "cancel" }) do
            for result = 0, 2 do equal(play(flag, choice, result, true), play(flag, choice, result, false)) end
        end
    end
end)

test("changed source revisions and replaced row arrays invalidate running programs", function()
    local rows = {row(230, 0, {1}), row(121, 0, {"tail"}), row(0)}
    local vm, api, state = fixture(rows)
    equal(VM.run(vm, api), "yield")
    VM.resume(vm)
    state.revision = "qa-v2"
    rejects(function() VM.run(vm, api) end, "stale source fingerprint")
    equal(state.executions, 1)
    state.revision = "qa-v1"
    api.resolve = function()
        return {row(230, 0, {1}), row(121, 0, {"replacement"}), row(0)}, state.revision
    end
    rejects(function() VM.run(vm, api) end, "stale source fingerprint")
    equal(state.executions, 1)
end)

test("cached programs do not retain departed source arrays", function()
    local watched = setmetatable({}, {__mode="v"})
    do
        local rows = {row(230, 0, {1}), row(0)}
        local vm, api = fixture(rows)
        watched[1] = rows
        equal(VM.run(vm, api), "yield")
    end
    collectgarbage("collect"); collectgarbage("collect")
    assert(watched[1] == nil, "Program cache retained a departed source")
end)

print(string.format("rebuilder_event_vm_test: %d tests passed (%s)", passed, _VERSION))
