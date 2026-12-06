import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { LuunaRun, LuunaSnapshot } from '../types'

type Engine = EngineInterface

const PANE = 'luuna-runs'
const ACTIVE = new Set([
  'queued',
  'running',
  'approved',
  'implementing',
  'validating',
  'reviewing',
  'exploring',
  'repairing',
  'publishing',
])
const POLL_MS = 15_000
const MAP_MS = 300_000

const EMPTY: LuunaSnapshot = {
  isInstalled: false,
  health: 'not read yet',
  isHealthy: false,
  build: '',
  projects: [],
  checkouts: {},
  active: [],
  recent: [],
  baselinesHere: [],
  readAt: '',
}

// Bump the tag when LuunaSnapshot's fields change: a reload keeps old values.
const snapshot = atom({ plugin: 'luuna', key: 'snapshot' } as const, EMPTY, {
  shape: 'snapshot-1',
})

let cwd = ''
let lastMapAt = 0
let lastStatus: string | undefined

async function lu(
  $: Engine,
  args: string[],
  timeoutMs = 20_000,
): Promise<{ ok: boolean; out: string }> {
  try {
    const ran = await $.process.run(['lu', ...args], { cwd, timeoutMs })
    return { ok: ran.exitCode === 0, out: ran.stdout || ran.stderr }
  } catch (error) {
    return { ok: false, out: String(error) }
  }
}

function parse<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}

function isInside(folder: string, root: string): boolean {
  return folder === root || folder.startsWith(root.endsWith('/') ? root : `${root}/`)
}

type RawRun = {
  id: string
  project_id: string
  state: string
  updated_at?: string
  created_at?: string
  metadata?: Record<string, unknown>
}

function toRun(raw: RawRun): LuunaRun {
  const meta = raw.metadata ?? {}
  const kind = String(meta.kind ?? 'run')
  const bare = raw.id.replace(/^(workflow|scouting|exploration)-/, '')
  const label =
    kind === 'workflow'
      ? `plan ${String(meta.plan_id ?? '').replace(/^plan-ticket-(adopted-)?/, '').slice(0, 8)}`
      : kind === 'baseline'
        ? `baseline ${String(meta.repository_id ?? '')}`
        : kind
  return {
    id: raw.id,
    short: bare.slice(0, 8),
    project: raw.project_id,
    kind,
    state: raw.state,
    label,
    updatedAt: raw.updated_at ?? raw.created_at ?? '',
  }
}

async function refresh($: Engine): Promise<LuunaSnapshot> {
  const previous = await read($, snapshot)
  const health = await lu($, ['health'], 10_000)
  if (!health.ok && /not found|ENOENT|No such file/i.test(health.out)) {
    const next = { ...EMPTY, health: '`lu` is not installed', readAt: new Date().toISOString() }
    await update($, snapshot, () => next)
    return next
  }
  const isHealthy = health.ok && /runtime ok/.test(health.out)
  const build = (health.out.match(/build (sha256:[0-9a-f]{8})/) ?? [])[1] ?? ''

  let checkouts = previous.checkouts
  if (isHealthy && (Date.now() - lastMapAt > MAP_MS || Object.keys(checkouts).length === 0)) {
    const listed = parse<{ id: string }[]>((await lu($, ['projects', '--json'])).out) ?? []
    const map: Record<string, string[]> = {}
    for (const project of listed) {
      const shown = parse<{ repositories?: { local_path: string }[] }>(
        (await lu($, ['project', project.id, '--json'])).out,
      )
      map[project.id] = (shown?.repositories ?? []).map(r => r.local_path)
    }
    checkouts = map
    lastMapAt = Date.now()
  }
  const projects = Object.entries(checkouts)
    .filter(([, roots]) => roots.some(root => isInside(cwd, root)))
    .map(([id]) => id)

  let active: LuunaRun[] = []
  let recent: LuunaRun[] = []
  let baselinesHere: string[] = []
  if (isHealthy) {
    const raw = parse<RawRun[]>((await lu($, ['run', 'list', '--json'])).out) ?? []
    const runs = raw.map(toRun)
    active = runs.filter(run => ACTIVE.has(run.state))
    recent = runs.filter(run => !ACTIVE.has(run.state)).slice(0, 8)
    baselinesHere = active
      .filter(run => run.kind === 'baseline' && projects.includes(run.project))
      .map(run => run.short)
  }

  const next: LuunaSnapshot = {
    isInstalled: true,
    health: health.out.split('\n')[0]?.trim() || 'no answer',
    isHealthy,
    build,
    projects,
    checkouts,
    active,
    recent,
    baselinesHere,
    readAt: new Date().toISOString(),
  }
  await update($, snapshot, () => next)

  const status = !isHealthy
    ? 'luuna: runtime down'
    : `luuna ${build.slice(7, 13)} · ${active.length} active${baselinesHere.length ? ' · baseline here' : ''}`
  if (status !== lastStatus) {
    $.ui.status(status)
    lastStatus = status
  }
  return next
}

function describe(s: LuunaSnapshot): string {
  if (!s.isInstalled) return 'Luuna: `lu` is not installed on this machine.'
  if (!s.isHealthy) return `Luuna runtime is not answering (${s.health}). Start it with \`just lu-start\`.`
  const lines = [
    `Luuna runtime: ok, build ${s.build}.`,
    s.projects.length
      ? `This folder is the registered Luuna project ${s.projects.join(', ')}.`
      : 'This folder is not a registered Luuna project.',
    `Active runs (${s.active.length}): ${s.active.map(r => `${r.short} ${r.kind} ${r.state} [${r.project}]`).join('; ') || 'none'}.`,
  ]
  if (s.baselinesHere.length)
    lines.push(
      `A baseline (${s.baselinesHere.join(', ')}) is running in this checkout: do not edit, commit, switch branches or rebuild here until it settles, or it fails as "checkout changed during the baseline".`,
    )
  return lines.join('\n')
}

/** The checkouts of the projects this session's folder belongs to. */
function checkoutsHere(s: LuunaSnapshot): string[] {
  return s.projects.flatMap(project => s.checkouts[project] ?? [])
}

/** Whether an absolute path lies in (or contains) one of this session's checkouts. */
function touchesCheckout(path: string, s: LuunaSnapshot): boolean {
  return checkoutsHere(s).some(root => isInside(path, root) || isInside(root, path))
}

/**
 * Whether a shell command clearly works in another folder: it starts with
 * `cd <absolute path>` or uses `git -C <absolute path>` outside the checkouts.
 */
function worksElsewhere(command: string, s: LuunaSnapshot): boolean {
  const target =
    command.match(/^\s*cd\s+("?)(\/[^"\s;&|]+)\1/)?.[2] ??
    command.match(/\bgit\s+-C\s+("?)(\/[^"\s;&|]+)\1/)?.[2]
  return target !== undefined && !touchesCheckout(target, s)
}

const STATUS_TOOL = 'mcp__luuna__status'
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const MUTATING_GIT = /\bgit\s+(checkout|switch|commit|reset|stash|rebase|merge|pull|cherry-pick)\b|\b(launch\.py build|lu-restart|lu-build)\b/

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    cwd = await $.session.cwd()
    await $.command.register({
      name: 'luuna',
      description: 'Open the Luuna runtime pane (runs, health, baselines); /luuna refresh re-reads it',
    })
    await $.tool.register({
      name: 'status',
      description:
        'Read the Luuna runtime: health and build, which registered Luuna project this folder is, active runs (scouting, baselines, hands-off workflows) and recent finished ones, and whether a baseline is running in this checkout. Call it before driving tickets through the runtime or editing a Luuna checkout.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    const first = await refresh($)
    if (first.isHealthy && first.projects.length) void $.ui.open({ id: PANE, title: 'Luuna' })
    $.clock.every(POLL_MS, () => {
      void refresh($)
    })
    return next(e)
  })

  on('command.run', { command: 'luuna' }, async ($, e) => {
    const s = await refresh($)
    await $.ui.open({ id: PANE, title: 'Luuna' })
    return { text: e.args.trim() === 'refresh' ? describe(s) : 'Luuna pane opened.' }
  })

  on('tool.run', { tool: STATUS_TOOL }, async $ => {
    const s = await refresh($)
    return { result: describe(s) }
  })

  // Learned the hard way (luuna-3cad): a baseline running in the checkout fails
  // if anything there changes. Refuse edits and branch/commit moves until it settles.
  on('tool.call', async ($, e, next) => {
    const s = await read($, snapshot)
    if (s.baselinesHere.length) {
      const file = String(
        (e as { file_path?: string; notebook_path?: string }).file_path ??
          (e as { notebook_path?: string }).notebook_path ??
          '',
      )
      if (EDITS.has(e.tool) && (!file.startsWith('/') || touchesCheckout(file, s)))
        return {
          deny: `luuna: baseline ${s.baselinesHere.join(', ')} is running in this checkout; an edit now fails it ("checkout changed during the baseline"). Wait for it (lu run show ${s.baselinesHere[0]}).`,
        }
      const command = String((e as { command?: string }).command ?? '')
      if (e.tool === 'Bash' && MUTATING_GIT.test(command) && !worksElsewhere(command, s))
        return {
          deny: `luuna: baseline ${s.baselinesHere.join(', ')} is running in this checkout; git moves and rebuilds now fail it. Wait for it (lu run show ${s.baselinesHere[0]}).`,
        }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const s = await read($, snapshot)
    if (!s.isInstalled || !s.projects.length) return composed
    return {
      sections: [
        ...composed.sections,
        { id: 'luuna:runtime', text: describe(s), scope: 'session' as const },
      ],
    }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const s = await read($, snapshot)
    const width = Math.max(30, e.props.bodyColumns ?? e.viewport?.columns ?? 60)
    const room = Math.max(4, (e.viewport?.rows ?? 30) - 10)
    const row = (r: LuunaRun) =>
      `${r.short} ${r.state.padEnd(12)} ${r.kind === 'workflow' ? r.label : r.kind} · ${r.project}`.slice(0, width)

    return (
      <Box flexDirection="column">
        <Text bold color={s.isHealthy ? 'green' : 'red'}>
          {s.isHealthy ? `runtime ok · ${s.build.slice(0, 15)}` : `runtime: ${s.health}`}
        </Text>
        <Text dimColor>
          {s.projects.length ? `project ${s.projects.join(', ')}` : 'folder is not a Luuna project'}
        </Text>
        {s.baselinesHere.length > 0 && (
          <Text color="yellow">baseline {s.baselinesHere.join(', ')} running here: hands off the checkout</Text>
        )}
        <Text bold>{`Active (${s.active.length})`}</Text>
        {s.active.length === 0 && <Text dimColor>nothing running</Text>}
        {s.active.slice(0, room).map(r => (
          <Text>{row(r)}</Text>
        ))}
        <Text bold>Recent</Text>
        {s.recent.slice(0, Math.max(2, room - s.active.length)).map(r => (
          <Text dimColor={r.state !== 'failed'} color={r.state === 'failed' ? 'red' : undefined}>
            {row(r)}
          </Text>
        ))}
        <Text dimColor>{s.readAt ? `read ${s.readAt.slice(11, 19)} · /luuna refresh` : ''}</Text>
      </Box>
    )
  })
}
