-- Resolve author IDs to game content without reading files or importing rules.
local json = require("backend.json")
local M = {}
local categories = {"actors", "items", "weapons", "armors", "troops"}
local sources = {actors="Actors", items="Items", weapons="Weapons", armors="Armors", troops="Troops"}

local function need(ok, message)
    if not ok then error(message, 0) end
end

local function object(value)
    if type(value) ~= "table" or value == json.null or json.is_array(value) then return false end
    for key in pairs(value) do if type(key) ~= "string" then return false end end
    return true
end

local function array(value)
    if type(value) ~= "table" or value == json.null then return false end
    local count = 0
    for key in pairs(value) do
        if type(key) ~= "number" or key < 1 or key % 1 ~= 0 then return false end
        count = count + 1
    end
    return count == #value and (count > 0 or json.is_array(value))
end

local function ordered(value)
    local keys = {}
    for key in pairs(value) do keys[#keys + 1] = key end
    table.sort(keys, function(a,b) return tostring(a) < tostring(b) end)
    return keys
end

local function escaped(value)
    return value:gsub("([^%w])", "%%%1")
end

local function source_line(text, id)
    if type(text) ~= "string" then return nil end
    local key, number = escaped(id), 0
    for line in (text .. "\n"):gmatch("(.-)\n") do
        number = number + 1
        if line:match("^%s*" .. key .. "%s*=")
            or line:match("%f[%a]if%s+name%s*==%s*['\"]" .. key .. "['\"]")
            or line:match("%f[%a]elseif%s+name%s*==%s*['\"]" .. key .. "['\"]") then return number end
    end
end

function M.catalog(content, source_texts)
    local ids = {actors=content.actors or {}, items={}, weapons={}, armors={}, troops=content.encounters or {}}
    local equipment = content.equipment or {}
    for _, id in ipairs(content.items or {}) do
        if equipment[id] == nil then ids.items[#ids.items + 1] = id end
    end
    for id, slot in pairs(equipment) do
        if slot == "weapon" then ids.weapons[#ids.weapons + 1] = id
        elseif slot == "armor" or slot == "accessory" then ids.armors[#ids.armors + 1] = id end
    end
    local result = {}
    for _, category in ipairs(categories) do
        local domain = category == "actors" and "actors" or category == "troops" and "encounters" or "items"
        local entries, sorted = json.array(), {}
        for _, id in ipairs(ids[category]) do sorted[#sorted + 1] = id end
        table.sort(sorted)
        for _, id in ipairs(sorted) do
            local names = (content.labels or {})[domain] or {}
            local entry = {id=id, name=names[id] or id}
            if domain == "items" then entry.price = (content.item_prices or {})[id] end
            local owner = ((content.sources or {})[domain] or {})[id]
            if type(owner) == "string" and owner:match("^main/[A-Za-z0-9_/%-]+%.lua$") then
                entry.source = {file=owner, line=source_line((source_texts or {})[owner], id)}
            end
            entries[#entries + 1] = entry
        end
        result[category] = entries
    end
    return result
end

local function repr(value)
    if value == nil or value == json.null then return "None" end
    if value == true then return "True" elseif value == false then return "False" end
    if type(value) == "string" then
        local quote = value:find("'", 1, true) and not value:find('"', 1, true) and '"' or "'"
        return quote .. value:gsub("\\", "\\\\"):gsub("\n", "\\n"):gsub("\r", "\\r"):gsub("\t", "\\t")
            :gsub(quote, "\\" .. quote) .. quote
    end
    return type(value) == "table" and json.encode(value) or tostring(value)
end

-- Python's legacy resolver ignores empty records, but null is identified by
-- its singleton, never by treating an arbitrary empty object as JSON null.
local function empty_record(value)
    return value == nil or value == json.null or value == false or value == 0 or value == ""
        or type(value) == "table" and next(value) == nil
end

local function resolve_records(document, bindings, choices, warnings)
    local records_by_category = document.references or {}
    need(object(records_by_category), "references must be an object")
    for _, category in ipairs(categories) do
        local source, bound = sources[category], bindings[category]
        need(object(bound), "ironmoon.project.json: " .. category .. " must be a reference mapping")
        local known = {}
        for _, entry in ipairs(choices[category]) do known[entry.id] = true end
        local records = records_by_category[category]
        if records == nil then records = json.array() end
        need(array(records), source .. ".json: expected an array of references")
        for at, record in ipairs(records) do
            local index = at - 1
            local context = source .. ".json/" .. index
            if not empty_record(record) then
                need(object(record) and record.id == index and index >= 1, context .. ": invalid reference identity")
                local note = record.note
                if note == nil then note = "" end
                need(type(note) == "string", context .. ": note must be text")
                local opening, first = note:lower():find("<ironmoon>", 1, true)
                local last = opening and note:lower():find("</ironmoon>", first + 1, true)
                local meta = {}
                if last then
                    local ok, value = pcall(json.decode, note:sub(first + 1, last - 1))
                    need(ok, context .. ": invalid Ironmoon reference JSON")
                    meta = value
                end
                need(object(meta), context .. ": invalid Ironmoon reference")
                local reference, number = meta.ref, tostring(index)
                need(reference == nil or type(reference) == "string", context .. ": ref must be a game content ID")
                if reference ~= nil and reference ~= "" then
                    local binding = bound[number]
                    local old = binding
                    if object(binding) then old = binding.encounter end
                    need(empty_record(old) or old == reference,
                        context .. ": reference conflicts with ironmoon.project.json")
                    if category == "troops" then
                        local value = object(binding) and json.copy(binding) or {}
                        value.encounter, bound[number] = reference, value
                    else bound[number] = reference end
                elseif record.name ~= nil and not empty_record(record.name) and bound[number] == nil then
                    warnings[#warnings + 1] = context .. ": no game reference; legacy values are not imported"
                end
            end
        end
        for _, number in ipairs(ordered(bound)) do
            need(type(number) == "string" and number:match("^[1-9][0-9]*$"),
                "ironmoon.project.json: invalid " .. category .. " reference number " .. repr(number))
            local value = bound[number]
            local reference = value
            if category == "troops" and object(value) then reference = value.encounter end
            need(type(reference) == "string" and known[reference],
                source .. ".json/" .. number .. ": unknown game reference " .. repr(reference))
        end
    end
end

local function fixed_bindings(config, warnings)
    local fixed = {}
    for _, category in ipairs(categories) do
        local value = config[category]
        if value == nil then value = {} end
        if warnings and not object(value) then
            warnings[#warnings + 1] = "ironmoon.project.json: " .. category .. " must be a reference mapping"
            value = {}
        end
        fixed[category] = json.copy(value)
    end
    return fixed
end

-- Editor discovery keeps the partial bindings of the legacy profile on error.
-- Map/event validation is intentionally absent so broken projects stay editable.
function M.discover(document, content)
    local warnings = json.array()
    local fixed = fixed_bindings(document.config or {}, warnings)
    local bindings, choices = json.copy(fixed), M.catalog(content, document.source_texts)
    local reference_warnings = json.array()
    local ok, err = pcall(resolve_records, document, bindings, choices, reference_warnings)
    if ok then
        for _, warning in ipairs(reference_warnings) do warnings[#warnings + 1] = warning end
    else warnings[#warnings + 1] = tostring(err) end
    return bindings, choices, warnings, fixed
end

function M.resolve(document, content)
    local config, system = document.config or {}, document.system or {}
    need(object(config), "ironmoon.project.json: expected an object")
    local bindings, warnings = fixed_bindings(config), json.array()
    bindings.maps, bindings.pictures, bindings.sounds = {}, {}, {}
    if config.skills ~= nil then
        need(object(config.skills), "skills must be a reference mapping")
        bindings.skills = json.copy(config.skills)
    end
    need(object(system), "System.json: expected an object")
    for _, category in ipairs({"switches", "variables"}) do
        local names = system[category]
        if names == nil then names = json.array({""}) end
        need(array(names), "System.json: invalid " .. category)
        bindings[category] = {}
        for at, name in ipairs(names) do
            need(type(name) == "string", "System.json: invalid " .. category)
            if at > 1 then
                need(type(config.id) == "string", "ironmoon.project.json: a stable project id is required")
                bindings[category][tostring(at - 1)] = "reactor_" .. config.id .. "_" .. category .. "_" .. (at - 1)
            end
        end
    end
    local choices = M.catalog(content, document.source_texts)
    resolve_records(document, bindings, choices, warnings)
    for _, number in ipairs(ordered(document.maps or {})) do
        need(type(number) == "string" and number:match("^[1-9][0-9]*$"), "Invalid map reference number " .. repr(number))
        need(type(config.id) == "string", "ironmoon.project.json: a stable project id is required")
        bindings.maps[number] = "reactor_" .. config.id .. "_" .. number
    end
    local media = document.media or {}
    need(object(media), "media must be an object")
    for _, category in ipairs({"pictures", "sounds"}) do
        local entries, seen = media[category] or json.array(), {}
        need(array(entries), "media." .. category .. ": expected an array")
        for _, entry in ipairs(entries) do
            need(object(entry) and type(entry.name) == "string" and entry.name ~= ""
                and type(entry.id) == "string" and entry.id ~= "", "media." .. category .. ": invalid name/id")
            local key = entry.name:lower()
            need(not seen[key], (category == "pictures" and "Ambiguous picture name: " or "Ambiguous audio formats: ") .. entry.name)
            seen[key], bindings[category][entry.name] = true, entry.id
        end
    end
    return bindings, choices, warnings
end

return M
