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
    // Temp tables in memory (bounded by this process's ulimit -d), not on the
    // server's small disk. SQLite's own hard_heap_limit is a no-op in
    // better-sqlite3 (built without memstatus), hence the OS limit.
    db.pragma('temp_store = MEMORY')
    const stmt = db.prepare(msg.sql)
    if (!stmt.reader) throw new Error('only read-only SELECT statements are allowed')
    stmt.raw(true)
    const columns = stmt.columns().map(c => c.name)
    const rows = []
    let truncated = false
    let size = 0
    const cell = v => {
      if (typeof v === 'bigint') return Number(v)
      if (Buffer.isBuffer(v)) return `<${v.length} bytes>`
      if (typeof v === 'string' && v.length > msg.maxCellChars) {
        truncated = true
        return `${v.slice(0, msg.maxCellChars)}…[cut, ${v.length} chars]`
      }
      return v
    }
    for (const row of stmt.iterate(...(msg.params || []))) {
      if (rows.length >= msg.maxRows) { truncated = true; break }
      const out = row.map(cell)
      size += out.reduce((n, v) => n + (typeof v === 'string' ? v.length : 16), 0)
      if (size > msg.maxResultChars) { truncated = true; break }
      rows.push(out)
    }
    process.send({ ok: true, result: { columns, rows, rowCount: rows.length, truncated } }, () => process.exit(0))
  } catch (err) {
    process.send({ ok: false, error: err && err.message ? err.message : String(err) }, () => process.exit(0))
  } finally {
    if (db) try { db.close() } catch { /* exiting */ }
  }
})
