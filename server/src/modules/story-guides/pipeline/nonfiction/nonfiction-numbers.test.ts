import { numbersNotIn } from './nonfiction-numbers';

const missing = (sentence: string, source: string, language: string | null = 'en') => numbersNotIn(sentence, [source], language);

describe('numbersNotIn', () => {
  it('reads one number in words, digits, fractions and signs as the same', () => {
    const pairs = [
      ['fifty-six looms', '56 looms'],
      ['56 looms', 'fifty six looms'],
      ['one-ninth of a yard', '1/9 yard'],
      ['1/32 yard', 'one thirty-second of a yard'],
      ['7.25 pounds', 'seven and a quarter pounds'],
      ['7 1/4 pounds', '7\u00BC pounds'],
      ['three-quarters full', '3/4 full'],
      ['1,250 bales', 'twelve hundred and fifty bales'],
      ['1250 bales', '1,250 bales'],
      ['in 1848', 'in eighteen forty-eight'],
      ['12 million', 'twelve million'],
      ['twelve looms', 'a dozen looms'],
      ['three times', 'thrice'],
      ['one-seventh', 'a seventh of a yard'],
      ['in 1748', 'from 1742\u201348'],
      ['book 4', 'Book IV'],
      ['18 kings', 'the eighteenth king'],
      ['in 1748', 'from 1742\u20138'],
      ['200,000 bales', '200 000 bales'],
      ['500,000 bales', 'half a million bales'],
      ['half a million bales', '500,000 bales'],
      ['250,000 bales', 'a quarter of a million bales'],
      ['2.5 million', 'two and a half million'],
      ['1.5 million', 'a million and a half'],
      ['six looms', 'half a dozen looms'],
      ['seventy years', 'three score and ten years'],
      ['80 looms', 'fourscore looms'],
      ['25 looms', 'five and twenty looms'],
      ['3 million', 'three millions'],
    ];
    expect(pairs.filter(([sentence, source]) => missing(sentence, source).length > 0)).toEqual([]);
  });

  it('names a number the source does not hold, as the sentence writes it', () => {
    expect(missing('It has ninety looms and 1,200 spindles.', 'fifty-six looms and 12 spindles')).toEqual(['ninety', '1,200']);
    expect(missing('one-ninth of a yard', 'nine and a half yards')).toEqual(['one-ninth']);
    expect(missing('fifty looms', 'fifty-six looms')).toEqual(['fifty']);
    expect(missing('in 1758', 'from 1742\u20138')).toEqual(['1758']);
    expect(missing('300 bales', '200 000 bales')).toEqual(['300']);
    expect(missing('a million bales', 'half a million bales')).not.toEqual([]);
    expect(missing('4.5 yards', '45 yards')).toEqual(['4.5']);
    expect(missing('three and a half yards', 'three yards')).toEqual(['three and a half']);
  });

  it('leaves one and two, ordinals, decades and a bare half aside', () => {
    expect(missing('One loom, two weavers, half a day, the third time, the 18th century, the twenty-first day, the 1850s.', '')).toEqual([]);
  });

  it('reads the digits of any script, and number words in English only', () => {
    expect(missing('im Jahr 1.250', '1250 Ballen', 'de')).toEqual([]);
    expect(missing('56 Ballen', '65 Ballen', 'de')).toEqual(['56']);
    expect(missing('\u0665\u0666', '56', 'ar')).toEqual([]);
    expect(missing('forty looms', '', 'de')).toEqual([]);
    expect(missing('7 Ballen', 'sieben Ballen', 'de')).toEqual([]);
    expect(missing('7 bales', 'eight bales')).toEqual(['7']);
    const beside = (quote: string) => numbersNotIn('40 Ballen', ['Im Jahr 1250 lagen vierzig Ballen dort.'], 'de', quote);
    expect(beside('lagen vierzig Ballen dort')).toEqual([]);
    expect(beside('Im Jahr 1250 lagen vierzig Ballen')).toEqual(['40']);
  });
});
