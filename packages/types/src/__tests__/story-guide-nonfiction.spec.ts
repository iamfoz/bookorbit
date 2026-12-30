import { describe, expect, it } from "vitest";

import {
  STORY_GUIDE_LINK_TYPES,
  STORY_GUIDE_NONFICTION_PIPELINE_PREFIX,
  STORY_GUIDE_NONFICTION_TIE_TYPES,
  STORY_GUIDE_SUBKIND_KINDS,
  STORY_GUIDE_SUBKINDS,
  STORY_GUIDE_VARIANTS,
  storyGuideLinkType,
  storyGuideVariantOfPipeline,
} from "../story-guide-nonfiction";
import { STORY_GUIDE_MINOR_MENTIONS, storyGuideMentions, storyGuideMinorKeys, type StoryGuidePayloadV1 } from "../story-guide-payload";
import { STORY_GUIDE_ENTITY_KINDS, STORY_GUIDE_TIE_TYPES, storyGuideTieType } from "../story-guide-ties";

describe("storyGuideVariantOfPipeline", () => {
  it("reads a story from every name a story pipeline has had, and from no name", () => {
    for (const name of ["x1.te1.na9.me3.re7.ti12.li6.pr2.su3.as4", "x0", "", "nf", "xnf.te1", "import"]) {
      expect(storyGuideVariantOfPipeline(name)).toBe("fiction");
    }
  });

  it("reads non-fiction from the prefix alone", () => {
    expect(storyGuideVariantOfPipeline(`${STORY_GUIDE_NONFICTION_PIPELINE_PREFIX}x1te1na1`)).toBe("nonfiction");
    expect(storyGuideVariantOfPipeline(STORY_GUIDE_NONFICTION_PIPELINE_PREFIX)).toBe("nonfiction");
    expect(STORY_GUIDE_NONFICTION_PIPELINE_PREFIX).toBe("nf.");
    expect(STORY_GUIDE_VARIANTS).toEqual(["fiction", "nonfiction"]);
  });
});

describe("the non-fiction vocabulary", () => {
  it("files every subkind under a kind every client knows", () => {
    expect(Object.keys(STORY_GUIDE_SUBKIND_KINDS).sort()).toEqual([...STORY_GUIDE_SUBKINDS].sort());
    for (const subkind of STORY_GUIDE_SUBKINDS) expect(STORY_GUIDE_ENTITY_KINDS).toContain(STORY_GUIDE_SUBKIND_KINDS[subkind]);
    expect(STORY_GUIDE_SUBKIND_KINDS).toMatchObject({ person: "character", organisation: "group", school: "group", concept: "idea", term: "idea" });
    expect(STORY_GUIDE_SUBKIND_KINDS).toMatchObject({ work: "object", law: "object", substance: "object", apparatus: "object" });
    expect(STORY_GUIDE_SUBKIND_KINDS).toMatchObject({ place: "place", event: "event", experiment: "event" });
  });

  it("emits only tie types of the registry, and none that says love, friendship, enmity or owning", () => {
    for (const type of STORY_GUIDE_NONFICTION_TIE_TYPES) {
      const info = storyGuideTieType(type);
      expect(info).toBeDefined();
      expect(["family", "work-and-study", "belongs-to", "lives-at"]).toContain(info!.group);
    }
    expect([...STORY_GUIDE_NONFICTION_TIE_TYPES]).toEqual([
      "member_of",
      "works_for",
      "studies_at",
      "teaches",
      "lives_at",
      "parent_of",
      "spouse_of",
      "sibling_of",
      "betrothed_to",
    ]);
  });

  it("keeps link types apart from tie types, so a link can never be shown as a tie", () => {
    const ties = new Set<string>(STORY_GUIDE_TIE_TYPES.map((info) => info.type));
    const types = STORY_GUIDE_LINK_TYPES.map((info) => info.type);
    expect(types.filter((type) => ties.has(type))).toEqual([]);
    expect(new Set(types).size).toBe(types.length);
    expect(types).toEqual(["argues_against", "builds_on", "influenced", "wrote", "founded", "defines", "example_of", "part_of", "contrasts_with"]);
  });

  it("gives every link type a label, known subkinds at both ends, and symmetry only to contrast", () => {
    const subkinds = new Set<string>(STORY_GUIDE_SUBKINDS);
    for (const info of STORY_GUIDE_LINK_TYPES) {
      expect(info.label.trim()).toBe(info.label);
      expect(info.label.length).toBeGreaterThan(0);
      expect(info.from.length).toBeGreaterThan(0);
      expect(info.to.length).toBeGreaterThan(0);
      expect([...info.from, ...info.to].filter((subkind) => !subkinds.has(subkind))).toEqual([]);
      expect(info.symmetric).toBe(info.type === "contrasts_with");
    }
    expect(storyGuideLinkType("wrote")).toMatchObject({ from: ["person"], to: ["work", "law"], label: "wrote" });
    const opposable = ["concept", "term", "substance", "apparatus", "school"];
    expect(storyGuideLinkType("contrasts_with")).toMatchObject({ from: opposable, to: opposable });
    expect(storyGuideLinkType("enemy_of")).toBeUndefined();
    expect(storyGuideLinkType("unknown")).toBeUndefined();
  });
});

describe("the readers of a guide and what only a non-fiction guide has", () => {
  const through = { s: 1, end: true } as const;
  const at = { s: 1, o: 0, q: "liberty" };
  const guide: Pick<StoryGuidePayloadV1, "entities" | "ties"> = {
    entities: [
      {
        key: "liberty",
        name: "liberty",
        kind: "idea",
        names: [{ text: "liberty", at }],
        joins: [],
        lines: [],
        seen: [{ through, n: 2 }],
        fixed: false,
      },
      { key: "mill", name: "Mill", kind: "character", names: [{ text: "Mill", at }], joins: [], lines: [], seen: [{ through, n: 9 }], fixed: false },
    ],
    ties: [],
  };
  const rich: Pick<StoryGuidePayloadV1, "entities" | "ties" | "links" | "variant"> = {
    variant: "nonfiction",
    entities: [
      { ...guide.entities[0], subkind: "concept", defined: [at] },
      { ...guide.entities[1], subkind: "person" },
    ],
    ties: [],
    links: [{ key: "mill|defines|liberty", a: "mill", type: "defines", b: "liberty", label: "defines", at, quotes: [at], count: 1 }],
  };
  const later = () => false;

  it("count mentions and fold passing ones the same with and without them", () => {
    expect(rich.entities.map((entity) => storyGuideMentions(entity))).toEqual(guide.entities.map((entity) => storyGuideMentions(entity)));
    const read = (anchor: { s: number }) => anchor.s <= 2;
    const longer = (body: typeof guide) => ({
      ...body,
      entities: [...body.entities, { ...guide.entities[1], key: "comte", seen: [{ through: { s: 2, end: true } as const, n: 4 }] }],
    });
    expect([...storyGuideMinorKeys(longer(rich), read)]).toEqual([...storyGuideMinorKeys(longer(guide), read)]);
    expect([...storyGuideMinorKeys(longer(rich), read)]).toEqual(["liberty"]);
    expect(STORY_GUIDE_MINOR_MENTIONS).toBe(3);
    expect([...storyGuideMinorKeys(rich, later)]).toEqual([]);
  });
});
