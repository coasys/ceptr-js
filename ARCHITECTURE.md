# Architecture

## Overview

ceptr-js implements two core ideas from the Ceptr project:

1. **Semantic trees** — a universal data structure where every node carries a semantic identifier (symbol) and an optional value.
2. **Semtrex** (Semantic Tree Regular Expressions) — a pattern language for querying and extracting data from semantic trees, analogous to regex for strings.

The codebase is pure TypeScript with zero runtime dependencies.

## Module dependency graph

```
index.ts  (public API)
  │
  ├── semantic-id.ts       ← core type system
  ├── tree.ts              ← semantic tree nodes
  ├── sem-table.ts         ← definition registry
  ├── base-defs.ts         ← built-in symbols & structures
  ├── provenance.ts        ← agent-centric layer (who/when/proof)
  ├── semtrex-types.ts     ← FSA state types
  ├── semtrex-parser.ts    ← string → semtrex tree
  ├── semtrex-fsa.ts       ← semtrex tree → NFA
  ├── semtrex-match.ts     ← NFA execution against trees
  └── semtrex-replace.ts   ← tree rewriting from matches
```

Dependencies flow downward: higher layers import from lower layers.

```
semantic-id
     │
   tree ← sem-table ← base-defs
     │         │
     │   provenance
     │    │    │
semtrex-types  │
     │         │
semtrex-parser─┘
     │
semtrex-fsa
     │
semtrex-match
     │
semtrex-replace
```

## Core concepts

### SemanticID

Every entity in the system is identified by a triple:

```typescript
interface SemanticID {
  context: number;       // namespace (0 = system)
  semtype: SemanticType; // SYMBOL | STRUCTURE | PROCESS | RECEPTOR | PROTOCOL
  id: number;            // unique within context+semtype
}
```

Symbols and structures are the two primary semtypes. A **symbol** names what a tree node represents. A **structure** describes the shape of data a symbol holds (like a schema).

### SemNode (tree node)

```typescript
interface SemNode {
  symbol: SemanticID;
  surface: Surface;       // number | string | boolean | SemanticID | Uint8Array | null
  children: SemNode[];
  parent: SemNode | null;
  provenance: SemNode | null; // optional PROVENANCE tree — see below
}
```

Trees are ordered — child position matters. Paths are 1-indexed arrays of child positions (e.g. `[1, 2, 3]` = first child → its second child → its third child).

### Provenance (agent-centric layer)

A semantic tree says *what* is said; provenance says *who* said it, *when*, and *with what proof*. `node.provenance` holds a detached `PROVENANCE` subtree (`AUTHOR`, `TIME`, optional `COVERS` + `COVERED_HASH`, optional `VIA`, optional `PROOF` with `PROOF_KEY`/`PROOF_SIGNATURE`/`PROOF_ANCHOR`) describing the edge from the node's parent to it — or, on a root, the whole tree.

Provenance is deliberately **not a child**: `children`, paths, `childCount`, `walk`/`nextInWalk`, `treeHash` and matching all ignore it. Serializations round-trip it (a `provenance` key in JSON; the high bit of the binary childCount word flags an appended provenance subtree — trees without provenance serialize byte-identically). `clone` copies it.

A provenance covers exactly what its signature covers. `COVERS edge` (the default) is a statement: the author vouches for the node's symbol, surface and place under its parent — never its descendants. `COVERS tree` is an expression: the author also vouches for every descendant that has no provenance of its own. `coveredHash(node)` hashes exactly the covered content — for `tree`, a descendant with its own provenance contributes nothing, so grafted statements cannot change it. `seal(node)` stamps `COVERED_HASH`; `effectiveProvenance(node)` returns the node's own provenance, else the nearest ancestor's only when that ancestor has `COVERS tree`, a `COVERED_HASH`, and a `coveredHash` that still equals it — never through an `edge`, a missing hash, or a broken one. `provenanceSource` reports `'own'|'covered'|'none'`; `isCoverageIntact` reports whether a seal still matches; a broken seal forces `provenanceLevel` to `unsigned` even under a caller-supplied `ctx.level`.

`treeHash` excludes provenance (the hash names the content); `signingPayload(node)` is the deterministic string a signature would cover: `ceptr-prov|2|<covers>|<coveredHash>|<author>|<time>`. The library computes and compares hashes; it never verifies signatures — `PROOF_*` fields are opaque strings, and `ProvenanceLevel` (`unsigned` < `hosted` < `signed` < `verified`) is only raised past `signed` by a caller-supplied `ProvenanceContext.level`. `TIME` is a claim by the author, not a fact.

### SemTable (definition registry)

A registry that maps SemanticIDs to human-readable labels and structural definitions. Supports multiple contexts for namespace isolation. Used by the parser to resolve symbol names in pattern strings.

## Semtrex pipeline

Matching a pattern against a tree follows a three-stage pipeline:

```
   pattern string
        │
   ┌────▼────┐
   │  Parser  │  semtrex-parser.ts
   │          │  Recursive-descent parser, produces a semtrex tree
   └────┬─────┘  (a SemNode tree using SEMTREX_* symbols)
        │
  semtrex tree
        │
   ┌────▼────┐
   │   FSA   │  semtrex-fsa.ts
   │ Builder │  Thompson NFA construction
   └────┬────┘  (array of SState nodes with transitions)
        │
      NFA
        │
   ┌────▼─────┐
   │ Matcher  │  semtrex-match.ts
   │          │  Walks NFA against target tree with backtracking
   └────┬─────┘
        │
   match result (boolean or MatchResult[])
```

### Parser (semtrex-parser.ts)

Tokenizes and parses a semtrex string into a tree of `SEMTREX_*` nodes. The grammar supports:

- Symbol matching, value literals (int, float, string, char)
- Sequences, alternation, repetition (`+`, `*`, `?`)
- Descent (`/`), walk (`%`), negation (`~`, `!`)
- Symbol sets (`{A,B}`), capture groups (`<NAME:pattern>`)
- Provenance clauses (`atom{by:...,own,level>=...,at<...}`) — see below

### FSA builder (semtrex-fsa.ts)

Converts the semtrex tree into a Thompson NFA. Each semtrex node becomes one or more `SState` entries. Key state types:

| StateType | Purpose |
|---|---|
| Symbol | Match a specific symbol |
| Any | Match any symbol (wildcard) |
| Value | Match a symbol with a specific value |
| Split | Branch point for alternation / repetition |
| Descend | Enter the first child of the current node |
| Walk | Search entire subtree for a match |
| Not | Invert the match result |
| GroupOpen/Close | Mark capture group boundaries |
| Match | Terminal accept state |

Transitions carry level-relative adjustments to navigate tree depth (down to children, across to siblings, up to parent).

### Matcher (semtrex-match.ts)

Executes the NFA against a target tree. Two entry points:

- `match()` — returns `boolean`
- `matchr()` — returns `MatchResult[]` with capture group details (symbol, path, sibling count)

The matcher maintains a backtracking stack for split states and tracks group boundaries to produce capture results.

#### Provenance clauses

A `{...}` clause directly after a symbol/value/any atom constrains the *effective* provenance of the node the atom consumes. It parses to a `SEMTREX_PROVENANCE` child of the literal node (`SEMTREX_BY_LITERAL` / `BY_SELF` / `BY_ROLE` / `BY_CAPTURE` / `BY_PARENT` / `OWN` / `LEVEL_MIN` / `TIME_CMP` children), rides on the consuming `SState` as `state.prov`, and is checked in `checkProv` when the state matches. `by:^` compares the node's effective author against its parent's; `own` requires the node to carry its own provenance. Level checks run `gatedLevel`: coverage is checked first — a broken seal on the node or its nearest provenance-bearing ancestor forces `unsigned` — then `ctx.level` is asked. Braces stay unambiguous: `{` at atom start is a symbol set, after `=` a value set, after a complete atom a provenance clause. `match`/`matchr` accept an optional `ProvenanceContext`; `by:<LABEL>` records a point capture surfaced as `MatchResult.author`.

### Replace (semtrex-replace.ts)

Utilities for working with match results:

- `embodyFromMatch()` — clones matched nodes into a new tree organized by capture group symbols
- `stxReplace()` — find-and-replace on trees using semtrex patterns

## File inventory

| File | Lines | Role |
|---|---|---|
| `semantic-id.ts` | ~70 | SemanticID type, constructors, equality |
| `tree.ts` | ~250 | SemNode CRUD, navigation, paths, serialization, walking |
| `sem-table.ts` | ~100 | Symbol/structure definition registry |
| `base-defs.ts` | ~120 | Built-in system symbols and structures |
| `provenance.ts` | ~340 | Provenance trees, coverage seal, levels, context type, signing payload |
| `semtrex-types.ts` | ~60 | FSA state types and transition constants |
| `semtrex-parser.ts` | ~640 | Tokenizer and recursive-descent parser |
| `semtrex-fsa.ts` | ~260 | Thompson NFA construction |
| `semtrex-match.ts` | ~330 | Backtracking tree matcher |
| `semtrex-replace.ts` | ~80 | Tree rewriting from match results |
| `index.ts` | ~50 | Re-exports public API |

## Testing

Tests live in `test/` and use Vitest. Each module has a corresponding test file covering its core behavior. Run with `npm test`.
