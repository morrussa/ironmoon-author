-- Ordinary numbered variables. Missing type entries retain RM numeric behavior.
local M = {}
function M.kind(author, id)
    return (author.variable_types or {})[tostring(id)] or "number"
end
function M.valid(value, kind)
    if kind == "string" then return type(value) == "string" and #value <= 16384 end
    return type(value) == "number" and value == value and math.abs(value) < 1000000000
end
function M.default(author, id)
    return M.kind(author, id) == "string" and "" or 0
end
function M.validate(author)
    assert(type(author.variable_types or {}) == "table", "Invalid variable types")
    for id, kind in pairs(author.variable_types or {}) do
        assert(type(id) == "string" and id:match("^[1-9]%d*$") and tonumber(id) <= 5000
            and author.bindings.variables[id] and kind == "string", "Invalid string variable declaration")
        for _, definition in ipairs(author.world_schema and author.world_schema.states or {}) do
            assert(definition.kind ~= "variable" or definition.number ~= tonumber(id),
                "A declared numeric world state cannot also be a string variable")
        end
    end
end
function M.ensure(state, maps)
    local seen = {}
    for _, map in pairs(maps) do
        local author = map.reactor
        if author then
            M.validate(author)
            for id, key in pairs(author.bindings.variables or {}) do
                local kind = M.kind(author, id)
                assert(not seen[key] or seen[key] == kind, "Inconsistent variable types across maps")
                seen[key] = kind
                local value = (state.variables or {})[key]
                if value ~= nil then assert(M.valid(value, kind), "Saved variable type changed: " .. key) end
                if value == nil and kind == "string" then
                    state.variables = state.variables or {}
                    state.variables[key] = ""
                end
            end
        end
    end
    for key, value in pairs(state.variables or {}) do
        if type(value) == "string" then assert(seen[key] == "string", "Saved string variable is no longer declared: " .. key) end
    end
end
return M
