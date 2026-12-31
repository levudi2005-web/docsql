import { createContext } from 'react'

/** Provided by the designer so a relationship can be removed straight from its cardinality chip. */
export type EdgeActions = { onDelete?: (edgeId: string) => void }

export const EdgeActionsContext = createContext<EdgeActions>({})
