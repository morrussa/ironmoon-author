-- UI presentation only. Runtime schema owns all availability, field types,
-- enum domains, reference categories and required fields.
local json = require("backend.json")
local references = require("backend.references")
local M = {}

local presentation = {
    {"consequence", "结算一次性后果", {"effect_id"}},
    {"grant", "领取奖励来源", {"source_id"}},
    {"steal", "尝试偷取来源", {"source_id"}},
    {"craft", "合成配方", {"recipe_id"}},
    {"equip", "装备物品", {"slot", "item_id"}},
    {"unequip", "卸下装备", {"slot"}},
    {"checkpoint", "设置营火", {"spawn"}},
    {"menu", "打开界面", {"screen"}},
    {"time_set", "设置时段", {"period"}},
    {"time_control", "昼夜控制", {"mode", "wait_enabled"}},
    {"objective", "设置当前目标", {"text"}},
    {"recruit", "同伴加入", {"actor_id"}},
    {"dismiss", "同伴离队", {"actor_id"}},
    {"cg_text", "显示 CG 对白", {"cg", "text", "speaker"}},
    {"black_text", "显示黑幕文字", {"text", "speaker"}},
    {"camera", "镜头演出", {"mode", "target", "x", "y", "zoom", "seconds", "strength", "frequency", "wait"}},
    {"picture", "图片演出", {"action", "slot", "image", "x", "y", "width", "height", "angle", "opacity", "seconds", "wait"}},
    {"audio", "声音演出", {"action", "channel", "sound", "gain", "pan", "speed", "loop", "seconds", "wait"}},
    {"actor_action", "角色动作", {"target", "action", "speed", "hold", "wait"}},
    {"portrait", "对白表情", {"speaker", "expression"}},
    {"presentation_mark", "记住演出状态", {"name"}},
    {"presentation_restore", "恢复演出状态", {"name"}},
    {"sequence_begin", "开始可跳过演出段", {"skippable", "restore"}},
    {"sequence_end", "结束演出段", {}},
}
local captions = {
    effect_id="后果",
    source_id="奖励／偷取来源", recipe_id="配方", slot="位置编号", item_id="装备", spawn="出生点",
    screen="界面", period="时段", decision="决定", actor_id="同伴", text="正文", speaker="说话人", cg="背景图片",
    mode="模式", target="目标角色", seconds="时长（秒）", wait="等待完成", action="操作／动作",
    channel="声音通道", sound="声音资源", loop="循环", gain="音量（0–1）", pan="声像（-1–1）",
    speed="播放倍率", image="图片资源", width="宽", height="高", angle="角度", opacity="透明度",
    hold="保留动作末帧", name="状态名称", expression="表情", restore="结束恢复原演出状态",
    skippable="允许 F4 跳过", strength="震动幅度（像素）", frequency="震动频率（次／秒）",
    zoom="镜头倍率", wait_enabled="允许在营火等待",
}
local labels = {
    pan="移到地图位置", focus="聚焦角色", follow="跟随玩家", shake="震动",
    show="显示", move="移动／变换", hide="隐藏",
    play="播放", stop="停止", fade="调整音量", pause="暂停", resume="继续",
    music="背景音乐", ambience="环境声音", effect="音效", voice="语音",
    weapon="武器", armor="防具", accessory="饰品", bag="物品", equipment="装备",
    craft="合成", system="系统", root="主菜单", save_menu="存档界面", load_menu="读档界面",
    dawn="黎明", day="白天", dusk="黄昏", night="夜晚", auto="自动", paused="暂停",
}
local visibility = {
    camera={target={mode={"focus"}}, x={mode={"pan"}}, y={mode={"pan"}},
        zoom={mode={"pan", "focus", "follow"}}, strength={mode={"shake"}}, frequency={mode={"shake"}}},
    picture={image={action={"show"}}},
    audio={gain={action={"play", "fade"}}, seconds={action={"stop", "fade"}}, wait={action={"stop", "fade"}}},
}
for _, key in ipairs({"x", "y", "width", "height", "angle", "opacity"}) do
    visibility.picture[key] = {action={"show", "move"}}
end
for _, key in ipairs({"sound", "pan", "speed", "loop"}) do visibility.audio[key] = {action={"play"}} end
local summaries = {
    camera={"mode", "target", "x", "y", "zoom", "seconds", "wait"},
    picture={"action", "slot", "image", "seconds", "wait"},
    audio={"action", "channel", "sound", "gain", "seconds", "wait"},
    actor_action={"target", "action", "hold", "wait"}, black_text={"text"},
}
local numeric_defaults = {zoom=2, slot=1, width=1280, height=832, opacity=1, gain=1, speed=1, strength=4, frequency=16}

local function array_copy(value)
    local out = json.array()
    for _, item in ipairs(value) do out[#out + 1] = json.copy(item) end
    return out
end

local function need(ok, message)
    if not ok then error("Native editor schema: " .. message, 0) end
end

local function object(value)
    return type(value) == "table" and value ~= json.null and not json.is_array(value)
end

local function integer(value)
    return type(value) == "number" and value >= 0 and value < math.huge and value % 1 == 0
end

local function list(value)
    if type(value) ~= "table" or value == json.null then return false end
    local count = 0
    for key in pairs(value) do
        if not integer(key) or key < 1 then return false end
        count = count + 1
    end
    return count == #value
end

local function identifier(value)
    return type(value) == "string" and value:match("^[a-z][a-z0-9_]*$")
end

local function native_code(value)
    if integer(value) then return value end
    if type(value) == "string" and (value == "0" or value:match("^[1-9][0-9]*$")) then
        local number = tonumber(value)
        if integer(number) then return number end
    end
end

local function runtime_schema()
    local schema = require("main.rebuilder.validate").schema()
    need(object(schema) and schema.version == 1 and schema.format == "reactor_raw_v1"
        and schema.availability_only == true, "unsupported availability manifest")
    need(schema.plugin_source == "Ironmoon" and schema.plugin_values == "raw_strings",
        "unsupported plugin source/value format")
    for _, category in ipairs({"commands", "routes"}) do
        need(object(schema[category]), "missing " .. category .. " availability")
        local seen = {}
        for code, record in pairs(schema[category]) do
            local number = native_code(code)
            need(number ~= nil and not seen[number] and object(record), "malformed " .. category .. " code " .. tostring(code))
            seen[number] = true
            if category == "commands" then
                need(list(record.parameter_counts), "malformed command counts for " .. code)
                for _, count in ipairs(record.parameter_counts) do
                    need(integer(count), "malformed command counts for " .. code)
                end
                need(type(record.editor_entry) == "boolean", "missing command entry metadata for " .. code)
            else
                need(integer(record.parameter_count), "malformed route count for " .. code)
                need(record.npc_only == nil or type(record.npc_only) == "boolean", "malformed route target hint for " .. code)
            end
        end
    end
    need(object(schema.plugins), "missing plugin availability")
    for op, plugin in pairs(schema.plugins) do
        need(identifier(op) and object(plugin), "malformed plugin " .. tostring(op))
        need(object(plugin.fields), "missing fields for " .. op)
        for field, rule in pairs(plugin.fields) do
            need(identifier(field), "malformed field for " .. op)
            local valid = type(rule) == "string" and (rule == "text" or rule == "number"
                or rule == "boolean" or rule:match("^ref:[a-z][a-z0-9_]*$"))
            if list(rule) and #rule > 0 then
                valid = true
                local seen = {}
                for _, value in ipairs(rule) do
                    if type(value) ~= "string" or seen[value] then valid = false; break end
                    seen[value] = true
                end
            end
            need(valid, "unknown field declaration for " .. op .. "." .. field)
        end
        need(list(plugin.required), "invalid required fields for " .. op)
        for _, field in ipairs(plugin.required) do
            need(type(field) == "string" and plugin.fields[field], "invalid required fields for " .. op)
        end
        need(plugin.ref_literals == nil or object(plugin.ref_literals), "invalid reference literals for " .. op)
        for field, values in pairs(plugin.ref_literals or {}) do
            need(type(plugin.fields[field]) == "string" and plugin.fields[field]:match("^ref:")
                and list(values), "invalid reference literals for " .. op .. "." .. tostring(field))
            local seen = {}
            for _, value in ipairs(values) do
                need(type(value) == "string" and value ~= "" and not seen[value], "invalid reference literal for " .. op)
                seen[value] = true
            end
        end
    end
    return schema
end

local function ordered(fields, preferred)
    local out, seen, extra = json.array(), {}, {}
    for _, key in ipairs(preferred or {}) do
        if fields[key] ~= nil then out[#out + 1], seen[key] = key, true end
    end
    for key in pairs(fields) do if not seen[key] then extra[#extra + 1] = key end end
    table.sort(extra)
    for _, key in ipairs(extra) do out[#out + 1] = key end
    return out
end

local function argument(op, field, rule, content, literals)
    if op == "cg_text" and field == "cg" and rule == "text" then rule = "ref:pictures" end
    local caption = captions[field] or field
    if field == "x" then caption = op == "camera" and "地图列（格，从 0 开始）" or "中心 X（像素，左起）"
    elseif field == "y" then caption = op == "camera" and "地图行（格，从 0 开始）" or "中心 Y（像素，下起）" end
    local out = {name=field, text=caption, desc="", type="string", default="", min=json.null, max=json.null,
        decimals=json.null, on=json.null, off=json.null, dir="", options=json.array(), values=json.array()}
    if field == "target" and (op == "camera" or op == "actor_action") then out.default = "player" end
    local visible = (visibility[op] or {})[field]
    if visible then
        out.visible_when = {}
        for key, values in pairs(visible) do out.visible_when[key] = array_copy(values) end
    end
    local enum = type(rule) == "table"
    local category = not enum and rule:match("^ref:(.+)$")
    if enum or category then
        out.type = "select"
        local values = json.array()
        if enum then
            values = array_copy(rule)
            out.default = rule[1]
            if op == "camera" and field == "mode" then
                for _, value in ipairs(rule) do if value == "focus" then out.default = value end end
            end
        else
            local candidates = content[category] or {}
            if #candidates > 0 then values = array_copy(candidates)
            else for key in pairs(candidates) do values[#values + 1] = key end end
            for _, literal in ipairs(literals or {}) do
                local found = false
                for _, value in ipairs(values) do if value == literal then found = true end end
                if not found then values[#values + 1] = literal end
            end
        end
        table.sort(values)
        for _, value in ipairs(values) do
            local label = enum and (labels[value] or value) or ((content.labels or {})[category] or {})[value] or value
            local short = enum or label == value or (value:match("^picture_") or value:match("^audio_")) and label ~= value
            out.options[#out.options + 1] = short and label or label .. " (" .. value .. ")"
            out.values[#out.values + 1] = value
        end
    elseif rule == "text" then
        out.type = field == "text" and "multiline_string" or "string"
    elseif rule == "number" then
        out.type, out.decimals = "number", 3
        local value = numeric_defaults[field] or 0
        if field == "x" then value = op == "camera" and 0 or 640
        elseif field == "y" then value = op == "camera" and 0 or 416 end
        out.default = tostring(value)
        if op == "camera" and field == "seconds" then out.default = "0.4" end
    elseif rule == "boolean" then
        out.type, out.on, out.off = "boolean", "是", "否"
        out.default = (field == "restore" or field == "skippable") and "true" or "false"
    end
    return out
end

local function command_schema(content, schema)
    local result = {version=1, commands=json.array()}
    local entry = schema.commands[357] or schema.commands["357"]
    if not entry or not entry.editor_entry then return result end
    local metadata, preferred = {}, {}
    for _, row in ipairs(presentation) do metadata[row[1]], preferred[#preferred + 1] = row, row[1] end
    for _, op in ipairs(ordered(schema.plugins, preferred)) do
        local plugin, info = schema.plugins[op], metadata[op] or {op, op, {}}
        local fields = ordered(plugin.fields, info[3])
        local command = {name=op, text=info[2], desc="", args=json.array(), summary=json.array(),
            required=array_copy(plugin.required)}
        if op == "portrait" then command.expression_speakers = json.copy(content.expression_speakers or {}) end
        for _, field in ipairs(summaries[op] or fields) do
            if plugin.fields[field] ~= nil then command.summary[#command.summary + 1] = field end
        end
        for _, field in ipairs(fields) do
            command.args[#command.args + 1] = argument(op, field, plugin.fields[field], content,
                (plugin.ref_literals or {})[field])
        end
        result.commands[#result.commands + 1] = command
    end
    return result
end

local function empty_content()
    local content = {equipment={}}
    for _, category in ipairs({"actors", "items", "encounters", "companions", "grant", "steal", "recipes",
        "pictures", "sounds", "actions", "expressions"}) do content[category] = json.array() end
    return content
end

local function media_content(document, content)
    local result = json.copy(content)
    result.labels = result.labels or {}
    for _, category in ipairs({"pictures", "sounds"}) do
        local known = {}
        for _, id in ipairs(result[category] or {}) do known[id] = true end
        result.labels[category] = result.labels[category] or {}
        local entries = (document.media or {})[category]
        if type(entries) == "table" and entries ~= json.null then
            for _, entry in ipairs(entries) do
                if object(entry) and type(entry.id) == "string" and type(entry.name) == "string" then
                    known[entry.id] = true
                    -- Picture discovery only accepts PNG; the old UI shows its extension.
                    result.labels[category][entry.id] = entry.label or entry.name .. (category == "pictures" and ".png" or "")
                end
            end
        end
        result[category] = json.array()
        for id in pairs(known) do result[category][#result[category] + 1] = id end
        table.sort(result[category])
    end
    return result
end

function M.profile(document, content)
    document = document or {}
    local config = document.config or {}
    if not object(config) then error("ironmoon.project.json: expected an object", 0) end
    if config.authoringMode ~= nil and config.authoringMode ~= "overworld" then
        error("Database authoring is retired; use overworld game references", 0)
    end
    local warnings = json.array()
    if content == nil then
        local ok, value = pcall(function() return require("backend.catalog").load() end)
        if ok then content = value
        else
            content = empty_content()
            warnings[#warnings + 1] = "Game references unavailable; commands remain editable: " .. tostring(value)
        end
    end
    local bindings, choices, reference_warnings, fixed = references.discover(document, content)
    for _, warning in ipairs(reference_warnings) do warnings[#warnings + 1] = warning end
    local capabilities = {version=1, map_width=128, map_height=128, self_switches=json.array({"A", "B", "C", "D"}),
        screen_width=1280, screen_height=832, event_priorities=json.array({0, 1, 2}),
        event_size=false, event_height=false, image_transforms=false,
        route_commands=json.array(), npc_route_commands=json.array()}
    local commands, forms = json.array(), {version=1, commands=json.array()}
    local support = {source="main.rebuilder.validate", available=false}
    local ok, err = pcall(function()
        local schema = runtime_schema()
        forms = command_schema(media_content(document, content), schema)
        for code, record in pairs(schema.commands) do
            if record.editor_entry then commands[#commands + 1] = tonumber(code) end
        end
        table.sort(commands)
        local missing_targets = false
        for code, record in pairs(schema.routes) do
            capabilities.route_commands[#capabilities.route_commands + 1] = tonumber(code)
            if record.npc_only ~= false then capabilities.npc_route_commands[#capabilities.npc_route_commands + 1] = tonumber(code) end
            if record.npc_only == nil then missing_targets = true end
        end
        table.sort(capabilities.route_commands)
        table.sort(capabilities.npc_route_commands)
        if missing_targets then
            warnings[#warnings + 1] = "Native schema has no route target metadata; movement routes are offered for NPCs only."
        end
        support.available, support.version, support.format = true, schema.version, schema.format
    end)
    if not ok then
        commands, forms = json.array(), {version=1, commands=json.array()}
        capabilities.route_commands, capabilities.npc_route_commands = json.array(), json.array()
        warnings[#warnings + 1] = "Native command availability unavailable; command editing is disabled: " .. tostring(err)
    end
    local picture_assets = {}
    for id, entry in pairs(content.picture_assets or {}) do
        picture_assets[id] = {scope="game", source=entry.source, width=entry.width, height=entry.height}
    end
    for _, entry in ipairs((document.media or {}).pictures or {}) do
        if type(entry.id) == "string" and type(entry.name) == "string" then
            picture_assets[entry.id] = {scope="author", source="img/pictures/" .. entry.name .. ".png"}
        end
    end
    local sound_assets = {}
    for id, entry in pairs(content.sound_assets or {}) do
        sound_assets[id] = {scope="game", source=entry.source}
    end
    for _, entry in ipairs((document.media or {}).sounds or {}) do
        if type(entry.id) == "string" and type(entry.source) == "string" then
            sound_assets[entry.id] = {scope="author", source=entry.source}
        end
    end
    return {version=1, authoring_mode="overworld", commands=commands, capabilities=capabilities,
        capabilities_role="editor_hints", references=choices, bindings=bindings, fixed_bindings=fixed,
        warnings=warnings, battle_commands=json.array(), command_schema_role="editor_metadata",
        command_schema=forms, picture_assets=picture_assets, sound_assets=sound_assets, support=support}
end

return M
