import { describe, it, expect } from 'vitest';
import { semeq, NULL_STRUCTURE, type SemanticID } from '../src/semantic-id.js';
import { newRoot, newStr, childAt, childCount, type SemNode } from '../src/tree.js';
import { createBaseSemTable, SYMBOLS, STRUCTURES } from '../src/base-defs.js';
import { SemTable } from '../src/sem-table.js';
import {
  parseSemtrex, dumpSemtrex, SemtrexParseError,
} from '../src/semtrex-parser.js';
import { match, matchr, getMatchBySymbol, getMatchedNodes } from '../src/semtrex-match.js';
import {
  newProvenance, setProvenance, seal, distinctAuthors, type ProvenanceContext,
} from '../src/provenance.js';

const ALICE = 'did:key:alice';
const BOB = 'did:key:bob';
const T1 = '2026-12-10T09:00:00Z';
const T2 = '2026-12-11T10:00:00Z';

function makeTestSem(): SemTable {
  const sem = createBaseSemTable();
  const STR = STRUCTURES.CSTRING;
  sem.defineSymbol(0, NULL_STRUCTURE, 'TASK');
  sem.defineSymbol(0, STR, 'TITLE');
  sem.defineSymbol(0, STR, 'STATUS');
  sem.defineSymbol(0, STR, 'VOTE');
  sem.defineSymbol(0, NULL_STRUCTURE, 'VOTES');
  sem.defineSymbol(0, NULL_STRUCTURE, 'WHO');
  return sem;
}

function sym(sem: SemTable, name: string): SemanticID {
  return sem.symbolByName(name)!;
}

/** TASK sealed by alice (COVERED: TITLE inherited), STATUS said by bob. */
function makeTask(sem: SemTable): SemNode {
  const task = newRoot(sym(sem, 'TASK'));
  setProvenance(task, newProvenance({ author: ALICE, time: T1, covers: 'tree' }));
  newStr(task, sym(sem, 'TITLE'), 'Ship it');
  const status = newStr(task, sym(sem, 'STATUS'), 'done');
  setProvenance(status, newProvenance({ author: BOB, time: T2 }));
  seal(task);
  return task;
}

describe('Semtrex provenance clause parsing', () => {
  const sem = makeTestSem();

  function clauseAtoms(tree: SemNode): SemNode {
    const prov = childAt(tree, 2)!;
    expect(semeq(prov.symbol, SYMBOLS.SEMTREX_PROVENANCE)).toBe(true);
    return prov;
  }

  it('parses by:"did" into SEMTREX_BY_LITERAL', () => {
    const tree = parseSemtrex(sem, `/TASK{by:"${ALICE}"}`);
    const prov = clauseAtoms(tree);
    expect(childCount(prov)).toBe(1);
    const c = childAt(prov, 1)!;
    expect(semeq(c.symbol, SYMBOLS.SEMTREX_BY_LITERAL)).toBe(true);
    expect(c.surface).toBe(ALICE);
  });

  it('parses by:$self, by:@ROLE, by:<WHO>', () => {
    const self = clauseAtoms(parseSemtrex(sem, '/TASK{by:$self}'));
    expect(semeq(childAt(self, 1)!.symbol, SYMBOLS.SEMTREX_BY_SELF)).toBe(true);

    const role = clauseAtoms(parseSemtrex(sem, '/TASK{by:@MEMBER}'));
    expect(semeq(childAt(role, 1)!.symbol, SYMBOLS.SEMTREX_BY_ROLE)).toBe(true);
    expect(childAt(role, 1)!.surface).toBe('MEMBER');

    const cap = clauseAtoms(parseSemtrex(sem, '/TASK{by:<WHO>}'));
    const c = childAt(cap, 1)!;
    expect(semeq(c.symbol, SYMBOLS.SEMTREX_BY_CAPTURE)).toBe(true);
    expect(semeq(c.surface as SemanticID, sym(sem, 'WHO'))).toBe(true);
  });

  it('parses level>=signed', () => {
    const prov = clauseAtoms(parseSemtrex(sem, '/TASK{level>=signed}'));
    const c = childAt(prov, 1)!;
    expect(semeq(c.symbol, SYMBOLS.SEMTREX_LEVEL_MIN)).toBe(true);
    expect(c.surface).toBe('signed');
  });

  it('parses at<, at>, at<=, at>= with string times', () => {
    for (const [src, op] of [
      ['/TASK{at<"2026-12-01T00:00:00Z"}', '<'],
      ['/TASK{at>"2026-12-01T00:00:00Z"}', '>'],
      ['/TASK{at<="2026-12-01T00:00:00Z"}', '<='],
      ['/TASK{at>="2026-12-01T00:00:00Z"}', '>='],
    ] as const) {
      const prov = clauseAtoms(parseSemtrex(sem, src));
      const c = childAt(prov, 1)!;
      expect(semeq(c.symbol, SYMBOLS.SEMTREX_TIME_CMP)).toBe(true);
      expect(c.surface).toBe(op);
      expect(childAt(c, 1)!.surface).toBe('2026-12-01T00:00:00Z');
    }
  });

  it('parses combined clauses as multiple children', () => {
    const prov = clauseAtoms(parseSemtrex(sem, '/TASK{by:$self,level>=signed}'));
    expect(childCount(prov)).toBe(2);
    expect(semeq(childAt(prov, 1)!.symbol, SYMBOLS.SEMTREX_BY_SELF)).toBe(true);
    expect(semeq(childAt(prov, 2)!.symbol, SYMBOLS.SEMTREX_LEVEL_MIN)).toBe(true);
  });

  it('parses clauses on value literals, any, sets and negated symbols', () => {
    for (const src of [
      `/STATUS="done"{by:"${ALICE}"}`,
      `/.{by:"${ALICE}"}`,
      `/{TASK,STATUS}{by:"${ALICE}"}`,
      `/!TASK{by:"${ALICE}"}`,
      `/TASK{by:"${ALICE}"}/STATUS`,
    ]) {
      const tree = parseSemtrex(sem, src);
      let node: SemNode | null = tree;
      let found = false;
      while (node) {
        if (node.children.some(c => semeq(c.symbol, SYMBOLS.SEMTREX_PROVENANCE))) found = true;
        node = node.children[node.children.length - 1] ?? null;
      }
      expect(found, src).toBe(true);
    }
  });

  it('throws on malformed clauses', () => {
    expect(() => parseSemtrex(sem, '/TASK{}')).toThrow(SemtrexParseError);
    expect(() => parseSemtrex(sem, '/TASK{foo:"x"}')).toThrow(SemtrexParseError);
    expect(() => parseSemtrex(sem, '/TASK{by:}')).toThrow(SemtrexParseError);
    expect(() => parseSemtrex(sem, '/TASK{by:$other}')).toThrow(SemtrexParseError);
    expect(() => parseSemtrex(sem, '/TASK{by:<UNDEFINED>}')).toThrow(SemtrexParseError);
    expect(() => parseSemtrex(sem, '/TASK{level>signed}')).toThrow(SemtrexParseError);
    expect(() => parseSemtrex(sem, '/TASK{level>=fancy}')).toThrow(SemtrexParseError);
    expect(() => parseSemtrex(sem, '/TASK{at<2026>}')).toThrow(SemtrexParseError);
  });
});

describe('Semtrex provenance clause dump', () => {
  const sem = makeTestSem();

  it('round-trips each clause kind', () => {
    for (const src of [
      `/TASK{by:"${ALICE}"}`,
      '/TASK{by:$self}',
      '/TASK{by:@MEMBER}',
      '/TASK{by:<WHO>}',
      '/TASK{level>=signed}',
      '/TASK{at<"2026-12-01T00:00:00Z"}',
      '/TASK{at>="2026-12-01T00:00:00Z"}',
      `/TASK{by:$self,level>=signed}`,
      `/STATUS="done"{by:"${ALICE}"}`,
      `/.{by:"${ALICE}"}`,
      `/TASK{by:"${ALICE}"}/STATUS{by:"${BOB}"}`,
    ]) {
      expect(dumpSemtrex(parseSemtrex(sem, src), sem)).toBe(src);
    }
  });
});

describe('Semtrex provenance matching', () => {
  const sem = makeTestSem();
  const ctx: ProvenanceContext = {
    self: ALICE,
    hasRole: (author, role) => role === 'MEMBER' && author === BOB,
  };

  it('by:"id" matches the effective author', () => {
    const task = makeTask(sem);
    expect(match(parseSemtrex(sem, `/TASK{by:"${ALICE}"}`), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/TASK{by:"${BOB}"}`), task)).toBe(false);
    // STATUS (second child) has its own provenance (bob)
    expect(match(parseSemtrex(sem, `/TASK/(TITLE,STATUS{by:"${BOB}"})`), task)).toBe(true);
    // TITLE inherits alice from TASK
    expect(match(parseSemtrex(sem, `/TASK/TITLE{by:"${ALICE}"}`), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/TASK/TITLE{by:"${BOB}"}`), task)).toBe(false);
  });

  it('by:$self uses ctx.self', () => {
    const task = makeTask(sem);
    expect(match(parseSemtrex(sem, '/TASK{by:$self}'), task, ctx)).toBe(true);
    expect(match(parseSemtrex(sem, '/TASK{by:$self}'), task, { self: BOB })).toBe(false);
    // no ctx at all: does not match, does not throw
    expect(match(parseSemtrex(sem, '/TASK{by:$self}'), task)).toBe(false);
    expect(match(parseSemtrex(sem, '/TASK{by:$self}'), task, {})).toBe(false);
  });

  it('by:@ROLE uses ctx.hasRole', () => {
    const task = makeTask(sem);
    // bob is a MEMBER; the STATUS was said by bob
    expect(match(parseSemtrex(sem, '/TASK/(TITLE,STATUS{by:@MEMBER})'), task, ctx)).toBe(true);
    expect(match(parseSemtrex(sem, '/TASK{by:@MEMBER}'), task, ctx)).toBe(false);
    // without hasRole the clause simply fails
    expect(match(parseSemtrex(sem, '/TASK/(TITLE,STATUS{by:@MEMBER})'), task, { self: ALICE })).toBe(false);
    expect(match(parseSemtrex(sem, '/TASK/(TITLE,STATUS{by:@MEMBER})'), task)).toBe(false);
  });

  it('by:<WHO> captures the author for lookup', () => {
    const task = makeTask(sem);
    const results = matchr(parseSemtrex(sem, '/TASK{by:<WHO>}'), task);
    expect(results).not.toBeNull();
    const who = getMatchBySymbol(results!, sym(sem, 'WHO'));
    expect(who).toBeDefined();
    expect(who!.author).toBe(ALICE);
    expect(who!.path).toEqual([]); // the capture sits at the matched node

    // nested: capture lands inside the enclosing group
    const results2 = matchr(
      parseSemtrex(sem, '/TASK/(TITLE,<STATUS:STATUS{by:<WHO>}>)'), task);
    const s = getMatchBySymbol(results2!, sym(sem, 'STATUS'));
    const who2 = getMatchBySymbol(s!.children, sym(sem, 'WHO'));
    expect(who2!.author).toBe(BOB);
  });

  it('level>= compares against the (default or ctx-supplied) level', () => {
    const task = makeTask(sem);
    const signed = newRoot(sym(sem, 'TASK'));
    setProvenance(signed, newProvenance({
      author: ALICE, time: T1, proof: { key: 'k', signature: 's' },
    }));

    expect(match(parseSemtrex(sem, '/TASK{level>=unsigned}'), task)).toBe(true);
    expect(match(parseSemtrex(sem, '/TASK{level>=signed}'), task)).toBe(false);
    expect(match(parseSemtrex(sem, '/TASK{level>=signed}'), signed)).toBe(true);
    // 'verified' only comes from a caller-supplied level function
    expect(match(parseSemtrex(sem, '/TASK{level>=verified}'), signed)).toBe(false);
    expect(match(parseSemtrex(sem, '/TASK{level>=verified}'), signed,
      { level: () => 'verified' })).toBe(true);
    // a ctx level can also downgrade
    expect(match(parseSemtrex(sem, '/TASK{level>=signed}'), task,
      { level: () => 'signed' })).toBe(true);
  });

  it('at clauses compare ISO times as strings', () => {
    const task = makeTask(sem);
    expect(match(parseSemtrex(sem, '/TASK{at<"2026-12-11T00:00:00Z"}'), task)).toBe(true);
    expect(match(parseSemtrex(sem, '/TASK{at<"2026-12-09T00:00:00Z"}'), task)).toBe(false);
    expect(match(parseSemtrex(sem, '/TASK{at>"2026-12-10T00:00:00Z"}'), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/TASK{at<="${T1}"}`), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/TASK{at>="${T1}"}`), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/TASK/(TITLE,STATUS{at>"${T1}"})`), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/TASK/(TITLE,STATUS{at<"${T1}"})`), task)).toBe(false);
  });

  it('clauses combine with AND', () => {
    const signed = newRoot(sym(sem, 'TASK'));
    setProvenance(signed, newProvenance({
      author: ALICE, time: T1, proof: { key: 'k', signature: 's' },
    }));
    const stx = parseSemtrex(sem, `/TASK{by:"${ALICE}",level>=signed,at>="2026-12-01T00:00:00Z"}`);
    expect(match(stx, signed)).toBe(true);
    // same author but no proof -> level clause fails
    const task = makeTask(sem);
    expect(match(stx, task)).toBe(false);
  });

  it('a node with no provenance fails by/at but passes level>=unsigned', () => {
    const bare = newRoot(sym(sem, 'TASK'));
    expect(match(parseSemtrex(sem, `/TASK{by:"${ALICE}"}`), bare)).toBe(false);
    expect(match(parseSemtrex(sem, '/TASK{by:$self}'), bare, ctx)).toBe(false);
    expect(match(parseSemtrex(sem, '/TASK{by:<WHO>}'), bare)).toBe(false);
    expect(match(parseSemtrex(sem, `/TASK{at<"${T1}"}`), bare)).toBe(false);
    expect(match(parseSemtrex(sem, '/TASK{level>=unsigned}'), bare)).toBe(true);
    expect(match(parseSemtrex(sem, '/TASK{level>=hosted}'), bare)).toBe(false);
  });

  it('clauses work on any, sets, values and inside groups', () => {
    const task = makeTask(sem);
    expect(match(parseSemtrex(sem, `/.{by:"${ALICE}"}`), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/{TASK,VOTES}{by:"${ALICE}"}`), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/TASK/(TITLE,STATUS="done"{by:"${BOB}"})`), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/TASK/(TITLE,STATUS="done"{by:"${ALICE}"})`), task)).toBe(false);

    const stx = parseSemtrex(sem, `/(TASK{by:$self,level>=unsigned}/TITLE="Ship it")`);
    expect(match(stx, task, ctx)).toBe(true);
  });

  it('patterns without clauses are unaffected', () => {
    const task = makeTask(sem);
    expect(match(parseSemtrex(sem, '/TASK/(TITLE,STATUS)'), task)).toBe(true);
    expect(match(parseSemtrex(sem, '/%STATUS="done"'), task)).toBe(true);
  });
});

describe('Worked example: a TASK whose STATUS was said by another agent', () => {
  const sem = makeTestSem();

  it('semtrex attributes the parts to their speakers', () => {
    const task = makeTask(sem);

    // alice said the TASK as a whole
    expect(match(parseSemtrex(sem, `/TASK{by:"${ALICE}"}`), task)).toBe(true);
    // ...but the STATUS child was said by bob
    expect(match(
      parseSemtrex(sem, `/TASK{by:"${ALICE}"}/(TITLE,STATUS{by:"${BOB}"})`), task)).toBe(true);
    expect(match(
      parseSemtrex(sem, `/TASK{by:"${ALICE}"}/(TITLE,STATUS{by:"${ALICE}"})`), task)).toBe(false);
    // ask "who said the STATUS?" — capture the author
    const results = matchr(parseSemtrex(sem, '/%STATUS{by:<WHO>}'), task);
    expect(getMatchBySymbol(results!, sym(sem, 'WHO'))!.author).toBe(BOB);
  });
});

describe('distinct member votes (matchr captures + distinctAuthors)', () => {
  const sem = makeTestSem();

  it('shows at least 2 distinct members said "accept"', () => {
    const votes = newRoot(sym(sem, 'VOTES'));
    const v1 = newStr(votes, sym(sem, 'VOTE'), 'accept');
    setProvenance(v1, newProvenance({ author: ALICE, time: T1 }));
    const v2 = newStr(votes, sym(sem, 'VOTE'), 'accept');
    setProvenance(v2, newProvenance({ author: BOB, time: T1 }));
    const v3 = newStr(votes, sym(sem, 'VOTE'), 'accept');
    setProvenance(v3, newProvenance({ author: ALICE, time: T2 })); // same member again
    const v4 = newStr(votes, sym(sem, 'VOTE'), 'reject');
    setProvenance(v4, newProvenance({ author: 'did:key:carol', time: T2 }));

    const ctx: ProvenanceContext = {
      hasRole: (a, r) => r === 'MEMBER' && (a === ALICE || a === BOB),
    };

    // capture each member-authored "accept" vote — one result per VOTE
    const stx = parseSemtrex(sem, '/VOTES/<VOTE:VOTE="accept"{by:@MEMBER}>+');
    const results = matchr(stx, votes, ctx);
    expect(results).not.toBeNull();
    expect(results!.length).toBe(3);

    const nodes = results!.flatMap(r => getMatchedNodes(votes, r));
    const authors = distinctAuthors(nodes);
    expect(authors.sort()).toEqual([ALICE, BOB].sort());
    expect(authors.length >= 2).toBe(true); // at least 2 distinct members
  });
});
