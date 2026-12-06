import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { LuunaCheckout, LuunaGroup, LuunaRun, LuunaSnapshot } from '../types'

type Engine = EngineInterface

// ---------------------------------------------------------------- settings --

const PANE = 'luuna-runs'
/** Poll period while this session sits in a registered Luuna checkout. */
const POLL_MS = 15_000
/** How often projects, checkouts and ticket titles are re-read. */
const MAP_MS = 300_000
/** Before the guard judges, a snapshot older than this is read again. */
const GUARD_FRESH_MS = 5_000
/** Each failed read doubles the wait before the next, up to this. */
const MAX_BACKOFF_MS = 120_000
/** How many finished runs the pane and the status tool keep. */
const DONE_KEPT = 8

// The runtime's RunState (crates/luuna-domain), by what it asks of a person.
const GROUP: Record<string, LuunaGroup> = {
  queued: 'running',
  running: 'running',
  exploring: 'running',
  implementing: 'running',
  validating: 'running',
  reviewing: 'running',
  discovered: 'running',
  approved: 'queued',
  plan_ready: 'needs-you',
  testing_blocked: 'needs-you',
  paused: 'needs-you',
  reviewed: 'needs-you',
  failed: 'needs-you',
  interrupted: 'needs-you',
  completed: 'done',
  cancelled: 'done',
}
/** A failed or interrupted run stops asking for a person after a day. */
const NEEDS_YOU_FOR_MS = 86_400_000

const EMPTY: LuunaSnapshot = {
  isInstalled: true,
  isHealthy: false,
  problem: 'not read yet',
  build: '',
  checkouts: [],
  runs: [],
  baselines: [],
  readAt: 0,
}

// Bump the tag when LuunaSnapshot's fields change: a reload keeps old values.
const snapshot = atom({ plugin: 'luuna', key: 'snapshot' } as const, EMPTY, {
  shape: 'snapshot-3',
})

// ------------------------------------------------- module state (per load) --

let timer: { cancel: () => void } | undefined
let inflight: Promise<LuunaSnapshot> | undefined
let failures = 0
let skipUntil = 0
let mapReadAt = 0
let titles: Record<string, string> = {}
/** Pull requests seen per run id; '' while a workflow has none yet. */
const prs: Record<string, { url: string; at: number }> = {}
/** Session folders this load has seen, so polling knows whether it matters. */
const sessionDirs = new Set<string>()

// ------------------------------------------------------------------ helpers --

async function lu(
  $: Engine,
  args: string[],
  cwd: string,
  timeoutMs = 15_000,
): Promise<{ ok: boolean; out: string; missing: boolean }> {
  try {
    const ran = await $.process.run(['lu', ...args], { cwd, timeoutMs })
    return { ok: ran.exitCode === 0, out: ran.stdout || ran.stderr, missing: false }
  } catch (error) {
    const text = String(error)
    // run() rejects when the command cannot start, or is still running at the timeout.
    return { ok: false, out: text, missing: !/time|still running|killed/i.test(text) }
  }
}

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(v => v !== null && typeof v === 'object') : []
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function isInside(path: string, root: string): boolean {
  if (!root) return false
  const base = root.endsWith('/') ? root.slice(0, -1) : root
  return path === base || path.startsWith(`${base}/`)
}

/** The checkouts that hold a folder. */
function checkoutsOf(dir: string, s: LuunaSnapshot): LuunaCheckout[] {
  return s.checkouts.filter(c => isInside(dir, c.path))
}

/** The active baselines running in the checkout that holds a folder. */
function baselinesIn(dir: string, s: LuunaSnapshot): LuunaRun[] {
  const here = checkoutsOf(dir, s)
  return s.baselines.filter(b =>
    here.some(c => c.project === b.project && (!b.repository || b.repository === c.repository)),
  )
}

function shortOf(id: string): string {
  return id.replace(/^(workflow|scouting|exploration|baseline)-/, '').slice(0, 8)
}

function toRun(raw: Record<string, unknown>, now: number): LuunaRun | undefined {
  const id = str(raw.id)
  if (!id) return undefined
  const meta = (raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {}) as Record<string, unknown>
  const kind = str(meta.kind) || 'run'
  const state = str(raw.state) || 'unknown'
  const updatedAt = str(raw.updated_at) || str(raw.created_at)
  let group: LuunaGroup = GROUP[state] ?? 'done'
  if ((state === 'failed' || state === 'interrupted') && now - Date.parse(updatedAt || '0') > NEEDS_YOU_FOR_MS)
    group = 'done'
  // A scouting or exploration session that completed is done, not waiting.
  if (kind !== 'workflow' && state === 'reviewed') group = 'done'
  const ticket = str(meta.ticket_id)
  const title =
    titles[ticket] ??
    (kind === 'baseline'
      ? `baseline ${str(meta.repository_id)}`
      : kind === 'workflow'
        ? `plan ${shortOf(str(meta.plan_id).replace(/^plan-ticket-(adopted-)?/, ''))}`
        : kind)
  return {
    id,
    short: shortOf(id),
    project: str(raw.project_id),
    kind,
    state,
    group,
    title,
    pr: prs[id]?.url ?? '',
    ticket,
    repository: str(meta.repository_id),
    updatedAt,
  }
}

// ------------------------------------------------------------------ reading --

async function readMap($: Engine, dir: string, previous: LuunaSnapshot): Promise<LuunaCheckout[]> {
  const projects = list(json((await lu($, ['projects', '--json'], dir)).out))
  const shown = await Promise.all(
    projects.map(async p => {
      const id = str(p.id)
      const [project, tickets] = await Promise.all([
        lu($, ['project', id, '--json'], dir),
        lu($, ['tickets', 'list', id, '--json'], dir, 20_000),
      ])
      for (const t of list(json(tickets.out))) if (str(t.id)) titles[str(t.id)] = str(t.title)
      const repos = list((json(project.out) as { repositories?: unknown } | undefined)?.repositories)
      // A project whose read failed keeps the checkouts it had, so the guard holds.
      if (!project.ok || repos.length === 0) return previous.checkouts.filter(c => c.project === id)
      return repos.map(r => ({ project: id, repository: str(r.repository_id), path: str(r.local_path) }))
    }),
  )
  return shown.flat().filter(c => c.path)
}

async function readPrs($: Engine, dir: string, runs: LuunaRun[], now: number): Promise<void> {
  const wanted = runs
    .filter(r => r.kind === 'workflow' && (r.state === 'reviewed' || r.state === 'completed'))
    .filter(r => !prs[r.id]?.url && now - (prs[r.id]?.at ?? 0) > 60_000)
    .slice(0, 4)
  await Promise.all(
    wanted.map(async r => {
      const record = json((await lu($, ['publication', r.id, '--json'], dir)).out) as
        | { repositories?: Record<string, { pull_request?: { url?: unknown } }> }
        | undefined
      const url = Object.values(record?.repositories ?? {})
        .map(repo => str(repo?.pull_request?.url))
        .find(Boolean)
      prs[r.id] = { url: url ?? '', at: now }
      if (url) r.pr = url
    }),
  )
}

async function readAll($: Engine, dir: string): Promise<LuunaSnapshot> {
  const previous = await read($, snapshot)
  const now = Date.now()
  const health = await lu($, ['health', '--json'], dir, 8_000)
  if (health.missing) {
    return { ...EMPTY, isInstalled: false, problem: '`lu` is not installed or not on PATH', readAt: now }
  }
  const h = json(health.out) as { status?: unknown; build_identity?: unknown } | undefined
  if (!health.ok || h?.status !== 'ok') {
    // Keep what was known, above all the active baselines: a hiccup must not lift the guard.
    return {
      ...previous,
      isInstalled: true,
      isHealthy: false,
      problem: (health.out.split('\n')[0] ?? '').slice(0, 160) || 'the runtime did not answer',
      readAt: now,
    }
  }
  let checkouts = previous.checkouts
  if (now - mapReadAt > MAP_MS || checkouts.length === 0) {
    checkouts = await readMap($, dir, previous)
    mapReadAt = now
  }
  const runList = await lu($, ['run', 'list', '--json'], dir)
  const parsed = json(runList.out)
  if (!Array.isArray(parsed)) {
    return { ...previous, checkouts, isHealthy: true, build: str(h.build_identity), problem: 'run list unreadable', readAt: now }
  }
  const runs = list(parsed)
    .map(r => toRun(r, now))
    .filter((r): r is LuunaRun => r !== undefined)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
  await readPrs($, dir, runs, now)
  const baselines = runs.filter(r => r.kind === 'baseline' && r.group === 'running')
  return { isInstalled: true, isHealthy: true, problem: '', build: str(h.build_identity), checkouts, runs, baselines, readAt: now }
}

/** One read at a time; failures back off. */
function refresh($: Engine, dir: string, force = false): Promise<LuunaSnapshot> {
  if (inflight) return inflight
  if (!force && Date.now() < skipUntil) return read($, snapshot)
  inflight = (async () => {
    try {
      const next = await readAll($, dir)
      failures = next.isHealthy || !next.isInstalled ? 0 : failures + 1
      skipUntil = failures ? Date.now() + Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** failures) : 0
      await update($, snapshot, () => next)
      return next
    } finally {
      inflight = undefined
    }
  })()
  return inflight
}

/** Whether any session this load serves sits in a registered checkout. */
function anySessionInProject(s: LuunaSnapshot): boolean {
  for (const dir of sessionDirs) if (checkoutsOf(dir, s).length) return true
  return false
}

function startPolling($: Engine, dir: string): void {
  timer?.cancel()
  let tick = 0
  timer = $.clock.every(POLL_MS, () => {
    tick += 1
    read($, snapshot)
      .then(s => {
        // Outside Luuna projects, only look again now and then, in case one is registered.
        if (anySessionInProject(s) || tick % (MAP_MS / POLL_MS) === 0) return refresh($, dir)
        return undefined
      })
      .catch(() => undefined)
  })
}

// ------------------------------------------------------------------ text --

const GROUP_ORDER: LuunaGroup[] = ['needs-you', 'running', 'queued', 'done']
const GROUP_LABEL: Record<LuunaGroup, string> = {
  'needs-you': 'Needs you',
  running: 'Running',
  queued: 'Queued (approved, waiting for a writer slot)',
  done: 'Recently finished',
}
const NEXT_STEP: Record<string, string> = {
  plan_ready: 'read the plan, then lu approve-policy or lu plan approve --hands-off',
  testing_blocked: 'the repository needs a testing setup first',
  paused: 'resume or cancel it',
  reviewed: 'publish it (lu publish) or reconcile a failed publication',
  failed: 'read lu run audit, then repair or re-plan',
  interrupted: 'read lu run audit, then repair or re-plan',
}

function grouped(s: LuunaSnapshot): Record<LuunaGroup, LuunaRun[]> {
  const out: Record<LuunaGroup, LuunaRun[]> = { 'needs-you': [], running: [], queued: [], done: [] }
  // Runs are newest first: only a ticket's newest run can ask for a person; an
  // older one was superseded by a later plan or run of the same ticket.
  const newest = new Set<string>()
  for (const r of s.runs) {
    let group = r.group
    // A reviewed workflow that already opened its pull request waits on nobody.
    if (group === 'needs-you' && r.state === 'reviewed' && r.pr) group = 'done'
    if (r.ticket && r.kind === 'workflow') {
      if (newest.has(r.ticket) && (group === 'needs-you' || group === 'queued')) group = 'done'
      newest.add(r.ticket)
    }
    out[group].push(r)
  }
  out.done = out.done.slice(0, DONE_KEPT)
  return out
}

function describe(s: LuunaSnapshot, dir: string): string {
  if (!s.isInstalled) return 'Luuna: `lu` is not installed or not on PATH, so the runtime cannot be read.'
  if (!s.isHealthy && !s.readAt) return 'Luuna: the runtime has not been read yet.'
  const here = checkoutsOf(dir, s)
  const lines: string[] = []
  lines.push(
    s.isHealthy
      ? `Luuna runtime: ok, build ${s.build.slice(0, 15)}.`
      : `Luuna runtime: not answering (${s.problem}). Start it (for example \`lu health\` starts it through the launcher) and check \`lu doctor\`.`,
  )
  lines.push(
    here.length
      ? `This folder is the registered Luuna project ${[...new Set(here.map(c => c.project))].join(', ')}.`
      : 'This folder is not in a registered Luuna checkout.',
  )
  const b = baselinesIn(dir, s)
  if (b.length)
    lines.push(
      `A baseline (${b.map(r => r.short).join(', ')}) is running in this checkout: do not edit, commit, switch branches, stash or restart the runtime until it settles, or it fails as "checkout changed during the baseline".`,
    )
  const g = grouped(s)
  for (const key of GROUP_ORDER) {
    const runs = g[key]
    if (!runs.length) continue
    lines.push(`${GROUP_LABEL[key]} (${runs.length}):`)
    for (const r of runs)
      lines.push(
        `- ${r.short} ${r.kind} ${r.state} [${r.project}] ${r.title}${r.pr ? ` — ${r.pr}` : ''}${key === 'needs-you' && NEXT_STEP[r.state] ? ` → ${NEXT_STEP[r.state]}` : ''}`,
      )
  }
  if (!s.isHealthy && s.readAt) lines.push('(Runs above are from the last successful read.)')
  return lines.join('\n')
}

function statusLine(s: LuunaSnapshot, dir: string): string | undefined {
  if (!checkoutsOf(dir, s).length) return undefined
  if (!s.isInstalled) return undefined
  if (!s.isHealthy) return `luuna: runtime not answering`
  const g = grouped(s)
  const parts = [`luuna ${s.build.replace(/^sha256:/, '').slice(0, 8)}`, `${g.running.length} running`]
  if (g.queued.length) parts.push(`${g.queued.length} queued`)
  if (g['needs-you'].length) parts.push(`${g['needs-you'].length} need you`)
  if (baselinesIn(dir, s).length) parts.push('baseline here')
  return parts.join(' · ')
}

// ------------------------------------------------------------------ guard --

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** Commands that change tracked files, HEAD or the runtime the baseline runs under. */
const MUTATING =
  /^(git\s+(add|commit|checkout|switch|reset|stash|rebase|merge|pull|cherry-pick|restore|clean|rm|mv|apply|am|revert|tag|worktree\s+(add|remove|move)|branch\s+-[dDfmM])\b|lu\s+(tickets|memory|prompts)\s+sync\b|sed\s+(-[a-zA-Z]*i|--in-place)|perl\s+-[a-zA-Z]*i|rm\b|mv\b|cp\b|npm\s+(install|i|ci|update|uninstall)\b|cargo\s+(update|add|remove|fmt(?!.*--check))\b|just\s+lu-(restart|stop|build)\b|python3?\s+\S*launch\.py\s+(build|restart|stop)\b|lu\s+shutdown\b)/

/** Quoted text never counts as a command (a ticket description that says "git reset"). */
function stripQuotes(command: string): string {
  return command.replace(/'[^']*'/g, "''").replace(/"(?:\\.|[^"\\])*"/g, '""')
}

function resolve(dir: string, target: string): string {
  if (target.startsWith('/')) return target
  if (target === '~' || target.startsWith('~/')) return ''
  const parts = dir.split('/').filter(Boolean)
  for (const piece of target.split('/')) {
    if (piece === '..') parts.pop()
    else if (piece && piece !== '.') parts.push(piece)
  }
  return `/${parts.join('/')}`
}

/**
 * The first segment of a shell command that would change a checkout where a
 * baseline runs, following `cd`/`pushd` and `git -C` along the chain; undefined
 * when none does. A segment whose folder cannot be told counts as here.
 */
function blockingSegment(command: string, cwd: string, isGuarded: (dir: string) => boolean): string | undefined {
  let dir = cwd
  for (const raw of stripQuotes(command).split(/&&|\|\||;|\||\n|\(|\)/)) {
    const segment = raw.trim().replace(/^(sudo|env\s+\S+=\S+|command)\s+/, '')
    if (!segment) continue
    const cd = segment.match(/^(cd|pushd)\s+(\S+)/)
    if (cd) {
      dir = resolve(dir, cd[2] ?? '') || dir
      continue
    }
    if (/^cd\s*$/.test(segment)) {
      dir = ''
      continue
    }
    const gitC = segment.match(/^git\s+-C\s+(\S+)\s+(.*)$/)
    const where = gitC ? resolve(dir, gitC[1] ?? '') : dir
    const what = gitC ? `git ${gitC[2] ?? ''}` : segment
    const writesFile = /(^|[^0-9&<>])>>?\s*(?!&|\/dev\/null)(\S+)/.exec(what)
    if (writesFile) {
      const target = resolve(where, writesFile[2] ?? '')
      if (!target || isGuarded(target)) return segment
    }
    if (MUTATING.test(what) && (!where || isGuarded(where))) return segment
  }
  return undefined
}

/** Paths a background job owns: Claude Code worktrees inside the checkout are not the checkout. */
function isWorktree(path: string, s: LuunaSnapshot): boolean {
  return s.checkouts.some(c => isInside(path, `${c.path}/.claude/worktrees`))
}

// ------------------------------------------------------------------ hooks --

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const dir = await $.session.cwd()
    sessionDirs.add(dir)
    await $.command.register({
      name: 'luuna',
      description: 'Open the Luuna runtime pane; /luuna status prints what is running and what needs you',
    })
    await $.tool.register({
      name: 'status',
      description:
        'Read the Luuna runtime (lu): health and build, which registered Luuna project this folder is, what needs a person (plans to approve, failed or stopped runs), what is running or queued, recent pull requests, and whether a baseline is running in this checkout. Call it before driving tickets through the runtime, before editing a Luuna checkout, and to report progress.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    try {
      startPolling($, dir)
    } catch {
      // No timer: the pane, the tool and the guard still read on demand.
    }
    // In the background: a slow or missing runtime must never hold up the session.
    refresh($, dir, true)
      .then(s => (s.isHealthy && checkoutsOf(dir, s).length ? $.ui.open({ id: PANE, title: 'Luuna' }) : undefined))
      .catch(() => undefined)
    return started
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'luuna' }, async ($, e) => {
    const dir = await $.session.cwd()
    sessionDirs.add(dir)
    const s = await refresh($, dir, true)
    const arg = e.args.trim()
    if (arg === 'status' || arg === 'refresh') return { text: describe(s, dir) }
    await $.ui.open({ id: PANE, title: 'Luuna' })
    return { text: 'Luuna pane opened. /luuna status prints the same as text.' }
  }).catch(() => ({ text: 'luuna: could not read the runtime; try `lu health`.' }))

  on('tool.run', { tool: 'mcp__luuna__status' }, async $ => {
    const dir = await $.session.cwd()
    sessionDirs.add(dir)
    const s = await refresh($, dir, true)
    return { result: describe(s, dir) }
  }).catch(() => ({ result: 'luuna: could not read the runtime; run `lu health` and `lu doctor` to see why.' }))

  // A baseline that runs in the checkout fails if anything there changes
  // (Luuna ticket luuna-3cad). Refuse what would change it until it settles.
  on('tool.call', async ($, e, next) => {
    const dir = await $.session.cwd()
    let s = await read($, snapshot)
    const isGuardedTool = EDIT_TOOLS.has(e.tool) || e.tool === 'Bash'
    if (isGuardedTool && Date.now() - s.readAt > GUARD_FRESH_MS && (s.readAt === 0 || checkoutsOf(dir, s).length || s.baselines.length))
      s = await refresh($, dir, true)
    if (!s.baselines.length) return next(e)
    const isGuarded = (path: string) => !isWorktree(path, s) && baselinesIn(path, s).length > 0
    if (EDIT_TOOLS.has(e.tool)) {
      const input = e as { file_path?: unknown; notebook_path?: unknown }
      const file = str(input.file_path) || str(input.notebook_path)
      const target = file ? resolve(dir, file) : dir
      if (isGuarded(target)) {
        const b = baselinesIn(target, s)[0]
        return {
          deny: `luuna: baseline ${b?.short} is running in this checkout; an edit now fails it ("checkout changed during the baseline"). Wait for it: lu run show ${b?.short}.`,
        }
      }
    }
    if (e.tool === 'Bash') {
      const command = str((e as { command?: unknown }).command)
      const blocked = blockingSegment(command, dir, isGuarded)
      if (blocked) {
        const b = s.baselines[0]
        return {
          deny: `luuna: a baseline (${b?.short}) is running in this checkout; \`${blocked.slice(0, 60)}\` would change it and fail the baseline. Wait for it: lu run show ${b?.short}.`,
        }
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const beneath = await next(e)
    const line = statusLine(await read($, snapshot), await $.session.cwd())
    if (!line || e.props.maxRows < 1) return beneath
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {beneath}
        <Text dimColor>{line}</Text>
      </Box>
    )
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const s = await read($, snapshot)
    const dir = await $.session.cwd()
    const width = Math.max(30, e.props.bodyColumns ?? e.viewport?.columns ?? 60)
    const here = checkoutsOf(dir, s)
    const g = grouped(s)
    const cut = (text: string) => (text.length > width ? `${text.slice(0, width - 1)}…` : text)
    const row = (r: LuunaRun) => cut(`${r.short} ${r.state.padEnd(11)} ${r.title} · ${r.project}`)
    const baselines = baselinesIn(dir, s)
    return (
      <Box flexDirection="column">
        <Text bold color={s.isHealthy ? 'green' : 'red'}>
          {!s.isInstalled
            ? '`lu` is not installed'
            : s.isHealthy
              ? `runtime ok · ${s.build.slice(0, 15)}`
              : `runtime not answering · ${cut(s.problem)}`}
        </Text>
        <Text dimColor>
          {here.length ? `project ${[...new Set(here.map(c => c.project))].join(', ')}` : 'this folder is not a Luuna project'}
        </Text>
        {baselines.length > 0 && (
          <Text color="yellow">{cut(`baseline ${baselines.map(b => b.short).join(', ')} running here: hands off the checkout`)}</Text>
        )}
        {GROUP_ORDER.map(key => (
          <Box key={key} flexDirection="column">
            <Text bold color={key === 'needs-you' && g[key].length ? 'yellow' : undefined}>
              {`${GROUP_LABEL[key]} (${g[key].length})`}
            </Text>
            {g[key].slice(0, key === 'done' ? DONE_KEPT : 12).map(r => (
              <Box key={r.id} flexDirection="column">
                <Text dimColor={key === 'done' || key === 'queued'} color={r.state === 'failed' ? 'red' : undefined}>
                  {row(r)}
                </Text>
                {r.pr ? <Text color="cyan">{cut(`  ${r.pr}`)}</Text> : null}
              </Box>
            ))}
          </Box>
        ))}
        <Text dimColor>
          {s.readAt ? `read ${new Date(s.readAt).toTimeString().slice(0, 8)} · /luuna status` : 'reading…'}
        </Text>
      </Box>
    )
  }).catch(($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text dimColor>luuna: the pane could not be drawn; /luuna status prints the same.</Text>
  })
}
