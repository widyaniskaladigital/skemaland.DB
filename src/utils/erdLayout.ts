import type { SchemaEntityNode, SchemaRelation } from '../types/db';

export const ERD_CARD_WIDTH = 280;
export const ERD_CARD_HEADER_HEIGHT = 46;
export const ERD_FIELD_ROW_HEIGHT = 30;
export const ERD_CARD_FOOTER_PAD = 10;
export const ERD_COL_GAP = 128;
export const ERD_ROW_GAP = 44;
export const ERD_CANVAS_PADDING = 40;

export function estimateErdCardHeight(fieldCount: number): number {
  const rows = Math.max(1, fieldCount);
  return ERD_CARD_HEADER_HEIGHT + rows * ERD_FIELD_ROW_HEIGHT + ERD_CARD_FOOTER_PAD;
}

export function getErdFieldAnchorY(cardTopY: number, fieldIndex: number): number {
  const safeIdx = Math.max(0, fieldIndex);
  return cardTopY + ERD_CARD_HEADER_HEIGHT + safeIdx * ERD_FIELD_ROW_HEIGHT + ERD_FIELD_ROW_HEIGHT / 2;
}

/**
 * Computes a clean, non-overlapping layered layout for ERD cards.
 * Referenced parent tables sit to the left (layer 0), dependent child tables
 * sit to the right (layer 1..N), and siblings are vertically ordered to reduce edge crossings.
 */
export function computeErdLayout(
  nodes: SchemaEntityNode[],
  relations: SchemaRelation[],
): Record<string, { x: number; y: number }> {
  if (nodes.length === 0) return {};

  const nodeMap = new Map<string, SchemaEntityNode>();
  nodes.forEach((n) => nodeMap.set(n.name, n));

  // Build parent -> children adjacency (toTable is parent/referenced, fromTable is child/referencing)
  const parentsOf = new Map<string, Set<string>>();
  const childrenOf = new Map<string, Set<string>>();
  nodes.forEach((n) => {
    parentsOf.set(n.name, new Set());
    childrenOf.set(n.name, new Set());
  });

  for (const rel of relations) {
    if (rel.fromTable === rel.toTable) continue;
    if (!nodeMap.has(rel.fromTable) || !nodeMap.has(rel.toTable)) continue;
    parentsOf.get(rel.fromTable)!.add(rel.toTable);
    childrenOf.get(rel.toTable)!.add(rel.fromTable);
  }

  // Assign topological layer depth cleanly (cycle-safe)
  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();

  const getDepth = (name: string): number => {
    if (depthMemo.has(name)) return depthMemo.get(name)!;
    if (visiting.has(name)) return 0; // cycle breaker
    visiting.add(name);
    let maxParentDepth = -1;
    for (const parent of parentsOf.get(name) || []) {
      const d = getDepth(parent);
      if (d > maxParentDepth) maxParentDepth = d;
    }
    visiting.delete(name);
    const depth = maxParentDepth + 1;
    depthMemo.set(name, depth);
    return depth;
  };

  for (const n of nodes) {
    getDepth(n.name);
  }

  // Group nodes by layer
  const layersMap = new Map<number, SchemaEntityNode[]>();
  for (const n of nodes) {
    const d = depthMemo.get(n.name) ?? 0;
    if (!layersMap.has(d)) layersMap.set(d, []);
    layersMap.get(d)!.push(n);
  }

  // If all nodes are disconnected (only layer 0 with >3 nodes), distribute neatly across columns (max 3 per column)
  if (layersMap.size === 1 && nodes.length > 3) {
    const cols = Math.min(3, Math.ceil(Math.sqrt(nodes.length)));
    const result: Record<string, { x: number; y: number }> = {};
    const colY = new Array(cols).fill(ERD_CANVAS_PADDING);

    // Place shortest-first into balanced columns or round-robin cleanly
    nodes.forEach((n, idx) => {
      const col = idx % cols;
      result[n.name] = {
        x: ERD_CANVAS_PADDING + col * (ERD_CARD_WIDTH + ERD_COL_GAP),
        y: colY[col],
      };
      colY[col] += estimateErdCardHeight(n.fields.length) + ERD_ROW_GAP;
    });
    return result;
  }

  const sortedLayerIndices = Array.from(layersMap.keys()).sort((a, b) => a - b);

  // Order layer 0 by number of children descending so hub entities anchor well
  const layer0 = layersMap.get(sortedLayerIndices[0]) || [];
  layer0.sort((a, b) => {
    const diff = (childrenOf.get(b.name)?.size || 0) - (childrenOf.get(a.name)?.size || 0);
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });

  // Track vertical rank in previous layers to apply barycenter ordering for subsequent layers
  const rankMap = new Map<string, number>();
  layer0.forEach((n, idx) => rankMap.set(n.name, idx));

  for (let i = 1; i < sortedLayerIndices.length; i++) {
    const layerNodes = layersMap.get(sortedLayerIndices[i]) || [];
    layerNodes.sort((a, b) => {
      const avgRank = (name: string) => {
        const ps = Array.from(parentsOf.get(name) || []);
        if (ps.length === 0) return Number.MAX_SAFE_INTEGER;
        const sum = ps.reduce((acc, p) => acc + (rankMap.get(p) ?? 0), 0);
        return sum / ps.length;
      };
      const diff = avgRank(a.name) - avgRank(b.name);
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
    layerNodes.forEach((n, idx) => rankMap.set(n.name, idx));
  }

  // Wrap overly tall columns (max 4 cards per visual column) while preserving layer order
  const positions: Record<string, { x: number; y: number }> = {};
  let currentCol = 0;

  for (const layerIdx of sortedLayerIndices) {
    const layerNodes = layersMap.get(layerIdx) || [];
    const maxPerCol = 4;
    const subChunks: SchemaEntityNode[][] = [];
    for (let i = 0; i < layerNodes.length; i += maxPerCol) {
      subChunks.push(layerNodes.slice(i, i + maxPerCol));
    }

    for (const chunk of subChunks) {
      let yCursor = ERD_CANVAS_PADDING;
      const x = ERD_CANVAS_PADDING + currentCol * (ERD_CARD_WIDTH + ERD_COL_GAP);
      for (const node of chunk) {
        positions[node.name] = { x, y: yCursor };
        yCursor += estimateErdCardHeight(node.fields.length) + ERD_ROW_GAP;
      }
      currentCol++;
    }
  }

  return positions;
}

export interface ErdConnectorGeometry {
  path: string;
  labelX: number;
  labelY: number;
}

export interface ErdObstacleRect {
  name: string;
  x: number;
  y: number;
  height: number;
}

export function computeErdConnector(
  fromPos: { x: number; y: number },
  toPos: { x: number; y: number },
  fromFieldIndex: number,
  toFieldIndex: number,
  edgeIndex: number,
  isSelfRef: boolean,
  obstacles: ErdObstacleRect[] = [],
  fromTable?: string,
  toTable?: string,
): ErdConnectorGeometry {
  const y1 = getErdFieldAnchorY(fromPos.y, fromFieldIndex);
  const y2 = getErdFieldAnchorY(toPos.y, toFieldIndex);

  if (isSelfRef) {
    const rightX = fromPos.x + ERD_CARD_WIDTH;
    const loopBulge = rightX + 52 + (edgeIndex % 3) * 14;
    const targetY = y2 === y1 ? y1 + 22 : y2;
    return {
      path: `M ${rightX} ${y1} C ${loopBulge} ${y1}, ${loopBulge} ${targetY}, ${rightX} ${targetY}`,
      labelX: loopBulge - 4,
      labelY: (y1 + targetY) / 2,
    };
  }

  // Same-column vertical stack: route smoothly around the right edge to avoid slicing cards
  const sameColumn = Math.abs(fromPos.x - toPos.x) < ERD_CARD_WIDTH * 0.6;
  if (sameColumn) {
    const x1 = fromPos.x + ERD_CARD_WIDTH;
    const x2 = toPos.x + ERD_CARD_WIDTH;
    const bulgeX = Math.max(x1, x2) + 56 + (edgeIndex % 4) * 16;
    return {
      path: `M ${x1} ${y1} C ${bulgeX} ${y1}, ${bulgeX} ${y2}, ${x2} ${y2}`,
      labelX: bulgeX - 10,
      labelY: (y1 + y2) / 2,
    };
  }

  // Standard horizontal separation between columns
  const fromLeftOfTo = fromPos.x < toPos.x;
  const x1 = fromLeftOfTo ? fromPos.x + ERD_CARD_WIDTH : fromPos.x;
  const x2 = fromLeftOfTo ? toPos.x : toPos.x + ERD_CARD_WIDTH;
  const spanMinX = Math.min(x1, x2);
  const spanMaxX = Math.max(x1, x2);
  const segMinY = Math.min(y1, y2) - 18;
  const segMaxY = Math.max(y1, y2) + 18;

  // Detect any intermediate cards whose bounding box lies inside the connector span
  const blockingCards = obstacles.filter((obs) => {
    if (obs.name === fromTable || obs.name === toTable) return false;
    const obsRight = obs.x + ERD_CARD_WIDTH;
    const obsBottom = obs.y + obs.height;
    const overlapsX = obsRight > spanMinX + 8 && obs.x < spanMaxX - 8;
    const overlapsY = obsBottom > segMinY && obs.y < segMaxY;
    return overlapsX && overlapsY;
  });

  const horizDist = Math.abs(x2 - x1);
  if (blockingCards.length > 0) {
    const lowestBlockBottom = Math.max(...blockingCards.map((c) => c.y + c.height));
    const highestBlockTop = Math.min(...blockingCards.map((c) => c.y));
    const avgY = (y1 + y2) / 2;
    const belowY = lowestBlockBottom + 42 + (edgeIndex % 3) * 18;
    const aboveY = highestBlockTop - 42 - (edgeIndex % 3) * 18;

    const useAbove = aboveY >= 24 && Math.abs(avgY - aboveY) < Math.abs(belowY - avgY);
    const arcY = useAbove ? aboveY : belowY;
    const ctrlOffset = Math.max(70, Math.min(220, horizDist * 0.35));
    const c1x = fromLeftOfTo ? x1 + ctrlOffset : x1 - ctrlOffset;
    const c2x = fromLeftOfTo ? x2 - ctrlOffset : x2 + ctrlOffset;
    const midX = 0.125 * x1 + 0.375 * c1x + 0.375 * c2x + 0.125 * x2;
    const midY = 0.125 * y1 + 0.75 * arcY + 0.125 * y2;

    return {
      path: `M ${x1} ${y1} C ${c1x} ${arcY}, ${c2x} ${arcY}, ${x2} ${y2}`,
      labelX: midX,
      labelY: midY,
    };
  }

  const ctrlOffset = Math.max(54, Math.min(180, horizDist * 0.48));
  const c1x = fromLeftOfTo ? x1 + ctrlOffset : x1 - ctrlOffset;
  const c2x = fromLeftOfTo ? x2 - ctrlOffset : x2 + ctrlOffset;

  // Compute cubic bezier midpoint t=0.5 for exact label placement on the curve
  const midX = 0.125 * x1 + 0.375 * c1x + 0.375 * c2x + 0.125 * x2;
  const staggerY = ((edgeIndex % 3) - 1) * 10;
  const midY = (y1 + y2) / 2 + staggerY;

  return {
    path: `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`,
    labelX: midX,
    labelY: midY,
  };
}

