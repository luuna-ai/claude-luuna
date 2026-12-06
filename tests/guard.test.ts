import { expect, test } from 'claude-code/testing'

const ROOT = '/work/app'
const OTHER = '/work/other'

type Fake = {
  health: 'ok' | 'down' | 'missing'
  runs: unknown
  publication?: string
}

const BASELINE = {
  id: '5d389e93-a080-4b38-8cb8-b59643bc820e',
  project_id: 'app',
  state: 'running',
  updated_at: '2026-12-06T16:00:00Z',
  metadata: { kind: 'baseline', repository_id: 'app' },
}
const PLAN_READY = {
  id: 'workflow-bf3871d7-0000-4000-8000-000000000000',
  project_id: 'app',
  state: 'plan_ready',
  updated_at: '2026-12-06T16:01:00Z',
  metadata: { kind: 'workflow', ticket_id: 'ticket-1', plan_id: 'plan-ticket-1' },
}
const REVIEWED = {
  id: 'workflow-1f282f69-0000-4000-8000-000000000000',
  project_id: 'app',
  state: 'reviewed',
  updated_at: '2026-12-06T16:02:00Z',
  metadata: { kind: 'workflow', ticket_id: 'ticket-2', plan_id: 'plan-ticket-2' },
}

// Stands for `lu` and the engine beneath the plugin.
function engine(on: any, fake: Fake, cwd = `${ROOT}/src`) {
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    if (fake.health === 'missing') throw new Error('spawn lu ENOENT')
    const args = e.argv.slice(1).join(' ')
    const out =
      args === 'health --json'
        ? fake.health === 'ok'
          ? JSON.stringify({ status: 'ok', build_identity: 'sha256:0123456789abcdef' })
          : ''
        : args === 'projects --json'
          ? JSON.stringify([{ id: 'app' }])
          : args === 'project app --json'
            ? JSON.stringify({ repositories: [{ repository_id: 'app', local_path: ROOT }] })
            : args === 'tickets list app --json'
              ? JSON.stringify([
                  { id: 'ticket-1', title: 'Fix the status line' },
                  { id: 'ticket-2', title: 'Copy any screen' },
                ])
              : args === 'run list --json'
                ? typeof fake.runs === 'string'
                  ? fake.runs
                  : JSON.stringify(fake.runs)
                : args.startsWith('publication ')
                  ? (fake.publication ?? '{}')
                  : ''
    const failed = fake.health === 'down' && args === 'health --json'
    return { value: { exitCode: failed ? 1 : 0, stdout: out, stderr: failed ? 'runtime did not answer' : '' } }
  })
  on('session.cwd', () => ({ value: cwd }))
  on('command.register', () => ({ value: { command: 'luuna' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__luuna__status' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('clock.every', () => ({ value: { cancel: () => undefined } }))
  const store: Record<string, unknown> = {}
  on('store.get', (_: unknown, e: { key: string }) => ({ value: store[e.key] }))
  on('store.set', (_: unknown, e: { key: string; value: unknown }) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  const sent: string[] = []
  on('ui.notify', (_: unknown, e: { text: string }) => {
    sent.push(e.text)
    return { value: { isSent: true, channel: 'test' } }
  })
  return sent
}

async function start($: any, cwd = `${ROOT}/src`) {
  await $.session.start({ cwd, surface: 'terminal', isInteractive: true })
}

const status = async ($: any) => String((await $.tool.call({ tool: 'mcp__luuna__status' })).result)

test('edits in the checkout are refused while its baseline runs; others pass', async ($, on) => {
  engine(on, { health: 'ok', runs: [BASELINE] })
  await start($)

  expect((await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/a.ts`, content: 'x' })).deny).toContain('5d389e93')
  expect((await $.tool.call({ tool: 'Write', file_path: 'src/a.ts', content: 'x' })).deny).toContain('5d389e93')
  expect((await $.tool.call({ tool: 'Write', file_path: `${OTHER}/a.ts`, content: 'x' })).deny).toBeUndefined()
  expect(
    (await $.tool.call({ tool: 'Write', file_path: `${ROOT}/.claude/worktrees/job/a.ts`, content: 'x' })).deny,
  ).toBeUndefined()
})

test('shell commands are judged where they run, segment by segment', async ($, on) => {
  engine(on, { health: 'ok', runs: [BASELINE] })
  await start($)
  const deny = async (command: string) => (await $.tool.call({ tool: 'Bash', command })).deny

  expect(await deny('git commit -m wip')).toContain('git commit')
  expect(await deny('git status && git diff')).toBeUndefined()
  expect(await deny(`cd ${OTHER} && git commit -m x`)).toBeUndefined()
  expect(await deny(`cd ${OTHER} && git commit -m x; cd ${ROOT} && git reset --hard`)).toContain('git reset')
  expect(await deny(`git -C ${ROOT} stash`)).toContain("stash")
  expect(await deny(`git -C ${OTHER} stash`)).toBeUndefined()
  expect(await deny('lu tickets new-issue --description "git reset broke it"')).toBeUndefined()
  expect(await deny('echo hi > notes.txt')).toContain('echo hi')
  expect(await deny('cargo test 2>&1 > /dev/null')).toBeUndefined()
  expect(await deny('npm install')).toContain('npm install')
  expect(await deny('just lu-restart')).toContain('lu-restart')
  expect(await deny('cargo fmt --all -- --check')).toBeUndefined()
})

test('nothing is refused when no baseline runs', async ($, on) => {
  engine(on, { health: 'ok', runs: [{ ...BASELINE, state: 'completed' }] })
  await start($)

  expect((await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/a.ts`, content: 'x' })).deny).toBeUndefined()
  expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).deny).toBeUndefined()
})

test('a runtime that stops answering mid-baseline keeps the guard up', async ($, on) => {
  const fake: Fake = { health: 'ok', runs: [BASELINE] }
  engine(on, fake)
  await start($)
  expect(await status($)).toContain('5d389e93')

  fake.health = 'down'
  expect(await status($)).toContain('not answering')
  expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).deny).toContain('5d389e93')
})

test('a machine without lu says so and refuses nothing', async ($, on) => {
  engine(on, { health: 'missing', runs: [] })
  await start($)

  expect(await status($)).toContain('not installed')
  expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).deny).toBeUndefined()
})

test('an unreadable run list does not break the plugin', async ($, on) => {
  engine(on, { health: 'ok', runs: '{"error":"boom"}' })
  await start($)

  expect(await status($)).toContain('runtime: ok')
  expect((await $.tool.call({ tool: 'Write', file_path: `${ROOT}/a.ts`, content: 'x' })).deny).toBeUndefined()
})

test('the status tool puts what needs you first, by ticket title, with pull requests', async ($, on) => {
  engine(on, {
    health: 'ok',
    runs: [PLAN_READY, REVIEWED],
    publication: JSON.stringify({ repositories: { app: { pull_request: { url: 'https://github.com/o/r/pull/7' } } } }),
  })
  await start($)
  const text = await status($)

  expect(text).toContain('Needs you (1)')
  expect(text).toContain('Fix the status line')
  expect(text).toContain('lu approve-policy')
  expect(text).toContain('https://github.com/o/r/pull/7')
  expect(text.indexOf('Needs you')).toBeLessThan(text.indexOf('Recently finished'))
})

test('outside a Luuna checkout the plugin says so and refuses nothing', async ($, on) => {
  engine(on, { health: 'ok', runs: [BASELINE] }, OTHER)
  await start($, OTHER)

  expect(await status($)).toContain('not in a registered Luuna checkout')
  expect((await $.tool.call({ tool: 'Bash', command: 'git commit -m x' })).deny).toBeUndefined()
})

test('the pane draws on every surface', async ($, on) => {
  engine(on, { health: 'ok', runs: [PLAN_READY, BASELINE] })
  await start($)
  await status($)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'luuna',
      surface,
      component: 'Pane',
      requestId: 'luuna-runs',
      props: {
        title: 'Luuna',
        isFocused: false,
        bodyColumns: 60,
        placement: 'dock',
        scroll: { offset: 0, bodyRows: 30 },
        view: {},
      },
    })
    expect((await ui.find({ type: 'Text', text: /Needs you \(1\)/ }))?.text).toBe('Needs you (1)')
    expect((await ui.find({ type: 'Text', text: /Fix the status line/ }))?.text).toContain('plan_ready')
    expect((await ui.find({ type: 'Text', text: /running here/ }))?.text).toContain('5d389e93')
    await ui.unmount()
  }
})

test('a superseded plan of the same ticket does not ask for you again', async ($, on) => {
  const older = { ...PLAN_READY, id: 'workflow-aaaaaaaa-0000-4000-8000-000000000000', updated_at: '2026-12-06T15:00:00Z' }
  engine(on, { health: 'ok', runs: [PLAN_READY, older] })
  await start($)
  const text = await status($)

  expect(text).toContain('Needs you (1)')
  expect(text).toContain('Recently finished (1)')
})

test('the steward stays quiet about what was already there, then tells of what is new', { options: { notify: 'now', quietHours: 'none' } }, async ($, on) => {
  const fake: Fake = { health: 'ok', runs: [PLAN_READY] }
  const sent = engine(on, fake)
  await start($)
  await status($)
  await $.command.run({ command: 'luuna', args: 'status' })
  expect(sent.length).toBe(0)

  fake.runs = [{ ...REVIEWED, state: 'failed', updated_at: new Date().toISOString() }, PLAN_READY]
  await status($)
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain('failed: Copy any screen')
  expect(sent[0]).not.toContain('Fix the status line')

  await status($)
  expect(sent.length).toBe(1)
})

test('quiet hours hold every notification', { options: { notify: 'now', quietHours: '00:00-23:59' } }, async ($, on) => {
  const fake: Fake = { health: 'ok', runs: [] }
  const sent = engine(on, fake)
  await start($)
  await status($)
  fake.runs = [PLAN_READY]
  await status($)
  expect(sent.length).toBe(0)
})

test('/luuna today puts the day on one screen', async ($, on) => {
  engine(on, { health: 'ok', runs: [{ ...PLAN_READY, updated_at: new Date().toISOString() }] })
  await start($)
  const out = await $.command.run({ command: 'luuna', args: 'today' })

  expect(String(out.text)).toContain('Luuna today')
  expect(String(out.text)).toContain('Waiting on you (1)')
  expect(String(out.text)).toContain('Fix the status line')
})

test('a failed baseline or scouting replaced by a later one does not ask for you', async ($, on) => {
  const later = { ...BASELINE, id: 'b2', state: 'completed', updated_at: new Date().toISOString() }
  const failedEarlier = { ...BASELINE, id: 'b1', state: 'failed', updated_at: new Date(Date.now() - 3_600_000).toISOString() }
  const laterScout = { id: 'scouting-s2', project_id: 'app', state: 'completed', updated_at: new Date().toISOString(), metadata: { kind: 'scouting', ticket_id: 'ticket-1' } }
  const failedScout = { ...laterScout, id: 'scouting-s1', state: 'failed', updated_at: new Date(Date.now() - 3_600_000).toISOString() }
  engine(on, { health: 'ok', runs: [later, laterScout, failedEarlier, failedScout] })
  await start($)

  expect(await status($)).not.toContain('Needs you')
})
