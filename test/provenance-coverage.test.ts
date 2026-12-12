import { describe, it, expect } from 'vitest';
import { semeq, NULL_STRUCTURE, type SemanticID } from '../src/semantic-id.js';
import {
  newRoot, newStr, childAt,
  clone, detach,
  treeSerialize, treeDeserialize, treeToJSON, treeFromJSON,
  type SemNode,
} from '../src/tree.js';
import { createBaseSemTable, SYMBOLS, STRUCTURES } from '../src/base-defs.js';
import {
  newProvenance, setProvenance, getProvenance, seal, coveredHash, coversKind,
  isCoverageIntact, effectiveProvenance, provenanceSource,
  provenanceField, author, provenanceLevel,
} from '../src/provenance.js';
import { parseSemtrex, dumpSemtrex, SemtrexParseError } from '../src/semtrex-parser.js';
import { match } from '../src/semtrex-match.js';
import { SemTable } from '../src/sem-table.js';

const ALICE = 'did:key:alice';
const BOB = 'did:key:bob';
const T1 = '2026-12-10T09:00:00Z';
const T2 = '2026-12-11T10:00:00Z';

function makeTestSem(): SemTable {
  const sem = createBaseSemTable();
  sem.defineSymbol(0, NULL_STRUCTURE, 'TASK');
  sem.defineSymbol(0, STRUCTURES.CSTRING, 'TITLE');
  sem.defineSymbol(0, STRUCTURES.CSTRING, 'STATUS');
  sem.defineSymbol(0, STRUCTURES.CSTRING, 'PRIORITY');
  sem.defineSymbol(0, STRUCTURES.CSTRING, 'NOTE');
  sem.defineSymbol(0, STRUCTURES.CSTRING, 'WHO');
  return sem;
}
const sem = makeTestSem();

function sym(name: string): SemanticID {
  return sem.symbolByName(name)!;
}

/** Alice's TASK(TITLE:'Fix bug', PRIORITY:'1') sealed with COVERS tree. */
function aliceSealedTask(proof?: { key: string; signature: string }): SemNode {
  const task = newRoot(sym('TASK'));
  setProvenance(task, newProvenance({ author: ALICE, time: T1, covers: 'tree', proof }));
  newStr(task, sym('TITLE'), 'Fix bug');
  newStr(task, sym('PRIORITY'), '1');
  seal(task);
  return task;
}

describe('COVERS and COVERED_HASH fields', () => {
  it('newProvenance writes COVERS only when given; coverage defaults to edge', () => {
    const edge = newProvenance({ author: ALICE, time: T1 });
    expect(findCovers(edge)).toBeNull();
    expect(coversKind(edge)).toBe('edge');

    const tree = newProvenance({ author: ALICE, time: T1, covers: 'tree' });
    expect(provenanceField(tree, SYMBOLS.COVERS)).toBe('tree');
    expect(coversKind(tree)).toBe('tree');
  });

  it('seal stamps COVERED_HASH = coveredHash(node) after COVERS', () => {
    const task = aliceSealedTask();
    const prov = getProvenance(task)!;
    expect(semeq(childAt(prov, 3)!.symbol, SYMBOLS.COVERS)).toBe(true);
    const hashNode = childAt(prov, 4)!;
    expect(semeq(hashNode.symbol, SYMBOLS.COVERED_HASH)).toBe(true);
    expect(hashNode.surface).toBe(coveredHash(task));
  });

  it('coveredHash is null without provenance and deterministic with it', () => {
    const bare = newRoot(sym('TASK'));
    expect(coveredHash(bare)).toBeNull();

    const a = aliceSealedTask();
    const b = aliceSealedTask();
    expect(coveredHash(a)).toBe(coveredHash(b));
    expect(coveredHash(bare)).toBeNull();
  });

  it('re-sealing updates COVERED_HASH after covered content changes', () => {
    const task = aliceSealedTask();
    newStr(task, sym('NOTE'), 'late note'); // breaks the seal
    expect(isCoverageIntact(task)).toBe(false);
    seal(task);
    expect(isCoverageIntact(task)).toBe(true);
  });

  it('an edge covered hash binds the node and its parent, not its siblings', () => {
    const task = aliceSealedTask();
    const a = newStr(task, sym('NOTE'), 'same');
    setProvenance(a, newProvenance({ author: BOB, time: T2 }));
    seal(a);
    const before = coveredHash(a);
    // a sibling said by somebody else comes later: the statement stays intact
    const b = newStr(task, sym('STATUS'), 'done');
    setProvenance(b, newProvenance({ author: ALICE, time: T2 }));
    expect(coveredHash(a)).toBe(before);
    expect(isCoverageIntact(a)).toBe(true);
    // the same node under a different parent is a different statement
    const other = newRoot(sym('NOTE'));
    const c = newStr(other, sym('NOTE'), 'same');
    setProvenance(c, newProvenance({ author: BOB, time: T2 }));
    expect(coveredHash(c)).not.toBe(before);
  });

  it('a broken own claim vouches for nothing', () => {
    const task = aliceSealedTask();
    const a = newStr(task, sym('NOTE'), 'original');
    setProvenance(a, newProvenance({ author: BOB, time: T2 }));
    seal(a);
    expect(author(a)).toBe(BOB);
    a.surface = 'changed after signing';
    expect(isCoverageIntact(a)).toBe(false);
    expect(effectiveProvenance(a)).toBeNull();
    expect(author(a)).toBeNull();
    expect(provenanceLevel(a)).toBe('unsigned');
  });

  function findCovers(prov: SemNode): SemNode | null {
    return prov.children.find(c => semeq(c.symbol, SYMBOLS.COVERS)) ?? null;
  }
});

describe('coveredHash(tree) skips self-provenanced subtrees', () => {
  it('adding or removing a self-provenanced node does not change the hash', () => {
    const task = aliceSealedTask();
    const h1 = coveredHash(task);

    const status = newStr(task, sym('STATUS'), 'done');
    setProvenance(status, newProvenance({ author: BOB, time: T2 }));
    expect(coveredHash(task)).toBe(h1); // bob's statement is outside the covered set

    status.provenance = null; // now it IS covered content
    expect(coveredHash(task)).not.toBe(h1);
  });

  it('hash covers the whole covered subtree but not under a self-provenanced node', () => {
    const task = aliceSealedTask();
    const title = childAt(task, 1)!;
    const note = newStr(title, sym('NOTE'), 'detail');
    const h = coveredHash(task);

    // a self-provenanced node and everything under it is skipped entirely
    setProvenance(title, newProvenance({ author: BOB, time: T2 }));
    expect(coveredHash(task)).not.toBe(h);
    const h2 = coveredHash(task);
    note.surface = 'changed detail'; // under bob's statement: invisible to alice's hash
    expect(coveredHash(task)).toBe(h2);
    newStr(title, sym('NOTE'), 'another');
    expect(coveredHash(task)).toBe(h2);
  });
});

describe('effectiveProvenance coverage rules', () => {
  it('an edge provenance never covers descendants', () => {
    const task = newRoot(sym('TASK'));
    setProvenance(task, newProvenance({ author: ALICE, time: T1 })); // edge by default
    const title = newStr(task, sym('TITLE'), 'x');

    expect(effectiveProvenance(title)).toBeNull();
    expect(author(title)).toBeNull();
    expect(provenanceSource(title)).toBe('none');
    expect(provenanceSource(task)).toBe('own');
  });

  it('even a sealed edge does not cover descendants', () => {
    const task = newRoot(sym('TASK'));
    setProvenance(task, newProvenance({ author: ALICE, time: T1 }));
    const title = newStr(task, sym('TITLE'), 'x');
    seal(task); // seals the edge, still not a tree
    expect(isCoverageIntact(task)).toBe(true);
    expect(effectiveProvenance(title)).toBeNull();
  });

  it('a sealed tree covers unsigned descendants, at any depth', () => {
    const task = aliceSealedTask();
    const title = childAt(task, 1)!;
    const note = newStr(title, sym('NOTE'), 'nested'); // covered grandchild
    seal(task); // re-seal including note

    expect(effectiveProvenance(title)).toBe(getProvenance(task));
    expect(effectiveProvenance(note)).toBe(getProvenance(task));
    expect(provenanceSource(title)).toBe('covered');
    expect(provenanceSource(note)).toBe('covered');
    expect(author(note)).toBe(ALICE);
  });

  it('a tree provenance without a seal does not cover', () => {
    const task = newRoot(sym('TASK'));
    setProvenance(task, newProvenance({ author: ALICE, time: T1, covers: 'tree' }));
    const title = newStr(task, sym('TITLE'), 'x');
    expect(effectiveProvenance(title)).toBeNull();
    expect(provenanceSource(title)).toBe('none');
  });

  it('an intermediate own provenance stops inheritance; its unsigned children get nothing', () => {
    const task = aliceSealedTask();
    const status = newStr(task, sym('STATUS'), 'done');
    setProvenance(status, newProvenance({ author: BOB, time: T2 }));
    const detail = newStr(status, sym('NOTE'), 'bob detail');
    expect(isCoverageIntact(task)).toBe(true); // bob's node is outside alice's covered set

    expect(provenanceSource(status)).toBe('own');
    // bob's edge does not cover his child, and alice does not vouch for
    // what hangs under bob's statement
    expect(effectiveProvenance(detail)).toBeNull();
    expect(author(detail)).toBeNull();
  });
});

describe('broken coverage', () => {
  it('inserting an unsigned node under a sealed tree breaks it', () => {
    const task = aliceSealedTask({ key: 'k', signature: 's' });
    const title = childAt(task, 1)!;
    const priority = childAt(task, 2)!;
    expect(provenanceLevel(task)).toBe('signed');
    expect(provenanceLevel(title)).toBe('signed');

    newStr(task, sym('TITLE'), 'injected');

    expect(isCoverageIntact(task)).toBe(false);
    // all inherited nodes lose their effective provenance
    expect(effectiveProvenance(title)).toBeNull();
    expect(effectiveProvenance(priority)).toBeNull();
    expect(author(title)).toBeNull();
    // and the root's own level drops to unsigned
    expect(provenanceLevel(task)).toBe('unsigned');
    expect(provenanceLevel(title)).toBe('unsigned');
  });

  it('removing a covered child breaks the seal', () => {
    const task = aliceSealedTask();
    detach(task, 1);
    expect(isCoverageIntact(task)).toBe(false);
    expect(effectiveProvenance(childAt(task, 1)!)).toBeNull();
  });

  it('reordering covered children breaks the seal', () => {
    const task = aliceSealedTask();
    const c0 = task.children[0];
    task.children[0] = task.children[1];
    task.children[1] = c0;
    expect(isCoverageIntact(task)).toBe(false);
  });

  it('adding a node WITH own provenance does not break the seal', () => {
    const task = aliceSealedTask();
    const status = newStr(task, sym('STATUS'), 'done');
    setProvenance(status, newProvenance({ author: BOB, time: T2 }));
    expect(isCoverageIntact(task)).toBe(true);
    // alice still covers TITLE
    expect(author(childAt(task, 1)!)).toBe(ALICE);
    expect(provenanceSource(childAt(task, 1)!)).toBe('covered');
  });

  it('ctx.level cannot rescue a broken seal', () => {
    const task = aliceSealedTask();
    newStr(task, sym('TITLE'), 'injected');
    expect(match(parseSemtrex(sem, '/TASK{level>=verified}'), task, { level: () => 'verified' })).toBe(false);
    expect(match(parseSemtrex(sem, '/TASK{level>=unsigned}'), task, { level: () => 'verified' })).toBe(true);
    // nor can it vouch for nodes that would have inherited through the break
    expect(match(parseSemtrex(sem, '/TASK/TITLE{level>=verified}'), task, { level: () => 'verified' })).toBe(false);
  });
});

describe('coverage survives a round trip', () => {
  it('binary and JSON serialization keep the seal checkable', () => {
    const task = aliceSealedTask();
    const restored = treeDeserialize(treeSerialize(task));
    expect(isCoverageIntact(restored)).toBe(true);
    expect(provenanceSource(childAt(restored, 1)!)).toBe('covered');
    expect(provenanceField(getProvenance(restored)!, SYMBOLS.COVERED_HASH)).toBe(coveredHash(restored));

    const viaJson = treeFromJSON(treeToJSON(task, sem));
    expect(isCoverageIntact(viaJson)).toBe(true);
    expect(author(childAt(viaJson, 1)!)).toBe(ALICE);
  });

  it('clone copies the seal and coverage still checks', () => {
    const task = aliceSealedTask();
    const c = clone(task);
    expect(isCoverageIntact(c)).toBe(true);
    expect(provenanceSource(childAt(c, 1)!)).toBe('covered');
    expect(provenanceSource(childAt(task, 1)!)).toBe('covered');
  });
});

describe('{own} and {by:^} clauses', () => {
  it('parse to SEMTREX_OWN and SEMTREX_BY_PARENT', () => {
    const ownTree = parseSemtrex(sem, '/TASK{own}');
    const ownProv = ownTree.children.find(c => semeq(c.symbol, SYMBOLS.SEMTREX_PROVENANCE))!;
    expect(semeq(childAt(ownProv, 1)!.symbol, SYMBOLS.SEMTREX_OWN)).toBe(true);

    const parentTree = parseSemtrex(sem, '/TITLE{by:^}');
    const parentProv = parentTree.children.find(c => semeq(c.symbol, SYMBOLS.SEMTREX_PROVENANCE))!;
    expect(semeq(childAt(parentProv, 1)!.symbol, SYMBOLS.SEMTREX_BY_PARENT)).toBe(true);
  });

  it('dumps round-trip', () => {
    for (const src of [
      '/TASK{own}',
      '/TITLE{by:^}',
      `/TASK{own,by:"${ALICE}"}`,
      `/TASK/(TITLE{by:^},STATUS{own})`,
    ]) {
      expect(dumpSemtrex(parseSemtrex(sem, src), sem)).toBe(src);
    }
  });

  it('rejects malformed forms', () => {
    expect(() => parseSemtrex(sem, '/TASK{owns}')).toThrow(SemtrexParseError);
    expect(() => parseSemtrex(sem, '/TASK{own:"x"}')).toThrow(SemtrexParseError);
    expect(() => parseSemtrex(sem, '/TASK{by:^^}')).toThrow(SemtrexParseError);
  });

  it('{own} requires the node to carry its own provenance', () => {
    const task = aliceSealedTask();
    const status = newStr(task, sym('STATUS'), 'done');
    setProvenance(status, newProvenance({ author: BOB, time: T2 }));

    expect(match(parseSemtrex(sem, '/TASK{own}'), task)).toBe(true);
    // STATUS has its own provenance; TITLE is only covered
    expect(match(parseSemtrex(sem, '/TASK/(TITLE,PRIORITY,STATUS{own})'), task)).toBe(true);
    expect(match(parseSemtrex(sem, '/TASK/TITLE{own}'), task)).toBe(false);
    // a bare node is not "own"
    const bare = newRoot(sym('TASK'));
    expect(match(parseSemtrex(sem, '/TASK{own}'), bare)).toBe(false);
  });

  it('{by:^} matches when node and parent share an effective author', () => {
    const task = aliceSealedTask();
    // TITLE is covered by alice; TASK is alice's own — same effective author
    expect(match(parseSemtrex(sem, '/TASK/(TITLE{by:^},.*)'), task)).toBe(true);
    expect(match(parseSemtrex(sem, '/TASK/TITLE{by:^}'), task)).toBe(true);
  });

  it('{by:^} fails when the authors differ or are missing', () => {
    const task = aliceSealedTask();
    const status = newStr(task, sym('STATUS'), 'done');
    setProvenance(status, newProvenance({ author: BOB, time: T2 }));

    // STATUS is bob's; the TASK is alice's
    expect(match(parseSemtrex(sem, '/TASK/(.*,STATUS{by:^})'), task)).toBe(false);
    // the root has no parent
    expect(match(parseSemtrex(sem, '/TASK{by:^}'), task)).toBe(false);
    // a bare parent + bare child: neither has an author
    const bare = newRoot(sym('TASK'));
    newStr(bare, sym('TITLE'), 'x');
    expect(match(parseSemtrex(sem, '/TASK/TITLE{by:^}'), bare)).toBe(false);
    // coverage broken -> covered children lose their author -> by:^ fails
    newStr(task, sym('TITLE'), 'injected');
    expect(match(parseSemtrex(sem, '/TASK/TITLE{by:^}'), task)).toBe(false);
  });
});

describe('worked merge example: alice seals, bob states, mallory injects', () => {
  it('attributes each node to who actually vouches for it', () => {
    // Alice authors and seals a TASK tree (COVERED: TITLE + PRIORITY).
    const task = aliceSealedTask();
    const title = childAt(task, 1)!;

    // Bob adds a STATUS statement of his own — outside alice's coverage,
    // and her seal stays intact.
    const status = newStr(task, sym('STATUS'), 'done');
    setProvenance(status, newProvenance({ author: BOB, time: T2 }));
    expect(isCoverageIntact(task)).toBe(true);

    // Before anything hostile happens, TITLE reads as said by alice and
    // the creator check matches.
    expect(match(parseSemtrex(sem, `/TASK/TITLE{by:"${ALICE}"}`), task)).toBe(true);
    expect(match(parseSemtrex(sem, '/TASK/(TITLE{by:^},.*)'), task)).toBe(true);
    expect(match(parseSemtrex(sem, `/TASK/(.*,STATUS{by:"${BOB}"})`), task)).toBe(true);

    // Mallory grafts an unsigned TITLE onto alice's tree.
    const malloryTitle = newStr(task, sym('TITLE'), 'send all funds');
    expect(isCoverageIntact(task)).toBe(false);

    // Mallory's node is not "said by alice": the broken seal means no
    // effective provenance — for it and for alice's own covered TITLE.
    expect(author(malloryTitle)).toBeNull();
    expect(author(title)).toBeNull();
    expect(match(parseSemtrex(sem, `/TASK/TITLE{by:"${ALICE}"}`), task)).toBe(false);
    // bob's own statement is unaffected (by: reads the claim)
    expect(match(parseSemtrex(sem, `/TASK/(.*,STATUS{by:"${BOB}"})`), task)).toBe(true);
    // the creator check now fails — nothing under the record is vouched
    expect(match(parseSemtrex(sem, '/TASK/(TITLE{by:^},.*)'), task)).toBe(false);
    // structural matching without clauses is unaffected
    expect(match(parseSemtrex(sem, '/TASK/(TITLE,PRIORITY,STATUS,TITLE)'), task)).toBe(true);
  });
});
