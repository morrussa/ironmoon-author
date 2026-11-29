package.path = "./?.lua;" .. package.path
local scenes = require("main.rebuilder.scene_analysis")
local function row(code, p, indent) return {code=code,parameters=p or {},indent=indent or 0} end
local function inspect(rows, commons)
    return scenes.references({maps={
        {id=1,events={{id=1,ironmoonId="source",pages={{list=rows}}}}},
        {id=2,events={}},
    },commons=commons or {}})
end
local function maps(ref)
    local out = {}; for _, value in ipairs(ref.maps) do out[tostring(value)] = true end
    return out
end
local refs = inspect({row(201,{0,2,1,1,2,0}),row(203,{1,0,2,2,0}),row(0)})
assert(#refs == 1 and refs[1].value == 1 and refs[1].maps[1] == 2)
refs = inspect({row(117,{1}),row(203,{1,0,2,2,0}),row(0)},
    {{id=1,list={row(201,{0,2,1,1,2,0}),row(0)}}})
assert(#refs == 1 and refs[1].maps[1] == 2)
refs = inspect({row(111,{0,1,0}),row(201,{0,2,1,1,2,0},1),row(412),
    row(203,{1,0,2,2,0}),row(0)})
assert(#refs == 1 and maps(refs[1])["1"] and maps(refs[1])["2"])
refs = inspect({row(201,{1,1,2,3,0,0}),row(205,{1,{list={row(0)}}}),row(0)})
assert(#refs == 1 and refs[1].maps[1] == "?")
refs = inspect({row(112),row(203,{1,0,2,2,0},1),row(201,{0,2,1,1,2,0},1),row(413),row(0)})
assert(#refs == 1 and maps(refs[1])["1"] and maps(refs[1])["2"])
refs = inspect({row(111,{6,1,2})}) -- unfinished draft, conservatively protected
assert(#refs == 1 and refs[1].maps[1] == "?")
refs = inspect({row(201,{0,2,1,1,2,0}),row(357,{"Ironmoon","actor_action","",{target="this",action="reset"}}),row(0)})
assert(#refs == 1 and refs[1].value == 0 and refs[1].invoker.map == 1 and refs[1].invoker.event == 1)
print("SCENE ANALYSIS PASS: transfers, common returns, branches, loops, dynamic maps, drafts and invoker identity")
