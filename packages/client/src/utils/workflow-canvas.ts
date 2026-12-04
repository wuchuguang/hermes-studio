export interface CanvasState<N = any, E = any> { nodes: N[]; edges: E[] }
export interface CanvasTransaction<N = any, E = any> { before: CanvasState<N, E>; after: CanvasState<N, E> }

export function createConnectedAgentTransaction<N extends { id: string }, E = any>(
  state: CanvasState<N, E>, input: { source: string; sourceHandle?: string | null; nodeId: string; title: string; position: { x: number; y: number }; nodeData: any },
): CanvasTransaction<N, E> {
  if (!state.nodes.some(node => node.id === input.source)) throw new Error('source node does not exist')
  if (state.nodes.some(node => node.id === input.nodeId)) throw new Error('target node already exists')
  const node = { id: input.nodeId, type: 'agent', position: { ...input.position }, data: { ...input.nodeData } } as unknown as N
  const edge = { id: `edge-${input.source}-${input.nodeId}`, source: input.source, sourceHandle: input.sourceHandle || 'output', target: input.nodeId, targetHandle: 'input', type: 'smoothstep' } as E
  return { before: state, after: { nodes: [...state.nodes, node], edges: [...state.edges, edge] } }
}

export function undoCanvasTransaction<N, E>(transaction: CanvasTransaction<N, E>): CanvasState<N, E> {
  return transaction.before
}

export interface AutoLayoutNodeInput {
  id: string
  position: { x: number; y: number }
  style?: { width?: string; height?: string }
}

export interface AutoLayoutEdgeInput {
  source: string
  target: string
  data?: { orchestration?: { feedback?: unknown } }
}

function parsePixelSize(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/**
 * Computes clean left-to-right layered coordinates for workflow nodes.
 * Feedback / self-loop edges are ignored when computing forward layers so
 * cyclic workflows still lay out predictably from entry to exit.
 */
export function autoLayoutWorkflowNodes(
  nodes: readonly AutoLayoutNodeInput[],
  edges: readonly AutoLayoutEdgeInput[],
  options: {
    startX?: number
    startY?: number
    columnGap?: number
    rowGap?: number
    defaultWidth?: number
    defaultHeight?: number
  } = {},
): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>()
  if (nodes.length === 0) return result

  const startX = options.startX ?? 60
  const startY = options.startY ?? 60
  const columnGap = options.columnGap ?? 120
  const rowGap = options.rowGap ?? 56
  const defaultWidth = options.defaultWidth ?? 300
  const defaultHeight = options.defaultHeight ?? 440

  const nodeMap = new Map(nodes.map(node => [node.id, node]))
  const outgoing = new Map<string, string[]>()
  const incoming = new Map<string, string[]>()
  const inDegree = new Map<string, number>()

  for (const node of nodes) {
    outgoing.set(node.id, [])
    incoming.set(node.id, [])
    inDegree.set(node.id, 0)
  }

  for (const edge of edges) {
    if (edge.source === edge.target) continue
    if (edge.data?.orchestration?.feedback) continue
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) continue
    outgoing.get(edge.source)!.push(edge.target)
    incoming.get(edge.target)!.push(edge.source)
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1)
  }

  const layer = new Map<string, number>()
  const queue: string[] = []

  // Preserve original relative order for roots
  const sortedByPos = [...nodes].sort((a, b) => (a.position.x - b.position.x) || (a.position.y - b.position.y))
  for (const node of sortedByPos) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      layer.set(node.id, 0)
      queue.push(node.id)
    }
  }

  const visited = new Set<string>()
  let head = 0
  while (head < queue.length) {
    const id = queue[head++]!
    visited.add(id)
    const currentLayer = layer.get(id) ?? 0
    for (const nextId of outgoing.get(id) || []) {
      const candidate = currentLayer + 1
      if (candidate > (layer.get(nextId) ?? 0)) {
        layer.set(nextId, candidate)
      }
      const remaining = (inDegree.get(nextId) ?? 1) - 1
      inDegree.set(nextId, remaining)
      if (remaining === 0) {
        queue.push(nextId)
      }
    }
  }

  // Fallback for any nodes stuck in an unmarked cycle
  for (const node of sortedByPos) {
    if (!visited.has(node.id)) {
      const predLayers = (incoming.get(node.id) || [])
        .map(pred => layer.get(pred))
        .filter((v): v is number => v !== undefined)
      const fallbackLayer = predLayers.length > 0 ? Math.max(...predLayers) + 1 : 0
      layer.set(node.id, fallbackLayer)
    }
  }

  // Group by column
  const columns = new Map<number, AutoLayoutNodeInput[]>()
  for (const node of nodes) {
    const col = layer.get(node.id) ?? 0
    if (!columns.has(col)) columns.set(col, [])
    columns.get(col)!.push(node)
  }

  const sortedColIndices = [...columns.keys()].sort((a, b) => a - b)

  // Compute column widths and total heights
  const colWidths = new Map<number, number>()
  const colHeights = new Map<number, number>()
  let maxColHeight = 0

  for (const colIdx of sortedColIndices) {
    const colNodes = columns.get(colIdx)!
    // Sort within column by predecessor average Y when available, otherwise original Y
    colNodes.sort((a, b) => {
      const aPreds = (incoming.get(a.id) || []).map(id => result.get(id)?.y ?? nodeMap.get(id)?.position.y ?? 0)
      const bPreds = (incoming.get(b.id) || []).map(id => result.get(id)?.y ?? nodeMap.get(id)?.position.y ?? 0)
      const aScore = aPreds.length ? aPreds.reduce((s, v) => s + v, 0) / aPreds.length : a.position.y
      const bScore = bPreds.length ? bPreds.reduce((s, v) => s + v, 0) / bPreds.length : b.position.y
      return (aScore - bScore) || (a.position.y - b.position.y)
    })

    let maxW = defaultWidth
    let totalH = 0
    for (let i = 0; i < colNodes.length; i += 1) {
      const node = colNodes[i]!
      maxW = Math.max(maxW, parsePixelSize(node.style?.width, defaultWidth))
      totalH += parsePixelSize(node.style?.height, defaultHeight)
      if (i > 0) totalH += rowGap
    }
    colWidths.set(colIdx, maxW)
    colHeights.set(colIdx, totalH)
    maxColHeight = Math.max(maxColHeight, totalH)
  }

  let currentX = startX
  for (const colIdx of sortedColIndices) {
    const colNodes = columns.get(colIdx)!
    const colH = colHeights.get(colIdx) ?? 0
    let currentY = startY + Math.round((maxColHeight - colH) / 2)
    for (const node of colNodes) {
      result.set(node.id, { x: Math.round(currentX), y: Math.round(currentY) })
      currentY += parsePixelSize(node.style?.height, defaultHeight) + rowGap
    }
    currentX += (colWidths.get(colIdx) ?? defaultWidth) + columnGap
  }

  return result
}
