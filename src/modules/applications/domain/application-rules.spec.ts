import { describe, expect, it } from 'vitest';
import {
  canSeeApplication,
  decisionStatus,
  detailProblems,
  referenceProblems,
  submissionProblems,
} from './application-rules.js';
import type { ApplicationDetails, VisibilityFacts } from './application-rules.js';

const TENANT = 'tenant-1';
const AGENT = 'agent-1';
const OWNER = 'owner-1';
const TODAY = '2027-01-10';

function facts(overrides: Partial<VisibilityFacts> = {}): VisibilityFacts {
  return {
    status: 'SUBMITTED',
    tenantUserId: TENANT,
    agentUserId: AGENT,
    ownerUserId: OWNER,
    ...overrides,
  };
}

const complete: ApplicationDetails = {
  desiredMoveIn: '2027-02-01',
  monthlyIncome: '45000.50',
  incomeCurrency: 'INR',
  employmentType: 'EMPLOYED',
  employerName: 'Sample Employer',
};

describe('canSeeApplication', () => {
  it('lets only the tenant see a draft', () => {
    const draft = facts({ status: 'DRAFT' });
    expect(canSeeApplication({ userId: TENANT, admin: false }, draft)).toBe(true);
    expect(canSeeApplication({ userId: AGENT, admin: false }, draft)).toBe(false);
    expect(canSeeApplication({ userId: OWNER, admin: false }, draft)).toBe(false);
    expect(canSeeApplication({ userId: 'x', admin: true }, draft)).toBe(false);
  });

  it('shows a submitted application to the agent, but not yet to the owner', () => {
    const submitted = facts({ status: 'SUBMITTED' });
    expect(canSeeApplication({ userId: AGENT, admin: false }, submitted)).toBe(true);
    expect(canSeeApplication({ userId: OWNER, admin: false }, submitted)).toBe(false);
  });

  it('shows the owner an application once the agent has reviewed it', () => {
    for (const status of ['UNDER_REVIEW', 'APPROVED', 'REJECTED'] as const) {
      expect(canSeeApplication({ userId: OWNER, admin: false }, facts({ status }))).toBe(true);
    }
  });

  it('lets an administrator see submitted applications but not drafts', () => {
    expect(canSeeApplication({ userId: 'admin', admin: true }, facts({ status: 'APPROVED' }))).toBe(true);
  });

  it('hides an application from unrelated users', () => {
    expect(canSeeApplication({ userId: 'stranger', admin: false }, facts())).toBe(false);
  });
});

describe('detailProblems', () => {
  it('accepts a complete set of details', () => {
    expect(detailProblems(complete, TODAY)).toEqual([]);
  });

  it('requires a currency with an income, and a valid amount', () => {
    const problems = detailProblems({ ...complete, incomeCurrency: null }, TODAY);
    expect(problems.map((p) => p.field)).toEqual(['incomeCurrency']);
    expect(detailProblems({ ...complete, monthlyIncome: '45,000' }, TODAY).map((p) => p.field)).toEqual([
      'monthlyIncome',
    ]);
  });

  it('refuses a move-in date in the past', () => {
    const problems = detailProblems({ ...complete, desiredMoveIn: '2026-01-01' }, TODAY);
    expect(problems.map((p) => p.field)).toEqual(['desiredMoveIn']);
  });

  it('allows empty optional details', () => {
    expect(
      detailProblems(
        { desiredMoveIn: null, monthlyIncome: null, incomeCurrency: null, employmentType: null, employerName: null },
        TODAY,
      ),
    ).toEqual([]);
  });
});

describe('submissionProblems', () => {
  it('passes when every required item is present', () => {
    expect(submissionProblems({ details: complete, referenceCount: 1 })).toEqual([]);
  });

  it('lists each missing item', () => {
    const empty: ApplicationDetails = {
      desiredMoveIn: null,
      monthlyIncome: null,
      incomeCurrency: null,
      employmentType: null,
      employerName: null,
    };
    expect(submissionProblems({ details: empty, referenceCount: 0 }).map((p) => p.field)).toEqual([
      'desiredMoveIn',
      'monthlyIncome',
      'employmentType',
      'references',
    ]);
  });
});

describe('referenceProblems', () => {
  it('needs a phone number or an email address for every reference', () => {
    const problems = referenceProblems([
      { fullName: 'Sample One', relationship: 'Former landlord', phone: '+91 98765 43210', email: null },
      { fullName: 'Sample Two', relationship: 'Colleague', phone: null, email: null },
    ]);
    expect(problems).toEqual([
      {
        field: 'references[1]',
        message: 'Add a phone number or an email address for this reference.',
      },
    ]);
  });
});

describe('decisionStatus', () => {
  it('maps approve and reject to their final statuses', () => {
    expect(decisionStatus('APPROVE')).toBe('APPROVED');
    expect(decisionStatus('REJECT')).toBe('REJECTED');
  });
});
