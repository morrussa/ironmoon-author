-- Boolean composition of the existing, read-only native condition tests.
local M = {}
local function shape(node)
    assert(type(node) == "table", "Invalid composed condition")
    local key, count
    count = 0
    for name in pairs(node) do key, count = name, count + 1 end
    assert(count == 1 and (key == "all" or key == "any" or key == "not" or key == "test" or key == "ref"),
        "A composed condition must have exactly one of all/any/not/test/ref")
    return key
end

function M.validate(node, leaf, depth, resolve, active)
    depth = depth or 0
    assert(depth <= 8, "Composed condition nesting exceeds 8")
    local key = shape(node)
    if key == "ref" then
        assert(type(node.ref) == "string" and resolve, "Named condition needs a valid resolver")
        active = active or {}
        assert(not active[node.ref], "Recursive named condition " .. node.ref)
        active[node.ref] = true
        M.validate(assert(resolve(node.ref), "Missing named condition " .. node.ref),leaf,depth+1,resolve,active)
        active[node.ref] = nil
    elseif key == "test" then
        assert(type(node.test) == "table" and ({[0]=true,[1]=true,[2]=true,[4]=true,[8]=true})[node.test[1]],
            "Composed conditions support switches, variables, self switches, party and items")
        assert(node.test[1] ~= 4 or node.test[3] == 0, "Composed actor condition must check party membership")
        leaf(node.test)
    elseif key == "not" then M.validate(node["not"],leaf,depth+1,resolve,active)
    else
        local children = node[key]
        assert(type(children) == "table" and #children >= 1 and #children <= 16, "Condition group needs 1–16 children")
        for index in pairs(children) do
            assert(type(index) == "number" and index >= 1 and index <= #children and index % 1 == 0,
                "Condition children must be an array")
        end
        for _, child in ipairs(children) do M.validate(child,leaf,depth+1,resolve,active) end
    end
end

function M.evaluate(node, leaf, report, depth, resolve, active)
    depth = depth or 0
    assert(depth <= 8, "Composed condition nesting exceeds 8")
    local key = shape(node)
    if key == "ref" then
        assert(resolve and type(node.ref)=="string", "Named condition needs a valid resolver")
        active=active or {}
        assert(not active[node.ref], "Recursive named condition " .. node.ref)
        active[node.ref]=true
        local matched=M.evaluate(assert(resolve(node.ref),"Missing named condition " .. node.ref),leaf,report,depth+1,resolve,active)
        active[node.ref]=nil
        if report then report({kind="named",expression=node,matched=matched}) end
        return matched
    elseif key == "test" then
        local matched = leaf(node.test)
        if report then report({kind="test",test=node.test,matched=matched}) end
        return matched
    elseif key == "not" then
        local matched = not M.evaluate(node["not"],leaf,report,depth+1,resolve,active)
        if report then report({kind="negated",expression=node,matched=matched}) end
        return matched
    elseif key == "all" then
        for _, child in ipairs(node.all) do if not M.evaluate(child,leaf,report,depth+1,resolve,active) then return false end end
        return true
    else
        for _, child in ipairs(node.any) do if M.evaluate(child,leaf,report,depth+1,resolve,active) then return true end end
        return false
    end
end
return M
