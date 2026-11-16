import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';

export type Db = Database.Database;

const schemaUrl = new URL('./schema.sql', import.meta.url);

export function openDb(path: string | ':memory:'): Db {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(readFileSync(schemaUrl, 'utf8'));
  return db;
}
