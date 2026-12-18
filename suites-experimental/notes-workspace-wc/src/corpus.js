export const MAX_BODY_BYTES = 48 * 1024;
export const IMPORTED_NOTEBOOK = 13;
export const NOTEBOOK_COUNT = 12;

const clock = Date.UTC(2026, 0, 5, 9);
const encoder = new TextEncoder();
const notebooks = ["Planning", "Research", "Design", "Engineering", "Field notes", "Meetings", "Reference", "Reading", "Operations", "Travel", "Studio", "Personal"];
const tags = [
    "accessibility",
    "agenda",
    "archive",
    "audio",
    "budget",
    "checklist",
    "client",
    "draft",
    "feedback",
    "fieldwork",
    "follow-up",
    "handoff",
    "hardware",
    "ideas",
    "inbox",
    "interview",
    "inventory",
    "launch",
    "learning",
    "logistics",
    "map",
    "meeting",
    "metrics",
    "onboarding",
    "planning",
    "policy",
    "prototype",
    "reading",
    "reference",
    "research",
    "review",
    "schedule",
    "security",
    "sketch",
    "software",
    "summary",
    "testing",
    "timeline",
    "travel",
    "writing",
];

const corpus = [
    ["Field guide for the library pilot", "Plan the reading room layout before the volunteers arrive. The morning team is tracking which tables need task lighting and which routes patrons use when returning books."],
    ["Platform field check", "Use the south entrance to reach the platform. Leave a clear route around the lift and place one volunteer by the map during the evening shift."],
    ["Cuaderno de la estación fluvial", "El equipo revisó el muelle antes de tomar las muestras. En la próxima visita anotaremos la altura del agua y comprobaremos si la sombra cambia la lectura del sensor."],
    ["Notizen zur offenen Werkstatt", "Beim Rundgang haben wir die Werkzeuge neu sortiert. Für den nächsten Termin bereitet das Team einen Plan vor, damit neue Gäste ohne Umwege einen freien Arbeitsplatz finden."],
    ["Carnet du parcours sonore", "Nous avons écouté les enregistrements à différents endroits du jardin. Au prochain passage, nous noterons les bruits de fond et choisirons un emplacement plus calme pour le microphone."],
    ["Plant exchange sign-up", "Record the name of each plant at the welcome desk. The planning group will set aside spare pots and paper labels for the afternoon exchange."],
    ["Loading dock handoff", "Check the clear floor space before the delivery arrives. The new shelving plan leaves room for a trolley to turn without moving the boxes."],
    ["ملاحظات حول معرض الحي", "راجعنا خطط المعرض وزرنا ورشة الحي لتسجيل الملاحظات. اقترحت ليلى وضع الطاولات قرب النافذة وتخصيص رف للمواد التي سيستخدمها الزوار."],
    ["Place names on the printed map", "Compare the street names against the field notes. If a name differs, put both spellings in the review copy so the neighborhood team can check them."],
    ["Plan de lecture en plein air", "Les bénévoles ont choisi une place à l'ombre pour le groupe. Nous garderons les livres les plus courts près de l'entrée pour les lecteurs de passage."],
    ["Protokoll zur Wegeplanung", "Der Plan markiert zwei schmale Stellen am Weg. Beim nächsten Termin prüfen wir, ob sich die Pflanzen ohne Schaden versetzen lassen."],
    ["Revisión del plano de acceso", "En el plano nuevo, la rampa queda junto al patio. Conviene probar el recorrido con un carro antes de imprimir las señales definitivas."],
    ["Receipt desk checklist", "Place a dated folder beside the receipt tray. At the end of the shift, a second person will check the tally against the envelopes."],
    ["Planning the tool library", "Keep the loan cards in the same place for both shifts. Ask returning borrowers which tools they had trouble finding on the shelf."],
    ["Field recorder battery log", "Write the battery level beside each recording location. If it drops during a test, note the time and move the spare pack to the front pocket."],
    ["סיכום סיור בשביל הגינה", "בבוקר עברנו לאורך השביל ותיעדנו את המקומות שבהם מצטברים מים. בפגישה הבאה נשווה את התרשימים ונבחר מקום מתאים לספסל קטן מתחת לעץ."],
    ["Planting schedule for the courtyard", "Mark the planting dates next to each bed. Leave the tasks for the shaded corner open until the drainage team finishes its inspection."],
    ["Inventario de la sala común", "Contamos las mesas y revisamos las patas flojas. La lista del armario indica qué piezas podemos sustituir sin encargar material nuevo."],
    ["Leitfaden für das Pflanzentauschregal", "Die Pflanzen bleiben bis zur Ausgabe auf der unteren Ablage. Neue Schilder erklären, wie Besucher freie Töpfe und Erde finden."],
    ["Carnet des ateliers de quartier", "L'équipe a réservé une place pour le matériel de dessin. Chaque groupe notera les questions à transmettre aux personnes qui arrivent plus tard."],
    ["Workshop welcome cards", "The plan is to print the welcome cards in batches of twenty. Ask each table lead to flag any missing instructions before the next batch."],
    ["Platform numbering review", "Compare the sign on the platform with the number in the timetable. Keep a photo reference number in the log rather than attaching a copy."],
    ["Reading room lighting trial", "Try the desk lamps at three workstations and note the glare from the window. Place a paper marker at the point where the reading light starts to fade."],
    ["خطط جولة المكتبة", "كتب الفريق خطط الجولة قرب المدخل. سنراجع الخطوات مع المتطوعين قبل فتح القاعة ونسجل الأسئلة على اللوحة."],
    ["Cuaderno de pruebas de sonido", "Medimos el ruido cerca del puente y volvimos después del recreo. La próxima prueba usará el mismo orden para poder comparar las lecturas."],
    ["Feldnotizen zur Haltestelle", "Wir haben die Wartezeiten an beiden Eingängen verglichen. Der Plan für die zweite Woche sieht eine zusätzliche Messung am frühen Morgen vor."],
    ["Plan du vestiaire partagé", "Le plan indique les casiers disponibles et les places réservées. Une bénévole vérifiera les étiquettes avant l'ouverture de la salle."],
    ["After-school garden handoff", "Leave a marked place for the seed trays near the door. The next group will count the sprouts and update the planting log."],
    ["Planning the morning briefing", "Keep the first agenda item for safety notes from the previous shift. Use a separate page for decisions that the next team needs to revisit."],
    ["Muelle de prácticas", "La plataforma estará cerrada durante la revisión. El plano provisional señala el punto de encuentro al lado del cobertizo."],
    ["Field guide revision checklist", "Review the plan next to the placement diagram. Mark which signs have been tried in the field and which still need feedback from visitors."],
    ["展示室の準備メモ", "朝の点検では展示台の間隔と照明の向きを確認した。来館者が入口から無理なく移動できるように、次回は床の案内表示を試作する予定だ。"],
];
const hindi = ["पुस्तकालय की तैयारी", "सुबह की बैठक में हमने पाठकों के लिए शांत कोने का नक्शा बनाया। अगली बार स्वयंसेवक रोशनी की जाँच करेंगे और नई पुस्तकों के लिए जगह तय करेंगे।"];

function mulberry32(seed) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

export function bodyBytes(body) {
    const { thumbnail, ...textFields } = body;
    return encoder.encode(JSON.stringify(textFields)).byteLength + (thumbnail?.byteLength ?? 0);
}

export function checkBody(body) {
    if (bodyBytes(body) >= MAX_BODY_BYTES)
        throw new RangeError(`Note ${body.noteId} must be smaller than 48 KiB`);
}

export function decodeImport(importText) {
    return JSON.parse(importText).map(([note, body]) => {
        if (body.thumbnail)
            body.thumbnail = Uint8Array.from(atob(body.thumbnail), (character) => character.charCodeAt(0));
        return [note, body];
    });
}

export function initialRevision(note, body, seq = 1) {
    return { noteId: note.id, seq, updatedAt: note.updatedAt - (note.seq - seq) * 1000, block: body.blocks[(seq - 1) % body.blocks.length] };
}

export function workspaceOptions(search) {
    const params = new URLSearchParams(search);
    const backend = params.get("backend") ?? "vanilla";
    const durability = params.get("durability") ?? "relaxed";
    const complexity = Number(params.get("complexity") ?? 1);
    if (!["vanilla", "dexie"].includes(backend) || !["relaxed", "default"].includes(durability) || !Number.isFinite(complexity) || complexity < 0)
        throw new RangeError("Invalid Notes Workspace backend, durability, or complexity");
    return { backend, durability, complexity, idb3: params.get("idb3") !== "off", trace: params.get("trace") === "1", verify: params.get("verify") === "1" };
}

export function makeInputs(complexity) {
    const random = mulberry32(20261215);
    const baseNoteCount = Math.round(300 * complexity);
    const importedCount = Math.round(40 * complexity);
    const archiveCount = Math.min(Math.round(25 * complexity), baseNoteCount + importedCount);
    const trashCount = Math.min(Math.round(10 * complexity), baseNoteCount + importedCount - archiveCount);
    const append = baseNoteCount
        ? [0, 1, 2, 3].map((index) => ({
            block: `Checkpoint ${index + 1}: record the open questions before handing the notebook to the next shift.`,
            updatedAt: clock + (baseNoteCount + importedCount + index + 1) * 60_000,
        }))
        : [];
    const seed = {
        notebooks: notebooks.map((title, index) => ({ id: index + 1, title, slug: title.toLowerCase().replaceAll(" ", "-"), parentId: index < 4 ? 0 : (index % 4) + 1 })),
        tags: tags.map((name) => ({ name, archived: 0 })),
        notes: [],
        bodies: [],
        revisions: [],
    };

    const buckets = { en: [], es: [], fr: [], de: [] };
    for (const [, text] of corpus) {
        if (!/^\p{Script=Latin}/u.test(text))
            continue;
        if (/\b(nous|les|des|une|dans|pour|avec|avant)\b/i.test(text))
            buckets.fr.push(text);
        else if (/\b(el|los|las|para|conviene|durante)\b/i.test(text))
            buckets.es.push(text);
        else if (/\b(der|die|das|und|beim|für|wir)\b/i.test(text))
            buckets.de.push(text);
        else
            buckets.en.push(text);
    }

    function noteAndBody(id, notebookId, imported = false) {
        const [title, paragraph] = id % 64 ? corpus[(id - 1) % corpus.length] : hindi;
        const note = {
            id,
            notebookId,
            title: `${title} · ${id}`,
            snippet: paragraph,
            updatedAt: clock + id * 60_000,
            state: 0,
            slug: `note-${id}`,
            tags: [...new Set([tags[id % tags.length], tags[(id * 3 + 5) % tags.length], tags[Math.floor(random() * tags.length)]])].sort(),
            openTodos: imported && id % 3 !== 0 ? (id % 4) + 1 : 0,
            seq: imported ? 1 : id === 1 ? Math.max(1, Math.round(64 * complexity)) : 1 + (id % 3),
        };
        const pool = !/^\p{Script=Latin}/u.test(paragraph) ? [paragraph, ...buckets.en] : buckets.es.includes(paragraph) ? buckets.es : buckets.fr.includes(paragraph) ? buckets.fr : buckets.de.includes(paragraph) ? buckets.de : buckets.en;
        const target = id === 1 ? 24_000 : id % 12 === 0 ? 20_000 + random() * 8_000 : 8_000 + random() * 6_000;
        const blocks = [];
        let bytes = 0;
        for (let index = 0; bytes < target; index++) {
            let text = index === 0 ? paragraph : pool[(id + index) % pool.length];
            if (index > 0 && text === blocks[index - 1] && pool.length > 1)
                text = pool[(id + index + 1) % pool.length];
            blocks.push(text);
            bytes += encoder.encode(text).byteLength;
        }
        const tokens = [...new Set(paragraph.toLowerCase().match(/[\p{L}\p{M}]+/gu))].slice(0, 48);
        const body = { noteId: id, blocks, tokens };
        if (id % 20 < 3)
            body.thumbnail = Uint8Array.from({ length: 2048 + Math.floor(random() * 2048) }, () => Math.floor(random() * 256));
        checkBody(id === 1 && !imported ? { ...body, blocks: [...blocks, ...append.map(({ block }) => block)] } : body);
        return [note, body];
    }

    for (let id = 1; id <= baseNoteCount; id++) {
        const [note, body] = noteAndBody(id, ((id - 1) % NOTEBOOK_COUNT) + 1);
        seed.notes.push(note);
        seed.bodies.push(body);
        for (let seq = 1; seq <= note.seq; seq++)
            seed.revisions.push(initialRevision(note, body, seq));
    }

    const imported = Array.from({ length: importedCount }, (_, index) => noteAndBody(baseNoteCount + index + 1, IMPORTED_NOTEBOOK, true));
    return {
        seed,
        importText: JSON.stringify(imported.map(([note, body]) => [note, body.thumbnail ? { ...body, thumbnail: btoa(String.fromCharCode(...body.thumbnail)) } : body])),
        baseNoteCount,
        importedCount,
        archiveCount,
        trashCount,
        baseRevisionCount: seed.revisions.length,
        append,
        historyId: seed.notes[0]?.id,
    };
}
