// Physical author-file boundary. LuaJIT owns Lua syntax and serialization.
(function(root) {
    'use strict';
    const fsDefault = () => require('fs');
    const pathDefault = () => require('path');
    const scriptUrl = typeof document !== 'undefined' ? document.currentScript?.src : null;
    class IronmoonAuthorFiles {
        static cache = new Map();
        static encoded = new Map();

        static editorRoot() {
            if (process.env.IRONMOON_EDITOR_ROOT) return pathDefault().resolve(process.env.IRONMOON_EDITOR_ROOT);
            if (scriptUrl) return require('url').fileURLToPath(new URL('../../../', scriptUrl));
            return pathDefault().resolve(__dirname, '../../..');
        }

        static isLuaProject(project, fs = fsDefault(), path = pathDefault()) {
            return fs.existsSync(path.join(project, 'ironmoon.project.lua'));
        }

        static resolve(file, fs = fsDefault(), path = pathDefault()) {
            const parent = path.dirname(file);
            const project = path.basename(parent) === 'data' ? path.dirname(parent) : parent;
            if (!this.isLuaProject(project, fs, path)) return file;
            const name = path.basename(file);
            if (name === 'project.rpgreactor') return path.join(parent, 'project.lua');
            if (name === 'ironmoon.project.json' || path.basename(parent) === 'data') {
                return file.replace(/\.json$/, '.lua');
            }
            return file;
        }

        static request(request) {
            return this.client().request(request,this.clientOptions());
        }

        static client() {
            return require(pathDefault().join(this.editorRoot(),'editor/src/ironmoon/LuaStorageClient.cjs'));
        }

        static clientOptions() {
            return {executable:process.env.IRONMOON_LUA_EXECUTABLE || 'luajit',
                script:pathDefault().join(this.editorRoot(),'tools/author_storage.lua')};
        }

        static requestAsync(request) {
            return this.client().requestAsync(request,this.clientOptions());
        }

        static async preload(files, fs = fsDefault()) {
            const pending = [...new Set(files.map(file=>this.resolve(file,fs)))]
                .filter(file=>file.endsWith('.lua') && fs.existsSync(file))
                .filter(file=>this.cache.get(file)?.digest !== require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
            if (pending.length > 8) {
                for (let i=0;i<pending.length;i+=8) await this.preload(pending.slice(i,i+8),fs);
                return;
            }
            const snapshots = new Map(pending.map(file=>[file,fs.readFileSync(file)]));
            if (!pending.length) return;
            let reply;
            try {
                reply = await this.requestAsync({method:'read_many',paths:pending.map(file=>pathDefault().resolve(file))});
            } finally {
                // Lua may have seen an incomplete external write. Check the snapshot even on a parse error.
                for (const [file,bytes] of snapshots) {
                    let current;
                    try { current = fs.readFileSync(file); }
                    catch (error) { if (error.code !== 'ENOENT') throw error; }
                    if (!current || !bytes.equals(current)) throw new Error(`Author source changed while loading: ${file}`);
                }
            }
            for (const [file,bytes] of snapshots) this.cache.set(file,{
                digest:require('crypto').createHash('sha256').update(bytes).digest('hex'),
                json:JSON.stringify(reply.values[pathDefault().resolve(file)])});
        }

        static async readAsync(fs, file) {
            file = this.resolve(file,fs);
            if (file.endsWith('.lua')) await this.preload([file],fs);
            return this.read(fs,file);
        }

        static async prepareSave(controller) {
            const project = controller.currentProject;
            if (!this.isLuaProject(project.path)) return;
            const values = () => {
                const result = [], tilemap = controller.tilemapManager, db = controller.databaseManager;
                if (tilemap?.currentMap && tilemap.isMapDirty?.()) result.push(tilemap.getPersistedMapData());
                for (const [key,file] of db?.dataFiles || []) {
                    if (key !== 'system' && db.getDirtyKeys().includes(key)) {
                        result.push(db.fileContent ? db.fileContent(file,db.data[key]) : db.data[key]);
                    }
                }
                return result;
            };
            const snapshot = JSON.stringify(values()), data = JSON.parse(snapshot);
            for (let i=0;i<data.length;i+=4) {
                const batch = data.slice(i,i+4), reply = await this.requestAsync({method:'encode_many',values:batch});
                batch.forEach((value,index)=>this.encoded.set(JSON.stringify(value),reply.texts[index]));
            }
            if (controller.currentProject !== project || JSON.stringify(values()) !== snapshot) {
                throw new Error('准备保存期间作者内容发生变化，请重新保存；当前编辑已保留。');
            }
            while (this.encoded.size > 16) this.encoded.delete(this.encoded.keys().next().value);
        }

        static read(fs, file) {
            file = this.resolve(file, fs);
            if (!file.endsWith('.lua')) {
                const parser = root.RRJson || require('../utils/JsonFiles.js');
                return parser.read(fs, file);
            }
            // Cache by source bytes: external edits cannot hide behind coarse timestamps.
            const source = fs.readFileSync(file);
            const digest = require('crypto').createHash('sha256').update(source).digest('hex');
            const cached = this.cache.get(file);
            if (cached?.digest === digest) return JSON.parse(cached.json);
            const value = this.request({method:'read', path:pathDefault().resolve(file)}).value;
            if (!source.equals(fs.readFileSync(file))) throw new Error(`Author source changed while loading: ${file}`);
            this.cache.set(file, {digest, json:JSON.stringify(value)});
            return value;
        }

        static encode(file, value) {
            file = this.resolve(file);
            return file.endsWith('.lua')
                ? this.encoded.get(JSON.stringify(value)) ?? this.request({method:'encode', value}).text
                : (root.RRJson || require('../utils/JsonFiles.js')).stringify(value);
        }

        static writeAtomic(fs, file, serialized, options) {
            const target = this.resolve(file, fs);
            let data = serialized;
            if (target.endsWith('.lua')) {
                // Callers historically supply JSON text. Raw Lua is used by recovery.
                const text = Buffer.isBuffer(serialized) ? serialized.toString('utf8') : serialized;
                if (typeof text !== 'string') throw new TypeError('Author writes require serialized data.');
                if (!/^\s*(?:--[^\n]*\n\s*)*(?:local\s|return\s)/.test(text)) {
                    data = this.encode(target, JSON.parse(text.replace(/^\uFEFF/, '')));
                }
            }
            const atomic = (typeof window !== 'undefined' && window.RRWriteFileAtomicSync)
                || require('../utils/FsAtomic.js');
            atomic(fs, target, data, options);
            this.cache.delete(target);
        }
    }
    root.IronmoonAuthorFiles = IronmoonAuthorFiles;
    if (typeof module !== 'undefined' && module.exports) module.exports = IronmoonAuthorFiles;
})(globalThis);
