'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const allowedRemotes = new Set([
    'https://github.com/morrussa/ironmoon-author.git',
    'git@github.com:morrussa/ironmoon-author.git',
]);
const binary = /\.(png|ico|wasm|svg|jpg|jpeg|webp|gif|wav|ogg|mp3|zip|7z|pdf)$/i;
const forbidden = /(^|\/)(node_modules|nwjs-win|\.local|\.ironmoon-local|\.ironmoon|_local|build|dist|save)(\/|$)|(^|\/)\.env($|\.)|(^|\/)(id_rsa|id_ed25519)$|\.(pfx|p12|pem|key)$/i;
const secrets = /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/;
const git = (args, encoding='utf8') => execFileSync('git', args, {
    cwd:root, encoding, windowsHide:true, maxBuffer:128*1024*1024,
});

function validate(file, bytes, manifest) {
    if (forbidden.test(file) || !Object.hasOwn(manifest.files, file)) {
        throw Error('Unreviewed or forbidden public path: ' + file);
    }
    const approved = manifest.files[file];
    if (binary.test(file) || bytes.includes(0)) {
        const digest = crypto.createHash('sha256').update(bytes).digest('hex');
        if (!Array.isArray(approved) || !approved.includes(digest)) {
            throw Error('Unreviewed binary/image content: ' + file);
        }
    } else {
        if (approved !== 'text') throw Error('Expected an explicitly approved asset: ' + file);
        if (secrets.test(bytes.toString('utf8'))) throw Error('Possible credential in: ' + file);
    }
}

function worktree(manifest) {
    const files = git(['ls-files','--cached','--others','--exclude-standard','-z']).split('\0').filter(Boolean);
    for (const file of new Set(files)) {
        const absolute = path.join(root, file);
        if (!fs.existsSync(absolute)) continue;
        const info = fs.lstatSync(absolute);
        if (!info.isFile() || info.isSymbolicLink()) throw Error('Non-file public entry: ' + file);
        validate(file, fs.readFileSync(absolute), manifest);
    }
    return new Set(files).size;
}

function history(revisions, manifest) {
    const commits = git(['rev-list', ...revisions]).trim().split(/\r?\n/).filter(Boolean);
    const objects = new Map(), checked = new Set();
    for (const commit of commits) {
        for (const record of git(['ls-tree','-r','-z',commit]).split('\0').filter(Boolean)) {
            const match = /^(\d+) blob ([0-9a-f]+)\t([\s\S]+)$/.exec(record);
            if (!match || !['100644','100755'].includes(match[1])) throw Error('Non-file entry in public history');
            const [, , oid, file] = match;
            if (forbidden.test(file) || !Object.hasOwn(manifest.files,file)) {
                throw Error('Unreviewed path in outgoing history: ' + file);
            }
            const pairs = objects.get(oid) || [];
            pairs.push(file); objects.set(oid,pairs);
        }
    }
    if (objects.size) {
        const output = execFileSync('git',['cat-file','--batch'],{cwd:root,windowsHide:true,
            input:[...objects.keys()].join('\n')+'\n',maxBuffer:128*1024*1024});
        let at = 0;
        for (const [oid, names] of objects) {
            const end = output.indexOf(10,at), header = output.subarray(at,end).toString('ascii').split(' ');
            if (header[0] !== oid || header[1] !== 'blob') throw Error('Unexpected Git object');
            const size = Number(header[2]), bytes = output.subarray(end+1,end+1+size);
            for (const file of new Set(names)) {
                const key=oid+':'+file;
                if (!checked.has(key)) {validate(file,bytes,manifest);checked.add(key);}
            }
            at = end+size+2;
        }
    }
    return commits.length;
}

function main() {
    const manifest = JSON.parse(fs.readFileSync(path.join(root,'.public-files.json'),'utf8'));
    if (manifest.version !== 1 || !manifest.files) throw Error('Invalid publication manifest');
    if (process.argv[2] === '--pre-push') {
        const remoteUrl = process.argv[4];
        if (!allowedRemotes.has(remoteUrl)) throw Error('Public checkout cannot push to: ' + remoteUrl);
        const refs = fs.readFileSync(0,'utf8').trim().split(/\r?\n/).filter(Boolean)
            .map(line=>line.split(' ')[1]).filter(sha=>!/^[0]+$/.test(sha));
        for (const sha of refs) if (!/^[0-9a-f]{40,64}$/.test(sha)) throw Error('Invalid outgoing revision');
        const count = refs.length ? history(refs,manifest) : 0;
        console.log('Publication guard passed: ' + count + ' outgoing history commits.');
    } else {
        const count = worktree(manifest);
        console.log('Publication inventory passed: ' + count + ' files.');
    }
}
if (require.main === module) {
    try {main();} catch(error) {console.error(error.message);process.exitCode=1;}
}
module.exports = {validate, allowedRemotes};
