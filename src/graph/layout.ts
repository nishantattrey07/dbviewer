import type { DBObject, ForeignKey } from "../database/protocol";
export interface Node {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Edge {
  key: string;
  fk: ForeignKey;
  points: { x: number; y: number }[];
}
export function layout(objects: DBObject[]): {
  nodes: Node[];
  edges: Edge[];
  width: number;
  height: number;
} {
  const ordered = [...objects].sort((a, b) => a.name.localeCompare(b.name));
  const byName = new Map(ordered.map((o) => [o.name, o.name]));
  const declarations = ordered.flatMap((o) => o.foreignKeys);
  const adjacency = new Map(ordered.map((o) => [o.name, [] as string[]]));
  for (const fk of declarations) {
    const parent = byName.get(fk.parent);
    if (parent) {
      adjacency.get(fk.child)!.push(parent);
      adjacency.get(parent)!.push(fk.child);
    }
  }
  const components: string[][] = [];
  const seen = new Set<string>();
  for (const o of ordered) {
    if (seen.has(o.name)) continue;
    const component: string[] = [];
    const pending = [o.name];
    while (pending.length) {
      const n = pending.pop()!;
      if (seen.has(n)) continue;
      seen.add(n);
      component.push(n);
      pending.push(...adjacency.get(n)!);
    }
    components.push(component.sort());
  }
  const nodes: Node[] = [];
  let top = 2;
  let maxRank = 0;
  for (const component of components) {
    // Strongly connected tables share a rank; cycles cannot make ranking diverge.
    const outgoing = (name: string) =>
      declarations
        .filter((f) => f.child === name)
        .map((f) => byName.get(f.parent))
        .filter((n): n is string => !!n);
    let next = 0;
    const indices = new Map<string, number>(),
      low = new Map<string, number>(),
      stack: string[] = [],
      onStack = new Set<string>(),
      groups: string[][] = [];
    function visit(name: string) {
      indices.set(name, next);
      low.set(name, next++);
      stack.push(name);
      onStack.add(name);
      for (const parent of outgoing(name)) {
        if (!indices.has(parent)) {
          visit(parent);
          low.set(name, Math.min(low.get(name)!, low.get(parent)!));
        } else if (onStack.has(parent))
          low.set(name, Math.min(low.get(name)!, indices.get(parent)!));
      }
      if (low.get(name) === indices.get(name)) {
        const group: string[] = [];
        let n;
        do {
          n = stack.pop()!;
          onStack.delete(n);
          group.push(n);
        } while (n !== name);
        groups.push(group.sort());
      }
    }
    for (const name of component) if (!indices.has(name)) visit(name);
    const groupOf = new Map(
        groups.flatMap((g, i) => g.map((n) => [n, i] as const)),
      ),
      ranks = groups.map(() => 0);
    for (let pass = 0; pass < groups.length; pass++) {
      let changed = false;
      for (const fk of declarations) {
        const a = groupOf.get(fk.child),
          b = groupOf.get(byName.get(fk.parent) ?? "");
        if (
          a !== undefined &&
          b !== undefined &&
          a !== b &&
          ranks[b]! < ranks[a]! + 1
        ) {
          ranks[b] = ranks[a]! + 1;
          changed = true;
        }
      }
      if (!changed) break;
    }
    const counts = new Map<number, number>();
    for (const name of component) {
      const rank = ranks[groupOf.get(name)!]!;
      const slot = counts.get(rank) ?? 0;
      counts.set(rank, slot + 1);
      nodes.push({
        name,
        x: rank * 38 + 2,
        y: top + slot * 10,
        width: 28,
        height: 6,
      });
      maxRank = Math.max(maxRank, rank);
    }
    top += Math.max(...counts.values()) * 10 + 3;
  }
  const edges = declarations.map((fk, i) => {
    const child = nodes.find((n) => n.name === fk.child)!;
    const parent = nodes.find(
      (n) => n.name === fk.parent,
    );
    if (!parent || !fk.resolved) return { key: `${fk.child}:${fk.id}`, fk, points: [] };
    const start = { x: child.x + child.width, y: child.y + 3 };
    const end = { x: parent.x - 1, y: parent.y + 3 };
    const lane = child.x + child.width + 3 + (i % 3);
    const points =
      parent.x > child.x
        ? [start, { x: lane, y: start.y }, { x: lane, y: end.y }, end]
        : [
            start,
            { x: lane, y: start.y },
            { x: lane, y: Math.max(child.y, parent.y) + 8 },
            { x: parent.x - 2, y: Math.max(child.y, parent.y) + 8 },
            { x: parent.x - 2, y: end.y },
            end,
          ];
    return { key: `${fk.child}:${fk.id}`, fk, points };
  });
  return {
    nodes,
    edges,
    width: Math.max(40, (maxRank + 1) * 38 + 2),
    height: Math.max(12, top),
  };
}
export function edgeSummary(fk: ForeignKey) {
  return `${fk.child} (${fk.from.join(", ")}) → ${fk.parent} (${fk.to.join(", ")})${fk.resolved ? "" : ` [unresolved: ${fk.reason ?? "unknown parent key"}]`}`;
}
export function connectorFrame(graph: ReturnType<typeof layout>): string[] {
  const canvas = Array.from({ length: graph.height }, () =>
    Array(graph.width).fill(" "),
  );
  for (const edge of graph.edges) {
    for (let i = 1; i < edge.points.length; i++) {
      const a = edge.points[i - 1]!,
        b = edge.points[i]!;
      if (a.x === b.x && a.y === b.y) continue;
      const dx = Math.sign(b.x - a.x),
        dy = Math.sign(b.y - a.y);
      let x = a.x,
        y = a.y;
      for (
        let n = 0;
        n <= Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
        n++, x += dx, y += dy
      ) {
        if (canvas[y]?.[x] !== undefined) {
          const mark = dx ? "─" : "│";
          canvas[y]![x] =
            canvas[y]![x] === " " || canvas[y]![x] === mark ? mark : "┼";
        }
      }
    }
    const end = edge.points.at(-1);
    if (end) canvas[end.y]![end.x] = "▶";
  }
  return canvas.map((row) => row.join(""));
}
