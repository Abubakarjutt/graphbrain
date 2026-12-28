import { useCallback, useEffect, useRef, useState } from 'react'
import { useDataClient } from '../../data/client'
import { loadHistory, type History } from '../../data/history'
import { useCompany } from '../../lib/company'
import { problemText } from '../../lib/problem'

/** So that going quickly through tasks does not ask for each. */
const WAIT_MS = 400

export type HistoryState = {
  /** Null until it is here. */
  history: History | null
  problem: string | null
  loading: boolean
  /** What it gives is null when that did not work. */
  reload: () => Promise<History | null>
}

/** The list of earlier versions of a description. `wanted`: there is a connection, and it may be seen. */
export function useHistory(taskId: string, wanted: boolean): HistoryState {
  const { api } = useDataClient()
  const { id: orgId } = useCompany()
  const [state, setState] = useState<Omit<HistoryState, 'reload'>>({ history: null, problem: null, loading: false })
  const turn = useRef(0)
  const reload = useCallback(async () => {
    const mine = ++turn.current
    setState((old) => ({ ...old, problem: null, loading: true }))
    try {
      const history = await loadHistory(api, { orgId, taskId })
      if (mine === turn.current) setState({ history, problem: null, loading: false })
      return history
    } catch (error) {
      if (mine === turn.current) setState((old) => ({ ...old, problem: problemText(error), loading: false }))
      return null
    }
  }, [api, orgId, taskId])
  useEffect(() => {
    if (!wanted) return
    const timer = setTimeout(() => void reload(), WAIT_MS)
    return () => clearTimeout(timer)
  }, [wanted, reload])
  useEffect(() => () => void (turn.current += 1), [])
  return { ...state, reload }
}
