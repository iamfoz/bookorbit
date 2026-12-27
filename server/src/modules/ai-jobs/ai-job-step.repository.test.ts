import { drizzle } from 'drizzle-orm/node-postgres';

import * as schema from '../../db/schema';
import { AiJobStepRepository } from './ai-job-step.repository';

describe('AiJobStepRepository', () => {
  const scope = { feature: 'fake-guide', subjectKey: 'text-1', step: 'names' };

  it('lets a later result take the place of a unit once left out, and of nothing else', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repository = new AiJobStepRepository(drizzle({ client: { query } as never, schema }));

    await repository.save(scope, {
      unit: 'p0',
      fingerprint: 'f'.repeat(64),
      generation: 1,
      value: { outcome: 'ok', result: { names: ['Ada'] } },
      model: 'fast-model',
      tokens: 120,
      costMicros: 100,
      jobId: '00000000-0000-4000-8000-000000000001',
    });

    expect(query).toHaveBeenCalledOnce();
    const [{ text }] = query.mock.calls[0] as [{ text: string }];
    const update = text.slice(text.indexOf('on conflict'));
    for (const column of ['outcome', 'skip_reason', 'result', 'model', 'tokens', 'cost_micros']) {
      expect(update).toContain(
        `"${column}" = case when "ai_job_steps"."outcome" = 'skipped' then excluded."${column}" else "ai_job_steps"."${column}" end`,
      );
    }
  });

  it('marks a unit left out for a cause another try can fix, and drops only those when a job starts afresh', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repository = new AiJobStepRepository(drizzle({ client: { query } as never, schema }));
    const unit = { unit: 'p0', fingerprint: 'f'.repeat(64), generation: 1, model: null, tokens: 0, costMicros: null, jobId: null as never };

    await repository.save(scope, { ...unit, value: { outcome: 'skipped', reason: 'too-long', retry: true } });
    await repository.save(scope, { ...unit, value: { outcome: 'skipped', reason: 'too-long' } });
    await repository.forgetRetryable(scope.feature, scope.subjectKey);

    const [marked, plain, forget] = query.mock.calls.map(([call, values]) => ({
      text: (call as { text: string }).text,
      values: values as unknown[],
    }));
    expect(marked!.values).toContain('{"retry":true}');
    expect(plain!.values).not.toContain('{"retry":true}');
    expect(forget!.text).toMatch(/^delete from "ai_job_steps" where /);
    expect(forget!.text).toContain(`("ai_job_steps"."skip_reason" = $4 or "ai_job_steps"."result" ->> 'retry' = 'true')`);
    expect(forget!.values).toEqual(['fake-guide', 'text-1', 'skipped', 'invalid-json']);
  });
});
