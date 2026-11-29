'use strict';
const {Worker, isMainThread, parentPort, workerData, MessageChannel, receiveMessageOnPort} = require('node:worker_threads');

if (!isMainThread) {
    // The worker owns the process and FIFO. Legacy atomic writers may wait here
    // without depending on callbacks on the renderer's blocked event loop.
    const child = require('node:child_process').spawn(workerData.executable,
        [workerData.script,'--serve'],{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
    const pending = [];
    let output = '', stderr = '', failed = null;
    const finish = (item, result) => {
        clearTimeout(item.timer);
        item.port.postMessage(result);
        if (item.signal) { Atomics.store(item.signal,0,1); Atomics.notify(item.signal,0); }
        item.port.close();
    };
    const fail = error => {
        failed = String(error);
        while (pending.length) finish(pending.shift(),{failure:failed});
        child.kill();
    };
    child.stderr.on('data',bytes => { stderr = (stderr+bytes.toString()).slice(-8192); });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',text => {
        output += text;
        if (Buffer.byteLength(output) > 64*1024*1024) return fail('Lua storage response exceeds 64 MiB.');
        let end;
        while ((end = output.indexOf('\n')) >= 0) {
            const line = output.slice(0,end); output = output.slice(end+1);
            const item = pending.shift();
            if (!item) return fail('Unsolicited Lua storage response.');
            finish(item,{text:line});
        }
    });
    child.on('error',error => fail(error.message));
    child.on('exit',code => fail(`Lua storage exited (${code}): ${stderr}`));
    child.stdin.on('error',error => fail(error.message));
    parentPort.on('message',item => {
        item.signal = item.signal && new Int32Array(item.signal);
        if (failed) return finish(item,{failure:failed});
        item.timer = setTimeout(()=>fail('Lua storage request timed out.'),60000);
        pending.push(item);
        child.stdin.write(item.text+'\n');
    });
    parentPort.on('close',()=>child.kill());
} else {
    let worker, identity;
    function send(request, options, synchronous) {
        const key = JSON.stringify(options);
        if (!worker || identity !== key) {
            worker?.terminate();
            worker = new Worker(__filename,{workerData:options});
            identity = key;
            worker.unref();
        }
        const {port1,port2} = new MessageChannel();
        const signal = synchronous ? new SharedArrayBuffer(4) : null;
        worker.postMessage({text:JSON.stringify(request),port:port2,signal},[port2]);
        return {port:port1,signal:signal && new Int32Array(signal),worker};
    }
    function decode(message) {
        if (message.failure) throw new Error(message.failure);
        const response = JSON.parse(message.text);
        if (!response.ok) throw new Error(response.error?.message || response.error || 'Lua author storage failed.');
        return response;
    }
    exports.request = (request,options) => {
        const item = send(request,options,true), deadline = Date.now()+65000;
        try {
            while (!Atomics.load(item.signal,0)) {
                if (Date.now() >= deadline) {
                    item.worker.terminate(); worker = null;
                    throw new Error('Lua storage worker timed out.');
                }
                try { Atomics.wait(item.signal,0,0,10); }
                catch (_) { /* NW.js forbids renderer waits; only legacy atomic callers use this path. */ }
            }
            const response = receiveMessageOnPort(item.port);
            if (!response) throw new Error('Lua storage response was lost.');
            if (response.message.failure && worker === item.worker) worker = null;
            return decode(response.message);
        } finally { item.port.close(); }
    };
    exports.requestAsync = (request,options) => {
        const item = send(request,options,false);
        return new Promise((resolve,reject) => {
            const fail = error => {
                if (worker === item.worker) worker = null;
                item.worker.terminate();
                cleanup(); reject(error);
            };
            const timer = setTimeout(()=>fail(new Error('Lua storage worker timed out.')),65000);
            const cleanup = () => {
                clearTimeout(timer); item.port.close(); item.worker.off('error',fail);
            };
            item.worker.once('error',fail);
            item.port.once('message',message => {
                cleanup();
                if (message.failure && worker === item.worker) worker = null;
                try { resolve(decode(message)); } catch (error) { reject(error); }
            });
        });
    };
    exports.close = () => { worker?.terminate(); worker = null; };
}
