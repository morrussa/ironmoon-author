-- Read-only source validation. Requires only the native VM, never game services.
-- project({maps = {[native_map_id] = generated_map}, catalog = optional_catalog})
-- returns {ok, schema_version, errors, warnings, counts}. It never runs events.
local VM = require("main.rebuilder.event_vm")
local scenes = require("main.rebuilder.scene_analysis")
local world_schema = require("main.rebuilder.world_schema")
local M = {}

local sizes = {
    [0]={0}, [101]={4,5}, [102]={5}, [103]={2}, [104]={2}, [108]={1}, [111]={},
    [112]={0}, [113]={0}, [115]={0}, [117]={1}, [121]={3}, [122]={5,6,7},
    [123]={2}, [124]={2}, [125]={3,4}, [126]={4,5}, [127]={5,6}, [128]={5,6},
    [129]={3}, [134]={1}, [135]={1}, [136]={1}, [137]={1}, [201]={6}, [203]={5},
    [205]={2}, [211]={1}, [214]={0}, [216]={1}, [221]={0}, [222]={0}, [224]={3},
    [225]={4}, [230]={1}, [231]={10}, [232]={12,13}, [233]={2}, [235]={1},
    [241]={1}, [242]={1}, [243]={0}, [244]={0}, [245]={1}, [246]={1},
    [249]={1}, [250]={1}, [251]={0}, [301]={4}, [302]={5}, [311]={6}, [312]={5},
    [314]={2}, [351]={0}, [352]={0}, [353]={0}, [354]={0}, [357]={4}, [401]={1},
    [402]={2}, [403]={0}, [404]={0}, [408]={1}, [411]={0}, [412]={0}, [413]={0},
    [505]={1}, [601]={0}, [602]={0}, [603]={0}, [604]={0}, [605]={4}, [657]={1},
}
-- These rows belong to an owning command/block and cannot be inserted alone.
local editor_internal = {
    [0]=true,[401]=true,[402]=true,[403]=true,[404]=true,[408]=true,
    [411]=true,[412]=true,[413]=true,[505]=true,[601]=true,[602]=true,
    [603]=true,[604]=true,[605]=true,[657]=true,
}
local plugin_fields = {
    consequence={effect_id="text"},
    grant={source_id="ref:grant"}, steal={source_id="ref:steal"}, craft={recipe_id="ref:recipes"},
    equip={slot={"weapon","armor","accessory"},item_id="ref:equipment"},
    unequip={slot={"weapon","armor","accessory"}}, checkpoint={spawn="text"},
    menu={screen={"bag","equipment","craft","system","root","save_menu","load_menu"}},
    time_set={period={"dawn","day","dusk","night"}},
    time_control={mode={"auto","day","night","paused"},wait_enabled="boolean"},
    objective={text="text"}, recruit={actor_id="ref:companions"}, dismiss={actor_id="ref:companions"},
    cg_text={cg="text",text="text",speaker="text"}, black_text={text="text",speaker="text"},
    camera={mode={"pan","focus","follow","shake"},target="text",x="number",y="number",zoom="number",
        seconds="number",strength="number",frequency="number",wait="boolean"},
    picture={action={"show","move","hide"},slot="number",image="ref:pictures",x="number",y="number",
        width="number",height="number",angle="number",opacity="number",seconds="number",wait="boolean"},
    audio={action={"play","stop","fade","pause","resume"},channel={"music","ambience","effect","voice"},
        sound="ref:sounds",gain="number",pan="number",speed="number",loop="boolean",seconds="number",wait="boolean"},
    actor_action={target="text",action="ref:actions",speed="number",hold="boolean",wait="boolean"},
    portrait={speaker="text",expression="ref:expressions"}, presentation_mark={name="text"},
    presentation_restore={name="text"}, sequence_begin={skippable="boolean",restore="boolean"}, sequence_end={},
}
local plugin_required = {
    consequence={"effect_id"},
    grant={"source_id"},steal={"source_id"},craft={"recipe_id"},equip={"slot","item_id"},unequip={"slot"},
    menu={"screen"},time_set={"period"},time_control={"mode"},objective={"text"},recruit={"actor_id"},
    dismiss={"actor_id"},cg_text={"cg","text"},black_text={"text"},camera={"mode"},picture={"action","slot"},
    audio={"action","channel"},actor_action={"action"},portrait={"speaker","expression"},
    presentation_mark={"name"},presentation_restore={"name"},
}
local plugin_ref_literals = {
    actor_action = { action = { "reset" } },
    portrait = { expression = { "reset" } },
}
local presentation_plugins = {
    camera=true,picture=true,audio=true,actor_action=true,portrait=true,presentation_mark=true,
    presentation_restore=true,black_text=true,cg_text=true,sequence_end=true,
}
local route_sizes = { [14]=2,[15]=1,[27]=1,[28]=1,[29]=1,[35]=0,[36]=0,[37]=0,[38]=0,[42]=1 }
local route_npc = { [35]=true,[36]=true,[37]=true,[38]=true,[42]=true }
for code = 0, 29 do if not route_sizes[code] then route_sizes[code] = 0 end end
local categories = { "switches","variables","actors","items","weapons","armors","troops","maps" }
local directions = { [0]=true,[2]=true,[4]=true,[6]=true,[8]=true }

local function clone(value)
    if type(value) ~= "table" then return value end
    local out = {}
    for key, item in pairs(value) do out[key] = clone(item) end
    return out
end

function M.schema()
    local commands, plugins, routes = {}, {}, {}
    for code, counts in pairs(sizes) do
        commands[code] = { parameter_counts = clone(counts), editor_entry = not editor_internal[code] }
    end
    for op, fields in pairs(plugin_fields) do
        plugins[op] = { fields = clone(fields), required = clone(plugin_required[op] or {}),
            ref_literals = clone(plugin_ref_literals[op] or {}),
            presentation = presentation_plugins[op] == true }
    end
    for code, count in pairs(route_sizes) do
        routes[code] = { parameter_count = count, npc_only = route_npc[code] == true }
    end
    return { version=1, format="reactor_raw_v1", commands=commands, plugins=plugins, routes=routes,
        plugin_source="Ironmoon", plugin_values="raw_strings", condition_kinds={0,1,2,3,4,6,7,8,9,10,100},
        operand_kinds={0,1,2,3}, binding_categories=clone(categories),
        availability_only=true, structure_owner="main.rebuilder.event_vm" }
end

local function need(ok, message, field, code)
    if not ok then error({ code=code or "parameter", message=message, field=field }, 0) end
end
local function number(value, lo, hi)
    return type(value) == "number" and value == value and math.abs(value) <= 9007199254740991
        and (lo == nil or value >= lo) and (hi == nil or value <= hi)
end
local function integer(value, lo, hi)
    return number(value, lo, hi) and value % 1 == 0
end
local function native_key(key)
    local id = tonumber(key)
    return integer(id,1) and (type(key) == "number" or key == tostring(id)) and id or nil
end
local function default(value, fallback)
    if value == nil then return fallback end
    return value
end
local function plain(value, field)
    need(type(value) == "table" and getmetatable(value) == nil, "expected a plain table", field, "shape")
end
local function array(value, field)
    plain(value, field)
    local count, high = 0, 0
    for key in pairs(value) do
        need(integer(key, 1), "expected a dense array", field, "shape")
        count, high = count + 1, math.max(high, key)
    end
    need(count == high, "sparse array", field, "shape")
    return count
end
local function fields(value, allowed, field)
    plain(value, field)
    for key in pairs(value) do need(allowed[key], "unsupported field " .. tostring(key), field, "shape") end
end
local function contains(values, value)
    for _, candidate in ipairs(values) do if value == candidate then return true end end
    return false
end
local function nonempty(value)
    return type(value) == "string" and #value > 0
end
local function lookup(values, id)
    return values[id] or values[tostring(id)]
end
local function ordered(values)
    local out = {}
    for key in pairs(values) do out[#out + 1] = key end
    table.sort(out, function(a, b) return type(a) .. tostring(a) < type(b) .. tostring(b) end)
    return out
end
local function equal(a, b)
    if type(a) ~= type(b) then return false end
    if type(a) ~= "table" then return a == b end
    for key, value in pairs(a) do if not equal(value, b[key]) then return false end end
    for key in pairs(b) do if a[key] == nil then return false end end
    return true
end
local function diagnostic(ctx, problem)
    if type(problem) ~= "table" then problem = { code="shape", message=tostring(problem) } end
    return { code=problem.code, message=problem.message, field=problem.field,
        source=clone(ctx.source), index=ctx.index, route_index=ctx.route_index }
end
local function attempt(ctx, fn)
    local ok, err = pcall(fn)
    if not ok then ctx.report.errors[#ctx.report.errors + 1] = diagnostic(ctx, err) end
    return ok
end
local function warning(ctx, message, field)
    ctx.report.warnings[#ctx.report.warnings + 1] =
        diagnostic(ctx, { code="runtime_reference", message=message, field=field })
end

local function catalog_ref(ctx, category, id, field)
    need(nonempty(id) or integer(id, 1), "invalid content reference", field, "reference")
    local catalog = ctx.catalog[category]
    if not catalog and (category == "weapons" or category == "armors") and ctx.catalog.equipment then
        local equipment = ctx.catalog.equipment
        plain(equipment,"catalog.equipment")
        local slot = equipment[id]
        need(category == "weapons" and slot == "weapon" or category == "armors" and (slot == "armor" or slot == "accessory"),
            "unknown " .. category .. " reference " .. tostring(id),field,"reference")
        return
    end
    if catalog ~= nil then
        plain(catalog, "catalog." .. category)
        local found = lookup(catalog, id)
        -- Catalog exports can be ID arrays or ID-keyed definition/set tables.
        if type(id) == "number" and type(found) ~= "table" and found ~= true then found = nil end
        need(found ~= nil and found ~= false or contains(catalog, id),
            "unknown " .. category .. " reference " .. tostring(id), field, "reference")
    else
        local assets = ctx.map.reactor.bindings[category]
        if category == "pictures" or category == "sounds" then
            for _, value in pairs(assets or {}) do if value == id then return end end
        end
        warning(ctx, "content membership not supplied: " .. category .. "/" .. tostring(id), field)
    end
end

local variable_types = require("main.rebuilder.variables")
local function bound(ctx, category, id, field, allow_string)
    need(integer(id, 1), "invalid native " .. category .. " ID", field, "reference")
    local value = lookup(ctx.map.reactor.bindings[category] or {}, id)
    need(value ~= nil and value ~= false, "unmapped " .. category .. " ID " .. id, field, "reference")
    if category == "variables" and not allow_string then
        need(variable_types.kind(ctx.map.reactor,id) ~= "string",
            "a numeric variable is required",field)
    end
    return value
end

local function target(ctx, id, field)
    need(integer(id, -1), "invalid character target", field)
end

local function operand(ctx, kind, first, second, third, field, value_type)
    need(integer(kind, 0, 3), "unsupported operand kind (scripts are not supported)", field)
    if value_type == "string" then
        need(kind == 0 or kind == 1, "strings require text or another string variable",field)
        if kind == 0 then need(variable_types.valid(first,"string"),"invalid string constant",field)
        else
            bound(ctx,"variables",first,field,true)
            need(variable_types.kind(ctx.map.reactor,first) == "string","a string variable is required",field)
        end
        return
    end
    if kind == 0 then need(number(first), "invalid constant operand", field)
    elseif kind == 1 then bound(ctx, "variables", first, field)
    elseif kind == 2 then
        need(integer(first) and integer(second) and first <= second, "invalid random bounds", field)
    else
        need(integer(first) and integer(second) and integer(third), "invalid game-data operand", field)
        if first >= 0 and first <= 2 then bound(ctx, ({"items","weapons","armors"})[first+1], second, field)
        elseif first == 3 then
            need(integer(third, 2, 5), "unsupported actor query", field); bound(ctx, "actors", second, field)
        elseif first == 5 then
            need(integer(third, 0, 2), "unsupported character query", field); target(ctx, second, field)
        else need(first == 7 and contains({0,1,2,5}, second), "unsupported world query", field) end
    end
end

local function condition(ctx, p)
    local kind, count = p[1], #p
    local function shape(n) need(count == n, "malformed branch condition", "parameters") end
    if kind == 100 then
        shape(2)
        require("main.rebuilder.conditions").validate(p[2],function(test) condition(ctx,test) end,
            0,world_schema.resolver(ctx.map.reactor.world_schema))
    elseif kind == 0 then
        shape(3); bound(ctx,"switches",p[2],"parameters[2]")
        need(integer(p[3],0,1),"invalid switch state","parameters[3]")
    elseif kind == 1 then
        shape(5); bound(ctx,"variables",p[2],"parameters[2]",true)
        need(integer(p[3],0,1) and integer(p[5],0,5),"unsupported comparison","parameters")
        local value_type = variable_types.kind(ctx.map.reactor,p[2])
        need(value_type ~= "string" or p[5] == 0 or p[5] == 5,"strings support = and !=","parameters")
        operand(ctx,p[3],p[4],nil,nil,"parameters[4]",value_type)
        local definition = world_schema.definition(ctx.map.reactor.world_schema, "variable", p[2])
        if definition and definition.type == "enum" then
            need(p[3] == 0 and (p[5] == 0 or p[5] == 5), "enum comparisons require a named constant and = or !=", "parameters")
            world_schema.check_write(ctx.map.reactor.world_schema,"variable",p[2],p[4])
        end
    elseif kind == 2 then
        shape(3); need(contains({"A","B","C","D"},p[2]) and integer(p[3],0,1),"invalid self switch","parameters")
    elseif kind == 3 or kind == 7 then
        shape(3); need(integer(p[2],0) and integer(p[3],0,kind == 3 and 1 or 2),"invalid timer/gold condition","parameters")
    elseif kind == 4 then
        bound(ctx,"actors",p[2],"parameters[2]")
        if p[3] == 0 then shape(3)
        else
            shape(4)
            if p[3] == 1 then need(type(p[4]) == "string","invalid actor name","parameters[4]")
            else
                local category = ({[3]="skills",[4]="weapons",[5]="armors"})[p[3]]
                need(category,"unsupported actor condition","parameters[3]")
                bound(ctx,category,p[4],"parameters[4]")
            end
        end
    elseif kind == 6 then
        shape(3); target(ctx,p[2],"parameters[2]")
        need(p[3] ~= 0 and directions[p[3]],"invalid facing","parameters[3]")
    elseif kind == 8 or kind == 9 or kind == 10 then
        shape(kind == 8 and 2 or 3); bound(ctx,({[8]="items",[9]="weapons",[10]="armors"})[kind],p[2],"parameters[2]")
        need(kind == 8 or type(p[3]) == "boolean","invalid equipment policy","parameters[3]")
    else need(false,"unsupported condition kind " .. tostring(kind),"parameters[1]") end
end

local function text(ctx, value, field)
    need(type(value) == "string","text must be a string",field)
    local at = 1
    while true do
        local slash = value:find("\\", at, true)
        if not slash then return end
        local rest = value:sub(slash + 1)
        local token, id = rest:match("^([VvNnPp])%[(%d+)%]")
        if token then
            if token:upper() ~= "P" then
                bound(ctx,token:upper() == "V" and "variables" or "actors",tonumber(id),field,true)
            else need(integer(tonumber(id),1),"invalid party text index",field) end
            at = slash + #id + 4
        elseif rest:sub(1,1) == "\\" or rest:sub(1,1):upper() == "G" then at = slash + 2
        else need(false,"unsupported message control code",field) end
    end
end

local function route(ctx, raw, actor, autonomous)
    fields(raw,{list=true,["repeat"]=true,skippable=true,wait=true},"route")
    for _, key in ipairs({"repeat","skippable","wait"}) do
        need(raw[key] == nil or type(raw[key]) == "boolean","route flag must be boolean","route." .. key)
    end
    need(autonomous or not (raw["repeat"] and raw.wait),"repeating route cannot wait for completion","route.wait")
    local count = array(raw.list,"route.list")
    need(count > 0,"route list is empty","route.list")
    for at, command in ipairs(raw.list) do
        ctx.route_index = at
        fields(command,{code=true,parameters=true},"route.list")
        local code, p = command.code, command.parameters or {}
        need(route_sizes[code] ~= nil,"unsupported route command " .. tostring(code),"route.code","unsupported")
        need(array(p,"route.parameters") == route_sizes[code],"wrong route parameter count","route.parameters")
        if code == 0 then need(at == count,"data after route terminator","route.list")
        elseif code == 14 then need(integer(p[1],-128,128) and integer(p[2],-128,128),"invalid jump","route.parameters")
        elseif code == 15 then need(integer(p[1],0,3600),"invalid route wait","route.parameters[1]")
        elseif code == 27 or code == 28 then bound(ctx,"switches",p[1],"route.parameters[1]")
        elseif code == 29 then need(integer(p[1],1,6),"invalid route speed","route.parameters[1]")
        elseif route_npc[code] then
            need(actor ~= -1,"appearance route requires an NPC","route.code")
            if code == 42 then need(integer(p[1],0,255),"invalid route opacity","route.parameters[1]") end
        end
    end
    need(raw.list[count].code == 0,"missing route terminator","route.list")
    ctx.route_index = nil
    ctx.report.counts.routes = ctx.report.counts.routes + 1
end

local function plugin(ctx, p)
    local op, args = p[2], p[4]
    need(p[1] == "Ironmoon" and plugin_fields[op] and type(p[3]) == "string",
        "unsupported plugin operation","parameters","unsupported")
    fields(args,plugin_fields[op],"parameters[4]")
    if op=="consequence" then
        local found
        for _, effect in ipairs(ctx.map.reactor.world_schema and ctx.map.reactor.world_schema.effects or {}) do
            if effect.id==args.effect_id then found=effect end
        end
        need(found,"missing consequence "..tostring(args.effect_id),"parameters[4].effect_id","reference")
        if found and found.when then condition(ctx,{100,found.when}) end
    end
    for _, key in ipairs(plugin_required[op] or {}) do
        need(args[key] ~= nil,"missing plugin argument " .. key,"parameters[4]." .. key)
    end
    local values = {}
    for key, value in pairs(args) do
        local rule, field = plugin_fields[op][key], "parameters[4]." .. key
        need(type(value) == "string","plugin arguments must retain their raw strings",field)
        if type(rule) == "table" then need(contains(rule,value),"unsupported plugin domain value",field)
        elseif rule == "number" then
            need(value == "" or number(tonumber(value)),"invalid plugin number",field)
            values[key] = tonumber(value)
        elseif rule == "boolean" then need(contains({"","true","false"},value),"invalid plugin boolean",field)
        elseif rule:sub(1,4) == "ref:" and not contains((plugin_ref_literals[op] or {})[key] or {},value) then
            catalog_ref(ctx,rule:sub(5),value,field)
        end
    end
    local ranges = {seconds={0,3600},zoom={.5,4},opacity={0,1},gain={0,1},pan={-1,1},
        strength={0,64},frequency={1,60},width={0,163840},height={0,163840},angle={-36000,36000}}
    for key, limits in pairs(ranges) do
        if values[key] ~= nil then
            need(number(values[key],limits[1],limits[2]),"plugin number outside supported range","parameters[4]." .. key)
        end
    end
    if op == "picture" then
        need(integer(values.slot,1,100),"invalid picture slot","parameters[4].slot")
        need(args.action ~= "show" or nonempty(args.image),"picture show needs image","parameters[4].image")
        for _, key in ipairs({"width","height"}) do
            need(values[key] == nil or values[key] > 0,"picture size must be positive","parameters[4]." .. key)
        end
    elseif op == "audio" then
        need(args.action ~= "play" or nonempty(args.sound),"audio play needs sound","parameters[4].sound")
        need(args.action ~= "fade" or values.gain ~= nil,"audio fade needs gain","parameters[4].gain")
        need(values.speed == nil or number(values.speed,.1,4),"invalid audio speed","parameters[4].speed")
        need(not (args.action == "play" and args.wait == "true" and args.loop ~= "true" and (values.seconds or 0) > 0),
            "waiting for sound and fading in are separate operations","parameters[4].wait")
    elseif op == "actor_action" then
        need(values.speed == nil or number(values.speed,.1,4),"invalid action speed","parameters[4].speed")
    elseif op == "camera" then
        need(args.mode ~= "pan" or (values.x ~= nil and values.y ~= nil),"camera pan needs coordinates","parameters[4]")
        if args.mode == "pan" then
            need(values.x >= 0 and values.y >= 0,"camera point must be nonnegative","parameters[4]")
        end
    elseif op == "checkpoint" and args.spawn and args.spawn ~= "" then
        ctx.entry.spawns = ctx.entry.spawns or {}
        ctx.entry.spawns[#ctx.entry.spawns+1] = {id=args.spawn,index=ctx.index}
    elseif op == "portrait" and args.expression ~= "reset" and ctx.catalog.expression_speakers then
        need(ctx.catalog.expression_speakers[args.expression] == args.speaker,
            "portrait expression belongs to another speaker","parameters[4].speaker","reference")
    elseif op == "cg_text" then catalog_ref(ctx,"pictures",args.cg,"parameters[4].cg") end
    if args.text then text(ctx,args.text,"parameters[4].text") end
    if op == "sequence_begin" then ctx.entry.has_sequence = true end
end

local function command(ctx, row)
    local code, p = row.code, row.parameters
    local supported = sizes[code]
    need(supported,"unsupported command " .. tostring(code),"code","unsupported")
    local count = array(p,"parameters")
    need(code == 111 or contains(supported,count),"wrong command parameter count","parameters")
    local function int(at, lo, hi) need(integer(p[at],lo,hi),"invalid integer/domain value","parameters[" .. at .. "]") end
    local function num(at, lo, hi) need(number(p[at],lo,hi),"invalid numeric/domain value","parameters[" .. at .. "]") end
    local function bool(at) need(type(p[at]) == "boolean","expected boolean","parameters[" .. at .. "]") end
    local function ref(category, at) return bound(ctx,category,p[at],"parameters[" .. at .. "]") end
    if code == 101 then
        need(p[1] == "" and p[2] == 0,"native faces are unsupported; use portrait operation","parameters")
        int(3,0,2); int(4,0,2); need(count == 4 or type(p[5]) == "string","invalid speaker","parameters[5]")
    elseif code == 401 then text(ctx,p[1],"parameters[1]")
    elseif code == 108 or code == 408 or code == 657 then need(type(p[1]) == "string","invalid annotation","parameters[1]")
    elseif code == 102 then
        local choices = array(p[1],"parameters[1]")
        need(choices >= 1 and choices <= 6,"choice count must be 1..6","parameters[1]")
        for _, label in ipairs(p[1]) do need(type(label) == "string","invalid choice label","parameters[1]") end
        int(2,-2,choices-1); int(3,-1,choices-1)
        need(p[4] == 2 and p[5] == 0,"unsupported choice placement/background","parameters")
    elseif code == 402 then int(1,0); need(type(p[2]) == "string","invalid choice branch label","parameters[2]")
    elseif code == 103 or code == 104 then
        ref("variables",1); int(2,1,code == 103 and 8 or 4)
        local definition = world_schema.definition(ctx.map.reactor.world_schema,"variable",p[1])
        need(not definition or definition.type ~= "enum", "input results require an integer variable", "parameters[1]")
    elseif code == 111 then condition(ctx,p)
    elseif code == 117 then
        int(1,1); need(ctx.commons[p[1]],"missing common event " .. p[1],"parameters[1]","reference")
        ctx.entry.calls[#ctx.entry.calls+1] = { id=p[1],index=ctx.index }
    elseif code == 121 or code == 122 then
        int(1,1,9999); int(2,p[1],9999); int(3,0,code == 121 and 1 or 5)
        for id = p[1],p[2] do bound(ctx,code == 121 and "switches" or "variables",id,"parameters[1..2]",true) end
        if code == 122 then
            int(4,0,3)
            -- Reactor retains unused Game Data fields when switching operand
            -- type. Validate the active prefix; preserve every trailing field.
            need(count >= ({[0]=5,5,6,7})[p[4]],"wrong operand parameter count","parameters")
            local value_type = variable_types.kind(ctx.map.reactor,p[1])
            need(value_type ~= "string" or p[3] == 0,"strings require assignment","parameters[3]")
            operand(ctx,p[4],p[5],p[6],p[7],"parameters[4..7]",value_type)
            for id = p[1],p[2] do
                need(variable_types.kind(ctx.map.reactor,id) == value_type,
                    "mixed variable types in range","parameters[1..2]")
                local definition = world_schema.definition(ctx.map.reactor.world_schema,"variable",id)
                if definition and definition.type == "enum" then
                    need(p[3] == 0 and p[4] == 0, "enum writes require assignment of a named constant", "parameters")
                    world_schema.check_write(ctx.map.reactor.world_schema,"variable",id,p[5])
                end
            end
        end
    elseif code == 123 then
        need(contains({"A","B","C","D"},p[1]),"invalid self switch","parameters[1]"); int(2,0,1)
    elseif code == 124 then int(1,0,1); int(2,0)
    elseif code == 125 then
        int(1,0,1); int(2,0,2)
        need(count == (p[2] == 2 and 4 or 3),"wrong gold operand size","parameters")
        operand(ctx,p[2],p[3],p[4],nil,"parameters[2..4]")
    elseif code == 126 or code == 127 or code == 128 then
        ref(({[126]="items",[127]="weapons",[128]="armors"})[code],1); int(2,0,1); int(3,0,2)
        need(count == (code == 126 and 4 or 5) + (p[3] == 2 and 1 or 0),"wrong inventory operand size","parameters")
        operand(ctx,p[3],p[4],p[code == 126 and 5 or 6],nil,"parameters[3..6]")
        if p[3] ~= 1 then int(4,0,1000000); if p[3] == 2 then int(count,p[4],1000000) end end
        if code ~= 126 then bool(5) end
    elseif code == 129 then ref("actors",1); int(2,0,1); need(p[3] == false,"actor reinitialization unsupported","parameters[3]")
    elseif (code >= 134 and code <= 137) or code == 211 or code == 216 then int(1,0,1)
    elseif code == 201 then
        ctx.entry.has_transfer = true
        int(1,0,1); need(directions[p[5]],"invalid transfer facing","parameters[5]"); int(6,0,2)
        if p[1] == 0 then
            local binding = ref("maps",2)
            local destination = ctx.maps[type(binding) == "table" and binding.target or binding]
            need(destination,"missing transfer map","parameters[2]","reference")
            int(3,0,destination.width-1); int(4,0,destination.height-1)
        else for at = 2,4 do ref("variables",at) end end
        warning(ctx,"post-transfer map/character availability is checked by runtime","parameters")
    elseif code == 203 then
        target(ctx,p[1],"parameters[1]"); int(2,0,2); need(directions[p[5]],"invalid facing","parameters[5]")
        if p[2] == 2 then target(ctx,p[3],"parameters[3]"); int(4,0)
        elseif p[2] == 0 then
            int(3,0); int(4,0)
        else for at = 3,4 do operand(ctx,p[2],p[at],nil,nil,"parameters[" .. at .. "]") end end
    elseif code == 205 then target(ctx,p[1],"parameters[1]"); route(ctx,p[2],p[1],false)
    elseif code == 230 then int(1,0,3600)
    elseif code == 224 then
        need(array(p[1],"parameters[1]") == 4,"flash needs RGBA","parameters[1]")
        for _, v in ipairs(p[1]) do need(integer(v,0,255),"invalid flash color","parameters[1]") end
        int(2,0); bool(3)
    elseif code == 225 then num(1,0,64); num(2,1,60); int(3,0); bool(4)
    elseif code == 231 or code == 232 then
        int(1,1,100); int(3,0,1); int(4,0,1); num(7,0,2000); num(8,0,2000); num(9,0,255)
        need(p[7] > 0 and p[8] > 0 and p[10] == 0,"invalid picture size/blend","parameters")
        operand(ctx,p[4],p[5],nil,nil,"parameters[5]"); operand(ctx,p[4],p[6],nil,nil,"parameters[6]")
        if code == 231 then
            need(nonempty(p[2]) and (ctx.map.reactor.bindings.pictures or {})[p[2]],"unmapped picture","parameters[2]","reference")
        else int(11,0); bool(12); if p[13] ~= nil then int(13,0,3) end end
    elseif code == 233 or code == 235 then int(1,1,100); if code == 233 then num(2,-90,90) end
    elseif code == 241 or code == 245 or code == 249 or code == 250 then
        local audio = p[1]
        fields(audio,{name=true,volume=true,pitch=true,pan=true},"parameters[1]")
        need(type(audio.name) == "string","invalid sound name","parameters[1].name")
        for key, limits in pairs({volume={90,0,100},pitch={100,50,150},pan={0,-100,100}}) do
            local value = audio[key]; if value == nil then value = limits[1] end
            need(number(value,limits[2],limits[3]),"invalid audio value","parameters[1]." .. key)
        end
        local category = ({[241]="bgm",[245]="bgs",[249]="me",[250]="se"})[code]
        need(audio.name == "" or (ctx.map.reactor.bindings.sounds or {})[category .. "/" .. audio.name],
            "unmapped sound","parameters[1].name","reference")
    elseif code == 242 or code == 246 then num(1,0)
    elseif code == 301 then
        need(p[1] == 0,"battle must reference a direct troop","parameters[1]"); ref("troops",2); bool(3); bool(4)
    elseif code == 302 or code == 605 then
        int(1,0,2); local item = ref(({"items","weapons","armors"})[p[1]+1],2); int(3,0,1); int(4,0)
        if p[3] == 0 then catalog_ref(ctx,"item_prices",item,"parameters[2]") end
        if code == 302 then bool(5) end
    elseif code == 311 or code == 312 or code == 314 then
        int(1,0,1); int(2,0)
        if p[1] == 1 or p[2] ~= 0 then ref(p[1] == 1 and "variables" or "actors",2) end
        if code ~= 314 then int(3,0,1); int(4,0,1); operand(ctx,p[4],p[5],nil,nil,"parameters[5]") end
        if code == 311 then bool(6) end
    elseif code == 357 then plugin(ctx,p)
    end
end

local function page_conditions(ctx, c)
    fields(c,{switch1Valid=true,switch1Id=true,switch2Valid=true,switch2Id=true,variableValid=true,
        variableId=true,variableValue=true,rrVariableOp=true,selfSwitchValid=true,selfSwitchCh=true,
        itemValid=true,itemId=true,actorValid=true,actorId=true,ironmoon=true},"rm_conditions")
    for _, key in ipairs({"switch1","switch2","variable","selfSwitch","item","actor"}) do
        need(c[key .. "Valid"] == nil or type(c[key .. "Valid"]) == "boolean","invalid condition flag","rm_conditions." .. key)
        if c[key .. "Valid"] then
            if key == "selfSwitch" then need(contains({"A","B","C","D"},c.selfSwitchCh),"invalid self switch","rm_conditions.selfSwitchCh")
            else bound(ctx,key:sub(1,6) == "switch" and "switches" or key .. "s",c[key .. "Id"],"rm_conditions." .. key .. "Id") end
        end
    end
    if c.variableValid then
        need(number(c.variableValue) and integer(c.rrVariableOp or 1,0,5),"invalid variable page condition","rm_conditions")
        condition(ctx,{1,c.variableId,0,c.variableValue,c.rrVariableOp or 1})
    end
    if c.ironmoon ~= nil then require("main.rebuilder.conditions").validate(c.ironmoon,function(test) condition(ctx,test) end,
        0,world_schema.resolver(ctx.map.reactor.world_schema)) end
end

local function validate_list(ctx, rows)
    if not attempt(ctx,function()
        local count = array(rows,"rm_list")
        need(count > 0 and rows[count].code == 0 and rows[count].indent == 0,"missing event terminator","rm_list","structure")
        local source = {map=ctx.source.map,event=ctx.source.event,page=ctx.source.page}
        local ok, err = pcall(VM.pack,VM.new(source),{resolve=function() return rows end})
        need(ok,tostring(err),"rm_list","structure")
        ctx.entry.flow = VM.flow(rows)
    end) then return end
    local sequence, route_owner, route_copies = nil, nil, {}
    for at, row in ipairs(rows) do
        local here = {}
        for key, value in pairs(ctx) do here[key] = value end
        here.index = at
        ctx.report.counts.commands = ctx.report.counts.commands + 1
        attempt(here,function()
            fields(row,{code=true,indent=true,parameters=true},"row")
            need(row.code ~= 0 or row.indent > 0 or at == #rows,"data after event terminator","code","structure")
            command(here,row)
            for _, ref in ipairs(scenes.targets(row)) do
                ref.index = at
                ref.field = ref.path and ("parameters[" .. ref.path[1] .. "]"
                    .. (ref.path[2] and "." .. ref.path[2] or "")) or "code"
                ctx.entry.targets[#ctx.entry.targets+1] = ref
            end
            for _, location in ipairs(scenes.locations(row)) do
                location.index = at
                ctx.entry.locations = ctx.entry.locations or {}
                ctx.entry.locations[#ctx.entry.locations+1] = location
            end
        end)
        attempt(here,function()
            local code, p = row.code, row.parameters
            if code == 357 and p[2] == "sequence_begin" then
                need(not sequence,"nested presentation sequence","parameters[2]","sequence")
                sequence = row.indent
            elseif code == 357 and p[2] == "sequence_end" then
                need(sequence ~= nil and sequence == row.indent,"unmatched sequence end","parameters[2]","sequence")
                sequence = nil
            elseif sequence ~= nil then
                need(row.indent == sequence and (code == 101 or code == 401 or code == 230 or code == 108
                    or code == 408 or code == 657 or code == 357 and presentation_plugins[p[2]]),
                    "presentation sequence contains control flow or gameplay","code","sequence")
            end
            if code == 205 then route_owner, route_copies = row, {}
            elseif code == 505 and route_owner then route_copies[#route_copies+1] = p[1] end
            if route_owner and (not rows[at+1] or rows[at+1].code ~= 505) then
                if #route_copies > 0 then
                    local route_rows = route_owner.parameters[2].list
                    need(#route_copies == #route_rows-1,"route annotations differ from route","parameters","route")
                    for n, copied in ipairs(route_copies) do
                        need(equal(copied,route_rows[n]),"route annotations differ from route","parameters","route")
                    end
                end
                route_owner = nil
            end
        end)
    end
    attempt(ctx,function() need(sequence == nil,"missing sequence_end","rm_list","sequence") end)
end

local function context(report, map, entry, maps, catalog, commons, objects)
    return {report=report,map=map,entry=entry,source=entry.source,maps=maps,catalog=catalog,commons=commons,objects=objects}
end

local function check_call_graph(base, commons)
    local color = {}
    for _, id in ipairs(ordered(commons)) do
        if not color[id] then
            local stack = {{id=id,at=1}}
            color[id] = 1
            while #stack > 0 do
                local frame = stack[#stack]
                local edge = commons[frame.id].calls[frame.at]
                if not edge then color[frame.id] = 2; stack[#stack] = nil
                else
                    frame.at = frame.at + 1
                    if commons[edge.id] then
                        if color[edge.id] == 1 then
                            local ctx = context(base.report,base.map,commons[frame.id],base.maps,base.catalog,commons,base.objects)
                            ctx.index = edge.index
                            attempt(ctx,function() need(false,"recursive common-event call " .. edge.id,"parameters[1]","recursion") end)
                        elseif not color[edge.id] then
                            color[edge.id] = 1; stack[#stack+1] = {id=edge.id,at=1}
                        end
                    end
                end
            end
        end
    end
end

local function invocation_maps(ctx)
    return scenes.invocations(ctx.entry,ctx.map.id,ctx.commons,function(id)
        local binding = lookup(ctx.map.reactor.bindings.maps,id)
        local destination = ctx.maps[type(binding) == "table" and binding.target or binding]
        return destination and destination.id or "?"
    end)
end

local function check_invocation(ctx, object, background)
    local visited, queue = {}, {ctx.entry}
    local facts = invocation_maps(ctx)
    local at = 1
    while queue[at] do
        local entry = queue[at]; at = at + 1
        entry.invoked = true
        for _, edge in ipairs(entry.calls) do
            if not visited[edge.id] and ctx.commons[edge.id] then
                visited[edge.id] = true; queue[#queue+1] = ctx.commons[edge.id]
            end
        end
    end
    for _, entry in ipairs(queue) do
        local here = context(ctx.report,ctx.map,entry,ctx.maps,ctx.catalog,ctx.commons,ctx.objects)
        here.source = clone(entry.source)
        here.source.event, here.source.page = ctx.source.event, ctx.source.page
        local function in_maps(index, field, check)
            here.index = index
            local possible = {[ctx.map.id]=true}
            if index then possible = (facts[entry] or {})[index] or {} end
            for id in pairs(possible or {}) do
                attempt(here,function()
                    if id == "?" then
                        warning(here,"scene target/location requires runtime validation because this invocation can transfer to a variable map",field)
                    else check(ctx.maps[id]) end
                end)
            end
        end
        if background and entry.has_sequence then
            attempt(here,function() need(false,"background invocation cannot begin presentation sequence","trigger","sequence") end)
        end
        for _, ref in ipairs(entry.targets) do
            in_maps(ref.index,ref.field,function(map)
                if ref.id ~= -1 then
                    local target_object
                    for _, candidate in ipairs(map.events or {}) do
                        if ref.id == 0 and candidate.id == object.id or ref.id ~= 0
                            and (candidate.id == ref.id or candidate.rm_event_id == ref.id) then
                            target_object = candidate; break
                        end
                    end
                    need(target_object and (ref.existence_only or type(target_object.actor) == "table"),
                        "missing character target " .. ref.id .. " in " .. map.id,ref.field,"reference")
                end
            end)
        end
        for _, location in ipairs(entry.locations or {}) do
            in_maps(location.index,"parameters[3..4]",function(map)
                need(location.x < map.width and location.y < map.height,
                    (location.kind or "location") .. " outside map " .. map.width .. "x" .. map.height,"parameters[3..4]")
            end)
        end
        for _, spawn in ipairs(entry.spawns or {}) do
            in_maps(spawn.index,"parameters[4].spawn",function(map)
                need((map.spawns or {})[spawn.id],"unknown checkpoint spawn " .. spawn.id,"parameters[4].spawn","reference")
            end)
        end
    end
end

function M.project(bundle)
    local report = {ok=false,schema_version=1,errors={},warnings={},counts={maps=0,pages=0,commons=0,commands=0,routes=0}}
    local root = {report=report,source={}}
    if not attempt(root,function()
        plain(bundle,"bundle"); plain(bundle.maps,"maps")
        if bundle.catalog ~= nil then plain(bundle.catalog,"catalog") end
    end) then return report end
    local maps, valid, project_id = {}, {}, nil
    for _, key in ipairs(ordered(bundle.maps)) do
        local map = bundle.maps[key]
        local ctx = {report=report,source={map=key}}
        if attempt(ctx,function()
            plain(map,"map"); plain(map.reactor,"reactor")
            need(nonempty(map.id) and integer(map.width,1) and integer(map.height,1),"invalid map identity/dimensions","map")
            need(map.reactor.version == 1 and nonempty(map.reactor.project_id) and integer(map.reactor.map_id,1),
                "unsupported Reactor identity/version","reactor")
            need(not project_id or project_id == map.reactor.project_id,"mixed project IDs","reactor.project_id")
            project_id = map.reactor.project_id
            need(not maps[map.id] and not maps[map.reactor.map_id],"duplicate map identity","map.id","reference")
            plain(map.reactor.bindings,"bindings")
            for _, category in ipairs(categories) do plain(map.reactor.bindings[category],"bindings." .. category) end
            plain(map.reactor.common_events or {},"common_events")
            variable_types.validate(map.reactor)
            if map.reactor.world_schema then world_schema.validate(map.reactor.world_schema, map.reactor.bindings) end
            array(map.events or {},"events")
        end) then
            maps[map.id], maps[map.reactor.map_id], maps[tostring(map.reactor.map_id)] = map,map,map
            valid[#valid+1] = map
        end
    end
    attempt(root,function() need(#valid > 0,"bundle has no valid maps","maps","shape") end)
    for _, map in ipairs(valid) do
        report.counts.maps = report.counts.maps + 1
        local commons, objects, stable, pages = {}, {}, {}, {}
        local dummy = {source={map=map.id},calls={},targets={}}
        local base = context(report,map,dummy,maps,bundle.catalog or {},commons,objects)
        for _, predicate in ipairs(map.reactor.world_schema and map.reactor.world_schema.predicates or {}) do
            attempt(base,function() condition(base,{100,predicate.expression}) end)
        end
        for _, effect in ipairs(map.reactor.world_schema and map.reactor.world_schema.effects or {}) do
            if effect.when then attempt(base,function() condition(base,{100,effect.when}) end) end
        end
        for _, key in ipairs(ordered(map.reactor.common_events or {})) do
            local record, id = map.reactor.common_events[key], native_key(key)
            attempt(base,function()
                plain(record,"common_event")
                need(integer(id,1) and record.id == id and not commons[id],"invalid/duplicate common ID","common_events","reference")
                need(integer(default(record.trigger,0),0,2),"invalid common trigger","common.trigger")
                if default(record.trigger,0) ~= 0 then bound(base,"switches",record.switchId,"common.switchId") end
                commons[id] = {source={map=map.id,event="@common:" .. id,page="common",common=id},
                    rows=record.list,calls={},targets={}}
            end)
        end
        for _, object in ipairs(map.events or {}) do
            attempt(base,function()
                plain(object,"event")
                need(nonempty(object.id) and not stable[object.id],"invalid/duplicate stable event ID","event.id","reference")
                need(integer(object.rm_event_id,0),"invalid native event ID","rm_event_id")
                need(object.rm_map == map.id or object.rm_map == map.reactor.map_id,"event belongs to another map","rm_map","reference")
                if object.rm_event_id > 0 then
                    need(not objects[object.rm_event_id],"duplicate native event ID","rm_event_id","reference")
                    objects[object.rm_event_id] = object
                else need(integer(object.rm_common_id,1) and commons[object.rm_common_id],"invalid common host","rm_common_id","reference") end
                stable[object.id] = true
                objects[object.id] = object
                local ids = {}
                need(array(object.pages,"pages") > 0,"event has no pages","pages")
                for _, page in ipairs(object.pages) do
                    plain(page,"page")
                    need(nonempty(page.id) and not ids[page.id],"invalid/duplicate page ID","page.id","reference")
                    ids[page.id] = true
                    pages[#pages+1] = {source={map=map.id,event=object.id,page=page.id},object=object,page=page,
                        rows=page.rm_list,calls={},targets={}}
                end
            end)
        end
        for _, category in ipairs(ordered(map.reactor.bindings)) do
            local entries = map.reactor.bindings[category]
            attempt(base,function()
                plain(entries,"bindings." .. tostring(category))
                local seen = {}
                for _, key in ipairs(ordered(entries)) do
                    local id, value = native_key(key), entries[key]
                    if category == "pictures" or category == "sounds" then
                        need(nonempty(key) and nonempty(value),"invalid media binding","bindings." .. category,"reference")
                    else
                        need(integer(id,1) and not seen[id],"invalid/duplicate native binding ID","bindings." .. category,"reference")
                        seen[id] = true
                        if category == "maps" then
                            local destination = type(value) == "table" and value.target or value
                            need(maps[destination],"missing bound map","bindings.maps","reference")
                        elseif category == "troops" then
                            local encounter = type(value) == "table" and value.encounter or value
                            catalog_ref(base,"encounters",encounter,"bindings.troops")
                        elseif category == "switches" or category == "variables" then
                            need(nonempty(value),"invalid state key","bindings." .. category)
                        else catalog_ref(base,category,value,"bindings." .. category) end
                    end
                end
            end)
        end
        for _, id in ipairs(ordered(commons)) do
            report.counts.commons = report.counts.commons + 1
            validate_list(context(report,map,commons[id],maps,base.catalog,commons,objects),commons[id].rows)
        end
        for _, entry in ipairs(pages) do
            report.counts.pages = report.counts.pages + 1
            local ctx = context(report,map,entry,maps,base.catalog,commons,objects)
            attempt(ctx,function()
                page_conditions(ctx,default(entry.page.rm_conditions,{}))
                need(contains({"action","touch","event_touch","autorun","parallel"},default(entry.page.trigger,"action")),"invalid trigger","trigger")
                need(integer(default(entry.page.rm_move_type,0),0,3) and integer(default(entry.page.rm_move_speed,3),1,6)
                    and integer(default(entry.page.rm_move_frequency,3),1,5),"invalid autonomous movement settings","rm_move_type")
                if entry.page.rm_move_route ~= nil then route(ctx,entry.page.rm_move_route,0,true) end
                need(entry.page.rm_move_type ~= 3 or entry.page.rm_move_route ~= nil,"custom movement needs route","rm_move_route")
                if (entry.page.rm_move_type or 0) > 0 then
                    entry.targets[#entry.targets+1] = {id=0,field="rm_move_type"}
                end
            end)
            validate_list(ctx,entry.rows)
        end
        check_call_graph(base,commons)
        for _, entry in ipairs(pages) do
            check_invocation(context(report,map,entry,maps,base.catalog,commons,objects),entry.object,entry.page.trigger == "parallel")
        end
        for _, id in ipairs(ordered(commons)) do
            local entry = commons[id]
            if not entry.invoked and #entry.targets > 0 then
                local ctx = context(report,map,entry,maps,base.catalog,commons,objects)
                warning(ctx,"unused common has scene targets; target existence needs an invoking page","rm_list")
            end
        end
    end
    report.ok = #report.errors == 0
    return report
end

return M
