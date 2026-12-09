import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { configureTemporaryStorage, type Db, MIGRATIONS, migrateDatabase } from "./db.ts";
import { EncryptedFileError } from "./encrypted-file.ts";
import { upgradeNativeData } from "./native-upgrade.ts";
import * as schema from "./schema.ts";

interface UserDatabase {
  client: Database;
  db: Db;
  /** Change counter for rows and the native data version, including startup upgrades. */
  changes: () => number;
  close: () => void;
}

/**
 * Serialized empty schema after applying the bundled migrations and native
 * data version once per process: holds schema metadata only, never user data.
 */
let emptyTemplate: Uint8Array | undefined;

function emptyUserTemplate(): Uint8Array {
  if (emptyTemplate === undefined) {
    const client = new Database(":memory:", { strict: true });
    try {
      configureTemporaryStorage(client);
      migrateDatabase(client, MIGRATIONS);
      upgradeNativeData(client);
      emptyTemplate = client.serialize();
    } finally {
      client.close(true);
    }
  }
  return emptyTemplate;
}

/**
 * Opens a user's database in memory, from the decrypted snapshot of their
 * file or empty for a new user, and applies pending migrations. It never
 * touches the disk: no journal, no WAL, no temp file. A snapshot SQLite cannot
 * read is `EncryptedFileError("corrupt")`.
 */
export function openUserDatabase(
  snapshot: Uint8Array | undefined,
  migrationsFolder = MIGRATIONS,
): UserDatabase {
  if (snapshot === undefined && migrationsFolder === MIGRATIONS) {
    const client = Database.deserialize(emptyUserTemplate(), { strict: true });
    try {
      configureTemporaryStorage(client);
      client.run("PRAGMA foreign_keys = ON");
      const db = drizzle({ client, schema, casing: "snake_case" });
      const total = client.query<{ changes: number }, []>("SELECT total_changes() AS changes");
      return {
        client,
        db,
        changes: () => total.get()?.changes ?? 0,
        close: () => client.close(true),
      };
    } catch (error) {
      client.close(true);
      throw error;
    }
  }
  let client: Database;
  if (snapshot === undefined) {
    client = new Database(":memory:", { strict: true });
  } else {
    try {
      client = Database.deserialize(snapshot, { strict: true });
    } catch {
      throw new EncryptedFileError("corrupt");
    }
  }
  try {
    configureTemporaryStorage(client);
    if (snapshot !== undefined) {
      try {
        // Deserializing accepts any bytes; the first read finds out whether they are a database.
        client.query("SELECT count(*) FROM sqlite_master").get();
      } catch {
        throw new EncryptedFileError("corrupt");
      }
    }
    const db = migrateDatabase(client, migrationsFolder);
    const upgraded = upgradeNativeData(client);
    const total = client.query<{ changes: number }, []>("SELECT total_changes() AS changes");
    return {
      client,
      db,
      changes: () => (total.get()?.changes ?? 0) + Number(upgraded),
      close: () => client.close(true),
    };
  } catch (error) {
    client.close(true);
    throw error;
  }
}
