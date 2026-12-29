import type {
  StoryGuideAnchor,
  StoryGuideEntity,
  StoryGuideJoin,
  StoryGuideLine,
  StoryGuideLink,
  StoryGuideName,
  StoryGuidePayloadV1,
  StoryGuideSeen,
  StoryGuideTie,
} from '@bookorbit/types';

/** A guide's content with its anchors written as `A`: places in a text, or places in a list of spots. */
export interface GuideBody<A> {
  entities: GuideEntity<A>[];
  ties: GuideTie<A>[];
  summaries?: GuideLine<A>[];
  /** Non-fiction only. */
  links?: GuideLink<A>[];
}

export type GuideName<A> = Omit<StoryGuideName, 'at'> & { at: A };
export type GuideLine<A> = Omit<StoryGuideLine, 'through'> & { through: A };
export type GuideSeen<A> = Omit<StoryGuideSeen, 'through'> & { through: A };
export type GuideJoin<A> = Omit<StoryGuideJoin, 'names' | 'lines' | 'profiles' | 'seen' | 'at'> & GuideEntryLists<A> & { at: A };
export type GuideEntity<A> = Omit<StoryGuideEntity, 'names' | 'joins' | 'lines' | 'profiles' | 'seen' | 'defined'> &
  GuideEntryLists<A> & { joins: GuideJoin<A>[]; defined?: A[] };
export type GuideTie<A> = Omit<StoryGuideTie, 'at' | 'quotes'> & { at: A; quotes: A[] };
export type GuideLink<A> = Omit<StoryGuideLink, 'at' | 'quotes'> & { at: A; quotes: A[] };

interface GuideEntryLists<A> {
  names: GuideName<A>[];
  lines: GuideLine<A>[];
  profiles?: GuideLine<A>[];
  seen?: GuideSeen<A>[];
}

/** What a guide lost because its place could not be given. */
export interface GuideLosses {
  entries: number;
  names: number;
  /** Lines and profiles. */
  lines: number;
  ties: number;
  summaries: number;
}

export function guideBody(payload: StoryGuidePayloadV1): GuideBody<StoryGuideAnchor> {
  return {
    entities: payload.entities,
    ties: payload.ties,
    ...(payload.summaries ? { summaries: payload.summaries } : {}),
    ...(payload.links ? { links: payload.links } : {}),
  };
}

/**
 * A guide with every anchor given anew, in new objects. An anchor that comes back null takes with it
 * everything that hangs on it: a name, a line, a quote, an entry without names, a tie without quotes
 * or with a side that is gone. Lines that end at the same place are one line, the last of them. What
 * only a non-fiction guide has comes along the same way, and a link or a definition that goes is no
 * loss a reader of today's apps sees.
 */
export function mapGuideBody<A, B>(
  body: GuideBody<A>,
  place: (anchor: A) => B | null,
  same: (a: B, b: B) => boolean,
): { body: GuideBody<B>; losses: GuideLosses } {
  const losses: GuideLosses = { entries: 0, names: 0, lines: 0, ties: 0, summaries: 0 };

  const names = (list: readonly GuideName<A>[]): GuideName<B>[] =>
    list.flatMap((name) => {
      const at = place(name.at);
      if (at !== null) return [{ text: name.text, at }];
      losses.names++;
      return [];
    });
  const lines = (list: readonly GuideLine<A>[], kind: 'lines' | 'summaries'): GuideLine<B>[] => {
    const placed: GuideLine<B>[] = [];
    for (const line of list) {
      const through = place(line.through);
      const previous = placed[placed.length - 1];
      if (through === null) losses[kind]++;
      else if (previous && same(previous.through, through)) {
        previous.text = line.text;
        if (line.claim === undefined) delete previous.claim;
        else previous.claim = line.claim;
      } else placed.push({ through, text: line.text, ...(line.claim === undefined ? {} : { claim: line.claim }) });
    }
    return placed;
  };
  // Counts of chapters that end at one place add up; a count without a place is left out and is no loss a reader sees.
  const seen = (list: readonly GuideSeen<A>[]): GuideSeen<B>[] => {
    const placed: GuideSeen<B>[] = [];
    for (const item of list) {
      const through = place(item.through);
      const previous = placed[placed.length - 1];
      if (through === null) continue;
      if (previous && same(previous.through, through)) previous.n += item.n;
      else placed.push({ through, n: item.n });
    }
    return placed;
  };
  const lists = (entry: GuideEntryLists<A>): GuideEntryLists<B> => ({
    names: names(entry.names),
    lines: lines(entry.lines, 'lines'),
    ...(entry.profiles ? { profiles: lines(entry.profiles, 'lines') } : {}),
    ...(entry.seen ? { seen: seen(entry.seen) } : {}),
  });

  const keys = new Set<string>();
  const entities: GuideEntity<B>[] = [];
  for (const entity of body.entities) {
    const own = lists(entity);
    if (own.names.length === 0) {
      losses.entries += 1 + entity.joins.length;
      continue;
    }
    const joins: GuideJoin<B>[] = [];
    for (const join of entity.joins) {
      const at = place(join.at);
      const joined = lists(join);
      if (at === null || joined.names.length === 0) {
        losses.entries++;
        continue;
      }
      keys.add(join.key);
      joins.push({ key: join.key, name: join.name, ...joined, at });
    }
    keys.add(entity.key);
    const { names: entityNames, ...rest } = own;
    const defined = (entity.defined ?? []).map(place).filter((anchor): anchor is B => anchor !== null);
    entities.push({
      key: entity.key,
      name: entity.name,
      kind: entity.kind,
      names: entityNames,
      joins,
      ...rest,
      ...(entity.subkind === undefined ? {} : { subkind: entity.subkind }),
      ...(defined.length > 0 ? { defined } : {}),
      fixed: entity.fixed,
    });
  }

  const ties: GuideTie<B>[] = [];
  for (const tie of body.ties) {
    const quotes = tie.quotes.map(place).filter((quote): quote is B => quote !== null);
    if (quotes.length === 0 || !keys.has(tie.a) || !keys.has(tie.b)) {
      losses.ties++;
      continue;
    }
    const count = Math.max(quotes.length, tie.count - (tie.quotes.length - quotes.length));
    ties.push({ key: tie.key, a: tie.a, type: tie.type, b: tie.b, label: tie.label, at: quotes[0], quotes, count, fixed: tie.fixed });
  }

  const links: GuideLink<B>[] = [];
  for (const link of body.links ?? []) {
    const quotes = link.quotes.map(place).filter((quote): quote is B => quote !== null);
    if (quotes.length === 0 || !keys.has(link.a) || !keys.has(link.b)) continue;
    const count = Math.max(quotes.length, link.count - (link.quotes.length - quotes.length));
    links.push({ key: link.key, a: link.a, type: link.type, b: link.b, label: link.label, at: quotes[0], quotes, count });
  }

  const summaries = body.summaries ? { summaries: lines(body.summaries, 'summaries') } : {};
  return { body: { entities, ties, ...summaries, ...(body.links ? { links } : {}) }, losses };
}
