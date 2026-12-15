export const schemaVersion = 1;
export const schema = {
    notebooks: "id, &slug, parentId",
    notes: "id, [state+updatedAt], [notebookId+updatedAt], *tags, &slug",
    bodies: "noteId, *tokens",
    revisions: "++, [noteId+seq]",
    tags: "name",
};

function createSchema(db) {
    for (const [name, definition] of Object.entries(schema)) {
        const [key, ...indexes] = definition.split(", ");
        const store = db.createObjectStore(name, key === "++" ? { autoIncrement: true } : { keyPath: key });
        for (const index of indexes) {
            const unique = index.startsWith("&");
            const multiEntry = index.startsWith("*");
            const indexName = unique || multiEntry ? index.slice(1) : index;
            const keyPath = indexName.startsWith("[") ? indexName.slice(1, -1).split("+") : indexName;
            store.createIndex(indexName, keyPath, { unique, multiEntry });
        }
    }
}

export function deleteDatabase(indexedDB, name, { blockedTimeout = 5000 } = {}) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        let timer;
        let settled = false;
        const finish = (done, value) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            done(value);
        };
        request.onblocked = () => {
            timer ??= setTimeout(() => finish(reject, new DOMException(`Deleting ${name} was blocked for ${blockedTimeout} ms`, "TimeoutError")), blockedTimeout);
        };
        request.onsuccess = () => finish(resolve);
        request.onerror = () => finish(reject, request.error);
    });
}

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

const byState = "[state+updatedAt]";
const byNotebook = "[notebookId+updatedAt]";
const byRevision = "[noteId+seq]";
const hasOpenTodos = (note) => note.state !== 2 && note.openTodos > 0;

function cursorRows(source, { range, direction = "next", limit, offset = 0, keys = false, traverse }, select) {
    if (!limit)
        return Promise.resolve([]);
    return new Promise((resolve, reject) => {
        const request = keys ? source.openKeyCursor(range, direction) : source.openCursor(range, direction);
        const output = [];
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
                resolve(output);
                return;
            }
            try {
                if (offset) {
                    cursor.advance(offset);
                    offset = 0;
                    return;
                }
                const item = select(cursor);
                if (item !== undefined)
                    output.push(item);
                if (output.length === limit)
                    resolve(output);
                else if (traverse)
                    traverse(cursor, () => resolve(output));
                else
                    cursor.continue();
            } catch (error) {
                reject(error);
            }
        };
    });
}

class NativeOperations {
    constructor(tx, idb3, range) {
        this.tx = tx;
        this.idb3 = idb3;
        this.range = range;
    }

    source(name, index) {
        const store = this.tx.objectStore(name);
        return index ? store.index(index) : store;
    }

    supportsOptions(name) {
        return this.idb3 && "getAllRecords" in this.source(name);
    }

    get(name, key) {
        return requestResult(this.source(name).get(key));
    }

    getMany(name, keys) {
        return Promise.all(keys.map((key) => this.get(name, key)));
    }

    count(name, index, range) {
        return requestResult(this.source(name, index).count(range));
    }

    batch(name, index, range, limit, direction = "next", keys = false) {
        const source = this.source(name, index);
        if (limit === 0)
            return Promise.resolve([]);
        const method = keys ? "getAllKeys" : "getAll";
        if (this.supportsOptions(name))
            return requestResult(source[method]({ query: range, count: limit, direction }));
        if (direction === "next")
            return requestResult(source[method](range, limit));
        return cursorRows(source, { range, direction, limit: limit ?? Infinity, keys }, (cursor) => keys ? cursor.primaryKey : cursor.value);
    }

    history(range, limit) {
        if (!limit)
            return Promise.resolve([]);
        return this.supportsOptions("revisions")
            ? requestResult(this.source("revisions", byRevision).getAllRecords({ query: range, count: limit, direction: "prev" })).then((records) => records.map(({ value }) => value))
            : cursorRows(this.source("revisions", byRevision), { range, direction: "prev", limit }, (cursor) => cursor.value);
    }

    cursorPage(range, offset, limit) {
        return cursorRows(this.source("notes", byState), { range, direction: "prev", limit, offset }, (cursor) => cursor.value);
    }

    anyOfTags(tags, limit) {
        let index = 0;
        const seen = new Set();
        return cursorRows(
            this.source("notes", "tags"),
            {
                range: this.range.bound(tags[0], tags.at(-1)),
                limit,
                traverse(cursor, stop) {
                    if (cursor.key === tags[index])
                        cursor.continue();
                    else if (index < tags.length)
                        cursor.continue(tags[index]);
                    else
                        stop();
                },
            },
            (cursor) => {
                while (index < tags.length && tags[index] < cursor.key)
                    index++;
                if (cursor.key !== tags[index] || seen.has(cursor.primaryKey))
                    return undefined;
                seen.add(cursor.primaryKey);
                return cursor.value;
            }
        );
    }

    async typeahead(prefix) {
        const range = this.range.bound(prefix, `${prefix}\uffff`);
        const tokens = await cursorRows(this.source("bodies", "tokens"), { range, direction: "nextunique", keys: true, limit: 8 }, (cursor) => cursor.key);
        return tokens.length ? this.batch("bodies", "tokens", this.range.bound(tokens[0], tokens.at(-1)), 50, "next", true) : [];
    }

    openTodos(range, limit) {
        const matches = cursorRows(this.source("notes", byNotebook), { range, limit }, (cursor) => hasOpenTodos(cursor.value) ? cursor.value : undefined);
        return Promise.all([matches, this.count("notes", byNotebook, range)]);
    }

    putMany(name, records) {
        const store = this.source(name);
        return Promise.all(records.map((record) => requestResult(store.put(record))));
    }

    deleteMany(name, keys) {
        const store = this.source(name);
        return Promise.all(keys.map((key) => requestResult(store.delete(key))));
    }

    appendInputs(id, update) {
        return new Promise((resolve, reject) => {
            const noteRequest = this.source("notes").get(id);
            const bodyRequest = this.source("bodies").get(id);
            noteRequest.onerror = () => reject(noteRequest.error);
            bodyRequest.onerror = () => reject(bodyRequest.error);
            // Both reads are queued in this order; the writes and commit stay in the last callback.
            bodyRequest.onsuccess = () => {
                try {
                    resolve(update(noteRequest.result, bodyRequest.result));
                } catch (error) {
                    reject(error);
                }
            };
        });
    }

    finish() {
        this.tx.commit?.();
    }
}

export class DexieOperations {
    constructor(transaction, idb3) {
        this.transaction = transaction;
        this.idb3 = idb3;
    }

    collection(name, index, range) {
        const table = this.transaction.table(name);
        if (!index)
            return range ? table.where(":id").between(range.lower, range.upper, !range.lowerOpen, !range.upperOpen) : table.toCollection();
        return range ? table.where(index).between(range.lower, range.upper, !range.lowerOpen, !range.upperOpen) : table.orderBy(index);
    }

    get(name, key) {
        return this.transaction.table(name).get(key);
    }

    getMany(name, keys) {
        return this.transaction.table(name).bulkGet(keys);
    }

    count(name, index, range) {
        return this.collection(name, index, range).count();
    }

    batch(name, index, range, limit, direction = "next", keys = false) {
        let rows = this.collection(name, index, range);
        if (direction === "prev")
            rows = rows.reverse();
        if (limit !== undefined)
            rows = rows.limit(limit);
        return keys ? rows.primaryKeys() : rows.toArray();
    }

    cursorPage(range, offset, limit) {
        return this.collection("notes", byState, range).reverse().offset(offset).limit(limit).toArray();
    }

    anyOfTags(tags, limit) {
        return this.transaction.table("notes").where("tags").anyOf(tags).distinct().limit(limit).toArray();
    }

    async typeahead(prefix) {
        const tokens = this.transaction.table("bodies").where("tokens");
        const keys = await tokens.startsWith(prefix).limit(8).uniqueKeys();
        return keys.length ? tokens.between(keys[0], keys.at(-1), true, true).limit(50).primaryKeys() : [];
    }

    history(range, limit) {
        const rows = this.collection("revisions", byRevision, range).reverse();
        // A filter makes Collection use its cursor path instead of its IDB 3 batch fast path.
        return (this.idb3 ? rows : rows.filter(() => true)).limit(limit).toArray();
    }

    openTodos(range, limit) {
        const notes = this.collection("notes", byNotebook, range);
        return Promise.all([notes.clone().filter(hasOpenTodos).limit(limit).toArray(), notes.count()]);
    }

    putMany(name, records) {
        return this.transaction.table(name).bulkPut(records);
    }

    deleteMany(name, keys) {
        return this.transaction.table(name).bulkDelete(keys);
    }

    appendInputs(id, update) {
        return Promise.all([this.get("notes", id), this.get("bodies", id)]).then(([note, body]) => update(note, body));
    }

    finish() {}
}

export async function openVanilla({ indexedDB, IDBKeyRange, name, durability, idb3, onVersionChange }) {
    const request = indexedDB.open(name, schemaVersion);
    request.onupgradeneeded = () => createSchema(request.result);
    const db = await requestResult(request);
    db.onversionchange = () => {
        db.close();
        onVersionChange?.();
    };
    return {
        db,
        close: () => db.close(),
        async transact(names, mode, action, report) {
            const tx = durability === "relaxed" ? db.transaction(names, mode, { durability }) : db.transaction(names, mode);
            const done = observeTransaction(tx, report);
            const result = await Promise.all([runAction(tx, () => action(new NativeOperations(tx, idb3, IDBKeyRange))), done]);
            return result[0];
        },
    };
}

export function observeTransaction(tx, report) {
    let requestError;
    return new Promise((resolve, reject) => {
        tx.addEventListener("complete", resolve, { once: true });
        tx.addEventListener(
            "error",
            (event) => {
                requestError ??= event.target.error;
                report(requestError);
            },
            { capture: true }
        );
        tx.addEventListener(
            "abort",
            () => {
                const error = requestError ?? tx.error ?? new DOMException("IndexedDB transaction aborted", "AbortError");
                report(error);
                reject(error);
            },
            { once: true }
        );
    });
}

export async function runAction(tx, action) {
    try {
        return await action();
    } catch (error) {
        try {
            tx.abort();
        } catch (abortError) {
            if (abortError.name !== "InvalidStateError")
                throw abortError;
        }
        throw error;
    }
}
