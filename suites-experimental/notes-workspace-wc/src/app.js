import styles from "./workspace.css?inline";
import { workspaceOptions } from "./corpus.js";
import { traceStorage } from "./trace.js";
import { runWorkspaceAction, Workspace } from "./workspace.js";

const visibleRows = 20;
const visibleBlocks = 16;
const visibleRevisions = 12;
const sheet = new CSSStyleSheet();
sheet.replaceSync(styles);

function clone(name) {
    return document.getElementById(`${name}-template`).content.cloneNode(true);
}

function mount(element, name) {
    const root = element.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [sheet];
    root.append(clone(name));
    return root;
}

class Sidebar extends HTMLElement {
    constructor() {
        super();
        mount(this, "sidebar");
    }

    render(notebooks, counts = []) {
        this.shadowRoot.querySelector("ul").replaceChildren(
            ...notebooks.map(({ title }, i) => {
                const item = document.createElement("li");
                item.textContent = title;
                if (counts[i] !== undefined) {
                    const count = document.createElement("span");
                    count.textContent = counts[i];
                    item.append(count);
                }
                return item;
            })
        );
    }
}

class Toolbar extends HTMLElement {
    constructor() {
        super();
        mount(this, "toolbar");
    }

    selectView(id) {
        for (const button of this.shadowRoot.querySelectorAll(".views button"))
            button.setAttribute("aria-pressed", String(button.id === id));
    }
}

class NoteList extends HTMLElement {
    constructor() {
        super();
        mount(this, "list");
    }

    render(title, notes, notebookNames, openNote) {
        const root = this.shadowRoot;
        root.querySelector("h2").textContent = title;
        const count = root.querySelector(".result-count");
        count.textContent = notes.length;
        count.setAttribute("aria-label", `${notes.length} ${notes.length === 1 ? "note" : "notes"}`);
        root.querySelector("p").hidden = notes.length !== 0;
        root.querySelector("ul").replaceChildren(
            ...notes.slice(0, visibleRows).map((note) => {
                const row = clone("row");
                const button = row.querySelector("button");
                button.dataset.noteId = note.id;
                if (note.id === this.selectedId)
                    button.setAttribute("aria-current", "true");
                button.onclick = () => openNote(note.id);
                row.querySelector("strong").textContent = note.title;
                row.querySelector(".snippet").textContent = note.snippet;
                const metadata = [notebookNames.get(note.notebookId), `${note.tags.length} ${note.tags.length === 1 ? "tag" : "tags"}`];
                if (note.openTodos)
                    metadata.push(`${note.openTodos} open`);
                row.querySelector(".row-meta").textContent = metadata.join(" · ");
                return row;
            })
        );
    }

    select(id) {
        this.selectedId = id;
        this.shadowRoot.querySelector('[aria-current="true"]')?.removeAttribute("aria-current");
        if (id !== undefined)
            this.shadowRoot.querySelector(`[data-note-id="${id}"]`)?.setAttribute("aria-current", "true");
    }
}

class NotePane extends HTMLElement {
    constructor() {
        super();
        mount(this, "pane");
    }

    render(note, body, history, notebookName) {
        if (this.scrollTop !== 0)
            this.scrollTop = 0;
        const root = this.shadowRoot;
        const details = root.querySelector(".note-details");
        root.querySelector(".note-header").classList.toggle("is-empty", !note);
        root.querySelector("h2").textContent = note?.title ?? "Choose a note";
        this.revision = note?.seq ?? 0;
        this.detailsPrefix = note ? [notebookName, note.tags.join(", ")].filter(Boolean) : [];
        this.attachmentLabel = body?.thumbnail ? `${(body.thumbnail.byteLength / 1024).toFixed(1)} KB image` : null;
        this.detailsEl = details;
        details.hidden = !note;
        if (note)
            this.updateDetails();
        else
            details.textContent = "";
        root.querySelector(".blocks").replaceChildren();
        this.appendBlocks(body?.blocks?.slice(0, visibleBlocks) ?? []);
        root.querySelector("section").hidden = !history?.length;
        root.querySelector("ol").replaceChildren(...(history ?? []).slice(0, visibleRevisions).map((entry) => this.revisionItem(entry.seq, entry.block)));
    }

    revisionItem(seq, block) {
        const item = clone("revision");
        item.querySelector(".revision-label").textContent = `Rev ${seq}`;
        item.querySelector(".revision-preview").textContent = block.slice(0, 100);
        return item;
    }

    updateDetails() {
        const parts = [...this.detailsPrefix, `v${this.revision}`, `${this.revision} ${this.revision === 1 ? "revision" : "revisions"}`];
        if (this.attachmentLabel)
            parts.push(this.attachmentLabel);
        this.detailsEl.textContent = parts.join(" · ");
    }

    appendBlocks(blocks) {
        this.shadowRoot.querySelector(".blocks").append(
            ...blocks.map((text) => {
                const paragraph = document.createElement("p");
                paragraph.dir = "auto";
                paragraph.textContent = text;
                return paragraph;
            })
        );
    }

    showAppendedBlocks(blocks) {
        const previousRevision = this.revision;
        this.appendBlocks(blocks);
        this.revision += blocks.length;
        this.updateDetails();
        const root = this.shadowRoot;
        const list = root.querySelector("ol");
        const added = blocks.map((block, index) => this.revisionItem(previousRevision + index + 1, block)).reverse();
        const existing = Array.from(list.children).slice(0, Math.max(0, visibleRevisions - added.length));
        list.replaceChildren(...added, ...existing);
        root.querySelector("section").hidden = !list.children.length;
    }
}

class Status extends HTMLElement {
    constructor() {
        super();
        mount(this, "status");
    }

    show(text) {
        this.shadowRoot.querySelector("p").textContent = text;
    }
}

class App extends HTMLElement {
    renderToken = 0;
    ready = false;

    constructor() {
        super();
        const root = mount(this, "app");
        this.sidebar = root.querySelector("nw-sidebar");
        this.list = root.querySelector("nw-note-list");
        this.pane = root.querySelector("nw-note-pane");
        this.status = root.querySelector("nw-status");
        this.dialog = root.querySelector("dialog");
        this.toolbar = root.querySelector("nw-toolbar");
    }

    connectedCallback() {
        this.openNote = (id) => {
            const token = ++this.renderToken;
            return this.renderAction(() => this.selectNote(id, token));
        };
        const controls = this.toolbar.shadowRoot;
        const confirmButton = this.shadowRoot.getElementById("confirm-trash");
        const importButton = controls.getElementById("import");
        const queryInput = controls.getElementById("query");
        const listView = (load, title) => async (token) => {
            const notes = await load();
            if (token !== this.renderToken)
                return false;
            this.showList(title, notes);
            return true;
        };
        const views = {
            recent: (token) => this.loadRecent(token),
            "page-four": listView(() => this.workspace.pageFour(), "Notes · Page 4"),
            "filter-tags": listView(() => this.workspace.filterTags(), "Accessibility, planning, review"),
            "open-todos": async (token) => {
                const [open, all] = await this.workspace.importedOpenTodos();
                if (token !== this.renderToken)
                    return false;
                this.showList(`Open tasks · ${all} imported notes`, open);
                return true;
            },
            "open-history": (token) => this.selectNote(undefined, token),
        };
        const actions = {
            append: () =>
                this.renderAction(async () => {
                    const targetId = this.list.selectedId ?? this.workspace.inputs.historyId;
                    const blocks = await this.workspace.appendCheckpoint(targetId);
                    if (!blocks.length) {
                        this.status.show("Select an existing note to append");
                        return;
                    }
                    if (this.list.selectedId === targetId)
                        this.pane.showAppendedBlocks(blocks);
                }),
            import: () => {
                const token = ++this.renderToken;
                queryInput.value = "";
                return this.renderAction(async () => {
                    const { notebook, notes, alreadyImported } = await this.workspace.importNotebook();
                    if (!alreadyImported && !this.notebookNames.has(notebook.id)) {
                        this.notebooks = [...this.notebooks, notebook];
                        this.notebookNames.set(notebook.id, notebook.title);
                        if (this.sidebarCounts.length)
                            this.sidebarCounts = [...this.sidebarCounts, notes.length];
                        this.sidebar.render(this.notebooks, this.sidebarCounts);
                    }
                    importButton.disabled = true;
                    if (token !== this.renderToken)
                        return;
                    this.showList(notebook.title, notes);
                    if (!alreadyImported)
                        this.toolbar.selectView();
                });
            },
            archive: () => {
                queryInput.value = "";
                return this.runTokenList(() => this.workspace.bulkArchive(), "Archived notes");
            },
            trash: () => {
                const token = ++this.renderToken;
                queryInput.value = "";
                return this.renderAction(() =>
                    this.workspace.trashOneByOne((notes) => {
                        if (token !== this.renderToken)
                            return;
                        this.showList("Trash", notes);
                        this.toolbar.selectView();
                    })
                );
            },
        };
        for (const [id, action] of Object.entries(views)) {
            controls.getElementById(id).onclick = () => {
                const token = ++this.renderToken;
                queryInput.value = "";
                return this.renderAction(async () => {
                    if (await action(token))
                        this.toolbar.selectView(id);
                });
            };
        }
        for (const [id, action] of Object.entries(actions))
            controls.getElementById(id).onclick = action;
        queryInput.oninput = (event) => {
            const prefix = event.target.value.trim().toLowerCase();
            const token = ++this.renderToken;
            this.renderAction(async () => {
                if (!prefix) {
                    if (await this.loadRecent(token))
                        this.toolbar.selectView("recent");
                    return;
                }
                const matches = await this.workspace.search(prefix);
                if (token !== this.renderToken)
                    return;
                this.showList(`Search · ${prefix}`, matches);
                this.toolbar.selectView();
            });
        };
        controls.getElementById("empty-trash").onclick = () => {
            const token = ++this.renderToken;
            queryInput.value = "";
            let event = null;
            return runWorkspaceAction(
                this.workspace,
                async () => {
                    this.trashIds = await this.workspace.trashKeys();
                    if (token !== this.renderToken)
                        return;
                    if (!this.trashIds.length) {
                        event = "trash-empty";
                        this.status.show("Trash is empty");
                        return;
                    }
                    event = "trash-ready";
                    confirmButton.disabled = false;
                    this.dialog.querySelector("p").textContent = `Permanently remove ${this.trashIds.length} notes and their revision history.`;
                    this.dialog.showModal();
                },
                () => event
            );
        };
        confirmButton.onclick = () => {
            const ids = this.trashIds;
            if (!ids?.length) {
                this.dialog.close();
                return;
            }
            this.trashIds = [];
            confirmButton.disabled = true;
            const token = ++this.renderToken;
            this.renderAction(async () => {
                await this.workspace.emptyTrash(ids);
                this.dialog.close();
                if (ids.includes(this.list.selectedId)) {
                    this.list.select(undefined);
                    this.pane.render();
                }
                if (token === this.renderToken)
                    this.showList("Trash", []);
            });
        };
        this.enableTools(false);
    }

    runTokenList(load, title) {
        const token = ++this.renderToken;
        return this.renderAction(async () => {
            const notes = await load();
            if (token !== this.renderToken)
                return;
            this.showList(title, notes);
            this.toolbar.selectView();
        });
    }

    async loadRecent(token = this.renderToken) {
        const [notes, counts] = await this.workspace.recent(this.notebooks.length);
        if (token !== this.renderToken)
            return false;
        this.sidebarCounts = counts;
        this.sidebar.render(this.notebooks, this.sidebarCounts);
        this.showList("Recent notes", notes);
        return notes;
    }

    async showInitialView() {
        if (!this.ready)
            return;
        const token = ++this.renderToken;
        await this.renderAction(async () => {
            const notes = await this.loadRecent(token);
            if (!notes || token !== this.renderToken)
                return;
            this.toolbar.selectView("recent");
            if (notes[0])
                await this.selectNote(notes[0].id, token);
        });
    }

    async selectNote(id, token = this.renderToken) {
        const [note, body, history] = await this.workspace.noteWithHistory(id);
        if (token !== this.renderToken)
            return false;
        this.pane.render(note, body, history, this.notebookNames.get(note?.notebookId));
        this.list.select(note?.id);
        return true;
    }

    enableTools(enabled) {
        for (const control of this.toolbar.shadowRoot.querySelectorAll("button, input"))
            control.disabled = !enabled;
    }

    showList(title, notes) {
        this.list.render(title, notes, this.notebookNames, this.openNote);
        this.status.show(notes.length > visibleRows ? `${notes.length} notes · top ${visibleRows} shown` : `${notes.length} notes shown`);
    }

    renderAction(action, event = "workspace-rendered") {
        return runWorkspaceAction(this.workspace, action, event);
    }

    prepare() {
        this.preparePromise ??= this.#prepare();
        return this.preparePromise;
    }

    async #prepare() {
        try {
            const options = workspaceOptions(location.search);
            if (options.trace)
                window.notesStorageTrace = traceStorage();
            this.workspace = new Workspace(options, window);
            this.notebooks = await this.workspace.prepare();
            this.notebookNames = new Map(this.notebooks.map(({ id, title }) => [id, title]));
            this.sidebarCounts = [];
            this.renderToken = 0;
            this.sidebar.render(this.notebooks);
            this.showList("Recent notes", []);
            this.status.show("Workspace ready");
            this.ready = true;
            this.enableTools(true);
            window.dispatchEvent(new Event("workspace-ready"));
        } catch (error) {
            if (this.workspace)
                this.workspace.report(error);
            else
                window.dispatchEvent(new CustomEvent("storage-error", { detail: error }));
        }
    }
}

customElements.define("nw-sidebar", Sidebar);
customElements.define("nw-toolbar", Toolbar);
customElements.define("nw-note-list", NoteList);
customElements.define("nw-note-pane", NotePane);
customElements.define("nw-status", Status);
customElements.define("nw-app", App);

const app = document.querySelector("nw-app");
window.prepareNotesWorkspace = () => app.prepare();
window.assertNotesWorkspaceIdle = () => app.workspace.assertIdle();
window.assertNotesWorkspaceHealthy = () => app.workspace.assertHealthy();
window.verifyNotesWorkspace = () =>
    app.renderAction(async () => {
        await app.workspace.verifyCounts();
        if (app.workspace.options.verify)
            window.notesVerification = await app.workspace.verify();
        app.status.show("Trash emptied");
    }, "workspace-verified");
window.addEventListener("pagehide", () => app.workspace?.close());
window.addEventListener("pageshow", (event) => {
    if (event.persisted && app.workspace)
        app.workspace.reopen().catch((error) => app.workspace.report(error));
});
window.addEventListener("storage-error", ({ detail }) => {
    app.status.show(`${detail.name}: ${detail.message}`);
    app.enableTools(false);
});
if (window.self === window.top) {
    const startStandalone = () => app.prepare().then(() => app.showInitialView());
    if (document.readyState === "loading")
        window.addEventListener("DOMContentLoaded", startStandalone, { once: true });
    else
        startStandalone();
}
