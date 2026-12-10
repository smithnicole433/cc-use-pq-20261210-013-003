import { DatabaseSync } from 'node:sqlite';
import { digest,execute,initial } from './actions.js';
import { requestId,requireWhen } from './rules.js';

function canonical(data) {
  if (Array.isArray(data)) return data.map(canonical);
  if (!data || typeof data !== 'object') return data;
  return Object.fromEntries(Object.keys(data).sort().map(key => [key,canonical(data[key])]));
}

export function openLedger(path) {
  const db=new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2500;
    CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts (operation TEXT PRIMARY KEY, signature TEXT NOT NULL, result TEXT NOT NULL);
  `);
  db.prepare('INSERT OR IGNORE INTO ledger VALUES (1,?)').run(JSON.stringify(initial()));
  const read=db.prepare('SELECT body FROM ledger WHERE id=1');
  const write=db.prepare('UPDATE ledger SET body=? WHERE id=1');
  const locate=db.prepare('SELECT signature,result FROM receipts WHERE operation=?');
  const store=db.prepare('INSERT INTO receipts VALUES (?,?,?)');
  const current=() => JSON.parse(read.get().body);
  return {
    current,
    accept(key,body) {
      requestId(key);
      const signature=digest(JSON.stringify(canonical(body)));
      db.exec('BEGIN IMMEDIATE');
      try {
        const original=locate.get(key);
        if (original) {
          requireWhen(signature === original.signature,'reuse','办理编号已被用于另一笔提交',409);
          db.exec('COMMIT');
          return { same:true, receipt:JSON.parse(original.result) };
        }
        const result=execute(current(),body);
        write.run(JSON.stringify(result.state));
        store.run(key,signature,JSON.stringify(result.receipt));
        db.exec('COMMIT');
        return { same:false,receipt:result.receipt };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close:() => db.close(),
  };
}
