import cluster from 'node:cluster'
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { Elysia } from 'elysia'
import { bench } from './bench.ts'
import { ParseError } from './parse.ts'
import { probe } from './probe.ts'

/** CPU limit visible to this container: cgroup v2 `cpu.max`, forked by WEB_CONCURRENCY. */
function cpuLimit() {
  if (process.env.WEB_CONCURRENCY) return Number(process.env.WEB_CONCURRENCY)
  try {
    const [quota, period] = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/)
    if (quota !== 'max') return Math.max(1, Math.ceil(Number(quota) / Number(period)))
  } catch {}
  return availableParallelism()
}

// ponytail: one worker per CPU limit, all sharing the port via Bun's reusePort.
// WEB_CONCURRENCY=1 restores the single-event-loop behaviour.
const workers = cpuLimit()
if (process.env.DATABASE_MAX_POOL_SIZE && workers > 1) {
  process.env.DATABASE_MAX_POOL_SIZE = String(
    Math.max(1, Math.ceil(Number(process.env.DATABASE_MAX_POOL_SIZE) / workers)),
  )
}

if (cluster.isPrimary && workers > 1) {
  console.log(`[cluster] forking ${workers} workers (cpu limit ${workers})`)
  for (let i = 0; i < workers; i++) cluster.fork()
} else {
  const app = new Elysia()
    .onError({ as: 'global' }, ({ error, set }) => {
      if (error instanceof ParseError) {
        set.status = 400
        return error.message
      }
    })
    .use(probe)
    .use(bench)
    .listen({
      port: Number(process.env.PORT ?? 3000),
      hostname: '0.0.0.0',
      reusePort: true,
    })

  process.on('SIGTERM', async () => {
    await app.stop()
    process.exit(0)
  })
}
