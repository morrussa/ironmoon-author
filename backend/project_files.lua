-- Saved author documents load directly through LuaJIT, before any IPC projection.
local storage = require("backend.storage")
local json = require("backend.json")
local M = {}
local function exists(path)
    return storage.exists(path)
end
function M.resolve(root, relative)
    assert(type(root) == "string" and root ~= "", "Author project path is required")
    assert(not relative:find("..", 1, true) and not relative:find(":", 1, true), "Invalid author filename")
    root = root:gsub("\\", "/"):gsub("/+$", "")
    if exists(root .. "/ironmoon.project.lua") then
        relative = relative == "project.rpgreactor" and "project.lua" or relative:gsub("%.json$", ".lua")
    end
    return root .. "/" .. relative
end
function M.read(root, relative, optional)
    local path = M.resolve(root, relative)
    if optional and not exists(path) then return optional end
    return storage.load(path)
end
function M.document(root, overlays)
    local function read(name, fallback)
        if overlays and overlays[name] ~= nil then return overlays[name] end
        return M.read(root, name, fallback)
    end
    local document = {
        config=read("ironmoon.project.json"), system=read("data/System.json"),
        map_infos=read("data/MapInfos.json"), tilesets=read("data/Tilesets.json"),
        common_events=read("data/CommonEvents.json", json.array()),
        maps={}, sidecars={}, references={}, media={pictures=json.array(), sounds=json.array()},
    }
    for _, info in ipairs(document.map_infos) do
        if not json.is_null(info) then
            assert(type(info.id) == "number" and info.id >= 1 and info.id % 1 == 0, "Invalid map identity")
            document.maps[tostring(info.id)] = read(string.format("data/Map%03d.json", info.id))
            local sidecar = string.format("data/Map%03d.r3d.json", info.id)
            if exists(M.resolve(root, sidecar)) then document.sidecars[tostring(info.id)] = read(sidecar) end
        end
    end
    for category, filename in pairs({actors="Actors", items="Items", weapons="Weapons",
        armors="Armors", troops="Troops"}) do
        document.references[category] = read("data/" .. filename .. ".json", json.array())
    end
    return document
end

-- Discovery must remain available while a map is broken. It needs only the
-- project bindings and reference records, not map geometry or executable rows.
function M.profile(root, overlays)
    local function read(name, fallback)
        if overlays and overlays[name] ~= nil then return overlays[name] end
        return M.read(root, name, fallback)
    end
    local document = {config=read("ironmoon.project.json"),references={}}
    for category, filename in pairs({actors="Actors",items="Items",weapons="Weapons",armors="Armors",troops="Troops"}) do
        document.references[category] = read("data/" .. filename .. ".json",json.array())
    end
    return document
end
return M
