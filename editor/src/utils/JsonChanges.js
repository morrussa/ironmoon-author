// Field changes for a map-properties undo step. Unrelated later edits stay in place.
(function(root) {
    const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    function diff(before, after, path = [], changes = []) {
        if (equal(before, after)) return changes;
        const objects = before && after && typeof before === 'object' && typeof after === 'object';
        if (objects && Array.isArray(before) === Array.isArray(after)
            && (!Array.isArray(before) || before.length === after.length)) {
            for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
                diff(before[key], after[key], [...path, key], changes);
            }
        } else changes.push({ path, before: clone(before), after: clone(after) });
        return changes;
    }
    function commit(value, changes, reverse = false) {
        for (const change of changes) {
            const next = clone(reverse ? change.before : change.after);
            if (!change.path.length) { value = next; continue; }
            let parent = value;
            for (const key of change.path.slice(0, -1)) parent = parent[key];
            const key = change.path.at(-1);
            if (next === undefined) delete parent[key];
            else Object.defineProperty(parent, key, { value: next, writable: true, enumerable: true, configurable: true });
        }
        return value;
    }
    function apply(value, changes, reverse = false) {
        for (const change of changes) {
            let actual = value;
            for (const key of change.path) actual = actual?.[key];
            if (!equal(actual, reverse ? change.after : change.before)) {
                throw new Error(`相关内容已另行修改，不能覆盖：${change.path.join('.') || 'document'}`);
            }
        }
        return commit(clone(value), changes, reverse);
    }
    root.RRJsonChanges = { diff, apply, commit };
    if (typeof module !== 'undefined') module.exports = root.RRJsonChanges;
})(globalThis);
