import { drizzle } from 'drizzle-orm/node-postgres';

import * as schema from '../../db/schema';
import { AiArtifactRepository } from './ai-artifact.repository';

function setup(artifactMoves: boolean) {
  const query = vi.fn<(call: { text: string }, values?: unknown[]) => Promise<{ rows: unknown[] }>>((call) =>
    Promise.resolve({ rows: artifactMoves && call.text.startsWith('update "ai_artifacts" set "subject_key"') ? [[1]] : [] }),
  );
  const repository = new AiArtifactRepository(drizzle({ client: { query } as never, schema }));
  const calls = () => query.mock.calls.map(([call, values]) => ({ text: call.text, values: values as unknown[] }));
  return { repository, calls };
}

describe('AiArtifactRepository.move', () => {
  it("takes the subject's cached units to the new key with its artifact, leaving any the new key already holds", async () => {
    const { repository, calls } = setup(true);
    expect(await repository.move('fake-guide', 'old-key', 'new-key')).toBe(true);

    const units = calls().find((call) => call.text.startsWith('update "ai_job_steps"'));
    expect(units).toBeDefined();
    expect(units!.text).toMatch(
      /^update "ai_job_steps" set "subject_key" = \$1 where \("ai_job_steps"\."feature" = \$2 and "ai_job_steps"\."subject_key" = \$3 and not exists/,
    );
    expect(units!.text).toContain(
      '"taken"."step" = "ai_job_steps"."step" and "taken"."unit" = "ai_job_steps"."unit" and "taken"."fingerprint" = "ai_job_steps"."fingerprint"',
    );
    expect(units!.values).toEqual(['new-key', 'fake-guide', 'old-key', 'fake-guide', 'new-key']);
    const order = calls().map((call) => call.text.split(' ').slice(0, 2).join(' '));
    expect(order.indexOf('update "ai_job_steps"')).toBeGreaterThan(order.indexOf('update "ai_artifacts"'));
    expect(order.at(-1)).toBe('commit');
  });

  it('moves no unit when the artifact stays, as when the new key already has one', async () => {
    const { repository, calls } = setup(false);
    expect(await repository.move('fake-guide', 'old-key', 'new-key')).toBe(false);
    expect(calls().some((call) => call.text.includes('ai_job_steps'))).toBe(false);
  });

  it('does nothing for a key that did not change', async () => {
    const { repository, calls } = setup(true);
    expect(await repository.move('fake-guide', 'same', 'same')).toBe(false);
    expect(calls()).toEqual([]);
  });
});
