import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fake from "fake-indexeddb";
import { makeInputs, workspaceOptions } from "../src/corpus.js";
import { deleteDatabase } from "../src/storage.js";
import { traceStorage } from "../src/trace.js";
import { runWorkspaceAction, Workspace } from "../src/workspace.js";

const backends = ["vanilla", "dexie"];
const databaseScope = () => ({ ...fake, indexedDB: new fake.IDBFactory() });
const requestResult = (request) =>
    new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

async function withWorkspace(params, evaluate, scope = databaseScope()) {
    const workspace = new Workspace(workspaceOptions(params), new EventTarget(), scope);
    try {
        await workspace.prepare();
        return await evaluate(workspace);
    } finally {
        workspace.close();
    }
}

async function forBackends(params, evaluate) {
    for (const backend of backends)
        await withWorkspace(`backend=${backend}${params ? `&${params}` : ""}`, evaluate);
}

async function withTransactionHook(backend, intercept, evaluate) {
    const prototype = fake.IDBDatabase.prototype;
    const original = prototype.transaction;
    prototype.transaction = function (...args) {
        return intercept(original.bind(this), ...args);
    };
    try {
        return await withWorkspace(`backend=${backend}&complexity=0.25`, evaluate);
    } finally {
        prototype.transaction = original;
    }
}

async function journey(workspace) {
    const recent = await workspace.recent();
    const page = await workspace.pageFour();
    const tagged = await workspace.filterTags();
    const search = [];
    for (const prefix of ["خ", "خط", "خطط", "p", "pl", "pla"])
        search.push(await workspace.search(prefix));
    const [note, body, history] = await workspace.noteWithHistory();
    workspace.assertIdle();
    for (let i = 0; i < 4; i++)
        await workspace.appendCheckpoint();
    workspace.assertIdle();
    await workspace.importNotebook();
    workspace.assertIdle();
    const imported = await workspace.importedOpenTodos();
    await workspace.bulkArchive();
    workspace.assertIdle();
    await workspace.trashOneByOne();
    await workspace.emptyTrash(await workspace.trashKeys());
    workspace.assertIdle();
    await workspace.verifyCounts();
    const final = await workspace.verify();
    return { recent, page, tagged, search, note, body, history, imported, final };
}

function groupTrace(calls) {
    const transactions = new Map();
    for (const { id, ...call } of calls) {
        if (call.method === "transaction")
            transactions.set(id, []);
        transactions.get(id).push(call);
    }
    return [...transactions.values()];
}

async function runTraced(backend, flags = "") {
    const scope = databaseScope();
    const trace = traceStorage(scope);
    try {
        return await withWorkspace(
            `backend=${backend}&trace=1&${flags}`,
            async (workspace) => {
                const seed = groupTrace(trace.calls).filter(([first]) => first.mode === "readwrite");
                trace.reset();
                const result = await journey(workspace);
                return { result, seed, transactions: groupTrace(trace.calls) };
            },
            scope
        );
    } finally {
        trace.stop();
    }
}

function checkTransactions(transactions, durability, native) {
    for (const [tx, ...calls] of transactions) {
        assert.equal(tx.durability, durability);
        assert.equal(tx.option, durability === "relaxed" ? durability : undefined);
        if (native)
            assert.equal(calls.at(-1).method, "commit");
        assert.equal(calls.filter(({ method }) => method === "commit").length, Number(native));
    }
}

describe("NotesWorkspace IndexedDB", () => {
    it("seeds identical version-1 schemas", async () => {
        const describeSchema = ({ storage }) => {
            const db = storage.db;
            const tx = db.transaction(db.objectStoreNames, "readonly");
            return Array.from(db.objectStoreNames, (name) => {
                const store = tx.objectStore(name);
                return [
                    name,
                    store.keyPath,
                    store.autoIncrement,
                    Array.from(store.indexNames, (n) => {
                        const i = store.index(n);
                        return [i.name, i.keyPath, i.unique, i.multiEntry];
                    }),
                ];
            });
        };
        const nativeSchema = await withWorkspace("backend=vanilla", (w) => (assert.equal(w.storage.db.version, 1), describeSchema(w)));
        const dexieSchema = await withWorkspace("backend=dexie", (w) => (assert.equal(w.storage.db.version, 10), describeSchema(w)));
        assert.deepEqual(nativeSchema, [
            ["bodies", "noteId", false, [["tokens", "tokens", false, true]]],
            [
                "notebooks",
                "id",
                false,
                [
                    ["parentId", "parentId", false, false],
                    ["slug", "slug", true, false],
                ],
            ],
            [
                "notes",
                "id",
                false,
                [
                    ["[notebookId+updatedAt]", ["notebookId", "updatedAt"], false, false],
                    ["[state+updatedAt]", ["state", "updatedAt"], false, false],
                    ["slug", "slug", true, false],
                    ["tags", "tags", false, true],
                ],
            ],
            ["revisions", null, true, [["[noteId+seq]", ["noteId", "seq"], false, false]]],
            ["tags", "name", false, []],
        ]);
        assert.deepEqual(nativeSchema, dexieSchema);
    });

    it("runs the full 11-step sequence cleanly at complexity 0 across both backends", async () => {
        const [vanilla, dexie] = await Promise.all(
            backends.map((backend) =>
                withWorkspace(`backend=${backend}&complexity=0`, async (workspace) => {
                    const result = await journey(workspace);
                    workspace.assertIdle();
                    return result;
                })
            )
        );
        assert.deepEqual(vanilla, dexie);
        assert.deepEqual(vanilla.recent, [[], Array(12).fill(0)]);
        assert.deepEqual(vanilla.page, []);
        assert.deepEqual(vanilla.tagged, []);
        assert.deepEqual(vanilla.search, Array(6).fill([]));
        assert.equal(vanilla.note, undefined);
        assert.equal(vanilla.body, undefined);
        assert.equal(vanilla.history, undefined);
        assert.deepEqual(vanilla.imported, [[], 0]);
        assert.equal(vanilla.final.notes, 0);
        assert.equal(vanilla.final.revisions, 0);
        assert.match(vanilla.final.hash, /^[0-9a-f]{8}$/);
    });

    for (const complexity of [0.25, 0.5, 1, 2]) {
        it(`matches read order, final counts and FNV-1a hash at complexity ${complexity}`, async () => {
            const [vanilla, dexie] = await Promise.all(backends.map((b) => withWorkspace(`backend=${b}&complexity=${complexity}`, journey)));
            assert.deepEqual(vanilla, dexie);
            const count = Math.round(300 * complexity);
            const pageSize = Math.min(20, Math.round(20 * complexity));
            const recentSize = Math.round(50 * complexity);
            const importedCount = Math.round(40 * complexity);
            const historySize = Math.round(64 * complexity);
            const pageOffset = Math.round(75 * complexity);
            assert.deepEqual(
                vanilla.recent[0].map(({ id }) => id),
                Array.from({ length: recentSize }, (_, i) => count - i)
            );
            assert.equal(
                vanilla.recent[1].reduce((sum, v) => sum + v, 0),
                count
            );
            assert.deepEqual(
                vanilla.page.map(({ id }) => id),
                Array.from({ length: pageSize }, (_, i) => count - pageOffset - i)
            );
            assert(vanilla.tagged.every(({ tags }) => tags.some((tag) => ["accessibility", "planning", "review"].includes(tag))));
            assert.equal(new Set(vanilla.tagged.map(({ id }) => id)).size, vanilla.tagged.length);
            assert(vanilla.search.every((r) => r.length > 0 && r.length <= Math.min(25, Math.round(25 * complexity))));
            assert(vanilla.search.slice(0, 3).every((r) => r.length >= 4));
            assert(vanilla.search.slice(3).every((r) => r.length === Math.min(25, Math.round(25 * complexity))));
            assert.deepEqual(
                vanilla.history.map(({ seq }) => seq),
                Array.from({ length: historySize }, (_, i) => historySize - i)
            );
            assert(vanilla.imported[0].every(({ notebookId, openTodos }) => notebookId === 13 && openTodos > 0));
            assert(vanilla.imported[0].slice(0, 20).every(({ snippet }) => snippet.length <= 90));
            assert.equal(vanilla.imported[1], importedCount);
            assert.equal(vanilla.final.notes, count + importedCount - Math.round(10 * complexity));
            assert.match(vanilla.final.hash, /^[0-9a-f]{8}$/);
        });
    }

    for (const durability of ["relaxed", "default"]) {
        it(`uses the specified workload primitives and matching transaction scopes with ${durability} durability`, async () => {
            const native = await runTraced("vanilla", `durability=${durability}`);
            const dexie = await runTraced("dexie", `durability=${durability}`);
            for (const backend of [native, dexie]) {
                checkTransactions([...backend.seed, ...backend.transactions], durability, backend === native);
                const txs = backend.transactions;
                const writes = txs.filter(([first]) => first.mode === "readwrite");
                assert.equal(writes.length, 17);
                assert.deepEqual(
                    writes.slice(0, 4).map((tx) => tx.filter(({ method }) => method === "put").length),
                    Array(4).fill(3)
                );
                assert.equal(writes[4].filter(({ method }) => method === "put").length, 121);
                assert(writes[5].some(({ method, source }) => method === "get" && source === "tags"));
                assert.deepEqual(
                    writes.slice(6, 16).map((tx) => tx.filter(({ method }) => method === "put").length),
                    Array(10).fill(1)
                );
                const [recent, page, tags, ...others] = txs;
                assert.equal(recent.filter(({ method }) => method === "count").length, 12);
                assert(recent.some(({ method, direction, count, options }) => method === "getAll" && direction === "prev" && count === 50 && options));
                assert.equal(page.find(({ method }) => method === "advance").argument, 75);
                assert.equal(page.filter(({ method }) => method === "continue").length, 19);
                assert(tags.some(({ method, argument }) => method === "continue" && argument === "planning"));
                assert(others[6].some(({ method, direction, count }) => method === (backend === native ? "getAllRecords" : "getAll") && direction === "prev" && count === 64));
                assert(others[12].some(({ method }) => method === "count") && !others[12].some(({ method }) => method === "getAll"));
                assert.equal(others[12].filter(({ method, source }) => method === "get" && source === "bodies").length, 20);
                for (const s of others.slice(0, 6)) {
                    assert(s.some(({ method, direction }) => method === "openKeyCursor" && direction === "nextunique"));
                    assert(s.some(({ method, count }) => method === "getAllKeys" && count === 50));
                    assert(s.filter(({ method }) => method === "get").length <= 25);
                }
            }
            assert.deepEqual(
                native.transactions.map(([tx]) => tx),
                dexie.transactions.map(([tx]) => tx)
            );
        });
    }

    it("falls back with idb3=off without reading an extra cursor row or changing results", async () => {
        const normal = await runTraced("vanilla");
        const native = await runTraced("vanilla", "idb3=off");
        const dexie = await runTraced("dexie", "idb3=off");
        assert.deepEqual(native.result, normal.result);
        assert.deepEqual(dexie.result, normal.result);
        assert(!native.transactions.flat().some(({ method, options }) => method === "getAllRecords" || options));
        assert(!dexie.transactions.flat().some(({ method }) => method === "getAllRecords"));
        assert(dexie.transactions[0].some(({ method, direction, options }) => method === "getAll" && direction === "prev" && options));
        for (const backend of [native, dexie]) {
            const history = backend.transactions.find((tx) => tx.some(({ method, source, direction }) => method === "openCursor" && source === "[noteId+seq]" && direction === "prev"));
            assert.equal(history.filter(({ method }) => method === "continue").length, 63);
        }
    });

    it("lets Dexie choose its own cursor fallback on an engine without getAllRecords", async () => {
        const native = await runTraced("vanilla", "idb3=off");
        const prototype = fake.IDBObjectStore.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(prototype, "getAllRecords");
        delete prototype.getAllRecords;
        try {
            const dexie = await runTraced("dexie");
            assert.deepEqual(dexie.result, native.result);
            assert(dexie.transactions[0].some(({ method, direction }) => method === "openCursor" && direction === "prev"));
            assert(!dexie.transactions.flat().some(({ options }) => options));
        } finally {
            Object.defineProperty(prototype, "getAllRecords", descriptor);
        }
    });

    it("reports VersionError when opening an existing newer version", async () => {
        for (const backend of backends) {
            const scope = databaseScope();
            const workspace = new Workspace(workspaceOptions(`backend=${backend}`), new EventTarget(), scope);
            const original = scope.indexedDB.deleteDatabase.bind(scope.indexedDB);
            scope.indexedDB.deleteDatabase = (name) => {
                const request = original(name);
                request.addEventListener("success", () => {
                    const newer = scope.indexedDB.open(name, 11);
                    newer.onsuccess = () => newer.result.close();
                });
                return request;
            };
            const errors = [];
            workspace.events.addEventListener("storage-error", ({ detail }) => errors.push(detail));
            await assert.rejects(workspace.prepare(), { name: "VersionError" });
            assert.deepEqual(
                errors.map(({ name }) => name),
                ["VersionError"]
            );
        }
    });

    it("closes on versionchange so delete finishes and bounds a genuinely blocked delete", async () => {
        await forBackends("", async (workspace) => {
            const db = workspace.storage.db;
            let versionChange = false;
            db.addEventListener("versionchange", () => {
                versionChange = true;
            });
            await deleteDatabase(workspace.indexedDB, workspace.name, { blockedTimeout: 250 });
            assert(versionChange);
            assert.equal(workspace.storage, null);
            assert.throws(() => db.transaction("notes"), { name: "InvalidStateError" });
        });
        const scope = databaseScope();
        const hold = await requestResult(scope.indexedDB.open("held", 1));
        try {
            await assert.rejects(deleteDatabase(scope.indexedDB, "held", { blockedTimeout: 20 }), { name: "TimeoutError" });
        } finally {
            hold.close();
        }
        await deleteDatabase(scope.indexedDB, "held");
    });

    for (const backend of backends) {
        describe(backend, () => {
            const firstNotes = () => makeInputs(0.25).seed.notes.slice(0, 2);
            const editedNotes = () => firstNotes().map((note) => ({ ...note, title: "Not committed" }));

            async function expectStorageError(workspace, records, name, action) {
                const errors = [];
                workspace.events.addEventListener("storage-error", ({ detail }) => errors.push(detail));
                await assert.rejects(
                    workspace.transaction(["notes"], "readwrite", (tx) => action(tx, records)),
                    { name }
                );
                assert.throws(() => workspace.assertIdle(), { name });
                assert.deepEqual(
                    errors.map((e) => e.name),
                    [name]
                );
                const tx = workspace.storage.db.transaction("notes");
                const rows = await Promise.all(records.map(({ id }) => requestResult(tx.objectStore("notes").get(id))));
                assert.deepEqual(rows, firstNotes());
            }

            it("propagates ConstraintError and rolls back earlier successful requests", () =>
                withWorkspace(`backend=${backend}&complexity=0.25`, async (workspace) => {
                    const records = editedNotes();
                    records[1].slug = records[0].slug;
                    await expectStorageError(workspace, records, "ConstraintError", (tx, rows) => tx.putMany("notes", rows));
                }));

            it("observes an underlying transaction abort and preserves both records", () => {
                let active;
                return withTransactionHook(
                    backend,
                    (tx, ...args) => {
                        active = tx(...args);
                        return active;
                    },
                    (workspace) =>
                        expectStorageError(workspace, editedNotes(), "AbortError", async (tx, rows) => {
                            await tx.putMany("notes", rows);
                            active.abort();
                        })
                );
            });

            it("propagates a request-level QuotaExceededError without a partial write", () =>
                withWorkspace(`backend=${backend}&complexity=0.25`, async (workspace) => {
                    const prototype = fake.IDBTransaction.prototype;
                    const exec = prototype._execRequestAsync;
                    let writes = 0;
                    prototype._execRequestAsync = function (request) {
                        if (this.mode === "readwrite" && request.source?.name === "notes" && ++writes === 2) {
                            request.operation = () => {
                                throw new DOMException("Test quota exhausted", "QuotaExceededError");
                            };
                        }
                        return exec.call(this, request);
                    };
                    try {
                        await expectStorageError(workspace, editedNotes(), "QuotaExceededError", (tx, rows) => tx.putMany("notes", rows));
                    } finally {
                        prototype._execRequestAsync = exec;
                    }
                }));
        });
    }

    it("keeps only scalar metadata and commits all four appended revisions atomically", () =>
        forBackends("complexity=0.25", async (workspace) => {
            assert.deepEqual(Object.keys(workspace.inputs).sort(), ["append", "archiveCount", "baseNoteCount", "baseRevisionCount", "historyId", "importText", "importedCount", "trashCount"]);
            const blocks = await workspace.appendBlocks();
            workspace.assertIdle();
            assert.equal(blocks.length, 4);
            const [note, body, history] = await workspace.noteWithHistory();
            assert.equal(note.seq, 20);
            assert.deepEqual(body.blocks.slice(-4), blocks);
            assert.deepEqual(
                history.slice(0, 4).map(({ block }) => block),
                blocks.slice().reverse()
            );
        }));

    it("appends sequential checkpoints via appendCheckpoint without advancing on missing or trashed notes", () =>
        forBackends("complexity=0.25", async (workspace) => {
            assert.deepEqual(await workspace.appendCheckpoint(999_999), []);
            assert.equal(workspace.appendOffset, 0);
            const appended = [];
            for (let i = 0; i < 4; i++) {
                const blocks = await workspace.appendCheckpoint();
                workspace.assertIdle();
                assert.deepEqual(blocks, [workspace.inputs.append[i].block]);
                assert.equal(workspace.appendOffset, i + 1);
                const [note] = await workspace.noteWithHistory();
                assert.equal(note.seq, 17 + i);
                appended.push(...blocks);
            }
            const extra = await workspace.appendCheckpoint();
            assert.equal(extra.length, 1);
            assert(extra[0].startsWith("Checkpoint 5:"));
            assert.equal(workspace.appendOffset, 5);
            const [note, body, history] = await workspace.noteWithHistory();
            assert.equal(note.seq, 21);
            assert.deepEqual(body.blocks.slice(-5), [...appended, ...extra]);
            assert.deepEqual(
                history.slice(0, 5).map(({ block }) => block),
                [...appended, ...extra].reverse()
            );
        }));

    it("renders optimistically while queuing concurrent trash writes behind a blocker, then awaits full commit", async () => {
        for (const backend of backends) {
            const { promise: started, resolve } = Promise.withResolvers();
            let wait = true;
            let armed = false;
            await withTransactionHook(
                backend,
                (original, names, mode, ...rest) => {
                    if (armed && mode === "readwrite") {
                        armed = false;
                        const blocker = original("notes", "readwrite");
                        const hold = () => {
                            if (wait)
                                blocker.objectStore("notes").get(1).onsuccess = hold;
                            resolve();
                        };
                        hold();
                    }
                    return original(names, mode, ...rest);
                },
                async (workspace) => {
                    await workspace.appendBlocks();
                    await workspace.importNotebook();
                    await workspace.bulkArchive();
                    armed = true;
                    let listedAtRender;
                    let inFlightAtRender;
                    const pendingTrash = workspace.trashOneByOne((listed) => {
                        listedAtRender = listed;
                        inFlightAtRender = workspace.inFlight;
                    });
                    await started;
                    assert.equal(listedAtRender.length, 3);
                    assert.equal(inFlightAtRender, 3);
                    wait = false;
                    const rows = await pendingTrash;
                    assert.equal(rows.length, 3);
                    workspace.assertIdle();
                    const ids = await workspace.trashKeys();
                    assert.deepEqual(
                        ids,
                        rows.map(({ id }) => id)
                    );
                    await workspace.emptyTrash(ids);
                    workspace.assertIdle();
                    await workspace.verifyCounts();
                    await workspace.verify();
                }
            );
        }
    });

    it("forwards a latched storage error to the next action", () =>
        forBackends("complexity=0.25", async (workspace) => {
            const prototype = fake.IDBObjectStore.prototype;
            const put = prototype.put;
            prototype.put = function (value, ...args) {
                return put.call(this, value.state === 2 ? { ...value, slug: "note-75" } : value, ...args);
            };
            try {
                await assert.rejects(workspace.trashOneByOne(), { name: "ConstraintError" });
            } finally {
                prototype.put = put;
            }
            const read = new Promise((resolve, reject) => {
                workspace.events.addEventListener("trash-ready", resolve, { once: true });
                workspace.events.addEventListener("storage-error", ({ detail }) => reject(detail), { once: true });
            });
            const failure = assert.rejects(read, (error) => error === workspace.storageError);
            await runWorkspaceAction(workspace, () => workspace.trashKeys(), "trash-ready");
            await failure;
        }));

    it("handles repeat import, missing/trashed append targets, trashed open todos, reopen, and empty trash safely", async () => {
        await forBackends("complexity=0.25", async (workspace) => {
            const first = await workspace.importNotebook();
            assert.equal(first.alreadyImported, false);
            const second = await workspace.importNotebook();
            assert.equal(second.alreadyImported, true);
            assert.equal(second.notes.length, first.notes.length);

            const [beforeTrash, totalBefore] = await workspace.importedOpenTodos();
            assert(beforeTrash.length > 0);
            await workspace.transaction(["notes"], "readwrite", (tx) => {
                const put = tx.putMany("notes", [{ ...beforeTrash[0], state: 2 }]);
                tx.finish();
                return put;
            });
            const [afterTrash, totalAfter] = await workspace.importedOpenTodos();
            assert.equal(totalAfter, totalBefore);
            assert(!afterTrash.some(({ id }) => id === beforeTrash[0].id));
            assert.deepEqual(await workspace.appendBlocks(beforeTrash[0].id), []);
            assert.deepEqual(await workspace.appendBlocks(999_999), []);
            assert.deepEqual(await workspace.appendCheckpoint(beforeTrash[0].id), []);
            assert.deepEqual(await workspace.appendCheckpoint(999_999), []);
            assert.equal(workspace.appendOffset, 0);
            workspace.assertIdle();

            workspace.close();
            await Promise.all([workspace.reopen(), workspace.reopen()]);
            const [, totalReopened] = await workspace.importedOpenTodos();
            assert.equal(totalReopened, totalBefore);
            assert.deepEqual(await workspace.emptyTrash([]), []);
            workspace.assertIdle();
        });

        await forBackends("complexity=0.01", async (workspace) => {
            assert.equal(workspace.inputs.trashCount, 0);
            assert.deepEqual(await workspace.trashOneByOne(), []);
            assert.deepEqual(await workspace.trashKeys(), []);
            await workspace.emptyTrash([]);
            await workspace.verifyCounts();
            workspace.assertIdle();
        });
    });

    it("guards reopen, prepare, close, and versionchange races without leaving closed handles", async () => {
        await forBackends("complexity=0.25", async (workspace) => {
            workspace.close();
            const originalOpener = workspace.opener;
            const openerStarted = Promise.withResolvers();
            const allowResolve = Promise.withResolvers();
            let lateHandle;
            let lateClosed = 0;
            workspace.opener = async (options) => {
                workspace.opener = originalOpener;
                const handle = await originalOpener(options);
                const closeHandle = handle.close.bind(handle);
                handle.close = () => {
                    lateClosed += 1;
                    return closeHandle();
                };
                lateHandle = handle;
                openerStarted.resolve();
                await allowResolve.promise;
                return handle;
            };
            const staleReopen = workspace.reopen();
            await openerStarted.promise;
            workspace.close();
            allowResolve.resolve();
            await staleReopen;
            assert.equal(lateClosed, 1);
            assert.equal(workspace.storage, null);
            assert.equal(workspace.opening, null);
            assert.equal(workspace.storageError, null);
            assert.throws(() => lateHandle.db.transaction("notes"), { name: "InvalidStateError" });

            await workspace.reopen();
            const [notes] = await workspace.recent();
            assert.equal(notes.length, 13);
            workspace.assertIdle();

            workspace.close();
            const secondStart = Promise.withResolvers();
            const allowSecond = Promise.withResolvers();
            let secondHandle;
            let secondClosed = 0;
            workspace.opener = async (options) => {
                workspace.opener = originalOpener;
                const handle = await originalOpener(options);
                const closeHandle = handle.close.bind(handle);
                handle.close = () => {
                    secondClosed += 1;
                    return closeHandle();
                };
                secondHandle = handle;
                secondStart.resolve();
                await allowSecond.promise;
                return handle;
            };
            const superseded = workspace.reopen();
            await secondStart.promise;
            workspace.close();
            const freshReopen = workspace.reopen();
            const activeOpening = workspace.opening;
            assert(activeOpening);
            allowSecond.resolve();
            await superseded;
            assert.equal(secondClosed, 1);
            assert.throws(() => secondHandle.db.transaction("notes"), { name: "InvalidStateError" });
            assert.equal(workspace.opening === activeOpening || workspace.opening === null, true);
            await freshReopen;
            const [notesAfterSupersede] = await workspace.recent();
            assert.equal(notesAfterSupersede.length, 13);

            workspace.close();
            const immediateReopen = workspace.reopen();
            workspace.close();
            await immediateReopen;
            assert.equal(workspace.storage, null);
            await workspace.reopen();
            const [notesAfterImmediate] = await workspace.recent();
            assert.equal(notesAfterImmediate.length, 13);
            workspace.assertIdle();
        });

        for (const backend of backends) {
            const scope = databaseScope();
            const workspace = new Workspace(workspaceOptions(`backend=${backend}&complexity=0.25`), new EventTarget(), scope);
            const prepareStarted = Promise.withResolvers();
            let latePrepareHandle;
            let prepareClosed = 0;
            const originalOpen = scope.indexedDB.open.bind(scope.indexedDB);
            scope.indexedDB.open = (...args) => {
                scope.indexedDB.open = originalOpen;
                const request = originalOpen(...args);
                request.addEventListener("success", () => {
                    const db = request.result;
                    const closeDb = db.close.bind(db);
                    db.close = () => {
                        prepareClosed += 1;
                        return closeDb();
                    };
                    latePrepareHandle = db;
                    prepareStarted.resolve();
                });
                return request;
            };
            const preparing = workspace.prepare();
            await prepareStarted.promise;
            workspace.close();
            await preparing;
            assert.equal(prepareClosed, 1);
            assert.equal(workspace.storage, null);
            assert.equal(workspace.storageError, null);
            assert.throws(() => latePrepareHandle.transaction("notes"), { name: "InvalidStateError" });
        }

        await forBackends("complexity=0.25", async (workspace) => {
            await deleteDatabase(workspace.indexedDB, workspace.name, { blockedTimeout: 250 });
            assert.equal(workspace.storage, null);
            await workspace.reopen();
            const [firstRead] = await workspace.recent();
            assert.deepEqual(firstRead, []);

            await deleteDatabase(workspace.indexedDB, workspace.name, { blockedTimeout: 250 });
            assert.equal(workspace.storage, null);
            await workspace.reopen();
            const [secondRead] = await workspace.recent();
            assert.deepEqual(secondRead, []);
            workspace.assertIdle();
        });
    });

    it("writes licenses and resources.txt into custom Vite --outDir destinations", () => {
        const outDir = mkdtempSync(join(tmpdir(), "notes-vite-out-"));
        try {
            const suiteDir = new URL("..", import.meta.url);
            execFileSync("npx", ["vite", "build", "--outDir", outDir], { cwd: suiteDir, stdio: "pipe" });
            const manifest = readFileSync(join(outDir, "resources.txt"), "utf8").trim().split("\n");
            assert(manifest.includes("index.html"));
            assert(manifest.includes("dexie-LICENSE.txt"));
            assert(manifest.includes("dexie-NOTICE.txt"));
            assert(manifest.includes("assets/dexie.js"));
        } finally {
            rmSync(outDir, { recursive: true, force: true });
        }
    });
});
