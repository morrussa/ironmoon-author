const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const Editor = require('../src/event/commands/ShowPictureEditor.js');
const game = require('./helpers/scene-game.cjs').root;
test('all four picture preview curves match the production Lua timeline at every eighth of the move',
    {skip: !require('./helpers/scene-game.cjs').external && 'Requires an explicitly selected full game'}, () => {
    const values = execFileSync('luajit', ['-'], {cwd: game, windowsHide: true, encoding: 'utf8', input: `
local timeline=require("main.world.presentation")
for index,easing in ipairs({"linear","in","out","smooth"}) do
 local s={map="qa"};local p=timeline.ensure(s)
 p.pictures["1"]={x=0,y=0,width=100,height=100,angle=0,opacity=1}
 timeline.start(s,{op="picture",action="move",slot=1,x=640,y=0,width=100,height=100,
  angle=0,opacity=1,seconds=2,easing=easing},{owner="qa"})
 for step=0,8 do
  if step>0 then timeline.tick(s,.25) end
  print(index-1,step/8,p.pictures["1"].x)
 end
end
`}).trim().split(/\r?\n/).map(line => line.split(/\s+/).map(Number));
    const editor = Object.create(Editor.prototype);
    const start = {origin: 0, x: 0, y: 0, scaleX: 100, scaleY: 100, opacity: 255};
    const target = {...start, x: 640};
    for (const [curve, progress, runtimeX] of values) {
        const preview = editor.interpolateQuickPreviewState(start, target, progress, curve);
        assert.ok(Math.abs(preview.x - runtimeX) < 1e-8, `curve ${curve}, progress ${progress}`);
    }
    assert.equal(values.length, 36);
    assert.equal(editor.interpolateQuickPreviewState(start, target, .25, 3).x, 100);
});
