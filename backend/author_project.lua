-- Raw Reactor source -> native world maps. No I/O, Defold, or event execution.
local json = require("backend.json")
local references = require("backend.references")
local validator = require("main.rebuilder.validate")
local M = {}
local arrays = setmetatable({}, {__mode="k"})
local directions = {[2]="down", [4]="left", [6]="right", [8]="up"}
local triggers = {[0]="action", [1]="touch", [2]="event_touch", [3]="autorun", [4]="parallel"}

local function need(ok, message)
    if not ok then error({code="author_build", message=message}, 0) end
end
local function null(value) return json.is_null(value) end
local function default(value, fallback)
    if value == nil then return fallback end
    return value
end
local function number(value, lo, hi)
    return type(value) == "number" and value == value and math.abs(value) <= 9007199254740991
        and (not lo or value >= lo) and (not hi or value <= hi)
end
local function integer(value, lo, hi) return number(value, lo, hi) and value % 1 == 0 end
local function array(value) value = value or {}; arrays[value] = true; return value end
local function is_array(value) return arrays[value] or json.is_array(value) end
local function object(value, context)
    need(type(value) == "table" and not null(value) and not is_array(value), context .. ": expected an object")
    for key in pairs(value) do need(type(key) == "string", context .. ": object keys must be text") end
    return value
end
local function dense(value, context)
    need(type(value) == "table" and not null(value), context .. ": expected an array")
    local count, high = 0, 0
    for key in pairs(value) do
        need(integer(key, 1), context .. ": expected a dense array")
        count, high = count + 1, math.max(high, key)
    end
    need(count == high and (count > 0 or is_array(value)), context .. ": expected a dense array")
    return count
end
local function truth(value)
    if value == nil or null(value) or value == false or value == "" or value == 0 then return false end
    return type(value) ~= "table" or next(value) ~= nil
end

-- Preserve array identity out of band, so the VM receives only ordinary tables.
-- Optional metadata nulls are omitted; executable values are checked separately.
local function clone(value, active, depth)
    if null(value) then return nil end
    if type(value) ~= "table" then return value end
    active, depth = active or {}, depth or 0
    need(not active[value] and depth <= 64, "Author data is cyclic or too deeply nested")
    active[value] = true
    local out = is_array(value) and array() or {}
    for key, item in pairs(value) do out[key] = clone(item, active, depth + 1) end
    active[value] = nil
    return out
end

-- JSON projection is a copy. Never pass it to the native VM or world models.
function M.to_json(value)
    if type(value) ~= "table" then return value end
    if null(value) then return json.null end
    local out = is_array(value) and json.array() or {}
    local numeric, count = true, 0
    for key in pairs(value) do
        count = count + 1
        if not integer(key, 1) then numeric = false end
    end
    if numeric and count > 0 and count == #value then out = json.array() end
    for key, item in pairs(value) do
        out[json.is_array(out) and key or tostring(key)] = M.to_json(item)
    end
    return out
end

local function raw_value(value, context, depth)
    depth = depth or 0
    need(depth <= 64, context .. ": raw data nesting is too deep")
    need(not null(value), context .. ": raw data must be lossless Lua values (no null/non-finite/unsafe numbers)")
    if type(value) == "table" then
        if is_array(value) or #value > 0 then dense(value, context) else object(value, context) end
        for _, child in pairs(value) do raw_value(child, context, depth + 1) end
    else
        need(type(value) == "string" or type(value) == "boolean" or number(value),
            context .. ": raw data must be lossless Lua values (no null/non-finite/unsafe numbers)")
    end
end
local function raw_list(value, context)
    need(dense(value, context .. ": raw list") <= 100000, context .. ": raw list exceeds 100000 rows")
    raw_value(value, context)
    local result, author_indices = array(), nil
    for index, row in ipairs(value) do
        local where = context .. "/command " .. index
        need(type(row) == "table" and not null(row) and not is_array(row)
            and integer(row.code) and integer(row.indent) and type(row.parameters) == "table"
            and not null(row.parameters), where .. ": malformed raw row")
        dense(row.parameters, where .. ": parameters")
        local group = row.code == 108 and #row.parameters == 1 and type(row.parameters[1]) == "string"
            and (row.ironmoonGroup == "start" or row.ironmoonGroup == "end")
        if group then
            author_indices = author_indices or {}
        else
            result[#result + 1] = clone(row)
            if author_indices then author_indices[#result] = index end
        end
    end
    return result, author_indices
end
local function stable(value, fallback, context)
    if value == nil or null(value) then value = fallback end
    need(type(value) == "string" and #value >= 1 and #value <= 128
        and value:match("^[A-Za-z0-9_:%-]+$"), context .. ": invalid stable identity")
    return value
end
local function records(values, context, fn)
    dense(values, context)
    for index, record in ipairs(values) do
        if not null(record) then
            local id = index - 1
            need(type(record) == "table" and not is_array(record) and integer(record.id, 1) and record.id == id,
                context .. "/" .. id .. ": invalid identity/index")
            fn(record, id)
        end
    end
end
local function flag(value, bit) return math.floor(value / bit) % 2 == 1 end
local function contains(values, id)
    if type(values) ~= "table" then return false end
    if values[id] == true or type(values[id]) == "table" then return true end
    for _, value in pairs(values) do if value == id then return true end end
    return false
end
local function note_properties(note, context)
    need(type(note) == "string", context .. ": note must be text")
    local first, last = note:lower():find("<ironmoon>")
    if not first then return nil end
    local ending = note:lower():find("</ironmoon>", last + 1, true)
    if not ending then return nil end
    local ok, result = pcall(json.decode, note:sub(last + 1, ending - 1))
    need(ok, context .. ": invalid Ironmoon JSON")
    return result
end

local function map_properties(source, info, id, context, system, bindings, content)
    local properties = {title=truth(source.displayName) and source.displayName
        or truth(info.name) and info.name or id, exploration_zoom=2, reactor_authored=true}
    need(type(properties.title) == "string", context .. ": invalid map title")
    local authored = default(source.ironmoon, {})
    local note = note_properties(default(source.note, ""), context)
    if note ~= nil then
        need(not truth(authored), context .. ": use either ironmoon properties or a note block")
        authored = note
    end
    object(authored, context .. ": Ironmoon map properties")
    local allowed = {objective=true, sky_exposed=true, time_lock=true, exploration_zoom=true}
    for key, value in pairs(authored) do
        need(allowed[key], context .. ": invalid Ironmoon map properties")
        if key == "objective" or key == "time_lock" then need(type(value) == "string", context .. ": invalid " .. key)
        elseif key == "sky_exposed" then need(type(value) == "boolean", context .. ": invalid sky exposure")
        else need(integer(value, 1, 3), context .. ": invalid zoom") end
        properties[key] = value
    end
    need(properties.time_lock == nil or properties.time_lock == "day" or properties.time_lock == "night",
        context .. ": invalid time lock")
    local autoplay = array()
    for _, setting in ipairs({{"autoplayBgm", "bgm", "music"}, {"autoplayBgs", "bgs", "ambience"}}) do
        if truth(source[setting[1]]) then
            local audio = default(source[setting[2]], {})
            object(audio, context .. ": map audio")
            local name = default(audio.name, "")
            need(type(name) == "string", context .. ": invalid map audio name")
            if name ~= "" then
                local sound = bindings.sounds[setting[2] .. "/" .. name]
                need(sound, context .. ": missing map audio " .. setting[2] .. "/" .. name)
                local volume, pitch, pan = default(audio.volume, 90), default(audio.pitch, 100), default(audio.pan, 0)
                need(number(volume) and number(pitch) and number(pan), context .. ": invalid map audio")
                autoplay[#autoplay+1] = {op="audio", action="play", channel=setting[3], sound=sound,
                    loop=true, gain=volume/100, speed=pitch/100, pan=pan/100}
            else autoplay[#autoplay+1] = {op="audio", action="stop", channel=setting[3]} end
        end
    end
    if #autoplay > 0 then properties.autoplay = autoplay end
    local party = default(system.partyMembers, array())
    dense(party, "System.json: partyMembers")
    if #party > 0 then
        local ids, seen = array(), {}
        for _, raw in ipairs(party) do
            need(integer(raw, 1), context .. ": invalid initial party references")
            local id = bindings.actors[tostring(raw)]
            need(id, context .. ": initial party has an unknown actor")
            if not seen[id] then ids[#ids+1], seen[id] = id, true end
        end
        need(#ids <= 3, context .. ": initial party must contain 1..3 distinct actors")
        properties.initial_party = ids
    end
    local entries = array()
    local encounters = default(source.encounterList, array())
    dense(encounters, context .. ": encounterList")
    for _, entry in ipairs(encounters) do
        object(entry, context .. ": encounter entry")
        local troop = bindings.troops[tostring(entry.troopId)]
        need(type(troop) == "table" and troop.encounter, context .. ": random encounter needs a troop binding")
        need(contains(content.encounters, troop.encounter), context .. ": unknown random encounter " .. tostring(troop.encounter))
        local regions = default(entry.regionSet, array())
        dense(regions, context .. ": encounter regions")
        need(integer(entry.weight, 1, 1000), context .. ": invalid encounter entry")
        for _, region in ipairs(regions) do need(integer(region, 0, 255), context .. ": invalid encounter entry") end
        entries[#entries+1] = {encounter_id=troop.encounter, weight=entry.weight, regions=clone(regions)}
    end
    if #entries > 0 then
        local steps = default(source.encounterStep, 30)
        need(integer(steps, 1, 1000), context .. ": invalid encounter steps")
        return properties, {steps=steps, entries=entries}
    end
    return properties
end

local function build_map(source, info, ctx)
    local map_id, context = info.id, "Map " .. info.id
    object(source, context)
    local w, h = source.width, source.height
    need(integer(w, 1, 128) and integer(h, 1, 128), context .. ": maps must be 1..128 cells on each axis")
    need(default(source.scrollType, 0) == 0, context .. ": looping maps are not supported")
    local note = default(source.note, "")
    need(type(note) == "string", context .. ": note must be text")
    need(not truth(source.rr3d) and not truth(source.is3D) and not truth(source.reactor3d)
        and not note:lower():match("<%s*3d%s*>"), context .. ": Reactor 3D maps are not supported by the Defold 2D importer")
    need(not truth(source.parallaxLoopX) and not truth(source.parallaxLoopY)
        and not truth(source.parallaxSx) and not truth(source.parallaxSy), context .. ": scrolling parallaxes are not supported")
    local cells = source.data
    need(dense(cells, context .. ": map data") == w*h*6, context .. ": six unencoded numeric map planes are required")
    for _, value in ipairs(cells) do need(integer(value, 0, 4294967295), context .. ": six unencoded numeric map planes are required") end
    local tileset_id = source.tilesetId
    local tileset = integer(tileset_id, 1) and ctx.tilesets[tileset_id+1]
    need(type(tileset) == "table" and not null(tileset), "Unknown tileset " .. tostring(tileset_id))
    local flags = tileset.flags
    if not ctx.checked_tilesets[tileset_id] then
        need(dense(flags, "Tileset " .. tileset_id .. ": flags") >= 8192, "Tileset " .. tileset_id .. ": invalid flags")
        for _, value in ipairs(flags) do need(integer(value, 0, 4294967295), "Tileset " .. tileset_id .. ": invalid flags") end
        ctx.checked_tilesets[tileset_id] = true
    end
    local id = ctx.bindings.maps[tostring(map_id)]
    local properties, encounters = map_properties(source, info, id, context, ctx.system, ctx.bindings, ctx.catalog)
    local map = {id=id, width=w, height=h, tile_size=ctx.size, source_kind="reactor",
        source_map_id=map_id, source_version_id=ctx.version_id, factory_component=id,
        properties=properties, encounters=encounters, layers=array(), objects=array(), events=array(),
        exits=array(), spawns={}, blocked={}, passage={}, region_ids={}, surface_flags={}, tile_animations=array()}
    for position = 1, w*h do
        local mask, surface
        for z = 3, 0, -1 do
            local tid = cells[z*w*h+position]
            local value = flags[tid+1]
            need(value ~= nil, context .. ": tile " .. tid .. " has no flags")
            if not flag(value, 16) then
                if mask == nil then mask = value % 16 end
                if surface == nil and tid ~= 0 then surface = value end
            end
        end
        mask = mask or 15
        local key = tostring(position)
        if mask ~= 0 then map.passage[key] = mask end
        if mask == 15 then map.blocked[key] = true end
        map.surface_flags[key] = surface or 0
        need(cells[4*w*h+position] <= 15, context .. ": invalid shadow bits at cell " .. position)
        local region = cells[5*w*h+position]
        need(region <= 255, context .. ": invalid region ID at cell " .. position)
        if region ~= 0 then map.region_ids[key] = region end
    end
    return map
end

local function host(map, stable_id, tiled_id, x, y, event_id, pages)
    return {id=stable_id, tiled_id=tiled_id, kind="interact", trigger="action",
        rm_event_id=event_id, rm_map=map.id, properties={}, visible=true,
        x=x*map.tile_size, y=y*map.tile_size, width=map.tile_size, height=map.tile_size,
        cells=array({{x=x, y=y}}), pages=pages, commands=array()}
end

local function character_layout(name, index, system)
    local basename = name:gsub("\\", "/"):match("([^/]+)$") or name
    local upper = basename:upper()
    local eight = upper:find("[8D]", 1, true) ~= nil
    local signs = basename:match("^[!$]+") or ""
    local single = signs:find("$", 1, true) ~= nil and not eight
    local rows = upper:find("[1D]", 1, true) and not eight and 1 or 4
    local before, _, before_value = upper:find("%[(%d+)F%]")
    local after, _, after_value = upper:find("%[F(%d+)%]")
    local tag = before and (not after or before < after) and before_value or after_value
    local frames = tag and (system.rrMultiFrames == nil or null(system.rrMultiFrames) or truth(system.rrMultiFrames))
        and math.max(1, tonumber(tag)) or 3
    need(integer(frames, 1), "Invalid character frame count")
    need(not single or index == 0, "Single character sheet requires graphic index 0")
    return {frames=frames, directions=rows, single=single,
        columns=single and frames or frames*4, rows=single and rows or rows*2}
end

local function snapshot(ctx, category, name, index)
    local values = ctx.assets[category]
    if values == nil then return nil end
    object(values, "assets." .. category)
    local value = values[name]
    if index ~= nil and value ~= nil then
        object(value, "assets." .. category .. "." .. name)
        value = value[tostring(index)]
    end
    if value ~= nil then object(value, "asset geometry") end
    return value
end
local function actor_resource(actor, visuals, context)
    if truth(actor.sprite) then
        need(type(actor.sprite) == "string" and actor.sprite:sub(1, 1) == "/"
            and actor.sprite:sub(-7) == ".sprite" and not actor.sprite:find("\\")
            and not actor.sprite:match("/%.%./") and not actor.sprite:match("/%./"),
            context .. ": invalid actor sprite")
        local key = actor.sprite .. "\0" .. tostring(default(actor.offset_y, 0))
        if not visuals[key] then
            visuals.count = visuals.count + 1
            visuals[key] = visuals.count == 1 and "sprite" or "sprite_" .. visuals.count
        end
        actor.component = visuals[key]
    end
end
local function page_actor(page, source, visuals, ctx, context)
    local image, actor = default(page.image, {}), {}
    local tile, name, index = default(image.tileId, 0), default(image.characterName, ""), default(image.characterIndex, 0)
    if tile ~= 0 then
        local key = source.tilesetId .. ":" .. tile
        ctx.asset_plan.tiles[key] = {tileset_id=source.tilesetId, tile_id=tile}
        local actual = snapshot(ctx, "tiles", key)
        actor.offset_y = ctx.size/2
        actor.animations = {down="idle", left="idle", right="idle", up="idle"}
        if actual then actor.sprite = actual.sprite end
    elseif name ~= "" then
        local configured = ctx.characters[name]
        if configured ~= nil and not null(configured) then
            object(configured, context .. ": character binding")
            need(default(configured.graphic_index, 0) == index, context .. ": invalid character binding")
            actor = clone(configured)
            actor.graphic_index = nil
        else
            local layout = character_layout(name, index, ctx.system)
            ctx.asset_plan.characters[name] = ctx.asset_plan.characters[name] or {}
            ctx.asset_plan.characters[name][tostring(index)] = layout
            actor.animations = {down="walk_down", left="walk_left", right="walk_right", up="walk_up"}
            if layout.frames ~= 3 then actor.frame_count = layout.frames end
            local actual = snapshot(ctx, "characters", name, index)
            if actual then
                need(integer(actual.frame_width, 4, 256) and integer(actual.frame_height, 4, 256)
                    and actual.frame_count == layout.frames, context .. ": invalid actual character frame layout")
                actor.sprite, actor.offset_y = actual.sprite, actual.frame_height/2
            end
        end
    end
    actor_resource(actor, visuals, context)
    actor.facing = directions[default(image.direction, 2)]
    if integer(default(page.moveSpeed, 3), 1, 6) then actor.seconds = 256 / 2^default(page.moveSpeed, 3) / 60 end
    actor.through, actor.direction_fix = default(page.through, false), default(page.directionFix, false)
    actor.walk_animation, actor.step_animation = default(page.walkAnime, true), default(page.stepAnime, false)
    actor.pattern, actor.priority = default(image.pattern, 1), default(page.priorityType, 1)
    need(number(default(actor.offset_y, 0), -256, 256), context .. ": invalid actor offset")
    need(integer(default(actor.frame_count, 3), 1) and actor.pattern < default(actor.frame_count, 3),
        context .. ": invalid character pattern")
    return actor
end

local function raw_page(page, index, context, source, visuals, ctx)
    object(page, context .. ": page")
    need(not truth(page.rrImage), context .. ": image transforms are unsupported")
    local image = default(page.image, {})
    object(image, context .. ": page image")
    local image_keys = {characterName=true, characterIndex=true, tileId=true, pattern=true, direction=true}
    for key in pairs(image) do need(image_keys[key], context .. ": invalid page image") end
    need(type(default(image.characterName, "")) == "string" and integer(default(image.characterIndex, 0), 0, 7)
        and integer(default(image.tileId, 0), 0, 8191) and integer(default(image.pattern, 1), 0)
        and directions[default(image.direction, 2)], context .. ": invalid page image values")
    need(integer(default(page.priorityType, 1), 0, 2), context .. ": invalid priorityType")
    need(integer(default(page.trigger, 0)), context .. ": trigger must be numeric")
    for _, key in ipairs({"walkAnime", "stepAnime", "directionFix", "through"}) do
        need(page[key] == nil or type(page[key]) == "boolean", context .. ": " .. key .. " must be boolean")
    end
    local conditions = default(page.conditions, {})
    object(conditions, context .. ": conditions")
    raw_value(conditions, context)
    local route = page.moveRoute
    if route ~= nil then
        object(page.moveRoute, context .. ": moveRoute")
        route = json.copy(route)
        -- Reactor's old row serializer emitted null for absent route indentation.
        -- Routes have no event-block indentation; only this unused metadata may be omitted.
        for _, row in ipairs(type(route.list) == "table" and route.list or {}) do
            if type(row) == "table" and null(row.indent) then row.indent = nil end
        end
        raw_value(route, context)
    end
    local move = {rm_move_type=default(page.moveType, 0), rm_move_speed=default(page.moveSpeed, 3),
        rm_move_frequency=default(page.moveFrequency, 3)}
    raw_value(move, context)
    move.id, move.enabled, move.solid = stable(page.ironmoonId, "page_" .. index, context), true, default(page.priorityType, 1) == 1
    move.trigger = triggers[default(page.trigger, 0)] or page.trigger
    move.author_name = page.ironmoonName
    local commands, author_indices = raw_list(page.list, context)
    move.commands, move.rm_list = array(), commands
    move.rm_conditions, move.rm_move_route = clone(conditions), clone(route)
    move.actor = page_actor(page, source, visuals, ctx, context)
    return move, author_indices
end

local function catalog_with_media(content, bindings)
    local catalog = clone(content)
    object(catalog, "content catalog")
    for _, category in ipairs({"pictures", "sounds"}) do
        local values, seen = array(), {}
        for _, id in ipairs(catalog[category] or {}) do seen[id] = true end
        for _, id in pairs(bindings[category]) do seen[id] = true end
        for id in pairs(seen) do values[#values+1] = id end
        table.sort(values)
        catalog[category] = values
    end
    return catalog
end

function M.build(document, content, options)
    object(document, "document")
    if options ~= nil then object(options, "options") end
    local config, system = document.config, document.system
    object(config, "ironmoon.project.json"); object(system, "System.json")
    need(config.version == 1 and type(config.id) == "string" and #config.id <= 40
        and config.id:match("^[A-Za-z][A-Za-z0-9_%-]*$"),
        "ironmoon.project.json: version 1 and a stable project id are required")
    need(default(config.authoringMode, "overworld") == "overworld", "Only overworld game references are supported")
    local size = default(system.tileSize, 48)
    need(size == 8 or size == 16 or size == 24 or size == 32 or size == 48 or size == 64, "System.json: unsupported tileSize")
    local version_id, direction = default(system.versionId, 0), default(system.startDirection, 2)
    need(integer(version_id, 0, 2147483647), "System.json: versionId must be a nonnegative 32-bit integer")
    need(directions[direction], "System.json: startDirection must be 2, 4, 6 or 8")
    object(document.maps, "maps")
    dense(document.tilesets, "Tilesets.json")
    local characters = default(config.characters, {})
    object(characters, "characters")
    local resolved_ok, resolved, choices, warnings = pcall(references.resolve, document, content)
    if not resolved_ok then
        if type(resolved) == "table" then error(resolved, 0) end
        need(false, tostring(resolved))
    end
    local bindings = clone(resolved)
    for _, category in ipairs({"actors", "items", "weapons", "armors", "troops", "pictures", "sounds", "maps", "switches", "variables"}) do
        object(bindings[category], "bindings." .. category)
    end
    local infos, declared = array(), {}
    records(document.map_infos, "MapInfos.json", function(info, id)
        infos[#infos+1] = info
        declared[tostring(id)] = true
        need(document.maps[tostring(id)], "Map " .. id .. ": missing source map")
    end)
    need(#infos > 0, "No authored maps found")
    for key in pairs(document.maps) do need(declared[key], "Map missing from MapInfos.json: " .. key) end
    need(integer(system.startMapId, 1) and bindings.maps[tostring(system.startMapId)], "System.json: missing start map")
    local catalog = catalog_with_media(content, bindings)
    local asset_plan = {characters={}, tiles={}}
    local assets = default(document.assets, {})
    if null(assets) then assets = {} end
    object(assets, "assets")
    local ctx = {system=system, size=size, version_id=version_id, bindings=bindings, catalog=catalog,
        tilesets=document.tilesets, checked_tilesets={}, characters=characters, assets=assets, asset_plan=asset_plan}
    local bundle = {maps={}, catalog=catalog, bindings=bindings, map_ids=clone(bindings.maps),
        start_map=bindings.maps[tostring(system.startMapId)], project_id=config.id,
        warnings=clone(warnings or array()), references=clone(choices), asset_plan=asset_plan}
    array(bundle.warnings)
    local common, common_indices, page_indices = {}, {}, {}
    records(default(document.common_events, array()), "CommonEvents.json", function(event, id)
        local commands, indices = raw_list(event.list, "CommonEvents.json/" .. id)
        raw_value(clone(event), "CommonEvents.json/" .. id)
        need(integer(default(event.trigger, 0)), "CommonEvents.json/" .. id .. ": trigger must be numeric")
        common[tostring(id)] = clone(event)
        common[tostring(id)].list = commands
        common_indices[id] = indices
    end)
    local stable_ids = {}
    for _, info in ipairs(infos) do
        local source = document.maps[tostring(info.id)]
        local map = build_map(source, info, ctx)
        bundle.maps[map.id] = map
        local x, y, facing = system.startX, system.startY, directions[direction]
        if info.id ~= system.startMapId then
            local free
            for position = 1, map.width*map.height do if not map.blocked[tostring(position)] then free = position-1; break end end
            need(free ~= nil, "Map " .. info.id .. ": no walkable cell")
            x, y, facing = free % map.width, math.floor(free/map.width), "down"
        end
        need(integer(x, 0, map.width-1) and integer(y, 0, map.height-1)
            and not map.blocked[tostring(y*map.width+x+1)], "Map " .. info.id .. ": blocked or invalid spawn " .. tostring(x) .. "," .. tostring(y))
        map.spawns.start = {x=x, y=y, facing=facing}
        map.reactor = {version=1, project_id=config.id, map_id=info.id, bindings=clone(bindings), common_events=clone(common)}
        if system.variableTypes then map.reactor.variable_types = clone(system.variableTypes) end
        map.reactor.world_schema = clone(system.ironmoonWorld)
        records(source.events, "Map " .. info.id .. "/events", function(event, id)
            require("main.rebuilder.world_schema").links(system.ironmoonWorld,event.ironmoonStory)
            local context = "Map " .. info.id .. "/event " .. id
            need(integer(event.x, 0, map.width-1) and integer(event.y, 0, map.height-1), context .. ": event outside map")
            local identity = stable(event.ironmoonId, map.id .. ":event_" .. id, context)
            need(not stable_ids[identity], context .. ": duplicate stable event identity " .. identity)
            stable_ids[identity] = true
            local count = dense(event.pages, context .. ": pages")
            need(count >= 1 and count <= 32, context .. ": 1..32 pages are required")
            local pages, page_ids, visuals = array(), {}, {count=0}
            for index, raw in ipairs(event.pages) do
                local page, indices = raw_page(raw, index, context .. "/page " .. index, source, visuals, ctx)
                if indices then
                    page_indices[identity] = page_indices[identity] or {}
                    page_indices[identity][page.id] = indices
                end
                need(not page_ids[page.id], context .. ": duplicate stable page identity")
                page_ids[page.id], pages[#pages+1] = true, page
            end
            local entry = host(map, identity, "event_" .. id, event.x, event.y, id, pages)
            if event.ironmoonStory then entry.author_name,entry.story_links=event.name,clone(event.ironmoonStory) end
            entry.actor = clone(pages[1].actor)
            for _, page in ipairs(pages) do if truth(page.actor.sprite) then entry.actor = clone(page.actor); break end end
            map.events[#map.events+1], map.objects[#map.objects+1] = entry, entry
        end)
        local common_ids = {}
        for id in pairs(common) do common_ids[#common_ids+1] = tonumber(id) end
        table.sort(common_ids)
        for _, id in ipairs(common_ids) do
            local event = common[tostring(id)]
            local identity = "reactor_" .. config.id .. ":common_" .. id
            if default(event.trigger, 0) ~= 0 then
                if common_indices[id] then page_indices[identity] = {common=common_indices[id]} end
                local page = {id="common", enabled=true, solid=false,
                    trigger=({[1]="autorun", [2]="parallel"})[event.trigger] or event.trigger,
                    commands=array(), rm_list=clone(event.list),
                    rm_conditions={switch1Valid=true, switch1Id=event.switchId},
                    rm_move_type=0, rm_move_speed=3, rm_move_frequency=3}
                local entry = host(map, identity, "common_" .. id, 0, 0, 0, array({page}))
                entry.rm_common_id = id
                map.events[#map.events+1], map.objects[#map.objects+1] = entry, entry
            end
        end
    end
    for id in pairs(common) do
        need(not stable_ids["reactor_" .. config.id .. ":common_" .. id], "Common event " .. id .. ": duplicate stable identity")
    end
    local report = validator.project(bundle)
    -- Validation speaks in executable row numbers. The editor shows the original author rows.
    for _, diagnostics in ipairs({report.errors, report.warnings}) do
        for _, issue in ipairs(diagnostics) do
            local source = issue.source
            if source and issue.index then
                local indices = source.common and common_indices[source.common]
                    or (page_indices[source.event] or {})[source.page]
                if indices then issue.index = indices[issue.index] or issue.index end
            end
        end
    end
    array(report.errors); array(report.warnings)
    bundle.validation = report
    if not report.ok then error({code="author_validation", message="Native Reactor validation failed", data=report}, 0) end
    for _, warning in ipairs(report.warnings) do bundle.warnings[#bundle.warnings+1] = warning end
    return bundle
end

return M
