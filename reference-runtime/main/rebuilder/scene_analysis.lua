-- Static scene facts shared by validation and author edits. Never runs commands.
local VM = require("main.rebuilder.event_vm")
local M = {}

function M.targets(row)
    local p, refs = row.parameters or {}, {}
    local function add(id, path)
        if id ~= nil then refs[#refs+1] = {id=id,path=path} end
    end
    if row.code == 203 or row.code == 205 then add(p[1],{1}) end
    if row.code == 203 and p[2] == 2 then add(p[3],{3}) end
    if row.code == 111 and p[1] == 6 then add(p[2],{2}) end
    if row.code == 122 and p[4] == 3 and p[5] == 5 then add(p[6],{6}) end
    if row.code == 214 then refs[#refs+1] = {id=0,existence_only=true} end
    if row.code == 357 and p[1] == "Ironmoon" and
        (p[2] == "actor_action" or p[2] == "camera" and (p[4] or {}).mode == "focus") then
        local id = (p[4] or {}).target
        if id and id ~= "" then add(id == "this" and 0 or id == "player" and -1 or id,{4,"target"}) end
    end
    return refs
end

function M.locations(row)
    local p = row.parameters or {}
    if row.code == 203 and p[2] == 0 then
        return {{x=p[3],y=p[4],path={3,4}}}
    elseif row.code == 357 and p[1] == "Ironmoon" and p[2] == "camera" and (p[4] or {}).mode == "pan" then
        return {{x=tonumber(p[4].x),y=tonumber(p[4].y),path={4,"x","y"},kind="camera point"}}
    end
    return {}
end

-- entry = {rows, flow}; commons maps numeric IDs to entries.
-- Facts include all branch/loop paths and return from common calls to the caller.
function M.invocations(entry, incoming, commons, resolve_map)
    local facts, active, cache = {}, {}, {}
    local function walk(current, map)
        if not current.flow then return {} end
        if current.uncertain then map = "?" end
        local key = tostring(current) .. ":" .. tostring(map)
        if active[key] then return {["?"]=true} end
        if cache[key] then return cache[key] end
        active[key] = true
        local states, pending, outcomes = {[1]={[map]=true}}, {{pc=1,map=map}}, {}
        facts[current] = facts[current] or {}
        local at = 1
        local function enqueue(pc, destination)
            states[pc] = states[pc] or {}
            if not states[pc][destination] then
                states[pc][destination] = true
                pending[#pending+1] = {pc=pc,map=destination}
            end
        end
        while pending[at] do
            local node = pending[at]; at = at + 1
            if current.uncertain then node.map = "?" end
            local row = current.rows[node.pc]
            if not row then outcomes[node.map] = true
            else
                facts[current][node.pc] = facts[current][node.pc] or {}
                facts[current][node.pc][node.map] = true
                local destinations = {[node.map]=true}
                if current.uncertain then destinations = {["?"]=true} end
                if row.code == 201 and not current.uncertain then
                    local p = row.parameters
                    destinations = {[p[1] == 0 and resolve_map(p[2]) or "?"]=true}
                elseif row.code == 117 then
                    local called = commons[row.parameters[1]]
                    destinations = called and walk(called,node.map) or {["?"]=true}
                end
                for _, next_pc in ipairs(current.flow[node.pc] or {}) do
                    for destination in pairs(destinations) do enqueue(next_pc,destination) end
                end
            end
        end
        active[key], cache[key] = nil, outcomes
        return outcomes
    end
    walk(entry,incoming)
    return facts
end

-- A small raw author view: maps = {{id,events={{id,ironmoonId,pages={{list}}}}}},
-- commons = {{id,trigger,list}}. No geometry, assets, catalog or game state needed.
function M.references(view, locations)
    local maps, commons, roots, result = {}, {}, {}, {}
    local function entry(rows, source)
        rows = rows or {}
        local ok, flow = pcall(VM.flow,rows)
        if not ok then
            -- An incomplete editor draft cannot prove any target is unreferenced.
            flow = {}
            for index in ipairs(rows) do flow[index] = {index+1} end
        end
        return {rows=rows,flow=flow,source=source,uncertain=not ok}
    end
    for _, common in ipairs(view.commons or {}) do
        commons[common.id] = entry(common.list,{common=common.id})
    end
    for _, map in ipairs(view.maps) do
        assert(type(map.id) == "number" and not maps[map.id],"Invalid or duplicate scene map")
        maps[map.id] = map
        for _, event in ipairs(map.events or {}) do
            for page, value in ipairs(event.pages or {}) do
                roots[#roots+1] = {map=map.id,event=event.id,stable=event.ironmoonId,
                    entry=entry(value.list,{map=map.id,event=event.id,page=page})}
            end
        end
        for _, common in ipairs(view.commons or {}) do
            if (common.trigger or 0) ~= 0 then
                roots[#roots+1] = {map=map.id,event=0,entry=commons[common.id]}
            end
        end
    end
    for _, root in ipairs(roots) do
        local facts = M.invocations(root.entry,root.map,commons,function(id) return maps[id] and id or "?" end)
        for current, rows in pairs(facts) do
            for index, possible in pairs(rows) do
                for _, target in ipairs(locations and M.locations(current.rows[index]) or M.targets(current.rows[index])) do
                    if target.id ~= -1 then
                        local destinations = {}
                        for id in pairs(possible) do destinations[#destinations+1] = id end
                        table.sort(destinations,function(a,b) return tostring(a) < tostring(b) end)
                        result[#result+1] = {source=current.source,index=index,path=target.path,
                            value=target.id,maps=destinations,invoker={map=root.map,event=root.event,stable=root.stable}}
                    end
                end
            end
        end
    end
    table.sort(result,function(a,b)
        local function key(r)
            local s, i = r.source, r.invoker
            return table.concat({s.map or 0,s.event or 0,s.page or 0,s.common or 0,r.index,i.map,i.event},":")
        end
        return key(a) < key(b)
    end)
    return result
end

return M
