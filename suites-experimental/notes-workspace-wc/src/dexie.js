import Dexie from "dexie";
import { DexieOperations, observeTransaction, runAction, schema, schemaVersion } from "./storage.js";

Dexie.debug = false;

export async function openDexie({ indexedDB, IDBKeyRange, name, durability, idb3, onVersionChange }) {
    const db = new Dexie(name, { indexedDB, IDBKeyRange, chromeTransactionDurability: durability === "relaxed" ? durability : undefined });
    db.version(schemaVersion).stores(schema);
    db.on("versionchange", () => {
        db.close();
        onVersionChange?.();
        return false;
    });
    try {
        await db.open();
    } catch (error) {
        db.close();
        throw error;
    }
    const nativeDB = db.backendDB();
    // Dexie can attach to a newer native version instead of rejecting the open.
    if (!nativeDB || nativeDB.version !== schemaVersion * 10) {
        db.close();
        throw new DOMException(`Unexpected IndexedDB version ${nativeDB?.version} for ${name}`, nativeDB ? "VersionError" : "AbortError");
    }
    return {
        db: nativeDB,
        close: () => db.close(),
        transact(names, mode, action, report) {
            // Each workspace action owns its transaction, even if resumed by a Dexie callback.
            return db.transaction(`${mode}!`, names, (transaction) => {
                const tx = transaction.idbtrans;
                observeTransaction(tx, report).catch(report);
                return runAction(tx, () => action(new DexieOperations(transaction, idb3)));
            });
        },
    };
}
