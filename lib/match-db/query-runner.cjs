// Child process for MatchDbReader.query (lib/match-db/query.ts). better-sqlite3
// cannot interrupt a running statement, so each ad-hoc query runs here and the
// parent kills this process when it runs past the time limit.
// Plain CommonJS so it starts with bare `node`, no TypeScript step.
// Never write to stdout: the MCP server's stdout is its protocol stream.
const Database = require('better-sqlite3')

process.once('message', msg => {
  let db
  try {
    db = new Database(msg.file, { readonly: true, fileMustExist: true })
    db.pragma('query_only = ON')
    const stmt = db.prepare(msg.sql)
    if (!stmt.reader) throw new Error('only read-only SELECT statements are allowed')
    stmt.raw(true)
    const columns = stmt.columns().map(c => c.name)
    const rows = []
    let truncated = false
    for (const row of stmt.iterate(...(msg.params || []))) {
      if (rows.length >= msg.maxRows) { truncated = true; break }
      rows.push(row.map(v => (typeof v === 'bigint' ? Number(v) : Buffer.isBuffer(v) ? `<${v.length} bytes>` : v)))
    }
    process.send({ ok: true, result: { columns, rows, rowCount: rows.length, truncated } }, () => process.exit(0))
  } catch (err) {
    process.send({ ok: false, error: err && err.message ? err.message : String(err) }, () => process.exit(0))
  } finally {
    if (db) try { db.close() } catch { /* exiting */ }
  }
})
