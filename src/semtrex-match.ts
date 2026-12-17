/**
 * Backtracking tree matcher — matches a semantic tree against a semtrex FSA.
 *
 * Ported from ceptr/src/semtrex.c __t_match.
 *
 * The algorithm:
 * 1. Build FSA from semtrex via makeFA
 * 2. Walk the FSA states against a cursor position in the target tree
 * 3. Use an explicit stack for backtracking on Split/Walk states
 * 4. Capture groups record match boundaries
 */

import { type SemanticID, semeq, NULL_SYMBOL } from './semantic-id.js';
import {
  type SemNode, childAt, childCount, getPath, getByPath, root,
  nextSibling, nextInWalk, newEmpty, newNode, newInt, newSym,
} from './tree.js';
import { SYMBOLS } from './base-defs.js';
import {
  type SState, StateType, TransitionDown, TransitionNone,
  isTransitionPop, isTransitionNext,
  LITERAL_NOT, LITERAL_SET,
  matchState,
} from './semtrex-types.js';
import { makeFA } from './semtrex-fsa.js';

// ---- Match result types ----

export interface MatchResult {
  symbol: SemanticID;
  path: number[];
  siblingsCount: number;
  children: MatchResult[];
}

// ---- Internal types ----

interface GroupCapture {
  uid: number;
  symbol: SemanticID;
  startPath: number[];
  startNode: SemNode | null;
  endPath: number[];
  endNode: SemNode | null;
  children: GroupCapture[];
}

interface BranchPoint {
  state: SState;          // state to resume at
  transition: number;     // transition to run on the saved cursor before resuming
  cursor: number[];       // saved cursor path (absolute; may point past a sibling list's end)
  groups: GroupCapture[];
  openGroups: GroupCapture[];
  // For Walk states:
  walkNode: SemNode | null;
  walkRoot: SemNode | null;
}

// ---- Symbol matching helpers ----

function symbolMatches(state: SState, node: SemNode): boolean {
  if (state.data.kind !== 'symbol') return false;
  const { flags, symbols: symTree } = state.data.symbol;
  const isSet = (flags & LITERAL_SET) !== 0;
  const isNot = (flags & LITERAL_NOT) !== 0;

  let found = false;
  if (isSet) {
    // SEMTREX_SYMBOL_SET: check each child
    for (const child of symTree.children) {
      if (semeq(child.symbol, SYMBOLS.SEMTREX_SYMBOL) && semeq(child.surface as SemanticID, node.symbol)) {
        found = true;
        break;
      }
    }
  } else {
    // Single SEMTREX_SYMBOL child
    const symChild = symTree;
    if (semeq(symChild.symbol, SYMBOLS.SEMTREX_SYMBOL)) {
      found = semeq(symChild.surface as SemanticID, node.symbol);
    }
  }

  return isNot ? !found : found;
}

function valueMatches(state: SState, node: SemNode): boolean {
  if (state.data.kind !== 'value') return false;
  const { flags, values: valTree } = state.data.value;
  const isSet = (flags & LITERAL_SET) !== 0;
  const isNot = (flags & LITERAL_NOT) !== 0;

  let found = false;
  if (isSet) {
    // SEMTREX_VALUE_SET: check each child
    for (const child of valTree.children) {
      if (surfaceEquals(child.surface, node.surface) && semeq(child.symbol, node.symbol)) {
        found = true;
        break;
      }
    }
  } else {
    // Single value child
    const valChild = valTree;
    found = surfaceEquals(valChild.surface, node.surface) && semeq(valChild.symbol, node.symbol);
  }

  return isNot ? !found : found;
}

function surfaceEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== typeof b) return false;
  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
  // SemanticID comparison
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    const sa = a as SemanticID;
    const sb = b as SemanticID;
    if ('context' in sa && 'context' in sb) {
      return semeq(sa, sb);
    }
  }
  return false;
}

// ---- Cursor movement ----

// The match cursor is an absolute path from the tree's real root, like in
// C (where __transition operates on a cursor path and _t_get resolves it
// against source_t, returning NULL for paths that run past a sibling
// list's end). A path may point past the end of a sibling list — it
// resolves to no node, but path arithmetic (pops) still works on it.
// Using absolute paths throughout keeps the cursor consistent when the
// tree being matched is a subtree that has a parent.
function transitionPath(path: number[], transition: number): number[] {
  if (transition === TransitionDown) {
    return [...path, 1];
  }
  if (isTransitionPop(transition)) {
    // popping always means also moving to next child after the pop
    const p = path.slice(0, Math.max(0, path.length + transition));
    if (p.length) p[p.length - 1]++;
    return p;
  }
  if (isTransitionNext(transition)) {
    if (!path.length) {
      // "next" at the root has no meaning; C writes an invalid path marker
      // (cursor[0] = -2) which resolves to no node — do the equivalent.
      return [-2];
    }
    const p = [...path];
    p[p.length - 1]++;
    return p;
  }
  // TransitionNone — the cursor does not move
  return path;
}

// ---- Clone group captures ----

function cloneGroups(groups: GroupCapture[]): GroupCapture[] {
  return groups.map(g => ({
    ...g,
    children: cloneGroups(g.children),
  }));
}

// ---- Main match algorithm ----

function doMatch(startState: SState, tree: SemNode): { matched: boolean; groups: GroupCapture[] } {
  const stack: BranchPoint[] = [];
  let state: SState | null = startState;
  const treeRoot = root(tree);          // cursor paths are absolute
  let cursor: number[] = getPath(tree);
  let groups: GroupCapture[] = [];
  let openGroupStack: GroupCapture[] = [];

  while (state) {
    const t = getByPath(treeRoot, cursor);
    if (state.type === StateType.Match) {
      return { matched: true, groups };
    }

    if (!t && state.type !== StateType.GroupClose && state.type !== StateType.GroupOpen
        && state.type !== StateType.Walk && state.type !== StateType.Split
        && state.type !== StateType.Not && state.type !== StateType.Descend) {
      // No more tree to match — try backtracking
      if (!backtrack()) return { matched: false, groups: [] };
      continue;
    }

    switch (state.type) {
      case StateType.Symbol: {
        if (!t || !symbolMatches(state, t)) {
          if (!backtrack()) return { matched: false, groups: [] };
          continue;
        }
        cursor = transitionPath(cursor, state.transition);
        state = state.out;
        break;
      }

      case StateType.Value: {
        if (!t || !valueMatches(state, t)) {
          if (!backtrack()) return { matched: false, groups: [] };
          continue;
        }
        cursor = transitionPath(cursor, state.transition);
        state = state.out;
        break;
      }

      case StateType.Any: {
        if (!t) {
          if (!backtrack()) return { matched: false, groups: [] };
          continue;
        }
        cursor = transitionPath(cursor, state.transition);
        state = state.out;
        break;
      }

      case StateType.Split: {
        // Push alternate branch for backtracking: resume state + the
        // transition on that edge (C _PUSH_BRANCH)
        stack.push({
          state: state.out1!,
          transition: state.transition1,
          cursor: [...cursor],
          groups: cloneGroups(groups),
          openGroups: cloneGroups(openGroupStack),
          walkNode: null,
          walkRoot: null,
        });
        // Take primary branch (out)
        state = state.out;
        break;
      }

      case StateType.GroupOpen: {
        if (state.data.kind !== 'groupOpen') throw new Error('Bad GroupOpen state');
        const capture: GroupCapture = {
          uid: state.data.groupOpen.uid,
          symbol: state.data.groupOpen.symbol,
          // The group starts at the cursor even when no node is there (a
          // zero-width group at the end of a sibling list). C fails the match
          // there, which semtrex_spec.h marks as broken (testMatchStar @todo);
          // we report the path with siblings 0, as that spec expects.
          startPath: [...cursor],
          startNode: t,
          endPath: [],
          endNode: null,
          children: [],
        };
        openGroupStack.push(capture);
        state = state.out;
        break;
      }

      case StateType.GroupClose: {
        const capture = openGroupStack.pop();
        // A group whose body consumed no node is still reported, with
        // siblings 0 (C __fix gives p_end[d] - p[d] = 0 here).
        if (capture) {
          capture.endPath = [...cursor];
          capture.endNode = t;
          // Count siblings matched
          if (openGroupStack.length > 0) {
            openGroupStack[openGroupStack.length - 1].children.push(capture);
          } else {
            groups.push(capture);
          }
        }
        // Carry the close's out-edge transition: when the group's body left
        // the cursor deeper than the following state (e.g. a group wrapping
        // a descent, then a sibling pattern), the pop recorded on this edge
        // moves the cursor back up. C keeps this edge TransitionNone and
        // fails those continuations — deliberate fix beyond C.
        cursor = transitionPath(cursor, state.transition);
        state = state.out;
        break;
      }

      case StateType.Descend: {
        if (!t) {
          if (!backtrack()) return { matched: false, groups: [] };
          continue;
        }
        cursor = [...cursor, 1];
        state = state.out;
        break;
      }

      case StateType.Walk: {
        // Walk: try matching from current position, if fail try next node in DFS
        if (!t) {
          if (!backtrack()) return { matched: false, groups: [] };
          continue;
        }
        // Push a walk backtrack point: if inner match fails, advance walk cursor
        stack.push({
          state: state.out!,
          transition: state.out!.transition,
          cursor: [...cursor],
          groups: cloneGroups(groups),
          openGroups: cloneGroups(openGroupStack),
          walkNode: t,
          walkRoot: t,
        });
        state = state.out;
        break;
      }

      case StateType.Not: {
        // Not: try to match inner pattern. If it matches, overall fails. If it fails, succeed.
        // ~X covers exactly one node, so it needs a node to cover.
        const innerResult = t ? doMatch(state.out!, t) : { matched: true, groups: [] };
        if (innerResult.matched) {
          // Inner matched, so NOT fails
          if (!backtrack()) return { matched: false, groups: [] };
        } else {
          // Inner didn't match, NOT succeeds and consumes the node: move on
          // with the out1 edge's transition, like a symbol literal does.
          cursor = transitionPath(cursor, state.transition1);
          state = state.out1;
        }
        continue;
      }

      default:
        throw new Error(`Unknown state type: ${state.type}`);
    }
  }

  return { matched: false, groups: [] };

  function backtrack(): boolean {
    while (stack.length > 0) {
      const bp = stack.pop()!;
      groups = bp.groups;
      openGroupStack = bp.openGroups;

      if (bp.walkNode) {
        // Advance walk cursor to next node in DFS
        const nextWalk = nextInWalkWithin(bp.walkNode, bp.walkRoot!);
        if (nextWalk) {
          cursor = getPath(nextWalk);
          // Push new walk point
          stack.push({
            state: bp.state,
            transition: bp.transition,
            cursor: [...cursor],
            groups: cloneGroups(groups),
            openGroups: cloneGroups(openGroupStack),
              walkNode: nextWalk,
            walkRoot: bp.walkRoot,
          });
          state = bp.state;
          return true;
        }
        // Walk exhausted, continue backtracking
        continue;
      }

      // Take the alternate branch: restore the saved cursor and run the
      // transition saved for that edge (C __transition on the saved cursor)
      cursor = transitionPath(bp.cursor, bp.transition);
      state = bp.state;
      return true;
    }
    return false;
  }
}

// Depth-first successor of node that stays inside walkRoot's subtree, like
// C's _t_path_walk(walk_root, ...). (nextInWalk alone would leave the
// subtree and walk the rest of the tree.)
function nextInWalkWithin(node: SemNode, walkRoot: SemNode): SemNode | null {
  if (node.children.length > 0) return node.children[0];
  let n: SemNode | null = node;
  while (n && n !== walkRoot) {
    const sib = nextSibling(n);
    if (sib) return sib;
    n = n.parent;
  }
  return null;
}

// ---- Convert GroupCapture to MatchResult ----

function captureToResult(cap: GroupCapture, tree: SemNode): MatchResult {
  return {
    symbol: cap.symbol,
    path: cap.startPath,
    siblingsCount: siblingsCount(cap, root(tree)),
    children: cap.children.map(c => captureToResult(c, tree)),
  };
}

// Number of siblings a group covered (C __fix). p is the start path, e the
// cursor when the group closed, d the start's index inside its sibling list.
// ceptr-rs uses the same rule (matcher.rs, close_group).
function siblingsCount(cap: GroupCapture, treeRoot: SemNode): number {
  const p = cap.startPath;
  const e = cap.endPath;
  const d = p.length - 1;
  if (d < 0) return 1;                             // group on the root node
  if (e.length <= d) {
    // The cursor popped above the start's level: the group ran to the end
    // of its parent (C: pc - p[d] + 1).
    const parent = getByPath(treeRoot, p.slice(0, d));
    return parent ? childCount(parent) - p[d] + 1 : 1;
  }
  if (e.length === p.length) return e[d] - p[d];  // 0 for a zero-width group
  return e[d] - p[d] + 1;                          // ended inside the last covered node
}

// ---- Public API ----

/**
 * Test if a semtrex pattern matches a tree. Returns boolean.
 */
export function match(semtrex: SemNode, tree: SemNode): boolean {
  const { start } = makeFA(semtrex);
  const result = doMatch(start, tree);
  return result.matched;
}

/**
 * Match a semtrex pattern against a tree, returning capture groups.
 * Returns null if no match.
 */
export function matchr(semtrex: SemNode, tree: SemNode): MatchResult[] | null {
  const { start } = makeFA(semtrex);
  const result = doMatch(start, tree);
  if (!result.matched) return null;
  // The cursor is absolute inside the matcher, but results are reported
  // relative to the matched node: every consumer (getMatchedNodes,
  // embodyFromMatch, C's _t_get(match_tree, path)) resolves a path against
  // the tree it matched. For a root this is the same as C's _t_get_path.
  const base = getPath(tree).length;
  const rel = (r: MatchResult): MatchResult =>
    ({ ...r, path: r.path.slice(base), children: r.children.map(rel) });
  return result.groups.map(g => rel(captureToResult(g, tree)));
}

/**
 * Get a specific capture group from match results by symbol.
 */
export function getMatchBySymbol(results: MatchResult[], symbol: SemanticID): MatchResult | undefined {
  for (const r of results) {
    if (semeq(r.symbol, symbol)) return r;
    const found = getMatchBySymbol(r.children, symbol);
    if (found) return found;
  }
  return undefined;
}

/**
 * Extract the matched subtree for a capture group.
 * Returns the nodes from the original tree covered by the match.
 */
export function getMatchedNodes(tree: SemNode, result: MatchResult): SemNode[] {
  const startNode = getByPath(tree, result.path);
  if (!startNode) return [];

  const nodes: SemNode[] = [startNode];
  let n: SemNode | null = startNode;
  for (let i = 1; i < result.siblingsCount; i++) {
    n = nextSibling(n!);
    if (n) nodes.push(n);
  }
  return nodes;
}
