import type { Database } from './connection.js';

/** Keep repositories and routes attached to the currently installed database. */
export function liveDatabase(initial: Database) {
  let current = initial;
  const connection = new Proxy(initial, {
    get(_initial, property) {
      const value: unknown = Reflect.get(current, property, current);
      return typeof value === 'function' ? value.bind(current) : value;
    },
  });
  return { connection, current: () => current, install: (next: Database) => { current = next; } };
}
export type LiveDatabase = ReturnType<typeof liveDatabase>;
