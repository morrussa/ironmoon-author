package.path = "./?.lua;" .. package.path
local validate = require("main.rebuilder.validate")
local VM = require("main.rebuilder.event_vm")
local count = 0
local function test(name, fn)
    local ok, err = pcall(fn)
    if not ok then error("FAIL " .. name .. ": " .. tostring(err),0) end
    count = count + 1
    print("PASS " .. name)
end
local function row(code, p, indent)
    return {code=code,parameters=p or {},indent=indent or 0}
end
local function clone(v)
    if type(v) ~= "table" then return v end
    local out = {}
    for k, item in pairs(v) do out[k] = clone(item) end
    return out
end
local function same(a,b)
    if type(a) ~= type(b) then return false end
    if type(a) ~= "table" then return a == b end
    for k,v in pairs(a) do if not same(v,b[k]) then return false end end
    for k in pairs(b) do if a[k] == nil then return false end end
    return true
end
local function fixture(rows)
    local page = {id="page",trigger="action",rm_list=rows or {row(0)},rm_conditions={},
        rm_move_type=0,rm_move_speed=3,rm_move_frequency=3,actor={sprite="fixture.sprite"}}
    local object = {id="event",rm_event_id=1,rm_map="map_1",actor={sprite="fixture.sprite"},pages={page}}
    local map = {id="map_1",width=12,height=10,events={object},
        reactor={version=1,project_id="qa",map_id=1,common_events={},bindings={
            switches={["1"]="s1",["2"]="s2"},variables={["1"]="v1",["2"]="v2",["3"]="v3"},
            actors={["1"]="hero"},items={["1"]="potion"},weapons={["1"]="sword"},armors={["1"]="coat"},
            troops={["1"]={encounter="encounter"}},maps={["1"]="map_1"},skills={["1"]="fire"},
            pictures={title="picture"},sounds={["bgm/theme"]="sound",["bgs/theme"]="sound",["me/theme"]="sound",["se/theme"]="sound"},
        }}}
    local bundle = {maps={[1]=map},catalog={actors={"hero"},items={"potion"},weapons={"sword"},armors={"coat"},
        skills={"fire"},encounters={"encounter"},item_prices={potion=0,sword=10,coat=20},
        equipment={"sword","coat"},grant={"reward"},steal={"pocket"},recipes={"recipe"},companions={"friend"},
        pictures={"picture"},sounds={"sound"},actions={"wave"},expressions={"smile"}}}
    return bundle,map,object,page
end
local function good(bundle)
    local report = validate.project(bundle)
    if not report.ok then
        local lines = {}
        for _, e in ipairs(report.errors) do lines[#lines+1] = e.code .. ": " .. e.message .. " at " .. tostring(e.index) end
        error(table.concat(lines,"; "),2)
    end
    return report
end
local function bad(bundle, code, fragment)
    local report = validate.project(bundle)
    assert(not report.ok,"expected validation failure")
    for _, e in ipairs(report.errors) do
        if e.code == code and (not fragment or e.message:find(fragment,1,true)) then return e,report end
    end
    error("missing " .. code .. " / " .. tostring(fragment) .. "; got " .. report.errors[1].message,2)
end
local function plugin(op,args,indent) return row(357,{"Ironmoon",op,"label",args or {}},indent) end
local function setcommon(map,id,rows)
    map.reactor.common_events[tostring(id)] = {id=id,list=rows,trigger=0,switchId=0}
end

test("composed page and branch predicates validate every leaf including unreachable references", function()
    local expression={any={{test={0,1,0}},{["not"]={test={8,1}}}}}
    local bundle,_,_,page=fixture({row(111,{100,expression}),row(412),row(0)})
    page.rm_conditions={ironmoon=expression}
    good(bundle)
    expression.any[2]["not"].test[2]=999
    bad(bundle,"reference","unmapped items")
    expression.any[2]["not"].test[2]=1
    page.rm_conditions.ironmoon=false
    assert(not validate.project(bundle).ok)
end)

test("minimal project validates without mutation or game dependencies",function()
    local bundle = fixture()
    local before, old_require = clone(bundle), require
    _G.require = function(name)
        assert(name == "main.rebuilder.validate" or name == "main.rebuilder.event_vm","game dependency " .. name)
        return old_require(name)
    end
    local ok, report = pcall(validate.project,bundle)
    _G.require = old_require
    assert(ok and report.ok)
    assert(report.counts.maps == 1 and report.counts.pages == 1)
    assert(same(bundle,before))
end)
test("enum declarations constrain legacy page tests and numeric writes before execution",function()
    local bundle,map,_,page=fixture()
    map.reactor.world_schema={version=1,states={{id="life",name="生存",kind="variable",number=1,type="enum",default=0,
        values={{id="alive",name="存活",value=0},{id="dead",name="死亡",value=1}}}}}
    page.rm_conditions={variableValid=true,variableId=1,variableValue=1}
    bad(bundle,"parameter","enum comparisons")
    page.rm_conditions.rrVariableOp=0
    good(bundle)
    page.rm_list={row(122,{1,1,1,0,1}),row(0)}
    bad(bundle,"parameter","enum writes")
    page.rm_list={row(103,{1,2}),row(0)}
    bad(bundle,"parameter","integer variable")
end)

test("every page and unused common list delegates structure to VM.pack only",function()
    local bundle,map,object = fixture()
    object.pages[2] = {id="other",trigger="action",rm_conditions={},rm_list={row(0)}}
    setcommon(map,1,{row(0)}); setcommon(map,2,{row(0)})
    local original_pack, original_run, packs = VM.pack,VM.run,0
    VM.pack = function(...) packs=packs+1; return original_pack(...) end
    VM.run = function() error("validation executed an event") end
    local ok, report = pcall(validate.project,bundle)
    VM.pack,VM.run = original_pack,original_run
    assert(ok and report.ok and packs == 4)
    assert(report.counts.pages == 2 and report.counts.commons == 2)
    map.reactor.common_events["2"].list = {row(411),row(0)}
    bad(bundle,"structure","unmatched structural marker")
end)

test("unknown executable and plugin scripts cannot pass",function()
    for _, code in ipairs({355,356,9999}) do
        local e = bad(fixture({row(code),row(0)}),"unsupported","unsupported command")
        assert(e.index == 1 and e.source.event == "event")
    end
    bad(fixture({row(357,{"Other","objective","label",{text="x"}}),row(0)}),"unsupported","plugin")
    bad(fixture({plugin("eval",{code="os.exit()"}),row(0)}),"unsupported","plugin")
end)

test("parameter counts booleans and numeric domains reject silent coercion",function()
    local cases = {
        row(230,{-1}),row(230,{3601}),row(230,{"1"}),row(230,{0/0}),row(230,{math.huge}),
        row(121,{1,2,2}),row(123,{"E",0}),row(124,{0,-1}),row(129,{1,0,true}),
        row(103,{1,1.5}),row(104,{1,5}),row(301,{1,1,true,true}),
        row(301,{0,1,1,false}),row(311,{0,1,0,0,1,0}),
    }
    for _, command in ipairs(cases) do assert(not validate.project(fixture({command,row(0)})).ok) end
end)

test("all supported ordinary commands accept representative native parameters",function()
    local rows = {
        row(101,{"",0,0,2,"Speaker"}),row(401,{"Text \\V[1] \\N[1] \\P[1] \\G"}),
        row(103,{1,8}),row(104,{1,4}),row(108,{"comment"}),row(408,{"more"}),
        row(121,{1,2,0}),row(122,{1,2,0,0,12}),row(123,{"A",1}),row(124,{0,20}),
        row(125,{0,0,5}),row(126,{1,0,0,2}),row(127,{1,0,0,1,false}),
        row(128,{1,1,1,1,true}),row(129,{1,0,false}),row(134,{0}),row(135,{1}),
        row(136,{0}),row(137,{1}),row(201,{0,1,2,3,2,0}),row(203,{0,0,2,3,4}),
        row(205,{-1,{list={{code=1,parameters={}},{code=0,parameters={}}},wait=false}}),
        row(211,{0}),row(214),row(216,{1}),row(221),row(222),
        row(224,{{255,0,0,128},60,true}),row(225,{4,16,60,false}),row(230,{1}),
        row(231,{1,"title",0,0,50,40,100,100,255,0}),
        row(232,{1,0,1,1,1,2,100,100,200,0,60,true,3}),row(233,{1,-20}),row(235,{1}),
        row(241,{{name="theme"}}),row(242,{1}),row(243),row(244),row(245,{{name="theme"}}),
        row(246,{1}),row(249,{{name="theme"}}),row(250,{{name="theme"}}),row(251),
        row(301,{0,1,true,true}),row(601),row(602),row(603),row(604),
        row(302,{0,1,0,0,false}),row(605,{1,1,1,15}),row(311,{0,0,0,0,1,false}),
        row(312,{1,1,1,1,1}),row(314,{0,0}),row(351),row(352),row(353),row(354),row(115),row(0),
    }
    good(fixture(rows))
end)

test("condition and operand variants validate without evaluating state",function()
    local conditions = {
        {0,1,0},{1,1,0,4,5},{1,1,1,2,0},{2,"D",1},{3,10,0},{4,1,0},
        {4,1,1,"Hero"},{4,1,3,1},{4,1,4,1},{4,1,5,1},{6,0,2},{7,0,2},{8,1},{9,1,true},{10,1,false},
    }
    for _, p in ipairs(conditions) do good(fixture({row(111,p),row(412),row(0)})) end
    for _, operand in ipairs({{0,2},{1,1},{2,1,2},{3,0,1,0},{3,1,1,0},{3,2,1,0},
        {3,3,1,2},{3,5,0,1},{3,7,5,0}}) do
        local p = {1,1,0}
        for _, v in ipairs(operand) do p[#p+1] = v end
        good(fixture({row(122,p),row(0)}))
    end
    -- Native integer division/modulo by zero are defined by variable_ops.
    good(fixture({row(122,{1,1,4,0,0}),row(122,{1,1,5,0,0}),row(0)}))
    bad(fixture({row(111,{12,"script"}),row(412),row(0)}),"parameter","unsupported condition")
    bad(fixture({row(122,{1,1,0,3,3,1,99}),row(0)}),"parameter","unsupported actor query")
    bad(fixture({row(122,{1,1,0,3,6,0,0}),row(0)}),"parameter","unsupported world query")
end)

test("variable commands preserve Reactor inactive operand tails",function()
    for _, p in ipairs({
        {1,1,0,0,7}, {1,1,0,0,7,0}, {1,1,0,0,7,0,0},
        {1,1,0,1,1}, {1,1,0,1,1,0}, {1,1,0,1,1,0,0},
        {1,1,0,2,3,7}, {1,1,0,2,3,7,0}, {1,1,0,3,3,1,2},
    }) do
        local bundle = fixture({row(122,p),row(0)})
        local before = clone(bundle)
        good(bundle)
        assert(same(bundle,before),"validation changed retained operand parameters")
    end
    bad(fixture({row(122,{1,1,0,2,3}),row(0)}),"parameter","wrong operand parameter count")
    bad(fixture({row(122,{1,1,0,3,3,1}),row(0)}),"parameter","wrong operand parameter count")
    bad(fixture({row(122,{1,1,0,0,7,0,0,0}),row(0)}),"parameter","wrong command parameter count")
    bad(fixture({row(122,{1,1,0,1,99,0,0}),row(0)}),"reference","unmapped variables")
end)

test("binding holes wrong IDs and direct transfer bounds fail",function()
    bad(fixture({row(121,{1,3,0}),row(0)}),"reference","unmapped switches")
    bad(fixture({row(103,{99,2}),row(0)}),"reference","unmapped variables")
    bad(fixture({row(301,{0,99,false,false}),row(0)}),"reference","unmapped troops")
    bad(fixture({row(201,{0,1,12,0,0,0}),row(0)}),"parameter","invalid integer")
    local bundle,map = fixture()
    map.reactor.bindings.maps["2"] = "missing"
    bad(bundle,"reference","missing bound map")
    bundle,map = fixture()
    map.reactor.bindings.variables[1] = "duplicate"
    bad(bundle,"reference","duplicate native binding")
end)

test("page conditions use bound references and reject retired timer fields",function()
    local bundle,_,_,page = fixture()
    page.rm_conditions = {switch1Valid=true,switch1Id=1,switch2Valid=true,switch2Id=2,
        variableValid=true,variableId=1,variableValue=5,rrVariableOp=3,selfSwitchValid=true,selfSwitchCh="A",
        itemValid=true,itemId=1,actorValid=true,actorId=1}
    good(bundle)
    page.rm_conditions.rrTimerSec = 3
    bad(bundle,"shape","unsupported field")
    page.rm_conditions = {switch1Valid=1,switch1Id=1}
    bad(bundle,"parameter","invalid condition flag")
    page.rm_conditions = {actorValid=true,actorId=8}
    bad(bundle,"reference","unmapped actors")
end)

test("VM controls reordered choices battle markers and nested structure",function()
    good(fixture({
        row(102,{{"a","b"},-2,0,2,0}),row(402,{1,"b"}),row(403),row(402,{0,"a"}),row(404),
        row(301,{0,1,true,true}),row(603),row(601),row(602),row(604),
        row(112),row(111,{0,1,0},1),row(113,{},2),row(412,{},1),row(413),row(0),
    }))
    bad(fixture({row(111,{0,1,0}),row(0)}),"structure","invalid body indent")
    bad(fixture({row(401,{"orphan"}),row(0)}),"structure","orphan continuation")
    bad(fixture({row(0),row(230,{1}),row(0)}),"structure","data after event terminator")
end)

test("message substitutions are checked without expanding text",function()
    good(fixture({row(101,{"",0,0,2}),row(401,{"literal \\\\V[99] \\v[1]\\n[1]\\P[2]\\g"}),row(0)}))
    bad(fixture({row(101,{"",0,0,2}),row(401,{"\\V[99]"}),row(0)}),"reference","unmapped variables")
    bad(fixture({row(101,{"",0,0,2}),row(401,{"\\C[1]"}),row(0)}),"parameter","unsupported message")
end)

test("routes validate declared codes domains annotations and completion",function()
    local list = {{code=14,parameters={1,-1}},{code=27,parameters={1}},{code=29,parameters={6}},
        {code=35,parameters={}},{code=42,parameters={128}},{code=0,parameters={}}}
    local rows = {row(205,{0,{list=list,wait=true,["repeat"]=false,skippable=true}})}
    for at=1,#list-1 do rows[#rows+1] = row(505,{clone(list[at])}) end
    rows[#rows+1] = row(0)
    good(fixture(rows))
    rows[2].parameters[1].parameters[1] = 2
    bad(fixture(rows),"route","annotations differ")
    for _, raw in ipairs({
        {list={{code=45,parameters={"script"}},{code=0,parameters={}}}},
        {list={{code=1,parameters={}}}},
        {list={{code=0,parameters={}},{code=1,parameters={}}}},
        {list={{code=29,parameters={7}},{code=0,parameters={}}}},
        {list={{code=0,parameters={}}},["repeat"]=true,wait=true},
    }) do assert(not validate.project(fixture({row(205,{0,raw}),row(0)})).ok) end
    bad(fixture({row(205,{-1,{list={{code=35,parameters={}},{code=0,parameters={}}}}}),row(0)}),"parameter","requires an NPC")
end)

test("autonomous routes allow repeating waits but require actor and settings",function()
    local bundle,_,object,page = fixture()
    page.rm_move_type = 3
    page.rm_move_route = {list={{code=1,parameters={}},{code=0,parameters={}}},["repeat"]=true,wait=true}
    good(bundle)
    page.rm_move_frequency = 6
    bad(bundle,"parameter","autonomous")
    page.rm_move_frequency = 3
    object.actor = nil
    bad(bundle,"reference","missing character target")
end)

test("common references are checked even when their source is unused",function()
    local bundle,map = fixture({row(117,{1}),row(0)})
    bad(bundle,"reference","missing common")
    setcommon(map,1,{row(117,{2}),row(0)})
    setcommon(map,2,{row(230,{-1}),row(0)})
    local e = bad(bundle,"parameter","invalid integer")
    assert(e.source.common == 2 and e.index == 1)
    map.events[1].pages[1].rm_list = {row(0)}
    bad(bundle,"parameter","invalid integer")
end)

test("common graph rejects cycles and permits over 128 acyclic calls",function()
    local bundle,map = fixture({row(117,{1}),row(0)})
    for id=1,200 do setcommon(map,id,id<200 and {row(117,{id+1}),row(0)} or {row(0)}) end
    local report = good(bundle)
    assert(report.counts.commons == 200)
    setcommon(map,200,{row(117,{1}),row(0)})
    bad(bundle,"recursion","recursive common")
    setcommon(map,200,{row(117,{200}),row(0)})
    bad(bundle,"recursion","recursive common")
end)

test("common targets validate against each actual invoking page",function()
    local bundle,map,object = fixture({row(117,{1}),row(0)})
    setcommon(map,1,{row(117,{2}),row(0)})
    setcommon(map,2,{row(203,{0,0,1,1,2}),row(0)})
    good(bundle)
    object.actor = nil
    local e = bad(bundle,"reference","missing character target 0")
    assert(e.source.common == 2 and e.source.event == object.id)
    object.actor = {}
    setcommon(map,2,{row(203,{9,0,1,1,2}),row(0)})
    bad(bundle,"reference","missing character target 9")
    map.events[1].pages[1].rm_list = {row(0)}
    local report = good(bundle) -- No invented caller for an unused common.
    local deferred = false
    for _, w in ipairs(report.warnings) do
        if w.message:find("needs an invoking page",1,true) then deferred = true end
    end
    assert(deferred)
end)

test("scene-dependent targets after possible transfers are deferred explicitly",function()
    local bundle,map = fixture({row(117,{1}),row(203,{9,0,1,1,2}),row(0)})
    setcommon(map,1,{row(201,{1,1,2,3,0,0}),row(0)})
    local report = good(bundle)
    local found = false
    for _, w in ipairs(report.warnings) do
        if w.message:find("invocation can transfer",1,true) then found = true end
    end
    assert(found)
    setcommon(map,1,{row(0)})
    bad(bundle,"reference","missing character target 9")
end)

test("plugin focus and action target references are scene checked",function()
    good(fixture({plugin("camera",{mode="focus",target="event"}),
        plugin("actor_action",{action="reset",target="this"}),row(0)}))
    bad(fixture({plugin("camera",{mode="focus",target="missing"}),row(0)}),"reference","missing character target")
end)

test("plugin fields are raw data and equipment slots remain strings",function()
    good(fixture({plugin("equip",{slot="weapon",item_id="sword"}),plugin("unequip",{slot="armor"}),
        plugin("objective",{text="text"}),plugin("time_set",{period="night"}),plugin("menu",{screen="root"}),
        plugin("actor_action",{action="reset"}),row(0)}))
    bad(fixture({plugin("objective",{text="x",script="oops"}),row(0)}),"shape","unsupported field")
    bad(fixture({plugin("camera",{mode="pan",x=1,y="2"}),row(0)}),"parameter","raw strings")
    bad(fixture({plugin("camera",{mode="pan",x="1"}),row(0)}),"parameter","needs coordinates")
    bad(fixture({plugin("sequence_begin",{restore="yes"}),plugin("sequence_end"),row(0)}),"parameter","boolean")
    bad(fixture({plugin("picture",{action="show",slot="1"}),row(0)}),"parameter","needs image")
    bad(fixture({plugin("audio",{action="fade",channel="music"}),row(0)}),"parameter","needs gain")
end)

test("portrait literals and speaker ownership match the game presentation contract",function()
    local bundle = fixture({plugin("portrait",{speaker="Hero",expression="reset"}),row(0)})
    good(bundle)
    local schema = validate.schema()
    assert(schema.plugins.portrait.ref_literals.expression[1] == "reset")
    assert(schema.plugins.actor_action.ref_literals.action[1] == "reset")
    bundle = fixture({plugin("portrait",{speaker="Hero",expression="smile"}),row(0)})
    bundle.catalog.expression_speakers = {smile="Hero"}
    good(bundle)
    bundle.catalog.expression_speakers.smile = "Other"
    bad(bundle,"reference","another speaker")
end)

test("constant locations reject invalid cells and validate each common caller",function()
    for _, xy in ipairs({{-1,0},{1.5,2},{12,0},{0,10}}) do
        bad(fixture({row(203,{-1,0,xy[1],xy[2],0}),row(0)}),"parameter")
    end
    good(fixture({row(203,{-1,0,11,9,0}),row(0)}))
    local bundle,map = fixture({row(117,{1}),row(0)})
    setcommon(map,1,{row(203,{-1,0,11,9,0}),row(0)})
    good(bundle)
    map.width = 8
    local diagnostic = bad(bundle,"parameter","outside map 8x10")
    assert(diagnostic.source.common == 1 and diagnostic.index == 1)
    setcommon(map,1,{row(201,{1,1,2,3,0,0}),row(203,{-1,0,11,9,0}),row(0)})
    local report = good(bundle)
    local warned = false
    for _, warning in ipairs(report.warnings) do
        warned = warned or warning.message:find("requires runtime validation",1,true) ~= nil
    end
    assert(warned)
end)

test("map flow shares VM branches loops and common returns without executing events",function()
    local bundle,map = fixture({row(117,{1}),row(203,{-1,0,11,9,0}),row(0)})
    local other = clone(map)
    other.id,other.width,other.height,other.events = "map_2",20,20,{}
    other.reactor.map_id,other.reactor.bindings.maps = 2,{["1"]="map_1",["2"]="map_2"}
    bundle.maps[2],map.reactor.bindings.maps["2"] = other,"map_2"
    map.width,map.height = 8,8
    setcommon(map,1,{
        row(102,{{"A","B"},-1,0,2,0}),
        row(402,{1,"B"}),row(201,{0,2,1,1,0,0},1),
        row(402,{0,"A"}),row(117,{2},1),row(404),row(0),
    })
    setcommon(map,2,{row(112),row(201,{0,2,1,1,0,0},1),row(113,{},1),row(413),row(115),row(0)})
    good(bundle)
    -- Either choice may return. A returning branch on the smaller map is invalid.
    map.reactor.common_events["1"].list[3] = row(201,{0,1,1,1,0,0},1)
    bad(bundle,"parameter","outside map 8x8")
    -- A later return to the origin restores a valid local erase target.
    map.events[1].pages[1].rm_list = {
        row(201,{0,2,1,1,0,0}),row(201,{0,1,1,1,0,0}),row(214),row(0)}
    good(bundle)
    map.events[1].pages[1].rm_list = {row(201,{0,2,1,1,0,0}),row(214),row(0)}
    bad(bundle,"reference","target 0 in map_2")
end)

test("plugin presentation ranges and catalog refs are checked",function()
    good(fixture({plugin("picture",{action="show",slot="1",image="picture",opacity="0.5"}),
        plugin("audio",{action="play",channel="music",sound="sound",gain="1",speed="2",loop="true"}),
        plugin("camera",{mode="shake",seconds="1",strength="4",frequency="10"}),row(0)}))
    bad(fixture({plugin("grant",{source_id="missing"}),row(0)}),"reference","unknown grant")
    bad(fixture({plugin("picture",{action="show",slot="101",image="picture"}),row(0)}),"parameter","slot")
    bad(fixture({plugin("camera",{mode="follow",zoom="0"}),row(0)}),"parameter","outside supported range")
    bad(fixture({plugin("actor_action",{action="wave",speed="0"}),row(0)}),"parameter","action speed")
end)

test("presentation sequences forbid crossing blocks gameplay and nesting",function()
    good(fixture({row(111,{0,1,0}),plugin("sequence_begin",{},1),
        row(101,{"",0,0,2},1),row(401,{"line"},1),row(230,{2},1),
        plugin("camera",{mode="follow"},1),plugin("black_text",{text="black"},1),
        plugin("sequence_end",{},1),row(412),row(0)}))
    for _, middle in ipairs({row(121,{1,1,0}),row(112),plugin("grant",{source_id="reward"}),plugin("sequence_begin")}) do
        local rows = {plugin("sequence_begin"),middle}
        if middle.code == 112 then rows[#rows+1] = row(413) end
        rows[#rows+1] = plugin("sequence_end"); rows[#rows+1] = row(0)
        bad(fixture(rows),"sequence")
    end
    bad(fixture({plugin("sequence_end"),row(0)}),"sequence","unmatched")
    bad(fixture({plugin("sequence_begin"),row(0)}),"sequence")
end)

test("background sequences are rejected through nested common calls",function()
    local bundle,map,_,page = fixture({row(117,{1}),row(0)})
    page.trigger = "parallel"
    setcommon(map,1,{row(117,{2}),row(0)})
    setcommon(map,2,{plugin("sequence_begin"),plugin("sequence_end"),row(0)})
    local e = bad(bundle,"sequence","background invocation")
    assert(e.source.common == 2)
    page.trigger = "autorun"
    good(bundle)
end)

test("catalog omissions are explicit and optional without gameplay queries",function()
    local bundle = fixture({plugin("grant",{source_id="reward"}),row(0)})
    bundle.catalog = nil
    local report = good(bundle)
    assert(#report.warnings > 0)
    local seen = false
    for _, w in ipairs(report.warnings) do
        if w.message:find("grant/reward",1,true) then seen=true end
    end
    assert(seen)
    bundle.catalog = {grant={}}
    bad(bundle,"reference","unknown grant")
end)

test("existing catalog equipment categories validate weapons and armors",function()
    local bundle = fixture()
    bundle.catalog.weapons,bundle.catalog.armors = nil,nil
    bundle.catalog.equipment = {sword="weapon",coat="armor"}
    good(bundle)
    bundle.catalog.equipment.sword = "armor"
    bad(bundle,"reference","unknown weapons reference")
end)

test("shop standard prices accept zero but require supplied catalog membership",function()
    good(fixture({row(302,{0,1,0,0,false}),row(0)}))
    local bundle = fixture({row(302,{0,1,0,0,false}),row(0)})
    bundle.catalog.item_prices = {}
    bad(bundle,"reference","unknown item_prices")
    good(fixture({row(302,{0,1,1,15,true}),row(0)}))
end)

test("duplicate identities malformed shapes and unsupported fields fail",function()
    local bundle,map,object,page = fixture()
    object.pages[2] = clone(page)
    bad(bundle,"reference","duplicate page")
    bundle,map,object = fixture()
    map.events[2] = clone(object)
    bad(bundle,"reference","duplicate stable event")
    bundle,map = fixture()
    map.reactor.version = 2
    bad(bundle,"parameter","unsupported Reactor")
    bundle = fixture()
    bundle.maps[1].events[1].pages[1].rm_list[1].op = "text"
    bad(bundle,"shape","unsupported field op")
    assert(not validate.project({maps={}}).ok)
    assert(not validate.project(nil).ok)
end)

test("false defaults and noncanonical native IDs are not silently accepted",function()
    local bundle,map,_,page = fixture()
    page.rm_move_type = false
    bad(bundle,"parameter","autonomous")
    page.rm_move_type = 0
    page.rm_conditions = false
    bad(bundle,"shape","plain table")
    page.rm_conditions = {}
    map.reactor.bindings.switches["01"] = "alias"
    bad(bundle,"reference","invalid/duplicate native binding")
    map.reactor.bindings.switches["01"] = nil
    setcommon(map,1,{row(0)})
    map.reactor.common_events["1"].trigger = false
    bad(bundle,"parameter","invalid common trigger")
end)
test("schema is detached and command availability shares validator declarations",function()
    local schema = validate.schema()
    assert(schema.version == 1 and schema.availability_only)
    assert(schema.commands[205].parameter_counts[1] == 2)
    assert(schema.routes[42].parameter_count == 1 and not schema.routes[45])
    assert(schema.plugins.equip.fields.slot[1] == "weapon")
    schema.commands[205] = nil; schema.plugins.equip.fields.slot[1] = "wrong"
    local next_schema = validate.schema()
    assert(next_schema.commands[205] and next_schema.plugins.equip.fields.slot[1] == "weapon")
    local codes = {}
    for code in pairs(next_schema.commands) do codes[#codes+1] = code end
    assert(#codes > 50 and next_schema.commands[111] and next_schema.commands[657])
end)

test("route NPC availability uses the same declarations as source validation",function()
    local schema = validate.schema()
    for code, rule in pairs(schema.routes) do
        local expected = code == 35 or code == 36 or code == 37 or code == 38 or code == 42
        assert(rule.npc_only == expected)
        if rule.npc_only then
            local route = {list={{code=code,parameters=code == 42 and {128} or {}},{code=0,parameters={}}}}
            good(fixture({row(205,{0,route}),row(0)}))
            bad(fixture({row(205,{-1,route}),row(0)}),"parameter","requires an NPC")
        end
    end
end)

print(string.format("rebuilder_validation_test: %d tests passed (%s)",count,_VERSION))
