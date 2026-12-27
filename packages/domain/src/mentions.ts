/**
 * Whom to add to a description's `description_mentions` for the people a new row mentions, and so whom to
 * tell. Each person is told once per description: nobody is ever taken out, so a mention that is deleted
 * and brought back, or made again months later, tells nobody twice. People who are not on the project are
 * left out, or they would count as told when they join.
 */
export function newlyMentioned(told: string[], mentioned: string[], onProject: string[]): string[] {
  const known = new Set(told)
  const allowed = new Set(onProject)
  return [...new Set(mentioned)].filter((id) => allowed.has(id) && !known.has(id))
}
