/**
 * Provenance — an agent-centric layer on semantic trees.
 *
 * A semantic tree says *what* is said. In an agent-centric system every
 * statement also carries *who* said it, *when*, and *with what proof*.
 * A node's provenance describes the edge from its parent to it (for a
 * root: the tree as a whole). Provenance is itself a semantic tree —
 * a Semtrex can match it like any other tree.
 *
 * Provenance hangs off a node without being a child: children, paths,
 * walks, hashing and matching are unaffected. A tree with no provenance
 * is still a valid tree.
 *
 * A provenance covers exactly what its signature covers, given by its
 * COVERS field:
 *   - "edge" (the default): a *statement* — the author vouches for this
 *     node only: its symbol, its surface, and its place under its
 *     parent. Never for its descendants.
 *   - "tree": a signed *expression* — the author vouches for this node
 *     and for every descendant that has no provenance of its own.
 *
 * seal(node) stamps the covered content into COVERED_HASH; afterwards
 * effectiveProvenance only inherits through intact sealed trees, so
 * grafting an unsigned node under someone's signed tree does not read
 * as "said by" that someone (see coveredHash).
 *
 * The provenance tree root is detached (parent === null): it is
 * referenced by the node it annotates, not parented to it.
 *
 * Deliberately out of scope: no cryptography. The library computes and
 * compares the covered hash; verifying that PROOF_SIGNATURE actually
 * signs signingPayload is the caller's job (e.g. via ProvenanceContext).
 * TIME is a claim by the author, not a fact.
 */

import { type SemanticID, semeq } from './semantic-id.js';
import {
  type SemNode, newRoot, newStr, newEmpty, findChild,
  shallowHash, hashCombine,
} from './tree.js';
import { SYMBOLS } from './base-defs.js';

// --- Provenance levels ---

/**
 * Trust level of a statement, ordered lowest first:
 * unsigned (no proof) < hosted (relayed unsigned by a host) <
 * signed (proof attached) < verified (proof checked by the host).
 */
export const PROVENANCE_LEVELS = ['unsigned', 'hosted', 'signed', 'verified'] as const;
export type ProvenanceLevel = (typeof PROVENANCE_LEVELS)[number];

/** True if `have` is at least `want` on the provenance level scale. */
export function levelAtLeast(have: ProvenanceLevel, want: ProvenanceLevel): boolean {
  return PROVENANCE_LEVELS.indexOf(have) >= PROVENANCE_LEVELS.indexOf(want);
}

/**
 * Caller-supplied context for provenance-aware matching (see semtrex-match).
 * All members optional; missing members make dependent clauses simply
 * not match rather than raise an error.
 */
export interface ProvenanceContext {
  /** The agent id of the node doing the matching (for `by:$self`). */
  self?: string;
  /** Override the level a node is considered to have (e.g. after verifying a signature). */
  level?(node: SemNode): ProvenanceLevel;
  /** Role lookup used by `by:@ROLE` clauses. */
  hasRole?(author: string, role: string): boolean;
}

// --- Coverage ---

/** What a provenance vouches for: just this node's edge, or the covered subtree. */
export type CoverageKind = 'edge' | 'tree';

/** Where a node's effective provenance comes from. */
export type ProvenanceSource = 'own' | 'covered' | 'none';

// --- Provenance trees ---

export interface ProvenanceProof {
  key: string;        // the public key / verification method the author claims
  signature: string;  // signature over signingPayload(node), opaque to this library
  anchor?: string;    // optional external anchor for the proof (e.g. a chain ref)
}

export interface NewProvenanceOptions {
  author: string;         // agent id, e.g. a DID
  time: string;           // ISO 8601 timestamp — a claim by the author
  covers?: CoverageKind;  // what the signature covers; 'edge' when absent
  via?: string;           // host that relayed the statement unsigned
  proof?: ProvenanceProof;
}

/**
 * Build a provenance tree:
 *   (PROVENANCE (AUTHOR:author) (TIME:time) [(COVERS:edge|tree)]
 *               [(COVERED_HASH:hash)] [(VIA:via)]
 *               [(PROOF (PROOF_KEY:key) (PROOF_SIGNATURE:sig) [(PROOF_ANCHOR:a)])])
 * COVERED_HASH is not written here — seal(node) adds it once the node
 * sits in the tree it is meant to cover.
 */
export function newProvenance(opts: NewProvenanceOptions): SemNode {
  const prov = newRoot(SYMBOLS.PROVENANCE);
  newStr(prov, SYMBOLS.AUTHOR, opts.author);
  newStr(prov, SYMBOLS.TIME, opts.time);
  if (opts.covers !== undefined) {
    newStr(prov, SYMBOLS.COVERS, opts.covers);
  }
  if (opts.via !== undefined) {
    newStr(prov, SYMBOLS.VIA, opts.via);
  }
  if (opts.proof) {
    const proof = newEmpty(prov, SYMBOLS.PROOF);
    newStr(proof, SYMBOLS.PROOF_KEY, opts.proof.key);
    newStr(proof, SYMBOLS.PROOF_SIGNATURE, opts.proof.signature);
    if (opts.proof.anchor !== undefined) {
      newStr(proof, SYMBOLS.PROOF_ANCHOR, opts.proof.anchor);
    }
  }
  return prov;
}

/**
 * Attach a provenance tree to a node (or clear it with null).
 * The provenance root is detached; it never becomes a child of the node.
 */
export function setProvenance(node: SemNode, prov: SemNode | null): void {
  if (prov !== null && !semeq(prov.symbol, SYMBOLS.PROVENANCE)) {
    throw new Error('Provenance tree root must carry the PROVENANCE symbol');
  }
  if (prov) prov.parent = null;
  node.provenance = prov;
}

/** The node's own provenance tree, or null. */
export function getProvenance(node: SemNode): SemNode | null {
  return node.provenance;
}

/** Read the string surface of a field child (AUTHOR, TIME, VIA, ...) of a provenance tree. */
export function provenanceField(prov: SemNode, field: SemanticID): string | null {
  const c = findChild(prov, field);
  return c && typeof c.surface === 'string' ? c.surface : null;
}

/** The coverage a provenance claims: its COVERS field, 'edge' when absent. */
export function coversKind(prov: SemNode): CoverageKind {
  return provenanceField(prov, SYMBOLS.COVERS) === 'tree' ? 'tree' : 'edge';
}

// --- Covered hash ---

/** Recursive content hash for a covered subtree. Exported as coveredHash's 'tree' half. */
function coveredSubtreeHash(node: SemNode): number {
  let h = shallowHash(node);
  for (const c of node.children) {
    // A child with its own provenance is a separate statement: it and
    // its whole subtree contribute nothing — adding or removing it
    // must not change the covered hash.
    if (c.provenance) continue;
    h = hashCombine(h, coveredSubtreeHash(c));
  }
  return h;
}

/**
 * The deterministic hash of exactly what the node's provenance covers,
 * as a hex string (the COVERED_HASH value seal() writes).
 *
 * For 'edge' coverage: symbol + surface, plus — like the edge part of
 * signingPayload — the parent's content hash and this node's 1-indexed
 * identity (symbol + surface) when it has a parent, not to its siblings.
 *
 * For 'tree' coverage: symbol + surface + recursively all descendants,
 * where a descendant WITH its own provenance is replaced by nothing at
 * all (it is a separate statement; adding or removing it must not
 * change the hash). Child order of the covered children counts.
 *
 * Returns null when the node carries no provenance of its own.
 */
export function coveredHash(node: SemNode): string | null {
  const prov = node.provenance;
  if (!prov) return null;
  let h: number;
  if (coversKind(prov) === 'tree') {
    h = coveredSubtreeHash(node);
  } else {
    h = shallowHash(node);
    // A statement is bound to the identity of its parent (symbol + surface),
    // not to the parent's other children: siblings said by other agents may
    // come and go without breaking it.
    if (node.parent) h = hashCombine(h, shallowHash(node.parent));
  }
  return h.toString(16);
}

/**
 * Stamp COVERED_HASH = coveredHash(node) into the node's provenance —
 * what a signer calls before signing. Re-sealing updates the field.
 * Returns the hash written, or null when the node has no provenance.
 */
export function seal(node: SemNode): string | null {
  const prov = node.provenance;
  if (!prov) return null;
  const h = coveredHash(node)!;
  const existing = findChild(prov, SYMBOLS.COVERED_HASH);
  if (existing) {
    existing.surface = h;
  } else {
    // COVERED_HASH sits right after COVERS, else right after TIME.
    const anchor = findChild(prov, SYMBOLS.COVERS) ?? findChild(prov, SYMBOLS.TIME);
    const idx = anchor ? prov.children.indexOf(anchor) + 1 : prov.children.length;
    const hashNode = newStr(null, SYMBOLS.COVERED_HASH, h);
    hashNode.parent = prov;
    prov.children.splice(idx, 0, hashNode);
  }
  return h;
}

/**
 * Whether the node's own seal still matches its content. True when the
 * node has no provenance or no COVERED_HASH (nothing was claimed); false
 * when a stamped COVERED_HASH no longer equals coveredHash(node) — the
 * covered content changed after sealing and the claim is broken.
 */
export function isCoverageIntact(node: SemNode): boolean {
  const prov = node.provenance;
  if (!prov) return true;
  const sealed = provenanceField(prov, SYMBOLS.COVERED_HASH);
  if (sealed === null) return true;
  return coveredHash(node) === sealed;
}

/**
 * The provenance in force for a node:
 *   - its own, when present;
 *   - else the nearest ancestor's — but only when that ancestor has
 *     COVERS tree, carries a COVERED_HASH, and coveredHash(ancestor)
 *     still equals it. Every node between must have no provenance of
 *     its own, which holds by construction: the first provenance-bearing
 *     ancestor is the only candidate, and it never defers further up.
 *   - else null.
 *
 * An 'edge' provenance never covers descendants; a missing or broken
 * hash never covers them either — grafting unsigned content under
 * someone's tree does not put words in their mouth.
 */
export function effectiveProvenance(node: SemNode): SemNode | null {
  // A claim whose stamped hash no longer fits what it covers vouches for
  // nothing: readers see no author, no time, level unsigned.
  if (node.provenance) return isCoverageIntact(node) ? node.provenance : null;
  let a = node.parent;
  while (a && !a.provenance) a = a.parent;
  if (!a) return null;
  const prov = a.provenance!;
  if (coversKind(prov) !== 'tree') return null;
  const sealed = provenanceField(prov, SYMBOLS.COVERED_HASH);
  if (sealed === null || coveredHash(a) !== sealed) return null;
  return prov;
}

/**
 * Where a node's effective provenance comes from:
 *   'own'     — the node carries its own provenance;
 *   'covered' — it inherits through an intact sealed tree ancestor;
 *   'none'    — nothing vouches for it.
 */
export function provenanceSource(node: SemNode): ProvenanceSource {
  if (node.provenance) return 'own';
  return effectiveProvenance(node) ? 'covered' : 'none';
}

/** The agent id that effectively said this node, or null. */
export function author(node: SemNode): string | null {
  const prov = effectiveProvenance(node);
  return prov ? provenanceField(prov, SYMBOLS.AUTHOR) : null;
}

/** The claimed time the effective author gave for this node, or null. */
export function time(node: SemNode): string | null {
  const prov = effectiveProvenance(node);
  return prov ? provenanceField(prov, SYMBOLS.TIME) : null;
}

/**
 * The distinct effective authors of a list of nodes, in order of first
 * appearance. Nodes without effective provenance contribute nothing.
 * (Counting inside the FSA is deliberately left out — collect captures
 * with matchr, then check distinctness here.)
 */
export function distinctAuthors(nodes: SemNode[]): string[] {
  const seen = new Set<string>();
  for (const n of nodes) {
    const a = author(n);
    if (a !== null) seen.add(a);
  }
  return [...seen];
}

/**
 * The level a node's effective provenance earns without verification:
 * no provenance (or no PROOF and no VIA) -> unsigned;
 * VIA without PROOF -> hosted; PROOF present -> signed.
 * A broken seal (isCoverageIntact false) is always unsigned, as is
 * anything that would inherit through a broken or missing hash.
 * 'verified' is only ever returned by a caller-supplied ProvenanceContext.
 */
export function provenanceLevel(node: SemNode): ProvenanceLevel {
  if (!isCoverageIntact(node)) return 'unsigned';
  const prov = effectiveProvenance(node);
  if (!prov) return 'unsigned';
  if (findChild(prov, SYMBOLS.PROOF)) return 'signed';
  if (findChild(prov, SYMBOLS.VIA)) return 'hosted';
  return 'unsigned';
}

// --- Signing ---

/**
 * The deterministic payload a signature over this node's statement covers:
 *
 *   ceptr-prov|2|<covers>|<coveredHash>|<author>|<time>
 *
 * <covers> is 'edge' or 'tree'; <coveredHash> is coveredHash(node) —
 * the hash of exactly the content the signature vouches for (including
 * the edge binding to the parent for 'edge'). Author and time come from
 * the node's own provenance. Call seal(node) first; signing the payload
 * binds the covered content as it stands.
 *
 * (Version 1 was `ceptr-prov|1|<contentHash>|<author>|<time>[|<parentHash>|<idx>]`;
 * the covered hash subsumes those parts.)
 *
 * Returns null when the node carries no provenance of its own —
 * there is nothing for a signature to cover.
 */
export function signingPayload(node: SemNode): string | null {
  const prov = node.provenance;
  if (!prov) return null;
  const authorStr = provenanceField(prov, SYMBOLS.AUTHOR);
  const timeStr = provenanceField(prov, SYMBOLS.TIME);
  if (authorStr === null || timeStr === null) return null;
  return `ceptr-prov|2|${coversKind(prov)}|${coveredHash(node)}|${authorStr}|${timeStr}`;
}
