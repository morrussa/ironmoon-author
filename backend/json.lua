-- Strict data-only JSON transport shared by author tools and development IPC.
local M = {}
local null_tag, array_tag = {}, {}
M.null = setmetatable({}, null_tag)
function M.array(value) return setmetatable(value or {}, array_tag) end
function M.is_null(value) return value == M.null or type(value) == "table" and getmetatable(value) == null_tag end
function M.is_array(value) return type(value) == "table" and getmetatable(value) == array_tag end

local function utf8(code)
    if code < 128 then return string.char(code)
    elseif code < 2048 then return string.char(192 + math.floor(code / 64), 128 + code % 64)
    elseif code < 65536 then return string.char(224 + math.floor(code / 4096), 128 + math.floor(code / 64) % 64, 128 + code % 64)
    else return string.char(240 + math.floor(code / 262144), 128 + math.floor(code / 4096) % 64,
        128 + math.floor(code / 64) % 64, 128 + code % 64) end
end
local function valid_utf8(value)
    local i = 1
    while i <= #value do
        local a = value:byte(i)
        if a < 128 then i = i + 1
        else
            local n = a >= 194 and a <= 223 and 2 or a >= 224 and a <= 239 and 3 or a >= 240 and a <= 244 and 4
            assert(n and i + n - 1 <= #value, "Invalid JSON UTF-8")
            local b = value:byte(i + 1)
            assert(not (a == 224 and b < 160 or a == 237 and b >= 160 or a == 240 and b < 144 or a == 244 and b >= 144),
                "Invalid JSON Unicode scalar")
            for at = i + 1, i + n - 1 do
                local c = value:byte(at)
                assert(c >= 128 and c <= 191, "Invalid JSON UTF-8 continuation")
            end
            i = i + n
        end
    end
end
-- Native author storage shares this check without serializing a JSON string.
M.validate_utf8 = valid_utf8

function M.decode(input)
    assert(type(input) == "string" and #input <= 32 * 1024 * 1024, "JSON request is too large")
    if input:sub(1, 3) == "\239\187\191" then input = input:sub(4) end
    local at, length = 1, #input
    local parse
    local function space()
        local _, ending = input:find("^[ \t\r\n]*", at)
        at = (ending or at - 1) + 1
    end
    local function fail(message) error(message .. " at JSON byte " .. at, 0) end
    local function string_value()
        at = at + 1
        local out, start = {}, at
        while at <= length do
            local c = input:byte(at)
            if c == 34 then
                out[#out + 1] = input:sub(start, at - 1)
                at = at + 1
                local value = table.concat(out)
                valid_utf8(value)
                return value
            elseif c == 92 then
                out[#out + 1] = input:sub(start, at - 1)
                local escape = input:sub(at + 1, at + 1)
                local simple = { ['"']='"', ["\\"]="\\", ["/"]="/", b="\b", f="\f", n="\n", r="\r", t="\t" }
                if simple[escape] then out[#out + 1], at = simple[escape], at + 2
                elseif escape == "u" then
                    local hex = input:sub(at + 2, at + 5)
                    if not hex:match("^%x%x%x%x$") then fail("Invalid Unicode escape") end
                    local code = tonumber(hex, 16)
                    at = at + 6
                    if code >= 55296 and code <= 56319 then
                        if input:sub(at, at + 1) ~= "\\u" then fail("Missing Unicode low surrogate") end
                        hex = input:sub(at + 2, at + 5)
                        local low = hex:match("^%x%x%x%x$") and tonumber(hex, 16)
                        if not low or low < 56320 or low > 57343 then fail("Invalid Unicode low surrogate") end
                        code, at = 65536 + (code - 55296) * 1024 + low - 56320, at + 6
                    elseif code >= 56320 and code <= 57343 then fail("Unexpected Unicode low surrogate") end
                    out[#out + 1] = utf8(code)
                else fail("Invalid JSON escape") end
                start = at
            elseif c < 32 then fail("Unescaped JSON control character")
            else at = at + 1 end
        end
        fail("Unterminated JSON string")
    end
    parse = function(depth)
        if depth > 128 then fail("JSON nesting is too deep") end
        space()
        local char = input:sub(at, at)
        if char == '"' then return string_value()
        elseif char == "{" then
            local value = {}
            at = at + 1; space()
            if input:sub(at, at) == "}" then at = at + 1; return value end
            while true do
                if input:sub(at, at) ~= '"' then fail("Expected JSON object key") end
                local key = string_value()
                if value[key] ~= nil then fail("Duplicate JSON object key") end
                space()
                if input:sub(at, at) ~= ":" then fail("Expected colon") end
                at = at + 1; value[key] = parse(depth + 1); space()
                char = input:sub(at, at); at = at + 1
                if char == "}" then return value end
                if char ~= "," then fail("Expected comma or object end") end
                space()
            end
        elseif char == "[" then
            local value = M.array()
            at = at + 1; space()
            if input:sub(at, at) == "]" then at = at + 1; return value end
            while true do
                value[#value + 1] = parse(depth + 1); space()
                char = input:sub(at, at); at = at + 1
                if char == "]" then return value end
                if char ~= "," then fail("Expected comma or array end") end
            end
        elseif input:sub(at, at + 3) == "null" then at = at + 4; return M.null
        elseif input:sub(at, at + 3) == "true" then at = at + 4; return true
        elseif input:sub(at, at + 4) == "false" then at = at + 5; return false
        else
            -- Match at the cursor; only copy this number, never the remaining request.
            local start = at
            if char == "-" then at = at + 1 end
            local c = input:byte(at)
            if c == 48 then at = at + 1
            elseif c and c >= 49 and c <= 57 then
                local _, ending = input:find("^[0-9]+", at)
                at = ending + 1
            else fail("Expected JSON value") end
            if input:byte(at) == 46 then
                local _, ending = input:find("^%.[0-9]+", at)
                if not ending then fail("Invalid JSON number") end
                at = ending + 1
            end
            c = input:byte(at)
            if c == 69 or c == 101 then
                local _, ending = input:find("^[eE][+-]?[0-9]+", at)
                if not ending then fail("Invalid JSON number") end
                at = ending + 1
            end
            c = input:byte(at)
            if c and c ~= 32 and c ~= 9 and c ~= 10 and c ~= 13 and c ~= 44 and c ~= 93 and c ~= 125 then
                fail("Invalid JSON number")
            end
            local value = tonumber(input:sub(start, at - 1))
            if not value or value ~= value or math.abs(value) == math.huge then fail("Non-finite JSON number") end
            if value % 1 == 0 and math.abs(value) > 9007199254740991 then fail("JSON integer exceeds exact range") end
            return value
        end
    end
    local result = parse(0); space()
    if at <= length then fail("Trailing JSON data") end
    return result
end

local function quote(value)
    valid_utf8(value)
    return '"' .. value:gsub('[%z\1-\31\\"]', function(c)
        if c == '"' then return '\\"' elseif c == "\\" then return "\\\\" end
        return string.format("\\u%04x", c:byte())
    end) .. '"'
end

function M.encode(value)
    local seen = {}
    local function encode(item, depth)
        assert(depth <= 128, "JSON response nesting is too deep")
        if item == nil or M.is_null(item) then return "null" end
        local kind = type(item)
        if kind == "string" then return quote(item)
        elseif kind == "boolean" then return tostring(item)
        elseif kind == "number" then
            assert(item == item and math.abs(item) < math.huge, "Cannot encode a non-finite number")
            return string.format("%.17g", item)
        end
        assert(kind == "table" and not seen[item], "JSON must contain acyclic data only")
        seen[item] = true
        local count, highest, numeric = 0, 0, true
        for key in pairs(item) do
            count = count + 1
            if type(key) ~= "number" or key % 1 ~= 0 or key < 1 then numeric = false
            else highest = math.max(highest, key) end
        end
        local is_array = M.is_array(item) or count > 0 and numeric and highest == count
        local out = {}
        if is_array then
            assert(numeric and count == highest, "JSON array has holes or object keys")
            for i = 1, count do out[#out + 1] = encode(item[i], depth + 1) end
            seen[item] = nil
            return "[" .. table.concat(out, ",") .. "]"
        end
        local keys = {}
        for key in pairs(item) do assert(type(key) == "string", "JSON object keys must be strings"); keys[#keys + 1] = key end
        table.sort(keys)
        for _, key in ipairs(keys) do out[#out + 1] = quote(key) .. ":" .. encode(item[key], depth + 1) end
        seen[item] = nil
        return "{" .. table.concat(out, ",") .. "}"
    end
    return encode(value, 0)
end

function M.copy(value, seen)
    if M.is_null(value) then return M.null end
    if type(value) ~= "table" then return value end
    seen = seen or {}
    assert(not seen[value], "Cannot clone cyclic JSON data")
    seen[value] = true
    local out = M.is_array(value) and M.array() or {}
    for key, item in pairs(value) do out[key] = M.copy(item, seen) end
    seen[value] = nil
    return out
end

return M
