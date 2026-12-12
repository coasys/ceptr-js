import { describe, it, expect } from 'vitest';
import { semeq, NULL_STRUCTURE, type SemanticID } from '../src/semantic-id.js';
import {
  newRoot, newStr, childAt, childCount, getPath, walk,
  clone, treeHash, treeSerialize, treeDeserialize,
  treeToString, treeToJSON, treeFromJSON,
  type SemNode,
} from '../src/tree.js';
import { createBaseSemTable, SYMBOLS, STRUCTURES } from '../src/base-defs.js';
import {
  newProvenance, setProvenance, getProvenance,
  effectiveProvenance, provenanceField, author, time,
  provenanceLevel, levelAtLeast, signingPayload,
  seal, coveredHash,
} from '../src/provenance.js';

const ALICE = 'did:key:alice';
const BOB = 'did:key:bob';

const sem = createBaseSemTable();
sem.defineSymbol(0, NULL_STRUCTURE, 'TASK');
sem.defineSymbol(0, STRUCTURES.CSTRING, 'TITLE');
sem.defineSymbol(0, STRUCTURES.CSTRING, 'STATUS');

function sym(name: string): SemanticID {
  return sem.symbolByName(name)!;
}

/** A TASK with a TITLE and a STATUS child, in the style of the semtrex tests. */
function makeTask(): SemNode {
  const task = newRoot(sym('TASK'));
  newStr(task, sym('TITLE'), 'Ship it');
  newStr(task, sym('STATUS'), 'open');
  return task;
}

describe('newProvenance', () => {
  it('builds a PROVENANCE tree with AUTHOR and TIME', () => {
    const p = newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z' });
    expect(semeq(p.symbol, SYMBOLS.PROVENANCE)).toBe(true);
    expect(childCount(p)).toBe(2);
    expect(semeq(childAt(p, 1)!.symbol, SYMBOLS.AUTHOR)).toBe(true);
    expect(childAt(p, 1)!.surface).toBe(ALICE);
    expect(semeq(childAt(p, 2)!.symbol, SYMBOLS.TIME)).toBe(true);
    expect(childAt(p, 2)!.surface).toBe('2026-12-01T00:00:00Z');
  });

  it('includes optional VIA and PROOF subtrees', () => {
    const p = newProvenance({
      author: ALICE,
      time: '2026-12-01T00:00:00Z',
      via: 'host:example',
      proof: { key: 'key1', signature: 'sig', anchor: 'chain:1' },
    });
    expect(childCount(p)).toBe(4);
    expect(semeq(childAt(p, 3)!.symbol, SYMBOLS.VIA)).toBe(true);
    const proof = childAt(p, 4)!;
    expect(semeq(proof.symbol, SYMBOLS.PROOF)).toBe(true);
    expect(childAt(proof, 1)!.surface).toBe('key1');
    expect(childAt(proof, 2)!.surface).toBe('sig');
    expect(childAt(proof, 3)!.surface).toBe('chain:1');
  });
});

describe('provenance on nodes', () => {
  it('defaults to null and round-trips through set/get', () => {
    const task = makeTask();
    expect(getProvenance(task)).toBeNull();
    const p = newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z' });
    setProvenance(task, p);
    expect(getProvenance(task)).toBe(p);
    setProvenance(task, null);
    expect(getProvenance(task)).toBeNull();
  });

  it('is not a child: paths, counts and walks ignore it', () => {
    const task = makeTask();
    const status = childAt(task, 2)!;
    setProvenance(status, newProvenance({ author: BOB, time: '2026-12-01T00:00:00Z' }));

    expect(childCount(task)).toBe(2);
    expect(childCount(status)).toBe(0);
    expect(getPath(status)).toEqual([2]);
    expect(getProvenance(status)!.parent).toBeNull();

    const visited: string[] = [];
    walk(task, n => visited.push(n.surface === null ? 'x' : String(n.surface)));
    expect(visited).toEqual(['x', 'Ship it', 'open']);
  });

  it('rejects a root without the PROVENANCE symbol', () => {
    const task = makeTask();
    expect(() => setProvenance(task, newRoot(sym('TITLE')))).toThrow('PROVENANCE');
  });

  it('clone copies provenance deeply', () => {
    const task = makeTask();
    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z' }));
    const c = clone(task);

    const cp = getProvenance(c)!;
    expect(cp).not.toBe(getProvenance(task));
    expect(cp.parent).toBeNull();
    expect(provenanceField(cp, SYMBOLS.AUTHOR)).toBe(ALICE);

    // mutating the original provenance does not touch the clone's
    provenanceFieldMutate(getProvenance(task)!);
    expect(provenanceField(cp, SYMBOLS.AUTHOR)).toBe(ALICE);
  });
});

function provenanceFieldMutate(prov: SemNode): void {
  childAt(prov, 1)!.surface = 'did:key:mallory';
}

describe('effectiveProvenance', () => {
  it('inherits through an intact sealed tree provenance', () => {
    const task = makeTask();
    const title = childAt(task, 1)!;
    const status = childAt(task, 2)!;

    expect(effectiveProvenance(title)).toBeNull();

    // the child's own provenance is attached before sealing: a node
    // with its own provenance is outside the covered set, so it does
    // not change the covered hash
    setProvenance(status, newProvenance({ author: BOB, time: '2026-12-02T00:00:00Z' }));
    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z', covers: 'tree' }));
    seal(task);
    expect(effectiveProvenance(title)).toBe(getProvenance(task));
    expect(author(title)).toBe(ALICE);
    expect(time(title)).toBe('2026-12-01T00:00:00Z');

    // the child's own provenance shadows the ancestor's
    expect(author(status)).toBe(BOB);
    expect(author(title)).toBe(ALICE);
    expect(author(task)).toBe(ALICE);
  });
});

describe('provenanceLevel', () => {
  it('defaults by shape of the effective provenance', () => {
    const task = makeTask();
    expect(provenanceLevel(task)).toBe('unsigned');

    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z' }));
    expect(provenanceLevel(task)).toBe('unsigned');

    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z', via: 'host:example' }));
    expect(provenanceLevel(task)).toBe('hosted');

    setProvenance(task, newProvenance({
      author: ALICE, time: '2026-12-01T00:00:00Z', covers: 'tree',
      proof: { key: 'k', signature: 's' },
    }));
    seal(task);
    expect(provenanceLevel(task)).toBe('signed');

    // descendants covered by the sealed tree inherit the level
    expect(provenanceLevel(childAt(task, 1)!)).toBe('signed');
  });

  it('levelAtLeast orders the levels', () => {
    expect(levelAtLeast('unsigned', 'unsigned')).toBe(true);
    expect(levelAtLeast('signed', 'unsigned')).toBe(true);
    expect(levelAtLeast('hosted', 'signed')).toBe(false);
    expect(levelAtLeast('verified', 'signed')).toBe(true);
  });
});

describe('hashing and signing', () => {
  it('treeHash does not change with provenance', () => {
    const task = makeTask();
    const h = treeHash(task);
    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z' }));
    expect(treeHash(task)).toBe(h);

    // the same content said by another agent has the same hash
    const task2 = makeTask();
    setProvenance(task2, newProvenance({ author: BOB, time: '2027-01-01T00:00:00Z' }));
    expect(treeHash(task2)).toBe(h);
  });

  it('signingPayload is deterministic and binds covers+hash+author+time', () => {
    const task = makeTask();
    expect(signingPayload(task)).toBeNull();

    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z' }));
    const p1 = signingPayload(task)!;
    expect(p1).toBe(signingPayload(task));
    expect(p1).toContain('edge'); // default coverage kind
    expect(p1).toContain(coveredHash(task));
    expect(p1).toContain(ALICE);
    expect(p1).toContain('2026-12-01T00:00:00Z');
    expect(p1.split('|')).toHaveLength(6); // ceptr-prov|2|covers|coveredHash|author|time
  });

  it('signingPayload binds the edge through the covered hash', () => {
    const task = makeTask();
    const status = childAt(task, 2)!;
    setProvenance(status, newProvenance({ author: BOB, time: '2026-12-02T00:00:00Z' }));

    const p = signingPayload(status)!;
    expect(p).toContain(coveredHash(status)); // hash binds parent content + index

    // same statement at a different edge signs a different payload
    const other = makeTask();
    setProvenance(childAt(other, 1)!, newProvenance({ author: BOB, time: '2026-12-02T00:00:00Z' }));
    expect(signingPayload(childAt(other, 1)!)).not.toBe(p);
    expect(coveredHash(childAt(other, 1)!)).not.toBe(coveredHash(status));
  });
});

describe('serialization', () => {
  it('binary round-trips provenance', () => {
    const task = makeTask();
    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z' }));
    setProvenance(childAt(task, 2)!, newProvenance({
      author: BOB, time: '2026-12-02T00:00:00Z',
      proof: { key: 'k', signature: 's', anchor: 'a' },
    }));

    const restored = treeDeserialize(treeSerialize(task));
    expect(provenanceField(getProvenance(restored)!, SYMBOLS.AUTHOR)).toBe(ALICE);
    const rStatusProv = getProvenance(childAt(restored, 2)!)!;
    expect(provenanceField(rStatusProv, SYMBOLS.AUTHOR)).toBe(BOB);
    expect(provenanceField(childAt(rStatusProv, 3)!, SYMBOLS.PROOF_SIGNATURE)).toBe('s');
    expect(getProvenance(childAt(restored, 1)!)).toBeNull();
  });

  it('is byte-identical to the old format when no provenance is present', () => {
    const task = makeTask();
    const bytes = treeSerialize(task);
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(12)).toBe(2); // childCount, high bit clear
    // size = node(16B header + 1B null tag)
    //      + leaf(16 + 1B tag + 4B len + 7B "Ship it")
    //      + leaf(16 + 1B tag + 4B len + 4B "open")
    expect(bytes.length).toBe(17 + 28 + 25);
    expect(treeDeserialize(bytes).provenance).toBeNull();
  });

  it('JSON round-trips provenance and stays identical without it', () => {
    const task = makeTask();
    const jsonWithout = treeToJSON(task) as Record<string, unknown>;
    expect('provenance' in jsonWithout).toBe(false);
    expect(treeFromJSON(treeToJSON(task)).provenance).toBeNull();

    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z' }));
    const restored = treeFromJSON(treeToJSON(task));
    expect(provenanceField(getProvenance(restored)!, SYMBOLS.TIME)).toBe('2026-12-01T00:00:00Z');
    // round-trip through real JSON too
    const viaJson = treeFromJSON(JSON.parse(JSON.stringify(treeToJSON(task))));
    expect(provenanceField(getProvenance(viaJson)!, SYMBOLS.AUTHOR)).toBe(ALICE);
  });
});

describe('treeToString', () => {
  it('is unchanged by default and can show provenance on request', () => {
    const task = makeTask();
    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-01T00:00:00Z' }));

    const plain = treeToString(task, sem);
    expect(plain).not.toContain('PROVENANCE');
    // identical output to the same tree without provenance
    expect(plain).toBe(treeToString(makeTask(), sem));

    const shown = treeToString(task, sem, 0, { provenance: true });
    expect(shown).toContain('#(PROVENANCE');
    expect(shown).toContain(`(AUTHOR:"${ALICE}")`);
  });
});

describe('worked example: a STATUS said by a different agent', () => {
  it('attributes each node to its own speaker', () => {
    const task = makeTask();
    const status = childAt(task, 2)!;
    // bob's statement attaches before alice seals — it is outside her coverage
    setProvenance(status, newProvenance({ author: BOB, time: '2026-12-11T10:00:00Z' }));
    setProvenance(task, newProvenance({ author: ALICE, time: '2026-12-10T09:00:00Z', covers: 'tree' }));
    seal(task);

    // alice said the TASK, bob said the STATUS, alice covers the TITLE
    expect(author(task)).toBe(ALICE);
    expect(author(childAt(task, 1)!)).toBe(ALICE);
    expect(author(status)).toBe(BOB);
  });
});
