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
 * is still a valid tree, and provenance is inherited — a signed tree
 * covers its parts (see effectiveProvenance).
 *
 * The provenance tree root is detached (parent === null): it is
 * referenced by the node it annotates, not parented to it.
 *
 * Deliberately out of scope: no cryptography (PROOF fields are opaque
 * strings; verification is the host's job, e.g. via ProvenanceContext),
 * and TIME is a claim by the author, not a fact.
 */

import { type SemanticID, semeq } from './semantic-id.js';
import {
  type SemNode, newRoot, newStr, newEmpty, findChild, treeHash, nodeIndex,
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

// --- Provenance trees ---

export interface ProvenanceProof {
  key: string;        // the public key / verification method the author claims
  signature: string;  // signature over signingPayload(node), opaque to this library
  anchor?: string;    // optional external anchor for the proof (e.g. a chain ref)
}

export interface NewProvenanceOptions {
  author: string;         // agent id, e.g. a DID
  time: string;           // ISO 8601 timestamp — a claim by the author
  via?: string;           // host that relayed the statement unsigned
  proof?: ProvenanceProof;
}

/**
 * Build a provenance tree:
 *   (PROVENANCE (AUTHOR:author) (TIME:time) [(VIA:via)]
 *               [(PROOF (PROOF_KEY:key) (PROOF_SIGNATURE:sig) [(PROOF_ANCHOR:a)])])
 */
export function newProvenance(opts: NewProvenanceOptions): SemNode {
  const prov = newRoot(SYMBOLS.PROVENANCE);
  newStr(prov, SYMBOLS.AUTHOR, opts.author);
  newStr(prov, SYMBOLS.TIME, opts.time);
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

/**
 * The provenance in force for a node: its own, else the nearest
 * ancestor's (a signed tree covers its parts). Null if none anywhere.
 */
export function effectiveProvenance(node: SemNode): SemNode | null {
  let n: SemNode | null = node;
  while (n) {
    if (n.provenance) return n.provenance;
    n = n.parent;
  }
  return null;
}

/** Read the string surface of a field child (AUTHOR, TIME, VIA, ...) of a provenance tree. */
export function provenanceField(prov: SemNode, field: SemanticID): string | null {
  const c = findChild(prov, field);
  return c && typeof c.surface === 'string' ? c.surface : null;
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
 * 'verified' is only ever returned by a caller-supplied ProvenanceContext.
 */
export function provenanceLevel(node: SemNode): ProvenanceLevel {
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
 *   ceptr-prov|1|<contentHash>|<author>|<time>[|<parentContentHash>|<childIndex>]
 *
 * The content hash names the content only — provenance never enters
 * treeHash, so the same content said by two agents has one hash.
 * Author and time come from the node's own provenance; when the node has
 * a parent, the parent's content hash and this node's 1-indexed position
 * are included, binding the signature to the edge it proves.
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
  let payload = `ceptr-prov|1|${treeHash(node).toString(16)}|${authorStr}|${timeStr}`;
  if (node.parent) {
    payload += `|${treeHash(node.parent).toString(16)}|${nodeIndex(node)}`;
  }
  return payload;
}
