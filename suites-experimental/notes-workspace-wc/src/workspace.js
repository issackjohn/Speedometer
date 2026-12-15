import { checkBody, decodeImport, IMPORTED_NOTEBOOK, initialRevision, makeInputs, NOTEBOOK_COUNT } from "./corpus.js";
import { deleteDatabase, openVanilla, schema } from "./storage.js";

const byState = "[state+updatedAt]";
const byNotebook = "[notebookId+updatedAt]";
const byRevision = "[noteId+seq]";
const storeNames = Object.keys(schema);
const encoder = new TextEncoder();

export function stateHash(snapshot) {
    let hash = 0x811c9dc5;
    for (const byte of encoder.encode(JSON.stringify(snapshot, (_, value) => value instanceof Uint8Array ? Array.from(value) : value))) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

export async function runWorkspaceAction(workspace, action, renderedEvent) {
    const previous = workspace.storageError;
    try {
        workspace.assertHealthy();
        await action();
        workspace.assertHealthy();
        const event = typeof renderedEvent === "function" ? renderedEvent() : renderedEvent;
        if (event)
            workspace.events.dispatchEvent(new Event(event));
    } catch (error) {
        workspace.report(error);
        // Forward an error that was already latched before this step began.
        if (previous)
            workspace.events.dispatchEvent(new CustomEvent("storage-error", { detail: previous }));
    }
}

export class Workspace {
    pending = new Set();
    storageError = null;
    storage = null;
    opening = null;
    openEpoch = 0;
    appendOffset = 0;

    constructor(options, events, { indexedDB, IDBKeyRange } = globalThis) {
        this.options = options;
        this.events = events;
        this.indexedDB = indexedDB;
        this.range = IDBKeyRange;
        this.name = `sm-notes-${options.backend}`;
    }

    #openOptions(epoch, getStorage, getOpening) {
        return {
            ...this.options,
            indexedDB: this.indexedDB,
            IDBKeyRange: this.range,
            name: this.name,
            onVersionChange: () => {
                const storage = getStorage();
                const opening = getOpening?.();
                let matched = false;
                if (storage && this.storage === storage) {
                    this.storage = null;
                    matched = true;
                }
                if (opening && this.opening === opening) {
                    this.opening = null;
                    matched = true;
                }
                if (matched || epoch === this.openEpoch)
                    this.openEpoch += 1;
            },
        };
    }

    async prepare() {
        this.close();
        const epoch = this.openEpoch;
        const { seed, ...inputs } = makeInputs(this.options.complexity);
        this.inputs = inputs;
        this.imported = false;
        this.appendOffset = 0;
        this.opener = this.options.backend === "dexie" ? (await import("./dexie.js")).openDexie : openVanilla;
        if (epoch !== this.openEpoch)
            return seed.notebooks;
        try {
            await deleteDatabase(this.indexedDB, this.name);
            if (epoch !== this.openEpoch)
                return seed.notebooks;
            let storage;
            storage = await this.opener(this.#openOptions(epoch, () => storage));
            if (epoch !== this.openEpoch) {
                storage.close();
                return seed.notebooks;
            }
            this.storage = storage;
            await this.transaction(storeNames, "readwrite", (tx) => {
                const writes = storeNames.map((name) => tx.putMany(name, seed[name]));
                tx.finish();
                return Promise.all(writes);
            });
        } catch (error) {
            if (epoch === this.openEpoch)
                this.report(error);
            throw error;
        }
        return seed.notebooks;
    }

    async reopen() {
        if (this.storage || !this.opener)
            return this.opening;
        if (!this.opening) {
            const epoch = this.openEpoch;
            let storage;
            const opening = this.opener(
                this.#openOptions(
                    epoch,
                    () => storage,
                    () => opening
                )
            ).then(
                (opened) => {
                    if (this.opening === opening)
                        this.opening = null;
                    if (epoch !== this.openEpoch) {
                        opened.close();
                        return;
                    }
                    storage = opened;
                    this.storage = opened;
                },
                (error) => {
                    if (this.opening === opening)
                        this.opening = null;
                    throw error;
                }
            );
            if (epoch === this.openEpoch)
                this.opening = opening;
            return opening;
        }
        return this.opening;
    }

    close() {
        this.openEpoch += 1;
        this.opening = null;
        const storage = this.storage;
        this.storage = null;
        storage?.close();
    }

    report(error) {
        if (this.storageError)
            return;
        this.storageError = error;
        this.events.dispatchEvent(new CustomEvent("storage-error", { detail: error }));
    }

    transaction(names, mode, action) {
        if (this.storageError)
            return Promise.reject(this.storageError);
        const promise = this.storage
            .transact(names, mode, action, (error) => this.report(error))
            .catch((error) => {
                this.report(error);
                throw this.storageError;
            });
        this.pending.add(promise);
        promise.then(
            () => this.pending.delete(promise),
            () => this.pending.delete(promise)
        );
        return promise;
    }

    get inFlight() {
        return this.pending.size;
    }

    assertHealthy() {
        if (this.storageError)
            throw this.storageError;
    }

    assertIdle() {
        this.assertHealthy();
        if (this.inFlight)
            throw new Error(`Storage spillover: ${this.inFlight} transaction(s) still in flight`);
    }

    read(names, action) {
        return this.transaction(names, "readonly", async (tx) => {
            const result = await action(tx);
            tx.finish();
            return result;
        });
    }

    scaled(count, available = this.inputs.baseNoteCount) {
        return Math.min(Math.round(count * this.options.complexity), available);
    }

    group(key) {
        return this.range.bound([key, 0], [key, Infinity]);
    }

    recent(notebookCount = NOTEBOOK_COUNT) {
        return this.read(["notes"], (tx) => {
            const rows = tx.batch("notes", byState, this.group(0), this.scaled(50), "prev");
            const counts = Array.from({ length: notebookCount }, (_, index) => tx.count("notes", byNotebook, this.group(index + 1)));
            return Promise.all([rows, Promise.all(counts)]);
        });
    }

    pageFour() {
        const limit = Math.min(20, this.scaled(20));
        const offset = this.scaled(75, Math.max(0, this.inputs.baseNoteCount - limit));
        return this.read(["notes"], (tx) => tx.cursorPage(this.group(0), offset, limit));
    }

    filterTags() {
        return this.read(["notes"], (tx) => tx.anyOfTags(["accessibility", "planning", "review"], this.scaled(40)));
    }

    search(prefix) {
        return this.read(["bodies", "notes"], async (tx) => {
            const keys = await tx.typeahead(prefix);
            const ids = [...new Set(keys)].slice(0, Math.min(25, this.scaled(25)));
            return tx.getMany("notes", ids);
        });
    }

    noteWithHistory(id = this.inputs.historyId) {
        if (id === undefined)
            return Promise.resolve([]);
        return this.read(["notes", "bodies", "revisions"], (tx) => Promise.all([tx.get("notes", id), tx.get("bodies", id), tx.history(this.group(id), Math.max(1, Math.round(64 * this.options.complexity)))]));
    }

    async appendBlocks(id = this.inputs.historyId, entries = this.inputs.append) {
        const blocks = entries.map(({ block }) => block);
        if (id === undefined || !entries.length)
            return [];
        return this.transaction(["notes", "bodies", "revisions"], "readwrite", (tx) =>
            tx.appendInputs(id, (note, body) => {
                if (!note || !body || note.state === 2) {
                    tx.finish();
                    return [];
                }
                const revisions = entries.map((entry, index) => ({ ...entry, noteId: id, seq: note.seq + index + 1 }));
                const { updatedAt, seq } = revisions.at(-1);
                const writes = [tx.putMany("notes", [{ ...note, updatedAt, seq }]), tx.putMany("bodies", [{ ...body, blocks: body.blocks.concat(blocks) }]), tx.putMany("revisions", revisions)];
                tx.finish();
                return Promise.all(writes).then(() => blocks);
            })
        );
    }

    async appendCheckpoint(id = this.inputs.historyId) {
        if (id === undefined || !this.inputs.append.length)
            return [];
        const offset = this.appendOffset;
        const entry = this.inputs.append[offset] ?? {
            block: `Checkpoint ${offset + 1}: record the open questions before handing the notebook to the next shift.`,
            updatedAt: this.inputs.append.at(-1).updatedAt + (offset - this.inputs.append.length + 1) * 60_000,
        };
        const blocks = await this.appendBlocks(id, [entry]);
        if (blocks.length)
            this.appendOffset += 1;
        return blocks;
    }

    async importNotebook() {
        const notebook = { id: IMPORTED_NOTEBOOK, title: "Imported field notebook", slug: "field-notebook-import", parentId: 5 };
        if (this.imported) {
            const notes = await this.read(["notes"], (tx) => tx.batch("notes", byNotebook, this.group(IMPORTED_NOTEBOOK)));
            return { notebook, notes, alreadyImported: true };
        }
        const rows = decodeImport(this.inputs.importText);
        const notes = rows.map(([note]) => note);
        const bodies = rows.map(([, body]) => body);
        const revisions = rows.map(([note, body]) => initialRevision(note, body));
        await this.transaction(["notebooks", "notes", "bodies", "revisions"], "readwrite", (tx) => {
            const results = [tx.putMany("notebooks", [notebook]), tx.putMany("notes", notes), tx.putMany("bodies", bodies), tx.putMany("revisions", revisions)];
            tx.finish();
            return Promise.all(results);
        });
        this.imported = true;
        return { notebook, notes, alreadyImported: false };
    }

    importedOpenTodos() {
        return this.read(["notes", "bodies"], async (tx) => {
            const [open, total] = await tx.openTodos(this.group(IMPORTED_NOTEBOOK), this.inputs.importedCount);
            const top = open.slice(0, 20);
            const bodies = top.length
                ? await tx.getMany(
                    "bodies",
                    top.map(({ id }) => id)
                )
                : [];
            const previews = new Map(top.map((note, index) => [note.id, bodies[index]?.blocks?.[0]?.slice(0, 90) ?? note.snippet]));
            return [open.map((note) => previews.has(note.id) ? { ...note, snippet: previews.get(note.id) } : note), total];
        });
    }

    bulkArchive() {
        return this.transaction(["notes", "tags"], "readwrite", async (tx) => {
            const active = await tx.batch("notes", byState, this.group(0), this.inputs.archiveCount);
            const notes = active.map((note) => ({ ...note, state: 1 }));
            const counts = new Map();
            for (const note of notes) {
                for (const name of note.tags)
                    counts.set(name, (counts.get(name) ?? 0) + 1);
            }

            const tags = await tx.getMany("tags", [...counts.keys()]);
            const results = [
                tx.putMany("notes", notes),
                tx.putMany(
                    "tags",
                    tags.map((tag) => ({ ...tag, archived: tag.archived + counts.get(tag.name) }))
                ),
            ];
            tx.finish();
            await Promise.all(results);
            return notes;
        });
    }

    async trashOneByOne(onListed) {
        const active = await this.read(["notes"], (tx) => tx.batch("notes", byState, this.group(0), this.inputs.trashCount));
        if (!active.length) {
            onListed?.([]);
            return [];
        }
        const notes = active.map((note) => ({ ...note, state: 2 }));
        const writes = notes.map((note) =>
            this.transaction(["notes"], "readwrite", (tx) => {
                const result = tx.putMany("notes", [note]);
                tx.finish();
                return result;
            })
        );
        onListed?.(notes);
        await Promise.all(writes);
        return notes;
    }

    trashKeys() {
        return this.read(["notes"], (tx) => tx.batch("notes", byState, this.group(2), undefined, "next", true));
    }

    emptyTrash(ids) {
        if (!ids?.length)
            return Promise.resolve([]);
        return this.transaction(["notes", "bodies", "revisions"], "readwrite", async (tx) => {
            const revisionKeys = await Promise.all(ids.map((id) => tx.batch("revisions", byRevision, this.group(id), undefined, "next", true)));
            const results = [tx.deleteMany("notes", ids), tx.deleteMany("bodies", ids), tx.deleteMany("revisions", revisionKeys.flat())];
            tx.finish();
            return Promise.all(results);
        });
    }

    async verifyCounts() {
        const [notes, bodies, trash] = await this.transaction(["notes", "bodies"], "readonly", (tx) => {
            const reads = [tx.count("notes"), tx.count("bodies"), tx.count("notes", byState, this.group(2))];
            tx.finish();
            return Promise.all(reads);
        });
        const { baseNoteCount, importedCount, trashCount } = this.inputs;
        const expected = baseNoteCount + importedCount - trashCount;
        if (notes !== expected || bodies !== expected || trash)
            throw new Error(`Unexpected final counts: ${notes} notes, ${bodies} bodies, ${trash} trash`);
    }

    async verify() {
        const { seed, baseRevisionCount, importedCount, archiveCount, trashCount, historyId, append, importText } = makeInputs(this.options.complexity);
        const updatedAt = append.at(-1)?.updatedAt;
        const expectedNotes = seed.notes.map((note) => note.id === historyId ? { ...note, updatedAt, seq: note.seq + append.length } : note);
        expectedNotes.push(...decodeImport(importText).map(([note]) => note));
        expectedNotes.sort((a, b) => a.updatedAt - b.updatedAt);
        const archived = new Set(expectedNotes.slice(0, archiveCount).map(({ id }) => id));
        const removed = expectedNotes.splice(archiveCount, trashCount);
        const deleted = new Set(removed.map(({ id }) => id));
        const expectedIds = new Set(expectedNotes.map(({ id }) => id));
        const [notebooks, notes, bodies, revisions, tags] = await this.transaction(storeNames, "readonly", (tx) => {
            const reads = storeNames.map((name) => tx.batch(name));
            tx.finish();
            return Promise.all(reads);
        });

        const expectedRevisions = baseRevisionCount + importedCount + append.length - removed.reduce((sum, note) => sum + note.seq, 0);
        const notebookIds = new Set(notebooks.map(({ id }) => id));
        const ids = new Set(notes.map(({ id }) => id));
        const tagCount = new Map();
        const revisionSequence = new Map();
        for (const { noteId, seq } of revisions) {
            if (!ids.has(noteId) || seq !== 1 + (revisionSequence.get(noteId) ?? 0))
                throw new Error(`Invalid final revision ${noteId}:${seq}`);
            revisionSequence.set(noteId, seq);
        }
        for (const { id, notebookId, state, seq, tags: noteTags } of notes) {
            if (!notebookIds.has(notebookId) || deleted.has(id) || !expectedIds.has(id) || state !== Number(archived.has(id)) || (revisionSequence.get(id) ?? 0) !== seq)
                throw new Error(`Invalid final note ${id}`);
            if (state === 1) {
                for (const name of noteTags)
                    tagCount.set(name, (tagCount.get(name) ?? 0) + 1);
            }

        }
        for (const body of bodies) {
            if (!ids.has(body.noteId) || body.tokens.length > 48 || (body.thumbnail && !(body.thumbnail instanceof Uint8Array)))
                throw new Error(`Invalid final body ${body.noteId}`);
            checkBody(body);
        }

        if (
            notes.length !== expectedIds.size
            || bodies.length !== expectedIds.size
            || revisions.length !== expectedRevisions
            || notebooks.length !== NOTEBOOK_COUNT + 1
            || tags.length !== 40
            || tags.some(({ name, archived }) => archived !== (tagCount.get(name) ?? 0))
        )
            throw new Error("Unexpected final store counts");
        return { hash: stateHash([notebooks, notes, bodies, revisions, tags]), notes: notes.length, revisions: revisions.length };
    }
}
