-- Static author API. Event execution belongs to the external Defold game.
local json = require("backend.json")
local M = { protocol = 1 }
local function document(params)
    local source = params.project and require("backend.project_files").document(params.project, params.overlays)
        or params.document
    assert(type(source) == "table" and not json.is_null(source), "An author project is required")
    if params.media then source.media = params.media end
    if params.assets then source.assets = params.assets end
    return source
end
local function content(options)
    return require("backend.catalog").load(options)
end
local function build(params)
    local source = document(params)
    local bundle = require("backend.author_project").build(source,
        content({ skills = source.config and source.config.skills ~= nil }), params.options)
    assert(type(bundle) == "table" and type(bundle.maps) == "table", "Invalid Lua author-project result")
    return bundle
end

function M.dispatch(method, params)
    params = params or {}
    assert(type(params) == "table" and not json.is_null(params), "Request parameters must be an object")
    if method == "hello" then
        return { protocol = 1, implementation = "reactor-lua", lua = _VERSION,
            jit = jit and jit.version or json.null, source_format = "reactor_raw_v1",
            methods = json.array({"hello","schema","profile","catalog","source","author.build","author.references","author.state_index","validate"}) }
    elseif method == "schema" then
        local schema = require("main.rebuilder.validate").schema()
        for _, category in ipairs({"commands","routes"}) do
            local entries = {}
            for key, value in pairs(schema[category]) do
                if value.parameter_counts then value.parameter_counts = json.array(value.parameter_counts) end
                entries[tostring(key)] = value
            end
            schema[category] = entries
        end
        for _, definition in pairs(schema.plugins or {}) do definition.required = json.array(definition.required or {}) end
        return schema
    elseif method == "source" then return document(params)
    elseif method == "profile" then
        local source = params.project and require("backend.project_files").profile(params.project,params.overlays)
            or document(params)
        if params.media then source.media = params.media end
        return require("backend.forms").profile(source)
    elseif method == "catalog" then
        return { version = 1, references = require("backend.references").catalog(content(), params.source_texts) }
    elseif method == "author.build" then return require("backend.author_project").to_json(build(params))
    elseif method == "author.world_validate" then
        local model = require("main.rebuilder.world_schema")
        model.validate(params.schema)
        model.compatible_definitions(params.previous, params.schema)
        return {ok=true}
    elseif method == "author.state_index" then
        assert(type(params.view) == "table", "Author view required")
        return require("backend.state_index").build(params.view)
    elseif method == "author.references" then
        local function plain(value)
            if json.is_null(value) then return nil end
            if type(value) ~= "table" then return value end
            local result = {}
            for key, item in pairs(value) do result[key] = plain(item) end
            return result
        end
        local refs = require("main.rebuilder.scene_analysis").references(plain(params.view),params.locations == true)
        for _, ref in ipairs(refs) do
            ref.maps = json.array(ref.maps)
            if ref.path then ref.path = json.array(ref.path) end
        end
        return {version=1,references=json.array(refs)}
    elseif method == "validate" then
        local bundle = build(params)
        local report = bundle.validation or require("main.rebuilder.validate").project(bundle)
        report.errors, report.warnings = json.array(report.errors), json.array(report.warnings)
        return report
    elseif type(method) == "string" and method:match("^session%.") then
        error({ code = "execution_moved_to_defold",
            message = "session.* 已退役：事件执行与运行状态检查已转移到外部 Defold 游戏。Lua 后端仅提供作者 schema/profile/catalog/build/validate。" }, 0)
    end
    error("Unknown backend method: " .. tostring(method))
end

function M.handle(request)
    local id = type(request) == "table" and request.id or json.null
    local ok, result = pcall(function()
        assert(type(request) == "table" and not json.is_array(request), "Request must be a JSON object")
        assert(type(id) == "number" and id % 1 == 0 and id >= 0 and id <= 9007199254740991, "Invalid request id")
        assert(type(request.method) == "string" and #request.method <= 64, "Invalid method")
        assert(request.version == nil or request.version == 1, "Unsupported backend protocol version")
        return M.dispatch(request.method, request.params)
    end)
    if ok then return { id = id, ok = true, result = result } end
    local data = type(result) == "table" and result.data
    if data and data.errors then data.errors, data.warnings = json.array(data.errors), json.array(data.warnings or {}) end
    return { id = id or json.null, ok = false, error = {
        code = type(result) == "table" and result.code or "backend_error",
        message = type(result) == "table" and result.message or tostring(result),
        data = data or nil } }
end
return M
