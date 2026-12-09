import { describe, expect, it } from 'vitest';
import {
  AgentCandidate,
  AssignmentSubject,
  RankingWeights,
  rankCandidates,
} from './assignment-ranking.js';

const WEIGHTS: RankingWeights = {
  coverage: 0.35,
  workload: 0.35,
  type_fit: 0.15,
  fairness: 0.15,
};
const NOW = new Date('2026-12-01T00:00:00Z');
const KOCHI = 'city-kochi';
const ERNAKULAM = 'region-ernakulam';
const TVM = 'city-tvm';
const SUBJECT: AssignmentSubject = {
  cityId: KOCHI,
  regionId: ERNAKULAM,
  propertyType: 'APARTMENT',
};

function agent(
  overrides: Partial<AgentCandidate> & { userId: string },
): AgentCandidate {
  return {
    fullName: overrides.userId,
    availability: 'AVAILABLE',
    capacityProperties: 10,
    homeCityId: KOCHI,
    homeRegionId: ERNAKULAM,
    specialties: [],
    activePropertyLoad: 0,
    lastAssignedAt: null,
    ...overrides,
  };
}

describe('rankCandidates', () => {
  it('rejects agents who are not available, not covering the city, not specialised, or at capacity', () => {
    const { ranked, rejected } = rankCandidates(
      [
        agent({ userId: 'on-leave', availability: 'ON_LEAVE' }),
        agent({
          userId: 'other-region',
          homeCityId: TVM,
          homeRegionId: 'region-tvm',
        }),
        agent({ userId: 'villas-only', specialties: ['VILLA'] }),
        agent({ userId: 'full', capacityProperties: 2, activePropertyLoad: 2 }),
        agent({ userId: 'ok' }),
      ],
      SUBJECT,
      WEIGHTS,
      NOW,
    );

    expect(ranked.map((r) => r.userId)).toEqual(['ok']);
    expect(rejected).toEqual(
      expect.arrayContaining([
        { userId: 'on-leave', reason: 'NOT_AVAILABLE' },
        { userId: 'other-region', reason: 'NO_COVERAGE' },
        { userId: 'villas-only', reason: 'TYPE_NOT_SPECIALISED' },
        { userId: 'full', reason: 'AT_CAPACITY' },
      ]),
    );
  });

  it('prefers an exact city match over a region match', () => {
    const { ranked } = rankCandidates(
      [
        agent({ userId: 'region', homeCityId: TVM, homeRegionId: ERNAKULAM }),
        agent({ userId: 'city' }),
      ],
      SUBJECT,
      WEIGHTS,
      NOW,
    );
    expect(ranked[0]?.userId).toBe('city');
    expect(ranked[0]?.coverageLevel).toBe('CITY');
    expect(ranked[1]?.coverageLevel).toBe('REGION');
  });

  it('prefers the agent with more capacity headroom when coverage is equal', () => {
    const { ranked } = rankCandidates(
      [
        agent({
          userId: 'busy',
          capacityProperties: 10,
          activePropertyLoad: 8,
        }),
        agent({
          userId: 'free',
          capacityProperties: 10,
          activePropertyLoad: 1,
        }),
      ],
      SUBJECT,
      WEIGHTS,
      NOW,
    );
    expect(ranked.map((r) => r.userId)).toEqual(['free', 'busy']);
  });

  it('scores a specialist above a generalist with the same coverage and load', () => {
    const { ranked } = rankCandidates(
      [
        agent({ userId: 'generalist' }),
        agent({ userId: 'specialist', specialties: ['APARTMENT'] }),
      ],
      SUBJECT,
      WEIGHTS,
      NOW,
    );
    expect(ranked[0]?.userId).toBe('specialist');
    expect(ranked[0]?.typeFit).toBe(1);
    expect(ranked[1]?.typeFit).toBe(0.5);
  });

  it('gives the longest-waiting agent the fairness credit', () => {
    const { ranked } = rankCandidates(
      [
        agent({
          userId: 'recent',
          lastAssignedAt: new Date(NOW.getTime() - 86_400_000),
        }),
        agent({
          userId: 'waiting',
          lastAssignedAt: new Date(NOW.getTime() - 40 * 86_400_000),
        }),
      ],
      SUBJECT,
      WEIGHTS,
      NOW,
    );
    expect(ranked[0]?.userId).toBe('waiting');
    expect(ranked[0]?.fairness).toBe(1);
  });

  it('breaks exact ties on lower load, then older last assignment, then user id', () => {
    const tied = [
      agent({ userId: 'b', activePropertyLoad: 0 }),
      agent({ userId: 'a', activePropertyLoad: 0 }),
    ];
    const { ranked } = rankCandidates(tied, SUBJECT, WEIGHTS, NOW);
    expect(ranked.map((r) => r.userId)).toEqual(['a', 'b']);

    // The same inputs in a different order give the same ranking.
    const reversed = rankCandidates([...tied].reverse(), SUBJECT, WEIGHTS, NOW);
    expect(reversed.ranked.map((r) => r.userId)).toEqual(['a', 'b']);
  });

  it('returns an empty ranking when no agent is eligible', () => {
    const { ranked } = rankCandidates(
      [agent({ userId: 'off', availability: 'INACTIVE' })],
      SUBJECT,
      WEIGHTS,
      NOW,
    );
    expect(ranked).toEqual([]);
  });
});
