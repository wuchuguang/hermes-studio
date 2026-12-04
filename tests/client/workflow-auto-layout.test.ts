import { describe, expect, it } from 'vitest'
import { autoLayoutWorkflowNodes } from '../../packages/client/src/utils/workflow-canvas'

describe('autoLayoutWorkflowNodes', () => {
  it('returns an empty map for empty input', () => {
    expect(autoLayoutWorkflowNodes([], []).size).toBe(0)
  })

  it('places linear chains strictly left-to-right', () => {
    const nodes = [
      { id: 'n3', position: { x: 10, y: 10 } },
      { id: 'n1', position: { x: 500, y: 20 } },
      { id: 'n2', position: { x: 200, y: 300 } },
    ]
    const edges = [
      { source: 'n1', target: 'n2' },
      { source: 'n2', target: 'n3' },
    ]

    const pos = autoLayoutWorkflowNodes(nodes, edges)
    expect(pos.get('n1')!.x).toBeLessThan(pos.get('n2')!.x)
    expect(pos.get('n2')!.x).toBeLessThan(pos.get('n3')!.x)
    expect(pos.get('n1')!.y).toBe(pos.get('n2')!.y)
    expect(pos.get('n2')!.y).toBe(pos.get('n3')!.y)
  })

  it('stacks parallel branches vertically and aligns converging join node to the right', () => {
    const nodes = [
      { id: 'start', position: { x: 0, y: 0 } },
      { id: 'a', position: { x: 0, y: 10 } },
      { id: 'b', position: { x: 0, y: 200 } },
      { id: 'join', position: { x: 0, y: 50 } },
    ]
    const edges = [
      { source: 'start', target: 'a' },
      { source: 'start', target: 'b' },
      { source: 'a', target: 'join' },
      { source: 'b', target: 'join' },
    ]

    const pos = autoLayoutWorkflowNodes(nodes, edges)
    expect(pos.get('start')!.x).toBeLessThan(pos.get('a')!.x)
    expect(pos.get('a')!.x).toBe(pos.get('b')!.x)
    expect(pos.get('a')!.y).toBeLessThan(pos.get('b')!.y)
    expect(pos.get('a')!.x).toBeLessThan(pos.get('join')!.x)
  })

  it('ignores feedback loop edges and self-loops when layering', () => {
    const nodes = [
      { id: 'plan', position: { x: 0, y: 0 } },
      { id: 'review', position: { x: 100, y: 0 } },
    ]
    const edges = [
      { source: 'plan', target: 'review' },
      { source: 'review', target: 'plan', data: { orchestration: { feedback: { maxIterations: 3 } } } },
      { source: 'review', target: 'review' },
    ]

    const pos = autoLayoutWorkflowNodes(nodes, edges)
    expect(pos.get('plan')!.x).toBeLessThan(pos.get('review')!.x)
  })
})
