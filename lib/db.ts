import { createClient, type Client, type Row } from "@libsql/client";

let client: Client | null = null;

export class MissingDatabaseConfig extends Error {
  constructor() {
    super("TURSO_DATABASE_URL is not set");
    this.name = "MissingDatabaseConfig";
  }
}

export function db(): Client {
  if (client) return client;
  const url = process.env.TURSO_DATABASE_URL;
  if (!url) throw new MissingDatabaseConfig();
  client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  return client;
}

export function numberOrNull(row: Row, column: string): number | null {
  const value = row[column];
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  return null;
}

export function stringOrNull(row: Row, column: string): string | null {
  const value = row[column];
  return typeof value === "string" ? value : null;
}
