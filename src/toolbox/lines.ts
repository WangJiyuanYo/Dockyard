import { diffLines } from 'diff'

export function compareLines(before: string, after: string, ignoreWhitespace: boolean) {
  const changes = diffLines(before, after, { ignoreWhitespace, stripTrailingCr: true, timeout: 180 })
  if (!changes) return null
  let oldLine = 0
  let newLine = 0
  let added = 0
  let removed = 0
  const rows = changes.flatMap(change => {
    const lines = change.value.split(/\r?\n/)
    const terminated = change.value.endsWith('\n')
    if (terminated) lines.pop()
    if (change.added) added += lines.length
    if (change.removed) removed += lines.length
    return lines.map((value, index) => ({
      oldLine: change.added ? null : ++oldLine,
      newLine: change.removed ? null : ++newLine,
      sign: change.added ? '+' : change.removed ? '-' : ' ',
      eof: !terminated && index === lines.length - 1,
      value,
    }))
  })
  return { rows, added, removed }
}
