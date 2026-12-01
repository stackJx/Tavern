import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue, SQLOutputValue } from 'node:sqlite';

export type Database = DatabaseSync;
export type Row = Record<string, SQLOutputValue>;

export function openDatabase(path = ':memory:'): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function bind(params: (SQLInputValue | undefined)[]) {
  return params.map((value) => value ?? null);
}

export function run(db: Database, sql: string, ...params: (SQLInputValue | undefined)[]) {
  return db.prepare(sql).run(...bind(params));
}

export function one(db: Database, sql: string, ...params: (SQLInputValue | undefined)[]) {
  return db.prepare(sql).get(...bind(params));
}

export function all(db: Database, sql: string, ...params: (SQLInputValue | undefined)[]) {
  return db.prepare(sql).all(...bind(params));
}

export function transaction<T>(db: Database, execute: () => T): T {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT tavern_transaction' : 'BEGIN IMMEDIATE');
  try {
    const result = execute();
    db.exec(nested ? 'RELEASE tavern_transaction' : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(nested ? 'ROLLBACK TO tavern_transaction; RELEASE tavern_transaction' : 'ROLLBACK');
    throw error;
  }
}
