import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { bodyBytes, checkBody, decodeImport, makeInputs, MAX_BODY_BYTES, workspaceOptions } from "../../suites-experimental/notes-workspace-wc/src/corpus.js";

describe("NotesWorkspace corpus and build", () => {
    it("parses workload options and ignores unrelated runner flags", () => {
        assert.deepEqual(workspaceOptions("?measurementMethod=continuous&preload"), {
            backend: "vanilla",
            durability: "relaxed",
            complexity: 1,
            idb3: true,
            trace: false,
            verify: false,
        });
        assert.deepEqual(workspaceOptions("?backend=dexie&durability=default&complexity=0.25&idb3=off&trace=1&verify=1"), {
            backend: "dexie",
            durability: "default",
            complexity: 0.25,
            idb3: false,
            trace: true,
            verify: true,
        });
        assert.equal(workspaceOptions("?complexity=0").complexity, 0);
        assert.throws(() => workspaceOptions("?complexity=-1"), RangeError);
        assert.throws(() => workspaceOptions("?complexity=Infinity"), RangeError);
    });

    it("generates deterministic multilingual UTF-8 data with the expected counts and payload sizes", () => {
        const empty = makeInputs(0);
        assert.deepEqual(empty.seed.notes, []);
        assert.deepEqual(empty.seed.bodies, []);
        assert.deepEqual(empty.seed.revisions, []);
        assert.equal(empty.historyId, undefined);
        assert.deepEqual(empty.append, []);
        const { seed, append } = makeInputs(1);
        assert.equal(append.length, 4);
        assert.deepEqual(seed, makeInputs(1).seed);
        assert.deepEqual([seed.notebooks.length, seed.tags.length, seed.notes.length, seed.bodies.length], [12, 40, 300, 300]);
        const thumbnails = seed.bodies.flatMap(({ thumbnail }) => thumbnail ? [thumbnail] : []);
        assert.equal(thumbnails.length, 45);
        assert(thumbnails.every((value) => value instanceof Uint8Array && value.byteLength >= 2048 && value.byteLength < 4096));
        const sizes = seed.bodies.map(bodyBytes).sort((a, b) => a - b);
        assert(sizes[150] >= 8192 && sizes[150] <= 16384, `Unexpected median ${sizes[150]}`);
        assert(bodyBytes(seed.bodies[0]) >= 20_000 && bodyBytes(seed.bodies[0]) <= 32_000);
        assert.equal(seed.revisions.filter(({ noteId }) => noteId === 1).length, 64);
        const minimum = makeInputs(0.25).seed;
        const nonLatin = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Han}\p{Script=Devanagari}]/u;
        assert(minimum.notes.every(({ id, title }) => nonLatin.test(title) === (id % 8 === 0)));
        assert(minimum.bodies.filter(({ tokens }) => tokens.includes("خطط")).length >= 4);
        for (const script of [/\p{Script=Arabic}/u, /\p{Script=Hebrew}/u, /\p{Script=Han}/u, /\p{Script=Devanagari}/u])
            assert(minimum.notes.some(({ title }) => script.test(title)));
    });

    it("keeps all generated bodies under 48 KiB and rejects the exact size boundary", () => {
        const { seed, importText } = makeInputs(2);
        assert(seed.bodies.every((body) => bodyBytes(body) < MAX_BODY_BYTES && body.tokens.length <= 48));
        const raw = JSON.parse(importText);
        const imported = decodeImport(importText);
        assert.equal(imported.length, 80);
        assert(
            imported.every(([note, body], index) => {
                const thumbnail = raw[index][1].thumbnail;
                return note.seq === 1 && bodyBytes(body) < MAX_BODY_BYTES && (!thumbnail || (typeof thumbnail === "string" && body.thumbnail instanceof Uint8Array && body.thumbnail.length >= 2048 && body.thumbnail.length < 4096));
            })
        );
        assert(imported.some(([, body]) => body.thumbnail));
        const body = { noteId: 1, blocks: ["注"], tokens: [], thumbnail: new Uint8Array(4096) };
        body.blocks[0] += "x".repeat(MAX_BODY_BYTES - bodyBytes(body) - 1);
        assert.doesNotThrow(() => checkBody(body));
        body.blocks[0] += "x";
        assert.throws(() => checkBody(body), RangeError);
    });

    it("lists every dist file exactly once in resources.txt", async () => {
        const dist = new URL("../../suites-experimental/notes-workspace-wc/dist/", import.meta.url);
        const resources = (await readFile(new URL("resources.txt", dist), "utf8")).trimEnd().split("\n");
        const files = await readdir(dist, { recursive: true, withFileTypes: true });
        const expected = files.filter((entry) => entry.isFile() && entry.name !== "resources.txt").map(({ parentPath, name }) => relative(fileURLToPath(dist), join(parentPath, name)).split(sep).join("/"));
        assert.deepEqual(resources.sort(), expected.sort());
        assert(resources.includes("index.html") && resources.includes("assets/dexie.js"));
    });
});
