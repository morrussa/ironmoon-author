-- Author-owned narrative definitions. Numeric storage remains compatible with existing saves.
local M = {}
local function id(value)
    return type(value) == "string" and #value > 0 and #value <= 80 and value:match("^[%w_-]+$")
end
local function whole(value)
    return type(value) == "number" and value % 1 == 0 and math.abs(value) < 1000000000
end
local function records(rows, label)
    assert(type(rows) == "table", label .. " must be an array")
    local found, count = {}, 0
    for key, row in pairs(rows) do
        count = count + 1
        assert(type(key) == "number" and key >= 1 and key <= #rows and key % 1 == 0, label .. " must be dense")
        assert(type(row) == "table" and id(row.id) and not found[row.id], label .. ": invalid/duplicate identity")
        assert(type(row.name) == "string" and #row.name > 0 and #row.name <= 240, label .. ": name required")
        assert(row.retired == nil or type(row.retired) == "boolean", label .. ": invalid retired flag")
        found[row.id] = row
    end
    assert(count == #rows, label .. " must be dense")
    return found
end
function M.accepts(definition, value)
    if definition.type == "boolean" then return type(value) == "boolean" end
    if not whole(value) then return false end
    if definition.type == "enum" then
        for _, option in ipairs(definition.values) do if option.value == value then return true end end
        return false
    end
    return definition.type == "integer"
end
function M.validate(schema, bindings)
    if schema == nil then return end
    assert(type(schema) == "table" and schema.version == 1, "Unsupported narrative schema")
    local people = records(schema.people or {}, "People")
    local threads = records(schema.threads or {}, "Story threads")
    local states = records(schema.states or {}, "World states")
    local predicates = records(schema.predicates or {}, "Named conditions")
    for _, predicate in pairs(predicates) do
        require("main.rebuilder.conditions").validate(predicate.expression,function(p)
            assert(p[1] ~= 2, "Shared conditions cannot depend on an implicit self switch")
        end,0,function(key) return predicates[key] and predicates[key].expression end)
    end
    local slots = {}
    for _, definition in pairs(states) do
        assert(definition.kind == "switch" or definition.kind == "variable", "Invalid state storage kind")
        assert(whole(definition.number) and definition.number >= 1 and definition.number <= 5000, "Invalid state number")
        local slot = definition.kind .. ":" .. definition.number
        assert(not slots[slot], "Duplicate narrative state slot " .. slot)
        slots[slot] = true
        if bindings then
            assert((bindings[definition.kind == "switch" and "switches" or "variables"] or {})[tostring(definition.number)],
                "Missing narrative state binding " .. slot)
        end
        assert(definition.kind == "switch" and definition.type == "boolean"
            or definition.kind == "variable" and (definition.type == "integer" or definition.type == "enum"),
            "State type disagrees with storage")
        assert(definition.owner == nil or definition.owner == "" or people[definition.owner] or threads[definition.owner],
            "Unknown state owner")
        assert(definition.meaning == nil or ({fact=true,knowledge=true,attitude=true,evidence=true})[definition.meaning],
            "Unknown narrative meaning")
        if definition.type == "enum" then
            local options, values = records(definition.values, "Enum values"), {}
            assert(next(options), "Enum needs values")
            for _, option in pairs(options) do
                assert(whole(option.value) and not values[option.value], "Duplicate/invalid enum code")
                values[option.value] = true
            end
        end
        assert(M.accepts(definition, definition.default), "Invalid default for " .. definition.name)
    end
    for _, effect in pairs(records(schema.effects or {}, "Consequences")) do
        if effect.when then
            require("main.rebuilder.conditions").validate(effect.when,function(p)
                assert(p[1] ~= 2, "Consequences need explicit world conditions")
            end,0,function(key) return predicates[key] and predicates[key].expression end)
        end
        assert(type(effect.writes)=="table" and #effect.writes>0, "Consequence needs state changes")
        local written,count={},0
        for index,write in pairs(effect.writes) do
            count=count+1
            assert(type(index)=="number" and index>=1 and index<=#effect.writes and index%1==0
                and type(write)=="table" and states[write.state] and not written[write.state], "Invalid/duplicate consequence write")
            assert(M.accepts(states[write.state],write.value),"Invalid consequence value")
            written[write.state]=true
        end
        assert(count==#effect.writes,"Invalid consequence writes")
    end
end
function M.definition(schema, kind, number)
    for _, definition in ipairs(schema and schema.states or {}) do
        if definition.kind == kind and definition.number == number then return definition end
    end
end
function M.resolver(schema)
    return function(id)
        for _, predicate in ipairs(schema and schema.predicates or {}) do
            if predicate.id == id then return predicate.expression end
        end
    end
end
function M.links(schema, links)
    if not links then return end
    for _, category in ipairs({"people","threads"}) do
        local available, seen = {}, {}
        for _, record in ipairs(schema and schema[category] or {}) do available[record.id] = true end
        local count = 0
        for index, value in pairs(links[category] or {}) do
            count = count + 1
            assert(type(index)=="number" and index>=1 and index<=#links[category] and index%1==0
                and available[value] and not seen[value], "Unknown/duplicate narrative identity: " .. tostring(value))
            seen[value]=true
        end
        assert(count==#(links[category] or {}), "Invalid narrative association")
    end
end
function M.check_write(schema, kind, number, value)
    local definition = M.definition(schema, kind, number)
    assert(not definition or M.accepts(definition, value), "Invalid value for narrative state "
        .. (definition and definition.name or tostring(number)))
    return value
end
function M.contract(schema, bindings)
    local result = {}
    for _, definition in ipairs(schema and schema.states or {}) do
        local values = {}
        for _, option in ipairs(definition.values or {}) do values[option.id] = option.value end
        result[definition.id] = {kind=definition.kind,type=definition.type,
            key=bindings[definition.kind == "switch" and "switches" or "variables"][tostring(definition.number)],
            values=values}
    end
    for _, effect in ipairs(schema and schema.effects or {}) do
        result["effect:"..effect.id]={kind="effect",type="once",key=effect.id,values={}}
    end
    return result
end
function M.compatible(previous, current)
    assert(type(previous) == "table", "Invalid saved narrative contract")
    for key, old in pairs(previous) do
        local now = current[key]
        assert(type(old) == "table" and now and old.kind == now.kind and old.type == now.type and old.key == now.key,
            "Narrative state identity/storage changed: " .. tostring(key) .. "; explicit save migration required")
        assert(type(old.values) == "table", "Invalid saved enum contract")
        for option, code in pairs(old.values) do
            assert(now.values[option] == code, "Narrative enum meaning changed: " .. tostring(key)
                .. "/" .. tostring(option) .. "; explicit save migration required")
        end
    end
end
function M.compatible_definitions(previous, current)
    local function slots(schema)
        local bindings = {switches={},variables={}}
        for _, definition in ipairs(schema and schema.states or {}) do
            bindings[definition.kind == "switch" and "switches" or "variables"][tostring(definition.number)]
                = definition.kind .. ":" .. definition.number
        end
        return M.contract(schema, bindings)
    end
    M.compatible(slots(previous), slots(current))
    for _, category in ipairs({"people","threads","predicates","effects"}) do
        local ids = {}
        for _, record in ipairs(current[category] or {}) do ids[record.id] = true end
        for _, record in ipairs(previous and previous[category] or {}) do
            assert(ids[record.id], "Retire referenced narrative identities instead of deleting: " .. record.name)
        end
    end
end
function M.ensure(state, maps)
    require("main.rebuilder.variables").ensure(state, maps)
    local seen, contracts = {}, state.author_contracts or {}
    assert(type(contracts) == "table", "Invalid narrative contracts")
    for _, map in pairs(maps) do
        local author = map.reactor
        if author and author.world_schema and not seen[author.project_id] then
            seen[author.project_id] = true
            M.validate(author.world_schema, author.bindings)
            local contract = M.contract(author.world_schema, author.bindings)
            if contracts[author.project_id] then M.compatible(contracts[author.project_id], contract) end
            for _, definition in ipairs(author.world_schema.states or {}) do
                local key = contract[definition.id].key
                local category = definition.kind == "switch" and "flags" or "variables"
                state[category] = state[category] or {}
                local value = state[category][key]
                if value == nil then value = definition.default end
                M.check_write(author.world_schema, definition.kind, definition.number, value)
                state[category][key] = value
            end
            contracts[author.project_id] = contract
        end
    end
    for project in pairs(contracts) do assert(seen[project], "Narrative project missing: " .. tostring(project)) end
    if state.author_effects then
        assert(type(state.author_effects)=="table","Invalid consequence history")
        for project, effects in pairs(state.author_effects) do
            assert(contracts[project] and type(effects)=="table","Unknown consequence project")
            for key,value in pairs(effects) do
                assert(contracts[project]["effect:"..key] and value==true,"Unknown consequence history")
            end
        end
    end
    if next(contracts) then state.author_contracts = contracts end
end
return M
