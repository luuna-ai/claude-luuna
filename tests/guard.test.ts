import { expect, test } from 'claude-code/testing'

const ROOT = '/work/app'

// Stands for `lu`: a healthy runtime, one project at ROOT, and the runs given.
function fakeLu(runs: unknown[]) {
  return (_: unknown, e: { argv: readonly string[] }) => {
    const args = e.argv.slice(1).join(' ')
    const out =
      args === 'health'
        ? 'runtime ok · Pi 1.8.0 · native execution yes · build sha256:0123456789abcdef'
        : args === 'projects --json'
          ? JSON.stringify([{ id: 'app' }])
          : args === 'project app --json'
            ? JSON.stringify({ repositories: [{ local_path: ROOT }] })
            : args === 'run list --json'
              ? JSON.stringify(runs)
              : ''
    return { value: { exitCode: 0, stdout: out, stderr: '' } }
  }
}

function engine(on: Parameters<Parameters<typeof test>[1]>[1], runs: unknown[]) {
  on('process.run', fakeLu(runs))
  on('session.cwd', () => ({ value: `${ROOT}/src` }))
  on('command.register', () => ({ value: { command: 'luuna' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__luuna__status' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
}

const BASELINE = {
  id: '5d389e93-a080-4b38-8cb8-b59643bc820e',
  project_id: 'app',
  state: 'running',
  metadata: { kind: 'baseline', repository_id: 'app' },
}

test('an edit is refused while a baseline runs in this checkout', async ($, on) => {
  engine(on, [BASELINE])
  await $.session.start({ cwd: `${ROOT}/src`, surface: 'terminal', isInteractive: true })

  const edit = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/a.ts`, content: 'x' })
  expect(edit.deny).toContain('baseline 5d389e93')

  const commit = await $.tool.call({ tool: 'Bash', command: 'git commit -m wip' })
  expect(commit.deny).toContain('git moves')

  const look = await $.tool.call({ tool: 'Bash', command: 'git status' })
  expect(look.deny).toBeUndefined()

  const elsewhere = await $.tool.call({ tool: 'Bash', command: 'cd /other/repo && git commit -m x' })
  expect(elsewhere.deny).toBeUndefined()

  const inside = await $.tool.call({ tool: 'Bash', command: `cd ${ROOT}/src && git commit -m x` })
  expect(inside.deny).toContain('git moves')

  const outsideEdit = await $.tool.call({ tool: 'Write', file_path: '/other/repo/a.ts', content: 'x' })
  expect(outsideEdit.deny).toBeUndefined()
})

test('edits pass when no baseline runs here', async ($, on) => {
  engine(on, [{ ...BASELINE, state: 'completed' }])
  await $.session.start({ cwd: `${ROOT}/src`, surface: 'terminal', isInteractive: true })

  const edit = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/a.ts`, content: 'x' })
  expect(edit.deny).toBeUndefined()
})
