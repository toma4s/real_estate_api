import type { PropertyType } from '../../properties/domain/property.model.js';

/** Weights from the active assignment rule (architecture 7.3). They must sum to 1. */
export interface RankingWeights {
  coverage: number;
  workload: number;
  type_fit: number;
  fairness: number;
}

export interface AgentCandidate {
  userId: string;
  fullName: string;
  availability: 'AVAILABLE' | 'ON_LEAVE' | 'INACTIVE';
  capacityProperties: number;
  homeCityId: string | null;
  homeRegionId: string | null;
  /** Empty means the agent is a generalist. */
  specialties: PropertyType[];
  activePropertyLoad: number;
  lastAssignedAt: Date | null;
}

export interface AssignmentSubject {
  cityId: string;
  regionId: string | null;
  propertyType: PropertyType;
}

export interface RankedCandidate {
  userId: string;
  fullName: string;
  score: number;
  coverageLevel: 'CITY' | 'REGION';
  coverage: number;
  workload: number;
  typeFit: number;
  fairness: number;
  load: number;
  lastAssignedAt: string | null;
}

export interface Rejection {
  userId: string;
  reason:
    'NOT_AVAILABLE' | 'NO_COVERAGE' | 'TYPE_NOT_SPECIALISED' | 'AT_CAPACITY';
}

export interface RankingResult {
  ranked: RankedCandidate[];
  rejected: Rejection[];
}

const FAIRNESS_WINDOW_DAYS = 30;
const COVERAGE_CITY = 1;
const COVERAGE_REGION = 0.6;
const TYPE_LISTED = 1;
const TYPE_GENERALIST = 0.5;

/**
 * Applies the hard filters (availability, coverage, type, capacity), scores the eligible
 * agents, and sorts them. Sort order: score descending, then lower load, then older last
 * assignment, then user id. The result is deterministic for the same inputs.
 */
export function rankCandidates(
  candidates: readonly AgentCandidate[],
  subject: AssignmentSubject,
  weights: RankingWeights,
  now: Date,
): RankingResult {
  const ranked: RankedCandidate[] = [];
  const rejected: Rejection[] = [];

  for (const agent of candidates) {
    if (agent.availability !== 'AVAILABLE') {
      rejected.push({ userId: agent.userId, reason: 'NOT_AVAILABLE' });
      continue;
    }

    const coverageLevel = coverageOf(agent, subject);
    if (coverageLevel === null) {
      rejected.push({ userId: agent.userId, reason: 'NO_COVERAGE' });
      continue;
    }

    const typeFit = typeFitOf(agent, subject.propertyType);
    if (typeFit === null) {
      rejected.push({ userId: agent.userId, reason: 'TYPE_NOT_SPECIALISED' });
      continue;
    }

    if (agent.activePropertyLoad >= agent.capacityProperties) {
      rejected.push({ userId: agent.userId, reason: 'AT_CAPACITY' });
      continue;
    }

    const coverage = coverageLevel === 'CITY' ? COVERAGE_CITY : COVERAGE_REGION;
    const workload = 1 - agent.activePropertyLoad / agent.capacityProperties;
    const fairness = fairnessOf(agent.lastAssignedAt, now);
    const score =
      weights.coverage * coverage +
      weights.workload * workload +
      weights.type_fit * typeFit +
      weights.fairness * fairness;

    ranked.push({
      userId: agent.userId,
      fullName: agent.fullName,
      score: round(score),
      coverageLevel,
      coverage,
      workload: round(workload),
      typeFit,
      fairness: round(fairness),
      load: agent.activePropertyLoad,
      lastAssignedAt: agent.lastAssignedAt
        ? agent.lastAssignedAt.toISOString()
        : null,
    });
  }

  ranked.sort(compareCandidates);
  return { ranked, rejected };
}

function coverageOf(
  agent: AgentCandidate,
  subject: AssignmentSubject,
): 'CITY' | 'REGION' | null {
  if (agent.homeCityId !== null && agent.homeCityId === subject.cityId)
    return 'CITY';
  if (
    agent.homeRegionId !== null &&
    subject.regionId !== null &&
    agent.homeRegionId === subject.regionId
  ) {
    return 'REGION';
  }
  return null;
}

function typeFitOf(
  agent: AgentCandidate,
  propertyType: PropertyType,
): number | null {
  if (agent.specialties.length === 0) return TYPE_GENERALIST;
  return agent.specialties.includes(propertyType) ? TYPE_LISTED : null;
}

function fairnessOf(lastAssignedAt: Date | null, now: Date): number {
  if (lastAssignedAt === null) return 1;
  const days = (now.getTime() - lastAssignedAt.getTime()) / 86_400_000;
  return (
    Math.min(Math.max(days, 0), FAIRNESS_WINDOW_DAYS) / FAIRNESS_WINDOW_DAYS
  );
}

function compareCandidates(a: RankedCandidate, b: RankedCandidate): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.load !== b.load) return a.load - b.load;
  const aTime = a.lastAssignedAt ? Date.parse(a.lastAssignedAt) : -Infinity;
  const bTime = b.lastAssignedAt ? Date.parse(b.lastAssignedAt) : -Infinity;
  if (aTime !== bTime) return aTime - bTime;
  return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
