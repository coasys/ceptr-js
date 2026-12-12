# ceptr-js

Semantic trees and Semtrex pattern matching in TypeScript — a port of the [Ceptr](https://github.com/zippy/ceptr) C implementation.

Provides a universal data structure for representing hierarchical data with semantic meaning, plus a powerful pattern matching and transformation engine.

## Install

```bash
npm install ceptr-js
```

## Quick Start

```typescript
import {
  createBaseSemTable, NULL_STRUCTURE, STRUCTURES,
  newRoot, newStr, newInt,
  parseSemtrex, match, matchr, getMatchBySymbol, getMatchedNodes,
  embodyFromMatch, dumpSemtrex,
} from 'ceptr-js';

// 1. Create a semantic table and define your symbols
const sem = createBaseSemTable();
sem.defineSymbol(0, NULL_STRUCTURE, 'TASK');
sem.defineSymbol(0, STRUCTURES.CSTRING, 'TITLE');
sem.defineSymbol(0, STRUCTURES.CSTRING, 'STATUS');
sem.defineSymbol(0, STRUCTURES.INTEGER, 'PRIORITY');

// 2. Build a semantic tree
const task = newRoot(sem.symbolByName('TASK')!);
newStr(task, sem.symbolByName('TITLE')!, 'Build semtrex');
newStr(task, sem.symbolByName('STATUS')!, 'in-progress');
newInt(task, sem.symbolByName('PRIORITY')!, 1);

// 3. Match against a Semtrex pattern
const stx = parseSemtrex(sem, '/TASK/(TITLE,STATUS,.*)');
match(stx, task);  // => true

// 4. Capture groups — extract data from the tree
const stx2 = parseSemtrex(sem, '/TASK/<TITLE:TITLE>');
const results = matchr(stx2, task);
const nodes = getMatchedNodes(task, results![0]);
nodes[0].surface;  // => 'Build semtrex'

// 5. Embody — turn capture groups into a new tree
const embodied = embodyFromMatch(results!, task);
embodied!.surface;  // => 'Build semtrex'
```

## Core Concepts

### Semantic Trees

Every node (`SemNode`) carries three things:
- A **symbol** (`SemanticID`) — what the node represents
- A **surface** — the node's data value (number, string, boolean, SemanticID, Uint8Array, or null)
- An ordered list of **children** — other SemNodes

Symbols and structures are registered in a `SemTable`, which maps SemanticIDs to human-readable labels and structural metadata. The system comes with built-in structures (`INTEGER`, `FLOAT`, `CSTRING`, `SYMBOL`, `BLOB`, etc.) and semtrex-related symbols.

### Semtrex (Semantic Tree Regular Expressions)

Semtrex is a pattern matching language for semantic trees, analogous to regular expressions for strings. A semtrex pattern is parsed into a tree, compiled to a Thompson NFA, and matched against target trees using backtracking.

## API Reference

### Semantic IDs

```typescript
import { sid, semeq, SemanticType, NULL_SYMBOL, NULL_STRUCTURE } from 'ceptr-js';

const mySym = sid(0, SemanticType.SYMBOL, 42);
semeq(mySym, mySym);  // => true
```

### Definition Registry

```typescript
import { createBaseSemTable, STRUCTURES, NULL_STRUCTURE } from 'ceptr-js';

const sem = createBaseSemTable();

// Define symbols (returns a SemanticID)
const TASK   = sem.defineSymbol(0, NULL_STRUCTURE, 'TASK');
const TITLE  = sem.defineSymbol(0, STRUCTURES.CSTRING, 'TITLE');
const COUNT  = sem.defineSymbol(0, STRUCTURES.INTEGER, 'COUNT');

// Define composite structures
const POINT  = sem.defineStructure(0, 'POINT', latSym, lonSym);

// Look up by name
sem.symbolByName('TASK');       // => SemanticID
sem.structureByName('POINT');   // => SemanticID
sem.getSymbolLabel(TASK);       // => 'TASK'
```

### Tree Creation

```typescript
import { newRoot, newNode, newInt, newStr, newSym, newEmpty } from 'ceptr-js';

const root  = newRoot(TASK);                // null surface, no parent
const title = newStr(root, TITLE, 'hello'); // string surface, appended to root
const count = newInt(root, COUNT, 42);      // integer surface
const sym   = newSym(root, REF, otherSym);  // SemanticID surface
const empty = newEmpty(root, CONTAINER);    // null surface child
const any   = newNode(root, SYM, value);    // any surface type
```

### Tree Navigation

```typescript
import {
  childAt, getParent, root, nextSibling,
  nodeIndex, childCount, findChild,
  getPath, getByPath, pathEqual,
} from 'ceptr-js';

childAt(node, 1);          // 1-indexed child access
getParent(node);           // parent node (null if root)
root(node);                // walk up to tree root
nextSibling(node);         // next sibling (null if last)
nodeIndex(node);           // 1-indexed position in parent (0 if root)
childCount(node);          // number of children
findChild(node, symbol);   // first child matching symbol

getPath(node);             // => [1, 2, 1] (path from root)
getByPath(root, [1, 2]);   // navigate by path
pathEqual(a, b);           // compare paths
```

### Tree Mutation

```typescript
import {
  clone, detach, detachByPtr, replaceChild,
  addChild, morph, replaceNode, insertAt,
} from 'ceptr-js';

clone(node);                    // deep copy (detached from parent)
detach(parent, 2);              // remove child at index 2, returns it
detachByPtr(parent, childNode); // remove specific child by reference
replaceChild(parent, 2, newN);  // swap child at index 2, returns old
addChild(parent, node);         // append (detaches from old parent)
morph(dst, src);                // change symbol/surface in-place, keep children
replaceNode(target, repl);      // replace contents in-place, keep position
insertAt(root, [1, 2], node);   // insert at path, shift siblings right
```

### Tree Walking

```typescript
import { walk, nextInWalk } from 'ceptr-js';

// Visit all nodes depth-first
walk(tree, node => console.log(node.surface));

// Step-by-step traversal
let n = tree;
while (n) {
  console.log(n.surface);
  n = nextInWalk(n);
}
```

### Hashing

```typescript
import { treeHash } from 'ceptr-js';

const h = treeHash(tree);  // => unsigned 32-bit FNV-1a hash
// Covers symbol + surface + all children recursively
// Identical trees produce identical hashes
```

### Serialization

```typescript
import {
  treeToString, treeFromString,
  treeToJSON, treeFromJSON,
  treeSerialize, treeDeserialize,
} from 'ceptr-js';

// Human-readable string format
const str = treeToString(tree, sem);
//   (TASK
//     (TITLE:"Build semtrex")
//     (PRIORITY:1))
const restored = treeFromString(str, sem);

// JSON roundtrip
const json = treeToJSON(tree, sem);
const fromJson = treeFromJSON(json);

// Compact binary format (for storage/transport)
const bytes = treeSerialize(tree);   // => Uint8Array
const fromBin = treeDeserialize(bytes);
```

### Semtrex Pattern Matching

```typescript
import {
  parseSemtrex, dumpSemtrex,
  match, matchr,
  getMatchBySymbol, getMatchedNodes,
} from 'ceptr-js';

// Parse a pattern
const stx = parseSemtrex(sem, '/TASK/(TITLE,STATUS,.*)');

// Convert back to string (for debugging)
dumpSemtrex(stx, sem);  // => '/TASK/(TITLE,STATUS,.*)'

// Simple match test
match(stx, tree);  // => boolean

// Match with capture groups
const results = matchr(parseSemtrex(sem, '/TASK/<TITLE:TITLE>'), tree);
if (results) {
  const titleMatch = getMatchBySymbol(results, TITLE);
  const nodes = getMatchedNodes(tree, titleMatch!);
  // nodes[0].surface => 'Build semtrex'
}
```

### Tree Transformation

```typescript
import {
  embodyFromMatch, stxReplace, matchResultsToSemMap,
} from 'ceptr-js';

// Embody: create new tree from capture groups
const embodied = embodyFromMatch(results!, tree);

// Find-and-replace using semtrex
stxReplace(tree, t => matchr(pattern, t), replacementNode);

// Convert match results to a semantic map (for template filling)
const semMap = matchResultsToSemMap(results!, tree);
// Returns: (SEMANTIC_MAP
//   (SEMANTIC_LINK
//     (USAGE: <group symbol>)
//     (REPLACEMENT_VALUE: <matched subtree>))
//   ...)
```

## Semtrex Pattern Syntax

| Pattern | Meaning |
|---|---|
| `/SYMBOL` | Match a specific symbol at the root |
| `/.` | Match any symbol |
| `/SYMBOL=42` | Match symbol with a specific integer value |
| `/SYMBOL=3.14` | Match symbol with a float value |
| `/SYMBOL="hello"` | Match symbol with a string value |
| `/SYMBOL='x'` | Match symbol with a char value |
| `/SYMBOL!=99` | Match symbol with negated value |
| `/SYMBOL={1,2,3}` | Match symbol with value in set |
| `/A/(B,C,D)` | Match children sequence (prefix-matching) |
| `/A/B` | Descend — match B as first child of A |
| `/A\|B` | Alternation — match A or B |
| `/.+` | One or more of any symbol |
| `/.*` | Zero or more of any symbol |
| `/.?` | Optional (zero or one) |
| `/~A` | Negation — match if A does not match |
| `/!A` | Symbol-not — match any symbol except A |
| `/{A,B}` | Symbol set — match A or B |
| `/!{A,B}` | Negated symbol set |
| `/%SYMBOL` | Walk — find symbol anywhere in subtree |
| `/<NAME:pattern>` | Capture group — capture matched nodes as NAME |

## Agent-centric trees (provenance)

A semantic tree says *what* is said. In an agent-centric system every statement also carries *who* said it, *when*, and *with what proof*. That extra layer is **provenance**.

Provenance attaches to a node without being a child: `children`, paths, `childCount`, walks, hashes and matching never see it. It describes the edge from the node's parent to it (for a root: the whole tree). It is itself a semantic tree, so a semtrex can match it like any other tree. A tree with no provenance is still a valid tree — everything works as before.

A provenance covers exactly what its signature covers. Its `COVERS` field picks one of two kinds:

- `COVERS edge` — a **statement**. The author vouches for this node only: its symbol, its surface, and its place under its parent. Never for its descendants. This is the default when `COVERS` is absent.
- `COVERS tree` — a signed **expression**. The author vouches for this node and for every descendant that has no provenance of its own.

`coveredHash(node)` is the deterministic hash of the covered content. For `edge` it binds the node (symbol and surface) to the identity of its parent (symbol and surface), not to its siblings, so statements by other agents can be added next to it. A claim whose stamped hash no longer fits vouches for nothing: no author, no time, level `unsigned`. For `tree` it covers the whole subtree, except that a descendant with its own provenance is replaced by nothing — it is a separate statement, so adding or removing it does not change the hash. Child order of covered children counts. `seal(node)` stamps `COVERED_HASH = coveredHash(node)` into the provenance — call it before signing.

A node without its own provenance inherits only through an intact sealed tree: `effectiveProvenance` walks to the nearest provenance-bearing ancestor and requires `COVERS tree`, a `COVERED_HASH`, and `coveredHash` still equal to it. An `edge` provenance never covers descendants. A missing or stale hash never does either — grafting an unsigned node under someone's signed tree does not read as "said by" them. `provenanceSource(node)` reports `'own' | 'covered' | 'none'`; `isCoverageIntact(node)` reports whether its own seal still matches.

```typescript
import { newProvenance, setProvenance, seal, author, signingPayload } from 'ceptr-js';

const task = newRoot(TASK);
setProvenance(task, newProvenance({
  author: 'did:key:alice',          // agent id
  time: '2026-12-10T09:00:00Z',     // ISO 8601 — a claim by the author
  covers: 'tree',                   // optional: 'edge' | 'tree' (default 'edge')
  // via: 'host:example',           // optional: relaying host of an unsigned statement
  // proof: { key, signature, anchor },  // optional attestation
}));
newStr(task, TITLE, 'Build semtrex');
seal(task);                         // stamps COVERED_HASH — then sign signingPayload(task)

author(task);            // => 'did:key:alice'
author(childAt(task,1)); // => 'did:key:alice' (covered by the sealed tree)
signingPayload(task);    // => 'ceptr-prov|2|tree|<coveredHash>|did:key:alice|2026-12-10T09:00:00Z'
```

Symbols: `PROVENANCE` (TREE) with `AUTHOR`, `TIME`, optional `COVERS` and `COVERED_HASH`, optional `VIA`, optional `PROOF` (`PROOF_KEY`, `PROOF_SIGNATURE`, optional `PROOF_ANCHOR`). All fields are `CSTRING`s — the library treats them as opaque.

`treeHash` never includes provenance — the hash names the content, so the same content said by two agents has one hash. `signingPayload(node)` is the deterministic string a signature covers: `ceptr-prov|2|<covers>|<coveredHash>|<author>|<time>`. The library computes the covered hash and compares it against `COVERED_HASH`; verifying that a signature actually signs the payload stays with the caller.

### Provenance clauses in semtrex

A `{...}` clause directly after a symbol/value/any atom constrains the *effective* provenance of the node that atom matches. Clauses combine with `,` = AND. `match`/`matchr` take an optional third argument `ctx?: ProvenanceContext` supplying `self`, `level(node)` and `hasRole(author, role)`.

| Clause | Meaning |
|---|---|
| `{by:"did:key:alice"}` | effective author is this id |
| `{by:$self}` | effective author is `ctx.self` |
| `{by:@ROLE}` | `ctx.hasRole(author, "ROLE")` holds |
| `{by:<NAME>}` | capture the author id under symbol NAME (`MatchResult.author`) |
| `{by:^}` | effective author equals the parent node's (e.g. "this field was said by the creator of the record") |
| `{own}` | the node carries its own provenance, not an inherited one |
| `{level>=signed}` | provenance level at least `unsigned`/`hosted`/`signed`/`verified` |
| `{at<"T"}` `{at>"T"}` `{at<="T"}` `{at>="T"}` | TIME string-compares against ISO 8601 `T` |

A node with no effective provenance fails any `by`/`at` clause and passes `level>=unsigned`. `by:$self` without `ctx.self` and `by:@ROLE` without `ctx.hasRole` simply don't match. Default `level`: no provenance → `unsigned`; `VIA` without `PROOF` → `hosted`; `PROOF` present → `signed`; `verified` only comes from a caller-supplied `ctx.level`. A broken seal (COVERED_HASH no longer matches the covered content) is always `unsigned` — for the sealed node and for anything that would inherit through it — even when `ctx.level` is supplied.

```typescript
// TASK said by alice, whose STATUS child was said by bob:
match(parseSemtrex(sem, '/TASK{by:"did:key:alice"}/(TITLE,STATUS{by:"did:key:bob"})'), task);

// at least 2 distinct members said "accept" — no counting inside the FSA:
const results = matchr(parseSemtrex(sem, '/VOTES/<VOTE:VOTE="accept"{by:@MEMBER}>+'), votes, ctx);
distinctAuthors(results!.flatMap(r => getMatchedNodes(votes, r))).length >= 2;
```

Deliberately left out: no cryptography (the library never signs or verifies; `verified` is the host's call via `ctx.level`), `TIME` is a claim not a fact, and no counting inside the FSA (`distinctAuthors` works on collected nodes).

## Architecture

```
semantic-id.ts          Core type system (SemanticID, SemanticType)
    |
    v
tree.ts                 SemNode CRUD, navigation, mutation, serialization
    |
    v
sem-table.ts            Definition registry (symbols, structures)
base-defs.ts            Built-in system definitions
    |
    v
semtrex-types.ts        FSA state machine types
    |
    v
semtrex-parser.ts       Tokenizer + recursive-descent parser + dumpSemtrex
    |
    v
semtrex-fsa.ts          Thompson NFA construction
    |
    v
semtrex-match.ts        Backtracking NFA matcher
    |
    v
semtrex-replace.ts      Tree transformation (embody, replace, semantic maps)
```

## Scripts

```bash
npm run build        # Compile TypeScript to dist/
npm test             # Run tests (vitest)
npm run test:watch   # Watch mode
npm run typecheck    # Type-check without emitting
```

## License

Copyright (C) 2013-2025, Ceptr LLC & The MetaCurrency Project (Eric Harris-Braun, Arthur Brock, et. al.)

This program is free software: you can redistribute it and/or modify it under the terms of the license provided in the LICENSE file (GPLv3).

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
