import { Pool } from 'pg'
import { Elysia } from 'elysia'

const pool = new Pool({
  host: process.env.DATABASE_HOST,
  port: Number(process.env.DATABASE_PORT),
  user: process.env.DATABASE_USER,
  password: process.env.DATABASE_PASSWORD,
  database: process.env.DATABASE_NAME,
  min: Number(process.env.DATABASE_MIN_POOL_SIZE),
  max: Number(process.env.DATABASE_MAX_POOL_SIZE),
})

// Elysia 1.4 built-in .ws() — native Bun WebSocket, no plugin. The
// @elysiajs/websocket package targets the pre-1.4 plugin architecture and
// never completes upgrades on 1.4.32, so it is not used here.
export const wsBench = new Elysia({ name: 'ws-bench' }).ws('/bench/ws', {
  message: async (ws, message) => {
    try {
      // Elysia's message parser auto-JSON.parses strings starting with '{',
      // so `message` arrives as an object here; handle both shapes.
      const parsed = typeof message === 'string' ? JSON.parse(message) : (message as Record<string, unknown>)
      if (parsed?.event === 'insert' && typeof parsed.data?.randomNumber === 'number') {
        const result = await pool.query(
          'INSERT INTO world (random_number) VALUES ($1) RETURNING id, random_number AS "randomNumber"',
          [parsed.data.randomNumber],
        )
        ws.send(JSON.stringify({ event: 'inserted', data: result.rows[0] }))
      }
    } catch {
      // malformed frame: drop
    }
  },
})
