local null, array = ...
local flags = array {}
for i=1,8192 do flags[i]=0 end
return array {null, {id=1, name="Empty", mode=1, note="",
    flags=flags, tilesetNames=array {"", "", "", "", "", "", "", "", ""}}}
