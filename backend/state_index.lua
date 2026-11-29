-- Author references only. This index does not evaluate conditions or execute events.
local json = require("backend.json")
local M = {}

function M.build(view)
    local states, ordered, calls, warnings = {}, json.array(), json.array(), json.array()
    local predicates = {}
    local effects = {}
    for _, record in ipairs((((view.system or {}).ironmoonWorld or {}).predicates) or {}) do predicates[record.id] = record end
    for _, record in ipairs((((view.system or {}).ironmoonWorld or {}).effects) or {}) do effects[record.id] = record end
    local function state(kind, id, owner)
        if kind ~= "self" and (type(id) ~= "number" or id < 1 or id % 1 ~= 0 or id > 5000) then return end
        local key = kind .. ":" .. tostring(owner or "") .. ":" .. tostring(id)
        if not states[key] then
            local names = (view.system or {})[kind == "switch" and "switches" or "variables"] or {}
            local name = kind == "self" and ("独立开关 " .. tostring(id)) or names[id + 1]
            states[key] = {key=key, kind=kind, id=id, owner=owner, name=name or "",
                uses=json.array()}
            for _, definition in ipairs(((view.system or {}).ironmoonWorld or {}).states or {}) do
                if definition.kind == kind and definition.number == id then states[key].definition = definition end
            end
            ordered[#ordered + 1] = states[key]
        end
        return states[key]
    end
    local function use(kind, id, mode, source, detail, owner)
        local entry = state(kind, id, owner)
        if not entry then return end
        entry.uses[#entry.uses + 1] = {mode=mode, source=source, detail=detail}
    end
    local function range(kind, first, last, mode, source)
        if type(first) ~= "number" or type(last) ~= "number" then return end
        for id = math.max(1, first), math.min(5000, last) do use(kind,id,mode,source,"指令") end
    end
    local function route(rows, source)
        for _, row in ipairs(rows or {}) do
            if row.code == 27 or row.code == 28 then use("switch",(row.parameters or {})[1],"write",source,"移动路线") end
        end
    end
    local function expression(node,source,owner,depth)
        if type(node) ~= "table" then return end
        depth = depth or 0
        assert(depth <= 8, "组合条件最多嵌套 8 层。")
        if node.ref then
            local predicate = assert(predicates[node.ref], "Missing named condition " .. tostring(node.ref))
            expression(predicate.expression,source,owner,depth+1)
        end
        local p = node.test
        if p then
            if p[1] == 0 then use("switch",p[2],"read",source,"组合条件")
            elseif p[1] == 1 then
                use("variable",p[2],"read",source,"组合条件")
                if p[3] == 1 then use("variable",p[4],"read",source,"组合比较来源") end
            elseif p[1] == 2 then use("self",p[2],"read",source,"组合条件",owner) end
        end
        if node["not"] then expression(node["not"],source,owner,depth+1) end
        for _, child in ipairs(node.all or node.any or {}) do expression(child,source,owner,depth+1) end
    end
    local function scan(rows, origin, owner)
        for at, row in ipairs(rows or {}) do
            local p, code = row.parameters or {}, row.code
            local source = {}
            for key, value in pairs(origin) do source[key] = value end
            source.index = at - 1
            if code == 357 and p[1]=="Ironmoon" and p[2]=="consequence" then
                local effect=assert(effects[(p[4] or {}).effect_id],"Missing consequence")
                expression(effect.when,source,owner)
                for _, write in ipairs(effect.writes or {}) do
                    for _, definition in ipairs(((view.system or {}).ironmoonWorld or {}).states or {}) do
                        if definition.id==write.state then use(definition.kind,definition.number,"write",source,
                            "后果「"..effect.name.."」赋为 "..tostring(write.value)) end
                    end
                end
            elseif code == 121 then range("switch",p[1],p[2],"write",source)
            elseif code == 122 then
                range("variable",p[1],p[2],"write",source)
                if p[3] ~= 0 then range("variable",p[1],p[2],"read",source) end
                if p[4] == 1 then use("variable",p[5],"read",source,"运算来源") end
            elseif code == 111 then
                if p[1] == 100 then expression(p[2],source,owner)
                elseif p[1] == 0 then use("switch",p[2],"read",source,"分支条件")
                elseif p[1] == 1 then
                    use("variable",p[2],"read",source,"分支条件")
                    if p[3] == 1 then use("variable",p[4],"read",source,"比较来源") end
                elseif p[1] == 2 then use("self",p[2],"read",source,"分支条件",owner) end
            elseif code == 123 then use("self",p[1],"write",source,"指令",owner)
            elseif code == 117 then calls[#calls + 1] = {common=p[1], source=source}
            elseif code == 103 or code == 104 then use("variable",p[1],"write",source,"输入结果")
            elseif code == 201 and p[1] == 1 then
                for i=2,4 do use("variable",p[i],"read",source,"传送目的地") end
            elseif code == 203 and p[2] == 1 then
                use("variable",p[3],"read",source,"事件位置"); use("variable",p[4],"read",source,"事件位置")
            elseif code == 205 then route(type(p[2]) == "table" and p[2].list,source)
            elseif code == 125 and p[2] == 1 then use("variable",p[3],"read",source,"数量")
            elseif (code == 126 or code == 127 or code == 128) and p[3] == 1 then use("variable",p[4],"read",source,"数量")
            elseif code == 301 and p[1] == 1 then use("variable",p[2],"read",source,"遭遇编号")
            elseif code == 311 or code == 312 or code == 314 then
                if p[1] == 1 then use("variable",p[2],"read",source,"队员编号") end
                if code ~= 314 and p[4] == 1 then use("variable",p[5],"read",source,"数量") end
            elseif (code == 231 or code == 232) and p[4] == 1 then
                use("variable",p[5],"read",source,"图片位置"); use("variable",p[6],"read",source,"图片位置")
            elseif code == 401 or code == 405 then
                -- Escaped backslashes are literal text, as in message expansion.
                local text = tostring(p[1] or ""):gsub("\\\\", "")
                for id in text:gmatch("\\[Vv]%[(%d+)%]") do use("variable",tonumber(id),"read",source,"对白文本") end
            elseif code == 355 or code == 655 then
                warnings[#warnings + 1] = {source=source,message="脚本内容未分析；当前作者链不支持脚本指令。"}
            end
        end
    end
    for _, kind in ipairs({"switch","variable"}) do
        local names = (view.system or {})[kind == "switch" and "switches" or "variables"] or {}
        for at, name in ipairs(names) do if at > 1 and name ~= "" then state(kind,at-1) end end
    end
    for id, predicate in pairs(predicates) do expression(predicate.expression,{predicate=id},nil) end
    for id, effect in pairs(effects) do
        expression(effect.when,{effect=id},nil)
        for _, write in ipairs(effect.writes or {}) do
            for _, definition in ipairs(((view.system or {}).ironmoonWorld or {}).states or {}) do
                if definition.id==write.state then use(definition.kind,definition.number,"write",{effect=id},"后果定义") end
            end
        end
    end
    for _, map in ipairs(view.maps or {}) do
        for _, event in ipairs(map.events or {}) do
            local owner = tostring(map.id) .. ":" .. tostring(event.id)
            for index, page in ipairs(event.pages or {}) do
                local source = {map=map.id,event=event.id,page=index-1}
                local c = page.conditions or {}
                expression(c.ironmoon,source,owner)
                for _, key in ipairs({"switch1","switch2"}) do
                    if c[key .. "Valid"] then use("switch",c[key .. "Id"],"read",source,"页条件") end
                end
                if c.variableValid then use("variable",c.variableId,"read",source,"页条件") end
                if c.selfSwitchValid then use("self",c.selfSwitchCh,"read",source,"页条件",owner) end
                route(page.moveRoute and page.moveRoute.list,source)
                scan(page.list,source,owner)
            end
        end
    end
    for _, event in ipairs(view.commons or {}) do
        local source = {common=event.id}
        if event.trigger and event.trigger ~= 0 then use("switch",event.switchId,"read",source,"公共事件启动条件") end
        scan(event.list,source,"common:" .. event.id)
    end
    local function callers(id, path, active, result)
        if active[id] then
            warnings[#warnings+1]={message="公共事件调用循环未展开",source={common=id}}
            return
        end
        active[id]=true
        for _, call in ipairs(calls) do if call.common==id then
            local chain=json.array()
            for _, step in ipairs(path) do chain[#chain+1]=step end
            chain[#chain+1]=id
            if #result>=1000 then
                warnings[#warnings+1]={message="调用来源超过 1000 条，剩余路径未展开",source=call.source}
                break
            end
            if call.source.common then callers(call.source.common,chain,active,result)
            else result[#result+1]={source=call.source,chain=chain} end
        end end
        active[id]=nil
    end
    local indirect={}
    for _, entry in ipairs(ordered) do for _, usage in ipairs(entry.uses) do
        if usage.source.common then
            usage.callers=json.array()
            callers(usage.source.common,{}, {},usage.callers)
            if entry.kind=="self" then for _, caller in ipairs(usage.callers) do
                indirect[#indirect+1]={id=entry.id,mode=usage.mode,source=usage.source,
                    detail=usage.detail,owner=caller.source.map..":"..caller.source.event,caller=caller}
            end end
        end
    end end
    for _, usage in ipairs(indirect) do
        local entry=state("self",usage.id,usage.owner)
        entry.uses[#entry.uses+1]={mode=usage.mode,source=usage.source,detail="经公共调用 · "..usage.detail,
            callers=json.array({usage.caller})}
    end
    table.sort(ordered,function(a,b) return a.key < b.key end)
    return {version=1,states=ordered,calls=calls,warnings=warnings}
end
return M
