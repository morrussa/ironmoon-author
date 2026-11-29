const {spawnSync} = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '../reference-runtime');
const files = process.argv.includes('--example') ? ['examples/choice.lua'] : [
    'tests/rebuilder_event_vm_test.lua', 'tests/rebuilder_scene_analysis_test.lua',
    'tests/rebuilder_validation_test.lua', 'examples/choice.lua',
];
for (const file of files) {
    const result = spawnSync(process.env.IRONMOON_LUA_EXECUTABLE || 'luajit', [file],
        {cwd: root, windowsHide: true, stdio: 'inherit'});
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
}
