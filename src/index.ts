import cluster from 'node:cluster'
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { Elysia } from 'elysia'
import { bench } from './bench.ts'
import { ParseError } from './parse.ts'
import { probe } from './probe.ts'
import { wsBench } from './ws.ts'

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
    .use(wsBench)

  // ponytail: Elysia 1.4.32 AOT compose reads `app.router.static.http` while
  // .ws() registers into `app.router.static[path]` directly — WS routes vanish
  // from the compiled handler (upgrade never completes). Serve compose a proxy
  // that hides the `http` self-reference from its own Object.entries loop.
  // Drop when elysia fixes the static-router shape.
  const staticRouter = app.router.static as Record<string, unknown>
  const staticProxy = new Proxy(staticRouter, {
    get(target, prop) {
      if (prop === 'http') return target
      return target[prop as string]
    },
  })
  ;(app.router as unknown as { static: unknown }).static = staticProxy

  app.listen({
      port: Number(process.env.PORT ?? 3000),
      hostname: '0.0.0.0',
      reusePort: true,
    })

  process.on('SIGTERM', async () => {
    await app.stop()
    process.exit(0)
  })
}
