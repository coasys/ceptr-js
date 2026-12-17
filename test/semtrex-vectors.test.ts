// Shared cross-implementation capture vectors. The same JSON file lives in
// ceptr-rs (tests/vectors/semtrex-captures.json); both must pass it unchanged.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createBaseSemTable } from '../src/base-defs.js';
import { NULL_STRUCTURE, type SemanticID } from '../src/semantic-id.js';
import { newRoot, newEmpty, childAt, type SemNode } from '../src/tree.js';
import { parseSemtrex } from '../src/semtrex-parser.js';
import { matchr, type MatchResult } from '../src/semtrex-match.js';

interface Capture { symbol: string; path: number[]; siblings: number; children: Capture[] }
interface Vector { name: string; pattern: string; tree: string; subtree?: number[]; match: boolean; captures: Capture[] }

const file = JSON.parse(readFileSync(new URL('./vectors/semtrex-captures.json', import.meta.url), 'utf8'));
const vectors: Vector[] = file.vectors;

const sem = createBaseSemTable();
const syms = new Map<string, SemanticID>();
for (const name of file.symbols as string[]) syms.set(name, sem.defineSymbol(0, NULL_STRUCTURE, name));

function buildTree(text: string): SemNode {
  const toks = text.match(/\(|\)|[^\s()]+/g)!;
  let i = 0;
  function node(parent: SemNode | null): SemNode {
    expect(toks[i++]).toBe('(');
    const sym = syms.get(toks[i++])!;
    const n = parent ? newEmpty(parent, sym) : newRoot(sym);
    while (toks[i] !== ')') node(n);
    i++;
    return n;
  }
  return node(null);
}

function toCapture(r: MatchResult): Capture {
  return {
    symbol: sem.getSymbolLabel(r.symbol)!,
    path: r.path,
    siblings: r.siblingsCount,
    children: r.children.map(toCapture),
  };
}

describe('shared semtrex capture vectors', () => {
  for (const v of vectors) {
    it(`${v.name}: ${v.pattern}`, () => {
      let t = buildTree(v.tree);
      for (const i of v.subtree ?? []) t = childAt(t, i)!;
      const r = matchr(parseSemtrex(sem, v.pattern), t);
      expect(r !== null).toBe(v.match);
      if (r) expect(r.map(toCapture)).toEqual(v.captures);
    });
  }
});
