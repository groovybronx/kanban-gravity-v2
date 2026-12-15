import type { DatabaseSync } from "node:sqlite";
import {
  extractPayloadFacets,
  type JsonValue,
  type MemoryEntry,
} from "../../shared/schemas/index.js";
import { type MemoryRepository } from "../storage/repositories/MemoryRepository.js";

export interface DuplicateCandidate {
  readonly entry: MemoryEntry;
  readonly score: number;
  readonly overlapRatio: number;
}

export interface ContradictionCandidate {
  readonly entry: MemoryEntry;
  readonly reason: string;
}

export interface RelatedEntrySummary {
  readonly id: string;
  readonly themeId: string;
  readonly canonicalKey: string;
  readonly title: string;
  readonly status: string;
  readonly reliability: string;
  readonly score: number;
}

export interface DedupAnalysis {
  readonly canonicalCollision: MemoryEntry | null;
  readonly duplicateCandidates: ReadonlyArray<DuplicateCandidate>;
  readonly contradictions: ReadonlyArray<ContradictionCandidate>;
  readonly relatedEntries: ReadonlyArray<RelatedEntrySummary>;
}

function normalizeText(value: JsonValue | undefined): string {
  return typeof value === "string"
    ? value.trim().toLowerCase().replace(/\s+/g, " ")
    : "";
}

function tokenize(text: string): Set<string> {
  const matches = text.toLowerCase().match(/[a-z0-9_]{2,}/g);
  return new Set(matches ?? []);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) {
      intersection += 1;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function pathsOverlap(
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
): boolean {
  if (a.length === 0 || b.length === 0) {
    return false;
  }
  const setB = new Set(b.map((p) => p.trim().toLowerCase()));
  return a.some((p) => setB.has(p.trim().toLowerCase()));
}

function detectThemeContradiction(
  themeId: string,
  incomingPayload: Record<string, JsonValue>,
  incomingPaths: ReadonlyArray<string>,
  existing: MemoryEntry,
): string | null {
  const existingPayload = existing.payload;
  switch (themeId) {
    case "constraint": {
      const sameSubject =
        normalizeText(incomingPayload["kind"]) ===
          normalizeText(existingPayload["kind"]) &&
        normalizeText(incomingPayload["subject"]) ===
          normalizeText(existingPayload["subject"]);
      if (
        sameSubject &&
        normalizeText(incomingPayload["statement"]) !==
          normalizeText(existingPayload["statement"])
      ) {
        return `Conflicting constraint statement for (${asDisplayText(incomingPayload["kind"])}, ${asDisplayText(incomingPayload["subject"])}).`;
      }
      return null;
    }
    case "architecture": {
      const sameComponent =
        normalizeText(incomingPayload["component"]) ===
        normalizeText(existingPayload["component"]);
      const samePaths = pathsOverlap(incomingPaths, existing.affectedPaths);
      if (
        (sameComponent || samePaths) &&
        normalizeText(incomingPayload["decision"]) !==
          normalizeText(existingPayload["decision"])
      ) {
        return `Conflicting architecture decision for component "${asDisplayText(incomingPayload["component"])}".`;
      }
      return null;
    }
    case "domain_rule": {
      const sameRule =
        normalizeText(incomingPayload["domain"]) ===
          normalizeText(existingPayload["domain"]) &&
        normalizeText(incomingPayload["ruleName"]) ===
          normalizeText(existingPayload["ruleName"]);
      if (
        sameRule &&
        normalizeText(incomingPayload["ruleStatement"]) !==
          normalizeText(existingPayload["ruleStatement"])
      ) {
        return `Conflicting domain_rule statement for (${asDisplayText(incomingPayload["domain"])}, ${asDisplayText(incomingPayload["ruleName"])}).`;
      }
      return null;
    }
    case "convention": {
      const sameTopic =
        normalizeText(incomingPayload["area"]) ===
          normalizeText(existingPayload["area"]) &&
        normalizeText(incomingPayload["topic"]) ===
          normalizeText(existingPayload["topic"]);
      if (
        sameTopic &&
        normalizeText(incomingPayload["standard"]) !==
          normalizeText(existingPayload["standard"])
      ) {
        return `Conflicting convention standard for (${asDisplayText(incomingPayload["area"])}, ${asDisplayText(incomingPayload["topic"])}).`;
      }
      return null;
    }
    case "requirement": {
      const sameScope =
        normalizeText(incomingPayload["capability"]) ===
          normalizeText(existingPayload["capability"]) &&
        normalizeText(incomingPayload["scope"]) ===
          normalizeText(existingPayload["scope"]);
      if (
        sameScope &&
        normalizeText(incomingPayload["goal"]) !==
          normalizeText(existingPayload["goal"])
      ) {
        return `Conflicting requirement goal for (${asDisplayText(incomingPayload["capability"])}, ${asDisplayText(incomingPayload["scope"])}).`;
      }
      return null;
    }
    case "reference": {
      const sameTopic =
        normalizeText(incomingPayload["topic"]) ===
          normalizeText(existingPayload["topic"]) &&
        normalizeText(incomingPayload["system"]) ===
          normalizeText(existingPayload["system"]);
      if (
        sameTopic &&
        normalizeText(incomingPayload["summary"]) !==
          normalizeText(existingPayload["summary"])
      ) {
        return `Conflicting reference summary for topic "${asDisplayText(incomingPayload["topic"])}".`;
      }
      return null;
    }
    case "troubleshooting": {
      const sameSymptom =
        normalizeText(incomingPayload["symptomKey"]) ===
          normalizeText(existingPayload["symptomKey"]) &&
        normalizeText(incomingPayload["component"]) ===
          normalizeText(existingPayload["component"]);
      if (
        sameSymptom &&
        normalizeText(incomingPayload["resolution"]) !==
          normalizeText(existingPayload["resolution"])
      ) {
        return `Conflicting troubleshooting resolution for (${asDisplayText(incomingPayload["symptomKey"])}, ${asDisplayText(incomingPayload["component"])}).`;
      }
      return null;
    }
    default:
      return null;
  }
}

function asDisplayText(value: JsonValue | undefined): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === undefined) {
    return "";
  }
  return JSON.stringify(value) ?? "";
}

export class MemoryDedupService {
  public constructor(private readonly memoryRepo: MemoryRepository) {}

  public analyze(
    db: DatabaseSync,
    input: {
      readonly projectId: string;
      readonly themeId: string;
      readonly canonicalKey: string;
      readonly title: string;
      readonly payload: Record<string, JsonValue>;
      readonly tags: ReadonlyArray<string>;
      readonly excludeEntryId?: string;
    },
  ): DedupAnalysis {
    const facets = extractPayloadFacets(input.themeId, input.payload);

    // Layer 1: Deterministic canonical key check
    const canonicalCollision =
      this.memoryRepo.findActiveOrProposedByCanonicalKey(
        db,
        input.projectId,
        input.themeId,
        input.canonicalKey,
        input.excludeEntryId,
      );

    // Layer 2: Lexical FTS5 candidate lookup
    const lexicalQuery = [
      input.title,
      facets.payloadText,
      input.tags.join(" "),
      facets.affectedPaths.join(" "),
    ]
      .join(" ")
      .trim();

    const ftsMatches = this.memoryRepo.searchFts(
      db,
      input.projectId,
      lexicalQuery,
      {
        themes: [input.themeId],
        statuses: ["active", "proposed"],
        limit: 15,
      },
    );

    const incomingTokens = tokenize(
      `${input.title} ${facets.payloadText} ${input.tags.join(" ")}`,
    );

    const duplicateCandidates: DuplicateCandidate[] = [];
    const relatedEntries: RelatedEntrySummary[] = [];
    const candidateMap = new Map<string, MemoryEntry>();

    for (const match of ftsMatches) {
      if (match.entry.id === input.excludeEntryId) {
        continue;
      }
      candidateMap.set(match.entry.id, match.entry);
      const existingFacets = extractPayloadFacets(
        match.entry.themeId,
        match.entry.payload,
      );
      const existingTokens = tokenize(
        `${match.entry.title} ${existingFacets.payloadText} ${match.entry.tags.join(" ")}`,
      );
      const overlapRatio = jaccardSimilarity(incomingTokens, existingTokens);

      if (overlapRatio >= 0.75) {
        duplicateCandidates.push({
          entry: match.entry,
          score: match.score,
          overlapRatio,
        });
      }
      if (overlapRatio >= 0.15) {
        relatedEntries.push({
          id: match.entry.id,
          themeId: match.entry.themeId,
          canonicalKey: match.entry.canonicalKey,
          title: match.entry.title,
          status: match.entry.status,
          reliability: match.entry.reliability,
          score: match.score,
        });
      }
    }

    // Layer 3: Theme-specific structural & semantic contradiction detection
    // No row cap here: a truncated window can hide an older, structurally
    // conflicting entry (e.g. same affected path) from the contradiction rules.
    const sameThemeActive = this.memoryRepo.listEntries(db, input.projectId, {
      themes: [input.themeId],
      statuses: ["active", "proposed"],
    });
    for (const entry of sameThemeActive) {
      if (entry.id !== input.excludeEntryId) {
        candidateMap.set(entry.id, entry);
      }
    }

    const contradictions: ContradictionCandidate[] = [];
    for (const candidate of candidateMap.values()) {
      const reason = detectThemeContradiction(
        input.themeId,
        input.payload,
        facets.affectedPaths,
        candidate,
      );
      if (reason !== null) {
        contradictions.push({ entry: candidate, reason });
      }
    }

    return {
      canonicalCollision,
      duplicateCandidates,
      contradictions,
      relatedEntries,
    };
  }
}
