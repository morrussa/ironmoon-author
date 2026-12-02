-- Native Reactor / RPG Maker numeric event interpreter (Lua 5.1).
--
-- new({map, event, page}) -> vm
-- run(vm, api, budget=256) -> "yield"|"blocked"|"budget"|"done", payload
-- resume(vm), select(vm, zero_based_index|"cancel"|"default"),
-- battle_result(vm, 0=win|1=escape|2=lose) acknowledge pending commands.
-- pack(vm, api) / restore(saved, api) copy and validate cursor-only saves.
--
-- api.resolve(source) -> immutable raw row array [, revision string/number].
-- Common sources retain the invoking map/event/page and add common=<native ID>.
-- api.ready(row, vm, where) is optional; false retries without executing or
-- advancing. api.execute(row, vm, where) returns nil to continue, any other
-- serializable value to yield. 102/301 always wait for their result hook.
-- api.condition(parameters, vm, where) must return a boolean.
-- Callbacks must not mutate the VM or its immutable source rows.
--
-- where = {source, pc, next_pc, continuations, map, event, page, common, index}.
-- Row positions are one-based. Continuations are original raw rows. 101 also
-- supplies where.text; 302 supplies where.goods. Enrich a COPY in the host if
-- its presentation services need these fields on the row itself. 205's route
-- is in parameters[2]; its 505 annotations must not be executed a second time.
-- Source rows and jump indexes are never stored in the VM or in a save.
local M = { VERSION = 1, DEFAULT_BUDGET = 256, MAX_BUDGET = 4096 }
-- Indexes contain addresses only, never a reference back to the weak key.
-- Running sources are immutable; replace their rows or revision when editing.
local programs = setmetatable({}, { __mode = "k" })

local floor = math.floor
local structural = {
    [0] = true, [108] = true, [111] = true, [112] = true, [113] = true,
    [115] = true, [117] = true, [402] = true, [403] = true, [404] = true,
    [411] = true, [412] = true, [413] = true, [601] = true, [602] = true,
    [603] = true, [604] = true,
}
local continuation = { [401] = true, [408] = true, [505] = true, [605] = true, [657] = true }

local function check(ok, message)
    if not ok then error("event_vm: " .. message, 3) end
end

local function integer(value)
    return type(value) == "number" and value == floor(value)
        and value > -math.huge and value < math.huge
end

local function plain(value, label)
    check(type(value) == "table" and getmetatable(value) == nil, label .. " must be a plain table")
end

local function keys(value, allowed, label)
    plain(value, label)
    for key in pairs(value) do
        check(allowed[key], label .. " has unexpected field " .. tostring(key))
    end
end

local function array_size(value, label)
    plain(value, label)
    local size, highest = 0, 0
    for key in pairs(value) do
        check(integer(key) and key >= 1, label .. " must be a dense array")
        size = size + 1
        if key > highest then highest = key end
    end
    check(size == highest, label .. " must be a dense array")
    return size
end

-- Saves and host yield payloads are data only. Reject cycles, executable Lua,
-- userdata and metatables rather than relying on a particular save encoder.
local function copy(value, seen, depth)
    local kind = type(value)
    if kind == "nil" or kind == "string" or kind == "boolean" then return value end
    if kind == "number" then
        check(value == value and value > -math.huge and value < math.huge, "non-finite save number")
        return value
    end
    check(kind == "table", "non-serializable " .. kind)
    plain(value, "data")
    seen, depth = seen or {}, (depth or 0) + 1
    check(depth <= 256 and not seen[value], "cyclic or excessively nested data")
    seen[value] = true
    local result = {}
    for key, item in pairs(value) do
        check(type(key) == "string" or (type(key) == "number" and integer(key)), "invalid data key")
        result[key] = copy(item, seen, depth)
    end
    seen[value] = nil
    return result
end

-- Deterministic content fingerprint, without bit operations or platform APIs.
-- It detects stale sources; it is not authentication of player save files.
local function fingerprint(value)
    local a, b, seen = 17, 29, {}
    local function feed(text)
        for i = 1, #text do
            local byte = text:byte(i)
            a = (a * 131 + byte) % 2147483647
            b = (b * 65599 + byte) % 2147483629
        end
    end
    local function visit(item, depth)
        local kind = type(item)
        if kind == "nil" then feed("n;")
        elseif kind == "boolean" then feed(item and "t;" or "f;")
        elseif kind == "number" then
            check(item == item and item > -math.huge and item < math.huge, "non-finite source number")
            feed("d" .. string.format("%.17g", item) .. ";")
        elseif kind == "string" then
            feed("s" .. #item .. ":")
            feed(item)
        else
            plain(item, "source data")
            check(depth < 256 and not seen[item], "cyclic or excessively nested source")
            seen[item] = true
            local sorted = {}
            for key in pairs(item) do
                check(type(key) == "string" or (type(key) == "number" and integer(key)), "invalid source key")
                sorted[#sorted + 1] = key
            end
            table.sort(sorted, function(left, right)
                if type(left) ~= type(right) then return type(left) == "number" end
                return left < right
            end)
            feed("{")
            for _, key in ipairs(sorted) do visit(key, depth + 1); visit(item[key], depth + 1) end
            feed("}")
            seen[item] = nil
        end
    end
    visit(value, 0)
    return string.format("%08x%08x", a, b)
end

local function source_valid(source, allow_common)
    keys(source, { map = true, event = true, page = true, common = allow_common }, "source")
    for _, key in ipairs({ "map", "event", "page" }) do
        local value = source[key]
        check((type(value) == "string" and #value > 0) or (integer(value) and value > 0),
            "invalid source " .. key)
    end
    if source.common ~= nil then
        check(integer(source.common) and source.common > 0, "invalid common-event ID")
    end
end

local function same_invoker(left, right)
    return left.map == right.map and left.event == right.event and left.page == right.page
end

local function choice_config(row)
    local parameters = row.parameters
    local count = array_size(parameters[1], "choice labels")
    check(count > 0, "choice list is empty")
    for _, label in ipairs(parameters[1]) do check(type(label) == "string", "invalid choice label") end
    local cancel, default = parameters[2], parameters[3]
    if cancel == nil then cancel = -1 end
    if default == nil then default = 0 end
    check(integer(cancel) and cancel >= -2, "invalid choice cancel setting")
    -- Native setupChoices converts an out-of-range cancel choice into cancel.
    if cancel >= count then cancel = -2 end
    check(integer(default) and default >= -1 and default < count, "invalid choice default setting")
    return count, cancel, default
end

local function scope_at(stack, marker)
    local result = {}
    for _, block in ipairs(stack) do
        local scope = { pc = block.pc }
        if block.pc ~= marker then scope.arm = block.arm end
        result[#result + 1] = scope
    end
    return result
end

-- Index only row addresses and lexical scopes. Execution always reads the
-- original numeric row; there is no translated instruction tree.
local function index_rows(rows)
    local count = array_size(rows, "raw command list")
    local index = {
        count = count, blocks = {}, scopes = {}, owner = {},
        next_pc = {}, grouped = {}, arm_next = {}, breaks = {},
    }
    for pc = 1, count do
        local row = rows[pc]
        plain(row, "row " .. pc)
        check(integer(row.code) and row.code >= 0, "invalid command code at row " .. pc)
        check(integer(row.indent) and row.indent >= 0, "invalid indent at row " .. pc)
        plain(row.parameters, "parameters at row " .. pc)
        index.next_pc[pc] = pc + 1
        if continuation[row.code] then
            local owner = index.grouped[pc - 1] or (pc - 1)
            local head, previous = rows[owner], rows[pc - 1]
            local allowed = false
            if head and previous and row.indent == head.indent then
                if row.code == 401 then
                    allowed = head.code == 101 and (previous.code == 101 or previous.code == 401)
                    check(type(row.parameters[1]) == "string", "invalid text continuation")
                elseif row.code == 408 then
                    allowed = head.code == 108 and (previous.code == 108 or previous.code == 408)
                elseif row.code == 505 then
                    allowed = head.code == 205 and (previous.code == 205 or previous.code == 505)
                elseif row.code == 605 then
                    allowed = head.code == 302 and (previous.code == 302 or previous.code == 605)
                elseif row.code == 657 then
                    allowed = not structural[head.code] and not continuation[head.code]
                end
            end
            check(allowed, "orphan continuation at row " .. pc)
            index.grouped[pc] = owner
            index.next_pc[owner] = pc + 1
        end
    end

    local stack = {}
    local marker_kind = {
        [411] = "if", [412] = "if", [413] = "loop",
        [402] = "choice", [403] = "choice", [404] = "choice",
        [601] = "battle", [602] = "battle", [603] = "battle", [604] = "battle",
    }
    for pc = 1, count do
        if not index.grouped[pc] then
            local row, block = rows[pc], stack[#stack]
            local code = row.code
            local marker = marker_kind[code]
            if marker then
                check(block and block.kind == marker and block.indent == row.indent,
                    "unmatched structural marker at row " .. pc)
                index.owner[pc] = block.pc
                local branch_marker = marker == "choice" or marker == "battle"
                index.scopes[pc] = scope_at(stack, branch_marker and block.pc or nil)
                if code == 411 then
                    check(not block.else_pc, "duplicate else at row " .. pc)
                    block.else_pc, block.arm = pc, false
                elseif code == 402 or code == 403 or code == 601 or code == 602 or code == 603 then
                    local value
                    if code == 402 then
                        value = row.parameters[1]
                        check(integer(value) and value >= 0 and value < block.choice_count,
                            "invalid choice branch at row " .. pc)
                    elseif code == 403 then value = -2
                    else value = code - 601 end
                    check(not block.values[value], "duplicate result branch at row " .. pc)
                    block.values[value], block.arm = true, value
                    block.arms[#block.arms + 1] = pc
                else
                    block.finish = pc
                    stack[#stack] = nil
                end
            else
                check(row.indent == (block and block.indent + 1 or 0), "invalid body indent at row " .. pc)
                check(not block or (block.kind ~= "choice" and block.kind ~= "battle") or block.arm ~= nil,
                    "command before first result branch at row " .. pc)
                index.scopes[pc] = scope_at(stack)
                local kind
                if code == 111 then kind = "if"
                elseif code == 112 then kind = "loop"
                elseif code == 102 then kind = "choice"
                elseif code == 301 then
                    local following = rows[index.next_pc[pc]]
                    if following and following.indent == row.indent
                        and following.code >= 601 and following.code <= 604 then
                        kind = "battle"
                    end
                end
                if kind then
                    local opened = { pc = pc, kind = kind, indent = row.indent, arms = {}, values = {} }
                    if kind == "if" then opened.arm = true end
                    if kind == "choice" then
                        opened.choice_count, opened.cancel, opened.default = choice_config(row)
                    end
                    index.blocks[pc] = opened
                    stack[#stack + 1] = opened
                elseif code == 113 then
                    for at = #stack, 1, -1 do
                        if stack[at].kind == "loop" then index.breaks[pc] = stack[at].pc; break end
                    end
                    check(index.breaks[pc], "break outside loop at row " .. pc)
                elseif code == 117 then
                    check(integer(row.parameters[1]) and row.parameters[1] > 0,
                        "invalid common-event call at row " .. pc)
                end
            end
        end
    end
    check(#stack == 0, "unclosed structural block")
    index.scopes[count + 1] = {}
    for _, block in pairs(index.blocks) do
        for at, pc in ipairs(block.arms) do
            index.arm_next[pc] = block.arms[at + 1] or block.finish
        end
    end
    index.fingerprint = fingerprint(rows)
    return index
end

local function bind(source, api, cache, fresh)
    check(type(api) == "table" and type(api.resolve) == "function", "api.resolve is required")
    local rows, revision = api.resolve(copy(source))
    check(rows ~= nil, "source not found")
    check(revision == nil or type(revision) == "string" or type(revision) == "number", "invalid source revision")
    local binding = cache[rows]
    if not binding or binding.revision ~= revision then
        local cached = not fresh and programs[rows]
        local index = cached and cached.revision == revision and cached.index or index_rows(rows)
        programs[rows] = { revision = revision, index = index }
        binding = { rows = rows, revision = revision }
        for key, value in pairs(index) do binding[key] = value end
        cache[rows] = binding
    end
    local index = binding
    local signature = fingerprint({ source = source, rows = index.fingerprint, revision = revision })
    return index, signature
end

local function leaf(code)
    return not structural[code] and not continuation[code] and code ~= 102 and code ~= 301
end

local function validate(vm, api, allow_unbound, fresh)
    keys(vm, { version = true, source = true, frames = true, pending = true, done = true }, "VM")
    check(vm.version == M.VERSION, "unsupported save version")
    check(type(vm.done) == "boolean", "invalid completion flag")
    source_valid(vm.source, false)
    local length = array_size(vm.frames, "frames")
    check(length >= 1, "invalid frame count")
    local bindings, signatures, cache, active_common = {}, {}, {}, {}
    for at, frame in ipairs(vm.frames) do
        keys(frame, { source = true, pc = true, branches = true, signature = true, call_pc = true }, "frame")
        source_valid(frame.source, at > 1)
        check(same_invoker(frame.source, vm.source), "frame invoking event differs from root")
        if at > 1 then
            local common = frame.source.common
            check(common ~= nil, "invalid common frame")
            check(not active_common[common], "recursive common-event call " .. common)
            active_common[common] = true
        end
        local index, signature = bind(frame.source, api, cache, fresh)
        bindings[at], signatures[at] = index, signature
        check(integer(frame.pc) and frame.pc >= 1 and frame.pc <= index.count + 1, "invalid frame pc")
        check(not index.grouped[frame.pc], "cursor points inside continuation rows")
        local branch_count = array_size(frame.branches, "branches")
        if frame.signature == nil then
            check(allow_unbound and frame.pc == 1 and branch_count == 0 and not vm.pending and not vm.done,
                "missing source fingerprint")
        else
            check(type(frame.signature) == "string" and frame.signature == signature, "stale source fingerprint")
        end
        if at == 1 then
            check(frame.source.common == nil and frame.call_pc == nil, "invalid root frame")
        else
            check(frame.source.common ~= nil and integer(frame.call_pc), "invalid common frame")
            local parent, parent_index = vm.frames[at - 1], bindings[at - 1]
            local call = parent_index.rows[frame.call_pc]
            check(call and call.code == 117 and call.parameters[1] == frame.source.common
                and parent.pc == frame.call_pc + 1, "forged common-event ancestry")
            local call_scope = parent_index.scopes[frame.call_pc]
            check(call_scope and #call_scope == #parent.branches, "forged common-event call scope")
            for offset, expected in ipairs(call_scope) do
                local context = parent.branches[offset]
                check(context.pc == expected.pc and (expected.arm == nil or context.value == expected.arm),
                    "common event invoked from an unselected branch")
            end
        end
        local scope = index.scopes[frame.pc]
        check(scope and branch_count == #scope, "cursor branch depth does not match source")
        for offset, context in ipairs(frame.branches) do
            keys(context, { pc = true, kind = true, value = true }, "branch")
            local expected = scope[offset]
            check(context.pc == expected.pc, "cursor branch opener does not match source")
            local block = index.blocks[context.pc]
            check(block and context.kind == block.kind, "invalid branch kind")
            if block.kind == "loop" then
                check(context.value == nil, "loop has a branch selection")
            elseif block.kind == "if" then
                check(type(context.value) == "boolean", "invalid conditional branch value")
            elseif context.value == nil then
                local pending = vm.pending
                check(type(pending) == "table" and pending.kind == block.kind and pending.frame == at
                    and pending.pc == block.pc and frame.pc == index.next_pc[block.pc],
                    "missing branch result without a pending command")
            elseif block.kind == "choice" then
                check(integer(context.value) and ((context.value >= 0 and context.value < block.choice_count)
                    or (context.value == -2 and block.cancel == -2)), "invalid saved choice result")
            else
                check(integer(context.value) and context.value >= 0 and context.value <= 2, "invalid saved battle result")
            end
            if expected.arm ~= nil then
                check(context.value == expected.arm, "cursor is inside an unselected branch")
            end
        end
    end
    if vm.pending ~= nil then
        local pending = vm.pending
        keys(pending, {
            kind = true, frame = true, pc = true, next_pc = true, payload = true,
            choice_count = true, cancel = true, default = true,
        }, "pending command")
        check(pending.kind == "leaf" or pending.kind == "choice" or pending.kind == "battle", "invalid pending kind")
        check(pending.frame == length and integer(pending.pc), "invalid pending frame or pc")
        local frame, index = vm.frames[length], bindings[length]
        local row = index.rows[pending.pc]
        check(row and not index.grouped[pending.pc] and index.next_pc[pending.pc] == pending.next_pc
            and frame.pc == pending.next_pc, "pending cursor does not follow its command")
        check(pending.payload ~= nil, "missing pending payload")
        copy(pending.payload)
        if pending.kind == "choice" then
            check(row.code == 102, "pending choice is not a choice command")
            local count, cancel, default = choice_config(row)
            check(pending.choice_count == count and pending.cancel == cancel and pending.default == default,
                "forged choice configuration")
        else
            check(pending.choice_count == nil and pending.cancel == nil and pending.default == nil,
                "unexpected choice configuration")
            check((pending.kind == "battle" and row.code == 301) or (pending.kind == "leaf" and leaf(row.code)),
                "pending command kind does not match source")
        end
        local block = index.blocks[pending.pc]
        if block then
            local context = frame.branches[#frame.branches]
            check(context and context.pc == pending.pc and context.value == nil, "pending branch already selected")
        else
            -- A leaf must have the same lexical context on either side of its
            -- atomic execution, including at the boundary before a marker.
            local before = index.scopes[pending.pc]
            check(before and #before == #frame.branches, "forged pending branch depth")
            for at, expected in ipairs(before) do
                local context = frame.branches[at]
                check(context.pc == expected.pc and (expected.arm == nil or context.value == expected.arm),
                    "pending command was in a different branch")
            end
        end
    end
    if vm.done then
        check(length == 1 and not vm.pending and vm.frames[1].pc == bindings[1].count + 1
            and #vm.frames[1].branches == 0, "invalid completed cursor")
    end
    for at, frame in ipairs(vm.frames) do frame.signature = signatures[at] end
    return bindings, cache
end

local function location(frame, pc, index)
    local source = copy(frame.source)
    local where = {
        source = source, pc = pc, index = pc, next_pc = index.next_pc[pc], continuations = {},
        map = source.map, event = source.event, page = source.page, common = source.common,
    }
    local row, lines = index.rows[pc], {}
    if row.code == 302 then where.goods = { row.parameters } end
    for at = pc + 1, where.next_pc - 1 do
        local extra = index.rows[at]
        where.continuations[#where.continuations + 1] = extra
        if extra.code == 401 then lines[#lines + 1] = extra.parameters[1] end
        if extra.code == 605 then where.goods[#where.goods + 1] = extra.parameters end
    end
    if row.code == 101 then where.text = table.concat(lines, "\n") end
    return where
end

local function finish_frame(vm, bindings)
    if #vm.frames == 1 then
        local frame = vm.frames[1]
        frame.pc, frame.branches, vm.done = bindings[1].count + 1, {}, true
    else
        bindings[#vm.frames] = nil
        vm.frames[#vm.frames] = nil
    end
end

local function push_branch(frame, block, value)
    frame.branches[#frame.branches + 1] = { pc = block.pc, kind = block.kind, value = value }
end

local function pending_command(vm, kind, pc, next_pc, payload, row)
    local pending = {
        kind = kind, frame = #vm.frames, pc = pc, next_pc = next_pc,
        payload = copy(payload == nil and { kind = kind } or payload),
    }
    if kind == "choice" then
        pending.choice_count, pending.cancel, pending.default = choice_config(row)
    end
    vm.pending = pending
    return "yield", copy(pending.payload)
end

function M.new(source)
    source_valid(source, false)
    return {
        version = M.VERSION, source = copy(source), done = false,
        frames = { { source = copy(source), pc = 1, branches = {} } },
    }
end

function M.run(vm, api, budget)
    if budget == nil then budget = M.DEFAULT_BUDGET end
    check(integer(budget) and budget >= 0, "budget must be a non-negative integer")
    budget = math.min(budget, M.MAX_BUDGET)
    local bindings, cache = validate(vm, api, true)
    if vm.done then return "done", nil end
    if vm.pending then return "yield", copy(vm.pending.payload) end
    for _ = 1, budget do
        local frame, index = vm.frames[#vm.frames], bindings[#vm.frames]
        local pc = frame.pc
        local row = index.rows[pc]
        if not row then
            finish_frame(vm, bindings)
        else
            local code = row.code
            local block = index.blocks[pc]
            if code == 0 and row.indent == 0 then
                finish_frame(vm, bindings)
            elseif code == 0 or code == 108 then
                -- Nested 0 rows are native empty-branch placeholders.
                frame.pc = index.next_pc[pc]
            elseif code == 115 then
                finish_frame(vm, bindings)
            elseif code == 117 then
                local source = copy(vm.source)
                source.common = row.parameters[1]
                -- Authored common-event calls must be acyclic. Their actual
                -- call graph bounds the stack; do not impose an unrelated
                -- fixed depth that rejects valid, longer authored chains.
                for _, active in ipairs(vm.frames) do
                    check(active.source.common ~= source.common, "recursive common-event call " .. source.common)
                end
                local child_index, signature = bind(source, api, cache)
                frame.pc = pc + 1
                vm.frames[#vm.frames + 1] = {
                    source = source, pc = 1, branches = {}, signature = signature, call_pc = pc,
                }
                bindings[#vm.frames] = child_index
            elseif code == 111 then
                check(type(api.condition) == "function", "api.condition is required")
                local result = api.condition(row.parameters, vm, location(frame, pc, index))
                check(type(result) == "boolean", "api.condition must return a boolean")
                if result then
                    push_branch(frame, block, true)
                    frame.pc = pc + 1
                elseif block.else_pc then
                    push_branch(frame, block, false)
                    frame.pc = block.else_pc + 1
                else frame.pc = block.finish + 1 end
            elseif code == 411 then
                frame.pc = index.blocks[index.owner[pc]].finish + 1
                frame.branches[#frame.branches] = nil
            elseif code == 412 or code == 404 or code == 604 then
                frame.branches[#frame.branches] = nil
                frame.pc = pc + 1
            elseif code == 112 then
                push_branch(frame, block)
                frame.pc = pc + 1
            elseif code == 113 then
                local opener = index.breaks[pc]
                while frame.branches[#frame.branches].pc ~= opener do
                    frame.branches[#frame.branches] = nil
                end
                frame.branches[#frame.branches] = nil
                frame.pc = index.blocks[opener].finish + 1
            elseif code == 413 then
                frame.pc = index.owner[pc] + 1
            elseif code == 402 or code == 403 or code == 601 or code == 602 or code == 603 then
                local selected = frame.branches[#frame.branches].value
                local arm
                if code == 402 then arm = row.parameters[1]
                elseif code == 403 then arm = -2
                else arm = code - 601 end
                if selected == arm then frame.pc = pc + 1
                else frame.pc = index.arm_next[pc] end
            else
                local where = location(frame, pc, index)
                if api.ready ~= nil then
                    check(type(api.ready) == "function", "api.ready must be a function")
                    if api.ready(row, vm, where) == false then return "blocked", nil end
                end
                check(type(api.execute) == "function", "api.execute is required for code " .. code)
                local payload = api.execute(row, vm, where)
                -- No PC change occurs before the guard or a successful host
                -- execution. Unsupported opcodes therefore reach the host.
                if payload ~= nil then payload = copy(payload) end
                frame.pc = index.next_pc[pc]
                if code == 102 or code == 301 then
                    if block then push_branch(frame, block) end
                    return pending_command(vm, code == 102 and "choice" or "battle", pc, frame.pc, payload, row)
                elseif payload ~= nil then
                    return pending_command(vm, "leaf", pc, frame.pc, payload, row)
                end
            end
        end
        if vm.done then return "done", nil end
    end
    return "budget", nil
end

local function pending_for(vm, kind)
    local pending = vm.pending
    check(not vm.done and pending and pending.kind == kind, "no pending " .. kind .. " command")
    local frame = vm.frames[pending.frame]
    check(pending.frame == #vm.frames and frame and frame.pc == pending.next_pc, "invalid pending cursor")
    return pending, frame
end

function M.resume(vm)
    pending_for(vm, "leaf")
    vm.pending = nil
    return true
end

function M.select(vm, selection)
    local pending, frame = pending_for(vm, "choice")
    if selection == "default" then
        check(pending.default >= 0, "choice has no default")
        selection = pending.default
    elseif selection == "cancel" or selection == -2 then
        check(pending.cancel ~= -1, "choice cancellation is disabled")
        selection = pending.cancel
    end
    check(integer(selection) and ((selection >= 0 and selection < pending.choice_count)
        or (selection == -2 and pending.cancel == -2)), "invalid choice selection")
    local context = frame.branches[#frame.branches]
    check(context and context.pc == pending.pc and context.kind == "choice" and context.value == nil,
        "invalid pending choice branch")
    context.value, vm.pending = selection, nil
    return true
end

M.choose = M.select

function M.battle_result(vm, result)
    local pending, frame = pending_for(vm, "battle")
    check(integer(result) and result >= 0 and result <= 2, "invalid battle result")
    local context = frame.branches[#frame.branches]
    -- A native 301 may have no 601..604 block at all. It still waits for the
    -- battle host, which owns game-over / escape eligibility and battle rules.
    if context and context.pc == pending.pc then
        check(context.kind == "battle" and context.value == nil, "invalid pending battle branch")
        context.value = result
    end
    vm.pending = nil
    return true
end

-- Possible successors without evaluating conditions or running commands.
-- Author validation shares the VM's block/continuation parser.
function M.flow(rows)
    local index, edges = index_rows(rows), {}
    for pc, row in ipairs(rows) do
        if not index.grouped[pc] then
            local code, block = row.code, index.blocks[pc]
            local owner = index.blocks[index.owner[pc]]
            if block and block.kind == "if" then
                edges[pc] = {index.next_pc[pc], (block.else_pc or block.finish) + 1}
            elseif block and (block.kind == "choice" or block.kind == "battle") then
                edges[pc] = {}
                for _, arm in ipairs(block.arms) do edges[pc][#edges[pc]+1] = arm + 1 end
                -- Some result values intentionally have no authored arm.
                if block.kind == "battle" or block.cancel == -2 and not block.values[-2] then
                    edges[pc][#edges[pc]+1] = block.finish + 1
                end
            elseif code == 411 or code == 402 or code == 403 or code >= 601 and code <= 603 then
                edges[pc] = {owner.finish + 1}
            elseif code == 413 then edges[pc] = {index.next_pc[owner.pc]}
            elseif code == 113 then edges[pc] = {index.blocks[index.breaks[pc]].finish + 1}
            elseif code == 115 or code == 0 and row.indent == 0 then edges[pc] = {#rows + 1}
            else edges[pc] = {index.next_pc[pc]} end
        end
    end
    return edges
end

function M.pack(vm, api)
    local saved = copy(vm)
    validate(saved, api, true, true)
    return saved
end

function M.restore(saved, api)
    local vm = copy(saved)
    validate(vm, api, false, true)
    return vm
end

return M
