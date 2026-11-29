// Explicit, non-overwriting copy migration. The Lua backend owns the data codec.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const files = require('../editor/src/ironmoon/AuthorFiles.js');

function migrate(source, destination) {
    source = fs.realpathSync(source);
    destination = path.resolve(destination);
    const relative = path.relative(source, destination);
    if (!relative || !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
        throw new Error('Destination must be outside the source project.');
    if (fs.existsSync(destination)) throw new Error('Destination already exists; migration never overwrites it.');
    if (!fs.existsSync(path.join(source, 'ironmoon.project.json')))
        throw new Error('Expected a legacy author project containing ironmoon.project.json.');
    if (fs.existsSync(path.join(source, 'ironmoon.project.lua')))
        throw new Error('Source is already a Lua author project.');
    const originals = new Map(), created = [];
    const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
    fs.mkdirSync(destination, {recursive:false});
    const copy = (folder, relative = '') => {
        for (const entry of fs.readdirSync(folder, {withFileTypes:true})) {
            if (entry.isSymbolicLink()) throw new Error('Migration requires regular source files: ' + entry.name);
            if (['.ironmoon', '.rpgreactor.lock', 'save'].includes(entry.name)) continue;
            const name = path.posix.join(relative, entry.name), input = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                fs.mkdirSync(path.join(destination, name));
                copy(input, name);
                continue;
            }
            const bytes = fs.readFileSync(input);
            originals.set(input, hash(bytes));
            const authored = name === 'project.rpgreactor' || name === 'ironmoon.project.json'
                || /^data\/[^/]+\.json$/.test(name);
            let target = name, output = bytes;
            if (authored) {
                let value = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
                if (name === 'ironmoon.project.json') {
                    const game = path.resolve(source, value.defoldRoot || '../..');
                    value = {...value, defoldRoot:path.relative(destination, game).replace(/\\/g, '/') || '.'};
                }
                target = name === 'project.rpgreactor' ? 'project.lua' : name.replace(/\.json$/, '.lua');
                output = files.request({method:'encode', value}).text;
            }
            fs.writeFileSync(path.join(destination, target), output, {flag:'wx'});
            created.push(target);
        }
    };
    try {
        copy(source);
        for (const [file, digest] of originals)
            if (hash(fs.readFileSync(file)) !== digest) throw new Error('Source changed during migration: ' + file);
        return {source, destination, files:created.length, format:'lua', sourceUnchanged:true};
    } catch (error) {
        throw new Error(error.message + '\nIncomplete copy retained at ' + destination);
    }
}
if (require.main === module) {
    if (process.argv.length !== 4) throw new Error('Usage: node migrate_author_project.cjs SOURCE DESTINATION');
    console.log(JSON.stringify(migrate(process.argv[2], process.argv[3])));
}
module.exports = {migrate};
