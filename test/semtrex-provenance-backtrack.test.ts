import { describe, it, expect } from 'vitest';
import { createBaseSemTable, NULL_STRUCTURE, STRUCTURES, newRoot, newStr, parseSemtrex, matchr, newProvenance, setProvenance } from '../src/index.js';
describe('backtrack', () => {
  it('drops author captures from abandoned branches', () => {
    const sem = createBaseSemTable();
    const T = sem.defineSymbol(0, NULL_STRUCTURE, 'T');
    const A = sem.defineSymbol(0, STRUCTURES.CSTRING, 'A');
    const B = sem.defineSymbol(0, STRUCTURES.CSTRING, 'B');
    sem.defineSymbol(0, STRUCTURES.CSTRING, 'WHO');
    sem.defineSymbol(0, STRUCTURES.CSTRING, 'WHO2');
    const t = newRoot(T);
    const a = newStr(t, A, 'x'); setProvenance(a, newProvenance({ author: 'alice', time: '2026-01-01T00:00:00Z' }));
    const b = newStr(t, B, 'y'); setProvenance(b, newProvenance({ author: 'bob', time: '2026-01-01T00:00:00Z' }));
    // first branch: A captured as WHO, then needs A again -> fails; second branch: A captured as WHO2, then B
    const r = matchr(parseSemtrex(sem, '/T/((A{by:<WHO>},A)|(A{by:<WHO2>},B))'), t);
    expect(r).not.toBeNull();
    expect(r!.filter(x => x.author).length).toBe(1);
  });
});
