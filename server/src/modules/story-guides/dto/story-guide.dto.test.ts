import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { StoryGuideBuildDto } from './story-guide.dto';

function check(body: Record<string, unknown>) {
  return validate(plainToInstance(StoryGuideBuildDto, body), { whitelist: true, forbidNonWhitelisted: true });
}

describe('StoryGuideBuildDto', () => {
  it('takes a build with no variant, as every client sent it before variants', async () => {
    expect(await check({ kind: 'build' })).toEqual([]);
    expect(await check({ kind: 'rebuild', fileId: 4 })).toEqual([]);
  });

  it('takes either variant and no other word', async () => {
    expect(await check({ kind: 'build', variant: 'nonfiction' })).toEqual([]);
    expect(await check({ kind: 'rebuild', variant: 'fiction' })).toEqual([]);
    for (const variant of ['essay', '', 1, 'NONFICTION', ['nonfiction', 'fiction']]) {
      const errors = await check({ kind: 'build', variant });
      expect(errors.map((error) => error.property)).toEqual(['variant']);
    }
  });

  it('still refuses a field it does not know', async () => {
    expect((await check({ kind: 'build', genre: 'essay' })).map((error) => error.property)).toEqual(['genre']);
  });
});
