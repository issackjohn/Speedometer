// Observe the IDB calls below both adapters, including calls made inside Dexie.
export function traceStorage(scope = globalThis) {
    const calls = [];
    const restore = [];
    const transactions = new WeakMap();
    let nextId = 0;

    function wrap(type, method, record) {
        const prototype = scope[type].prototype;
        const original = prototype[method];
        if (!original)
            return;
        const descriptor = Object.getOwnPropertyDescriptor(prototype, method);
        Object.defineProperty(prototype, method, {
            ...descriptor,
            value(...args) {
                const result = original.apply(this, args);
                record(this, args, result);
                return result;
            },
        });
        restore.push(() => Object.defineProperty(prototype, method, descriptor));
    }

    wrap("IDBDatabase", "transaction", (db, args, tx) => {
        if (!db.name.startsWith("sm-notes-"))
            return;
        const id = ++nextId;
        transactions.set(tx, id);
        calls.push({ id, method: "transaction", stores: Array.from(tx.objectStoreNames).sort(), mode: tx.mode, durability: tx.durability, option: args[2]?.durability });
    });

    function record(tx, source, method, args) {
        const id = transactions.get(tx);
        if (id !== undefined)
            calls.push({ id, source, method, ...args });
    }

    for (const type of ["IDBObjectStore", "IDBIndex"]) {
        for (const method of ["get", "put", "delete", "count", "getAll", "getAllRecords", "getAllKeys", "openCursor", "openKeyCursor"]) {
            wrap(type, method, (source, args) => {
                const options = args[0] && typeof args[0] === "object" && ("direction" in args[0] || "query" in args[0]) ? args[0] : null;
                record(source.transaction ?? source.objectStore.transaction, source.name, method, {
                    direction: options?.direction ?? (method.startsWith("open") ? args[1] ?? "next" : undefined),
                    count: options?.count ?? (method.startsWith("getAll") ? args[1] : undefined),
                    options: options !== null,
                });
            });
        }
    }
    for (const method of ["advance", "continue"])
        wrap("IDBCursor", method, ({ source }, args) => record(source.transaction ?? source.objectStore.transaction, source.name, method, { argument: args[0] }));

    wrap("IDBTransaction", "commit", (tx) => record(tx, undefined, "commit"));

    return {
        calls,
        reset() {
            calls.length = 0;
            nextId = 0;
        },
        stop() {
            restore.reverse().forEach((restoreMethod) => restoreMethod());
        },
    };
}
