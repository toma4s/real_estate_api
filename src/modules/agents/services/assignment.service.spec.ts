import { describe, expect, it, beforeEach } from 'vitest';
import { AppError } from '../../../common/errors/app-error.js';
import { InMemoryAgentRepository } from '../../../../test/support/in-memory-agent.repository.js';
import { InMemoryPropertyRepository } from '../../../../test/support/in-memory-property.repository.js';
import {
  addAgent,
  ERNAKULAM_REGION_ID,
  KOCHI_ID,
  seededStore,
  THIRUVANANTHAPURAM_ID,
  validPropertyInput,
} from '../../../../test/support/domain-fixtures.js';
import type { InMemoryStore } from '../../../../test/support/in-memory-store.js';
import { AssignmentService } from './assignment.service.js';

const ADMIN = '00000000-0000-0000-0000-0000000000ad';

const OWNER = '00000000-0000-0000-0000-00000000000a';

async function createProperty(
  store: InMemoryStore,
  id: string,
): Promise<string> {
  const repo = new InMemoryPropertyRepository(store);
  await repo.insertProperty(
    {
      ...validPropertyInput(),
      id,
      propertyCode: `PRP-${id.slice(-4)}`,
      ownerUserId: OWNER,
      city: 'Kochi',
      state: 'Kerala',
      countryCode: 'IN',
    },
    OWNER,
  );
  return id;
}

describe('AssignmentService', () => {
  let store: InMemoryStore;
  let agents: InMemoryAgentRepository;
  let service: AssignmentService;

  beforeEach(() => {
    store = seededStore();
    agents = new InMemoryAgentRepository(store);
    service = new AssignmentService(agents, agents);
  });

  it('assigns the best eligible agent, records the decision, and stamps the agent', async () => {
    addAgent(store, 'agent-a', { cityId: KOCHI_ID });
    addAgent(store, 'agent-b', { cityId: THIRUVANANTHAPURAM_ID });
    const propertyId = await createProperty(store, 'prop-1');

    const outcome = await service.assignNewProperty(propertyId);

    expect(outcome).toMatchObject({
      status: 'ASSIGNED',
      agentUserId: 'agent-a',
    });
    expect(store.assignments).toHaveLength(1);
    expect(store.assignments[0]).toMatchObject({
      propertyId,
      agentUserId: 'agent-a',
      mode: 'AUTO',
      status: 'ACTIVE',
    });
    expect(store.profiles.get('agent-a')?.lastAssignedAt).toBeInstanceOf(Date);
    const decision = store.decisions[0];
    expect(decision).toMatchObject({
      outcome: 'ASSIGNED',
      mode: 'AUTO',
      chosenAgentUserId: 'agent-a',
      ruleId: store.rule?.id,
    });
  });

  it('records an unassigned decision with the reason when no agent is eligible', async () => {
    addAgent(store, 'agent-far', { cityId: THIRUVANANTHAPURAM_ID });
    const propertyId = await createProperty(store, 'prop-2');

    const outcome = await service.assignNewProperty(propertyId);

    expect(outcome).toMatchObject({
      status: 'UNASSIGNED',
      reason: 'NO_ELIGIBLE_AGENT',
    });
    const queue = await agents.listUnassigned();
    expect(queue).toEqual([
      expect.objectContaining({
        propertyId,
        lastReason: 'NO_ELIGIBLE_AGENT',
        lastDecisionId: outcome.decisionId,
      }),
    ]);
  });

  it('ranks again after a capacity race and assigns on the second attempt', async () => {
    addAgent(store, 'agent-a', { cityId: KOCHI_ID });
    const propertyId = await createProperty(store, 'prop-3');

    let raced = false;
    const racing = Object.create(agents) as InMemoryAgentRepository;
    racing.commitAssignment = async (input) => {
      if (!raced) {
        raced = true;
        return { status: 'RETRY' as const };
      }
      return agents.commitAssignment(input);
    };
    const outcome = await new AssignmentService(
      racing,
      racing,
    ).assignNewProperty(propertyId);

    expect(outcome.status).toBe('ASSIGNED');
    expect(raced).toBe(true);
  });

  it('gives up with CAPACITY_RACE after three failed attempts', async () => {
    addAgent(store, 'agent-a', { cityId: KOCHI_ID });
    const propertyId = await createProperty(store, 'prop-4');
    const failing = Object.create(agents) as InMemoryAgentRepository;
    failing.commitAssignment = async () => ({ status: 'RETRY' as const });

    const outcome = await new AssignmentService(
      failing,
      failing,
    ).assignNewProperty(propertyId);

    expect(outcome).toMatchObject({
      status: 'UNASSIGNED',
      reason: 'CAPACITY_RACE',
    });
  });

  it('lets an administrator override with a mandatory reason, ending the current assignment', async () => {
    addAgent(store, 'agent-a', { cityId: KOCHI_ID, capacity: 1 });
    addAgent(store, 'agent-b', { cityId: THIRUVANANTHAPURAM_ID });
    const propertyId = await createProperty(store, 'prop-5');
    await service.assignNewProperty(propertyId);

    const override = await service.assignManually({
      propertyId,
      agentUserId: 'agent-b',
      reason: 'Owner asked for a Thiruvananthapuram agent',
      actorUserId: ADMIN,
    });

    expect(override.assignmentId).toBeTruthy();
    const active = store.assignments.filter(
      (a) => a.propertyId === propertyId && a.status === 'ACTIVE',
    );
    expect(active.map((a) => a.agentUserId)).toEqual(['agent-b']);
    const manual = store.decisions.find((d) => d.id === override.decisionId);
    expect(manual).toMatchObject({
      mode: 'MANUAL',
      trigger: 'MANUAL',
      reason: 'Owner asked for a Thiruvananthapuram agent',
    });
  });

  it('does not let a manual override go to an inactive agent', async () => {
    addAgent(store, 'agent-off', { availability: 'INACTIVE' });
    const propertyId = await createProperty(store, 'prop-6');

    await expect(
      service.assignManually({
        propertyId,
        agentUserId: 'agent-off',
        reason: 'Special case',
        actorUserId: ADMIN,
      }),
    ).rejects.toMatchObject({ code: 'AGENT_UNAVAILABLE' });
  });

  it('refuses a manual assignment to a missing property', async () => {
    addAgent(store, 'agent-a');
    await expect(
      service.assignManually({
        propertyId: '00000000-0000-0000-0000-00000000dead',
        agentUserId: 'agent-a',
        reason: 'Special case',
        actorUserId: ADMIN,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'PROPERTY_NOT_FOUND' });
  });

  it('ends an active assignment once; a second end is refused', async () => {
    addAgent(store, 'agent-a');
    const propertyId = await createProperty(store, 'prop-7');
    const outcome = await service.assignNewProperty(propertyId);
    if (outcome.status !== 'ASSIGNED')
      throw new Error('expected an assignment');

    await service.endAssignment({
      assignmentId: outcome.assignmentId,
      reason: 'Agent moved to another team',
      actorUserId: ADMIN,
    });

    await expect(
      service.endAssignment({
        assignmentId: outcome.assignmentId,
        reason: 'Again',
        actorUserId: ADMIN,
      }),
    ).rejects.toBeInstanceOf(AppError);
    expect(
      (await agents.listUnassigned()).map((item) => item.propertyId),
    ).toContain(propertyId);
  });

  it('uses the same region coverage fallback for a region match', async () => {
    addAgent(store, 'agent-region', {
      cityId: '00000000-0000-0000-0000-000000000299',
    });
    // Give the agent a home city in the same region as the property (Ernakulam district).
    store.cities.set('00000000-0000-0000-0000-000000000299', {
      id: '00000000-0000-0000-0000-000000000299',
      name: 'Aluva',
      state: 'Kerala',
      countryCode: 'IN',
      regionId: ERNAKULAM_REGION_ID,
    });
    const propertyId = await createProperty(store, 'prop-8');

    const outcome = await service.assignNewProperty(propertyId);
    expect(outcome).toMatchObject({
      status: 'ASSIGNED',
      agentUserId: 'agent-region',
    });
    expect(store.decisions[0]?.candidates).toEqual(
      expect.objectContaining({
        ranked: [expect.objectContaining({ coverageLevel: 'REGION' })],
      }),
    );
  });
});
