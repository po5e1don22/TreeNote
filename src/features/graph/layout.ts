import type { NoteSummary } from '../../lib/types';

export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutCard extends LayoutRect {
  path: string;
  depth: number;
  /** Позиция задана вручную (перетаскиванием или закреплением). */
  manual: boolean;
  /** Карточка явно закреплена пользователем. */
  pinned: boolean;
}

export interface LayoutEdge {
  source: string;
  target: string;
}

export interface GraphLayout {
  cards: Map<string, LayoutCard>;
  /** Видимые карточки в порядке обхода дерева. */
  order: string[];
  parentEdges: LayoutEdge[];
  bounds: LayoutRect | null;
  /** Сколько карточек скрыто свёрнутыми ветками. */
  hiddenCount: number;
}

export const COMPACT_WIDTH = 252;
export const EXPANDED_WIDTH = 360;
export const EXPANDED_HEIGHT = 380;
export const GAP_X = 92;
export const GAP_Y = 26;
export const ROOT_GAP = 72;
export const MAX_FAN_GAP = 190;

/** Горизонтальный зазор между колонками: больше при большом числе детей у родителя. */
export function columnGapForChildren(childrenCount: number): number {
  if (childrenCount <= 4) {
    return GAP_X;
  }
  return GAP_X + Math.min(MAX_FAN_GAP, (childrenCount - 4) * 22);
}

/** Оценка высоты компактной карточки по заголовку и фрагменту. */
export function estimateCompactHeight(note: Pick<NoteSummary, 'title' | 'excerpt'>): number {
  const titleLines = Math.min(2, Math.max(1, Math.ceil(note.title.length / 26)));
  const excerptLines = Math.min(3, Math.ceil(note.excerpt.length / 42));
  const base = 30 + titleLines * 21;
  const excerpt = excerptLines > 0 ? 8 + excerptLines * 17 : 0;
  return Math.min(178, Math.max(74, base + excerpt));
}

/** Размеры карточки: ручные переопределения или значения по умолчанию. */
export function cardSize(note: NoteSummary): { width: number; height: number } {
  // Свёрнутая карточка всегда компактная; пользовательский размер относится
  // к развёрнутому состоянию и восстанавливается при следующем разворачивании.
  if (!note.expanded) {
    return { width: COMPACT_WIDTH, height: estimateCompactHeight(note) };
  }
  return {
    width: note.width ?? EXPANDED_WIDTH,
    height: note.height ?? EXPANDED_HEIGHT,
  };
}

/**
 * Раскладывает заметки пространства на графе.
 *
 * Видимые заметки — корни и их потомки до свёрнутых веток. Карточки без
 * ручной позиции получают место из tidy-tree раскладки: колонки по глубине,
 * родитель по центру вертикального диапазона потомков. Ручные позиции
 * переопределяют авто-место только самой карточки. Деревья, связанные
 * вики-ссылками, подтягиваются друг к другу: корень одного дерева может
 * встать в раскладке рядом со связанной заметкой из уже размещённого дерева,
 * не меняя фактическую иерархию (родительские рёбра остаются только у
 * настоящих parent-связей).
 */
export function layoutGraph(
  notes: NoteSummary[],
  links: ReadonlyArray<LayoutEdge> = [],
): GraphLayout {
  const byPath = new Map<string, NoteSummary>();
  for (const note of notes) {
    byPath.set(note.path, note);
  }

  const children = new Map<string, NoteSummary[]>();
  const roots: NoteSummary[] = [];
  for (const note of notes) {
    const parent = note.parent !== null && byPath.has(note.parent) ? note.parent : null;
    if (parent === null) {
      roots.push(note);
    } else {
      const siblings = children.get(parent);
      if (siblings) {
        siblings.push(note);
      } else {
        children.set(parent, [note]);
      }
    }
  }

  const compare = (a: NoteSummary, b: NoteSummary) =>
    a.order - b.order || a.title.localeCompare(b.title, 'ru', { sensitivity: 'base' });
  roots.sort(compare);
  for (const siblings of children.values()) {
    siblings.sort(compare);
  }

  // На случай циклов в метаданных: заметки, не достигнутые из корней, становятся корнями.
  const reachable = new Set<string>();
  const markReachable = (note: NoteSummary) => {
    if (reachable.has(note.path)) {
      return;
    }
    reachable.add(note.path);
    for (const child of children.get(note.path) ?? []) {
      markReachable(child);
    }
  };
  for (const root of roots) {
    markReachable(root);
  }
  for (const note of notes) {
    if (!reachable.has(note.path)) {
      roots.push(note);
    }
  }

  // Видимые узлы (свёрнутые ветки скрывают потомков) и счётчик скрытых.
  const visible: NoteSummary[] = [];
  const visibleChildren = new Map<string, NoteSummary[]>();
  const visitedVisible = new Set<string>();
  let hiddenCount = 0;
  const countDescendants = (note: NoteSummary, seen: Set<string>): number => {
    let count = 0;
    for (const child of children.get(note.path) ?? []) {
      if (seen.has(child.path)) {
        continue;
      }
      seen.add(child.path);
      count += 1 + countDescendants(child, seen);
    }
    return count;
  };
  const visitVisible = (note: NoteSummary) => {
    if (visitedVisible.has(note.path)) {
      return;
    }
    visitedVisible.add(note.path);
    visible.push(note);
    const kids = (children.get(note.path) ?? []).filter((child) => !visitedVisible.has(child.path));
    if (note.collapsed) {
      const seen = new Set<string>(visitedVisible);
      for (const child of kids) {
        seen.add(child.path);
        hiddenCount += 1 + countDescendants(child, seen);
      }
      return;
    }
    visibleChildren.set(note.path, kids);
    for (const child of kids) {
      visitVisible(child);
    }
  };
  for (const root of roots) {
    visitVisible(root);
  }
  const visibleByPath = new Map(visible.map((note) => [note.path, note]));

  // Деревья, связанные вики-ссылками, размещаем рядом: виртуально подвешиваем
  // корень ещё не размещённого дерева к уже размещённой связанной заметке.
  const placedChildren = new Map<string, NoteSummary[]>();
  for (const [parentPath, kids] of visibleChildren) {
    placedChildren.set(parentPath, [...kids]);
  }
  const placedRoots: NoteSummary[] = [];
  const adjacency = new Map<string, string[]>();
  for (const link of links) {
    if (
      link.source === link.target ||
      !visibleByPath.has(link.source) ||
      !visibleByPath.has(link.target)
    ) {
      continue;
    }
    const from = adjacency.get(link.source);
    if (from) {
      from.push(link.target);
    } else {
      adjacency.set(link.source, [link.target]);
    }
    const to = adjacency.get(link.target);
    if (to) {
      to.push(link.source);
    } else {
      adjacency.set(link.target, [link.source]);
    }
  }
  for (const neighbors of adjacency.values()) {
    neighbors.sort((a, b) => {
      const titleA = visibleByPath.get(a)?.title ?? a;
      const titleB = visibleByPath.get(b)?.title ?? b;
      return titleA.localeCompare(titleB, 'ru', { sensitivity: 'base' });
    });
  }
  const collectSubtree = (root: NoteSummary): string[] => {
    const result: string[] = [];
    const seen = new Set<string>();
    const walk = (note: NoteSummary) => {
      if (seen.has(note.path)) {
        return;
      }
      seen.add(note.path);
      result.push(note.path);
      for (const child of visibleChildren.get(note.path) ?? []) {
        walk(child);
      }
    };
    walk(root);
    return result;
  };
  const processed = new Set<string>();
  for (const root of roots) {
    if (!visibleByPath.has(root.path) || processed.has(root.path)) {
      continue;
    }
    const subtree = collectSubtree(root);
    const subtreeSet = new Set(subtree);
    let attachTo: string | null = null;
    for (const path of subtree) {
      for (const neighbor of adjacency.get(path) ?? []) {
        if (processed.has(neighbor) && !subtreeSet.has(neighbor)) {
          attachTo = neighbor;
          break;
        }
      }
      if (attachTo) {
        break;
      }
    }
    if (attachTo) {
      const siblings = placedChildren.get(attachTo);
      if (siblings) {
        siblings.push(root);
      } else {
        placedChildren.set(attachTo, [root]);
      }
    } else {
      placedRoots.push(root);
    }
    for (const path of subtree) {
      processed.add(path);
    }
  }

  // Высоты поддеревьев и ширины колонок.
  const sizes = new Map<string, { width: number; height: number }>();
  for (const note of visible) {
    sizes.set(note.path, cardSize(note));
  }
  const subtreeHeights = new Map<string, number>();
  const measure = (note: NoteSummary): number => {
    const own = sizes.get(note.path) ?? { width: COMPACT_WIDTH, height: 100 };
    const kids = placedChildren.get(note.path) ?? [];
    if (kids.length === 0) {
      subtreeHeights.set(note.path, own.height);
      return own.height;
    }
    const childrenTotal =
      kids.reduce((sum, kid) => sum + measure(kid), 0) + GAP_Y * (kids.length - 1);
    const result = Math.max(own.height, childrenTotal);
    subtreeHeights.set(note.path, result);
    return result;
  };
  for (const root of placedRoots) {
    measure(root);
  }

  const columnWidths: number[] = [];
  const depthOf = new Map<string, number>();
  const assignDepth = (note: NoteSummary, depth: number) => {
    depthOf.set(note.path, depth);
    const size = sizes.get(note.path) ?? { width: COMPACT_WIDTH, height: 100 };
    columnWidths[depth] = Math.max(columnWidths[depth] ?? 0, size.width);
    for (const child of placedChildren.get(note.path) ?? []) {
      assignDepth(child, depth + 1);
    }
  };
  for (const root of placedRoots) {
    assignDepth(root, 0);
  }
  const depthMaxChildren: number[] = [];
  for (const note of visible) {
    const depth = depthOf.get(note.path) ?? 0;
    const count = placedChildren.get(note.path)?.length ?? 0;
    depthMaxChildren[depth] = Math.max(depthMaxChildren[depth] ?? 0, count);
  }
  const columnX: number[] = [];
  for (let depth = 0; depth < columnWidths.length; depth += 1) {
    columnX[depth] =
      depth === 0
        ? 0
        : columnX[depth - 1]! +
          columnWidths[depth - 1]! +
          columnGapForChildren(depthMaxChildren[depth - 1] ?? 0);
  }

  // 1. Базовая tidy-tree раскладка без учёта ручных позиций.
  const basePositions = new Map<string, { x: number; y: number }>();
  const order: string[] = [];
  let cursorY = 0;
  const place = (note: NoteSummary, bandTop: number) => {
    if (basePositions.has(note.path)) {
      return;
    }
    const depth = depthOf.get(note.path) ?? 0;
    const size = sizes.get(note.path) ?? { width: COMPACT_WIDTH, height: 100 };
    const subtree = subtreeHeights.get(note.path) ?? size.height;
    const autoY = bandTop + (subtree - size.height) / 2;
    basePositions.set(note.path, { x: columnX[depth] ?? 0, y: autoY });
    order.push(note.path);

    const kids = placedChildren.get(note.path) ?? [];
    if (kids.length === 0) {
      return;
    }
    const childrenTotal =
      kids.reduce((sum, kid) => sum + (subtreeHeights.get(kid.path) ?? 0), 0) +
      GAP_Y * (kids.length - 1);
    let childTop = bandTop + (subtree - childrenTotal) / 2;
    for (const kid of kids) {
      place(kid, childTop);
      childTop += (subtreeHeights.get(kid.path) ?? 0) + GAP_Y;
    }
  };
  for (const root of placedRoots) {
    if (basePositions.has(root.path)) {
      continue;
    }
    const subtree = subtreeHeights.get(root.path) ?? 100;
    place(root, cursorY);
    cursorY += subtree + ROOT_GAP;
  }

  // 2. Ручные позиции: карточка остаётся на своём месте, а её поддерево
  //    смещается вместе с ней, сохраняя относительную раскладку.
  const positions = new Map<string, { x: number; y: number }>();
  const visit = (note: NoteSummary, shiftX: number, shiftY: number) => {
    if (positions.has(note.path)) {
      return;
    }
    const base = basePositions.get(note.path);
    if (!base) {
      return;
    }
    const manual = note.x !== null && note.y !== null;
    const x = manual ? (note.x as number) : base.x + shiftX;
    const y = manual ? (note.y as number) : base.y + shiftY;
    positions.set(note.path, { x, y });
    const nextShiftX = manual ? (note.x as number) - base.x : shiftX;
    const nextShiftY = manual ? (note.y as number) - base.y : shiftY;
    for (const child of placedChildren.get(note.path) ?? []) {
      visit(child, nextShiftX, nextShiftY);
    }
  };
  for (const root of placedRoots) {
    visit(root, 0, 0);
  }
  for (const note of visible) {
    visit(note, 0, 0);
  }

  // 3. Карточки не должны перекрывать друг друга. Закреплённые карточки —
  //    неподвижные препятствия. Незакреплённые карточки (включая перемещённые
  //    вручную) при конфликте уступают место: сдвигается нижняя карточка вниз
  //    вместе со своим поддеревом. Так разворачиваемая карточка остаётся на месте,
  //    а не «уезжает» под соседа, и циклов/осцилляций нет.
  const manualPaths = new Set(
    visible.filter((note) => note.x !== null && note.y !== null).map((note) => note.path),
  );
  const fixedPaths = new Set(visible.filter((note) => note.pinned).map((note) => note.path));
  const orderIndex = new Map(visible.map((note, index) => [note.path, index]));
  const parentOf = new Map<string, string>();
  for (const note of visible) {
    for (const child of placedChildren.get(note.path) ?? []) {
      parentOf.set(child.path, note.path);
    }
  }
  const isAncestor = (ancestor: string, path: string): boolean => {
    let current = parentOf.get(path);
    while (current) {
      if (current === ancestor) {
        return true;
      }
      current = parentOf.get(current);
    }
    return false;
  };
  const rectOf = (path: string): LayoutRect | null => {
    const pos = positions.get(path);
    const size = sizes.get(path);
    if (!pos || !size) {
      return null;
    }
    return { x: pos.x, y: pos.y, width: size.width, height: size.height };
  };
  const shiftSubtree = (path: string, dy: number) => {
    if (fixedPaths.has(path)) {
      return;
    }
    const pos = positions.get(path);
    if (!pos) {
      return;
    }
    pos.y += dy;
    for (const child of placedChildren.get(path) ?? []) {
      shiftSubtree(child.path, dy);
    }
  };
  const rectsOverlap = (a: LayoutRect, b: LayoutRect) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

  const visiblePaths = visible.map((note) => note.path);
  for (let iteration = 0; iteration < 1000; iteration += 1) {
    let moved = false;
    for (let i = 0; i < visiblePaths.length && !moved; i += 1) {
      const pathA = visiblePaths[i]!;
      const rectA = rectOf(pathA);
      if (!rectA) continue;
      for (let j = i + 1; j < visiblePaths.length; j += 1) {
        const pathB = visiblePaths[j]!;
        const rectB = rectOf(pathB);
        if (!rectB || !rectsOverlap(rectA, rectB)) {
          continue;
        }
        const aFixed = fixedPaths.has(pathA);
        const bFixed = fixedPaths.has(pathB);
        if (aFixed && bFixed) {
          continue;
        }
        let movePath: string;
        let otherRect: LayoutRect;
        let movingRect: LayoutRect;
        if (aFixed) {
          movePath = pathB;
          otherRect = rectA;
          movingRect = rectB;
        } else if (bFixed) {
          movePath = pathA;
          otherRect = rectB;
          movingRect = rectA;
        } else {
          const aBelow =
            rectA.y > rectB.y ||
            (rectA.y === rectB.y && (orderIndex.get(pathA) ?? 0) > (orderIndex.get(pathB) ?? 0));
          if (aBelow) {
            movePath = pathA;
            otherRect = rectB;
            movingRect = rectA;
          } else {
            movePath = pathB;
            otherRect = rectA;
            movingRect = rectB;
          }
        }
        // Предка двигать вместе с потомком бессмысленно для пересечения с этим
        // потомком — тогда двигаем сам потомок (если он не закреплён).
        const otherPath = movePath === pathA ? pathB : pathA;
        if (!fixedPaths.has(otherPath) && isAncestor(movePath, otherPath)) {
          movePath = otherPath;
          const swapped = otherRect;
          otherRect = movingRect;
          movingRect = swapped;
        }
        // Сдвигаем только вниз под препятствие: монотонное движение гарантирует сходимость.
        const dy = otherRect.y + otherRect.height + GAP_Y - movingRect.y;
        shiftSubtree(movePath, dy);
        moved = true;
        break;
      }
    }
    if (!moved) {
      break;
    }
  }

  const cards = new Map<string, LayoutCard>();
  for (const path of order) {
    const note = visibleByPath.get(path);
    const pos = positions.get(path);
    const size = sizes.get(path);
    if (!note || !pos || !size) {
      continue;
    }
    cards.set(path, {
      path,
      depth: depthOf.get(path) ?? 0,
      manual: manualPaths.has(path),
      pinned: note.pinned,
      x: pos.x,
      y: pos.y,
      width: size.width,
      height: size.height,
    });
  }

  const parentEdges: LayoutEdge[] = [];
  for (const note of visible) {
    for (const child of visibleChildren.get(note.path) ?? []) {
      parentEdges.push({ source: note.path, target: child.path });
    }
  }

  let bounds: LayoutRect | null = null;
  for (const card of cards.values()) {
    if (!bounds) {
      bounds = { x: card.x, y: card.y, width: card.width, height: card.height };
    } else {
      const minX = Math.min(bounds.x, card.x);
      const minY = Math.min(bounds.y, card.y);
      const maxX = Math.max(bounds.x + bounds.width, card.x + card.width);
      const maxY = Math.max(bounds.y + bounds.height, card.y + card.height);
      bounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }
  }

  return { cards, order, parentEdges, bounds, hiddenCount };
}
