export type Pattern = { source: string; flags: string; text: string }
export type Match = { start: number; value: string; groups: (string | undefined)[] }
export type Report = { matches: Match[]; truncated: boolean; error?: string }

export function evaluate({ source, flags, text }: Pattern): Report {
  const matches: Match[] = []
  try {
    const pattern = new RegExp(source, flags.includes('g') ? flags : flags + 'g')
    for (const match of text.matchAll(pattern)) {
      if (matches.length === 500) return { matches, truncated: true }
      matches.push({ start: match.index!, value: match[0], groups: match.slice(1) })
      if (!flags.includes('g')) break
    }
    return { matches, truncated: false }
  } catch (reason) {
    return { matches, truncated: false, error: `正则表达式无效，${String(reason)}` }
  }
}
