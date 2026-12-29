import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { StoryGuidesRepository } from './story-guides.repository';

describe('StoryGuidesRepository.variantEvidence', () => {
  let repository: StoryGuidesRepository;
  const query = vi.fn();

  beforeEach(async () => {
    query.mockReset().mockResolvedValue({ rows: [] });
    const db = drizzle({ client: { query } as never, schema });
    const module = await Test.createTestingModule({ providers: [StoryGuidesRepository, { provide: DB, useValue: db }] }).compile();
    repository = module.get(StoryGuidesRepository);
  });

  it("reads one book's genre and tag names in one query, each list capped", async () => {
    query.mockResolvedValueOnce({
      rows: [
        ['genre', 'Philosophy'],
        ['genre', 'Political Science'],
        ['tag', 'liberty'],
      ],
    });
    await expect(repository.variantEvidence(42)).resolves.toEqual({ genres: ['Philosophy', 'Political Science'], tags: ['liberty'] });

    expect(query).toHaveBeenCalledOnce();
    const [{ text }, params] = query.mock.calls[0] as [{ text: string }, unknown[]];
    expect(text).toContain('union all');
    expect(text).toContain('from "book_genres" inner join "genres" on "book_genres"."genre_id" = "genres"."id"');
    expect(text).toContain('from "book_tags" inner join "tags" on "book_tags"."tag_id" = "tags"."id"');
    expect(text.match(/"book_id" = \$/g)).toHaveLength(2);
    expect(text.match(/limit \$/g)).toHaveLength(2);
    expect(params).toEqual([42, 100, 42, 100]);
  });

  it('answers empty lists for a book with neither', async () => {
    await expect(repository.variantEvidence(42)).resolves.toEqual({ genres: [], tags: [] });
  });
});
