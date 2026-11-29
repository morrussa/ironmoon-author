local null, array = ...
local cells = array {}
for i=1,10*8*6 do cells[i]=0 end
return {width=10, height=8, tilesetId=1, scrollType=0, displayName="", note="",
    data=cells, encounterList=array {}, encounterStep=30,
    events=array {null, {id=1, ironmoonId="reference_event", name="Example", x=3, y=2,
        pages=array {{ironmoonId="reference_page", conditions={}, image={characterName="",tileId=0},
            priorityType=1, trigger=0, moveType=0, through=false,
            list=array {
                {code=101,indent=0,parameters=array {"",0,0,2,""}},
                {code=401,indent=0,parameters=array {"A lantern waits at the gate."}},
                {code=0,indent=0,parameters=array {}},
            }}}}}}
