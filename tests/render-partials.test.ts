import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Liquid } from 'liquidjs';
import { medianAge } from '../plugins/median-age.ts';
import { parishServiceTimeline } from '../plugins/parish-service-timeline.ts';
import { yearBarChart } from '../plugins/year-bar-chart.ts';

const includes = new URL('../_includes/', import.meta.url);
const liquid = new Liquid({ root: fileURLToPath(includes), extname: '.liquid' });
liquid.registerFilter('cacheBust', (path) => path);
liquid.registerFilter('sitePath', (path) => path);
liquid.registerFilter('medianAge', medianAge);
liquid.registerFilter('parishServiceTimeline', parishServiceTimeline);
liquid.registerFilter('yearBarChart', yearBarChart);

const serviceItems = (records: Record<string, Record<string, string[]>>) =>
  Object.entries(records).map(([date, offices]) => ({
    url: `/parish/example/${date}/`,
    date: new Date(`${date}T00:00:00Z`),
    data: { offices }
  }));

test('parish service charts join documented years without bridging gaps, mixing roles or exceeding their date range', async () => {
  const collections = {
    example: serviceItems({
      '1899-04-01': { Chair: ['A & B'] },
      '1901-04-01': { Chair: ['A & B'] },
      '1900-03-01': { Chair: ['A & B'], Clerk: ['A & B'] },
      '1901-05-01': { Chair: ['A & B'] },
      '1903-04-01': { Chair: ['A & B'] },
      '1904-04-01': { Chair: ['A & B'] }
    })
  };
  const chart = parishServiceTimeline(collections, ['example'], 1900, 1903);
  assert.equal(
    chart.gapBackground,
    'linear-gradient(to right, transparent 50%, var(--service-gap) 50% 75%, transparent 75%)'
  );
  assert.deepEqual(
    chart.rows.map((row) => row.periods.map(({ label, start, width }) => [label, start, width])),
    [
      [
        ['1900–1901', 0, 50],
        ['1903', 75, 25]
      ],
      [['1900', 0, 25]]
    ]
  );

  const html = await liquid.renderFile('parish-service-timeline', {
    collections,
    serviceCollections: 'example',
    serviceStartYear: 1900,
    serviceEndYear: 1903,
    serviceRole: 'Chair'
  });
  assert.match(html, /href="\/parish\/example\/1900-03-01\/"/);
  assert.match(html, /aria-label="A &amp; B, Chair, 1900–1901: read the first source"/);
  assert.match(html, /1900–1901, 1903/);
  assert.doesNotMatch(html, /1899|1904|Clerk/);
  assert.match(html, /--service-gaps: linear-gradient/);
  assert.match(html, /grey columns mark years with no records/);
});

test('parish service charts show chair years within a councillor row', async () => {
  const collections = {
    example: serviceItems({
      '1900-04-01': { Councillor: ['A'] },
      '1901-04-01': { Councillor: ['A'], Chair: ['A'] },
      '1902-04-01': { Councillor: ['A'], Chair: ['A'] },
      '1903-04-01': { Councillor: ['A'], Clerk: ['A'] }
    })
  };
  const chart = parishServiceTimeline(collections, ['example']);
  assert.deepEqual(
    chart.rows.map(({ role, dates, periods }) => [role, dates, periods.map((period) => [period.role, period.label])]),
    [
      [
        'Councillor and chair',
        'Councillor 1900–1903; Chair 1901–1902',
        [
          ['Councillor', '1900'],
          ['Chair', '1901–1902'],
          ['Councillor', '1903']
        ]
      ],
      ['Clerk', '1903', [['Clerk', '1903']]]
    ]
  );

  const html = await liquid.renderFile('parish-service-timeline', {
    collections,
    serviceCollections: 'example'
  });
  assert.match(html, /parish-service__bar parish-service__bar--chair"[^>]*href="\/parish\/example\/1901-04-01\/"/);
  assert.match(html, /aria-label="A, Councillor, 1903: read the first source"/);
  assert.match(html, /parish-service__bar parish-service__bar--clerk"[^>]*href="\/parish\/example\/1903-04-01\/"/);
  assert.match(html, /parish-service__key--clerk/);
});

test('register summaries render optional median ages without sample sizes', async () => {
  const data = {
    records: [
      { year: 1900, age: '20' },
      { year: 1901, age: '25' },
      { year: 1902, age: 'no age' }
    ],
    yearKey: 'year',
    label: 'burials',
    ageFields: [{ key: 'age', label: 'Median Age At Death' }]
  };
  const html = await liquid.renderFile('register-summary', data);
  assert.match(html, /Median Age At Death/);
  assert.match(html, /<dd>22\.5 years<\/dd>/);
  assert.doesNotMatch(html, /recorded ages/);
  assert.match(html, /Total burials/);

  const withoutAges = await liquid.renderFile('register-summary', { ...data, ageFields: [] });
  assert.doesNotMatch(withoutAges, /Median|recorded ages/);
  const unknownAges = await liquid.renderFile('register-summary', { ...data, records: [{ year: 1900, age: '' }] });
  assert.doesNotMatch(unknownAges, /Median|recorded ages/);
});

test('marriage summaries render separate bride and groom medians', async () => {
  const html = await liquid.renderFile('register-summary', {
    records: [
      { year: 1900, groom_age: '30', bride_age: '20' },
      { year: 1901, groom_age: 'full age', bride_age: '24' }
    ],
    yearKey: 'year',
    label: 'marriages',
    ageFields: [
      { key: 'groom_age', label: 'Grooms' },
      { key: 'bride_age', label: 'Brides' }
    ]
  });
  assert.match(html, /Grooms<\/dt>\s*<dd>30 years<\/dd>/);
  assert.match(html, /Brides<\/dt>\s*<dd>22 years<\/dd>/);
});

for (const layout of ['404', 'home', 'post', 'timeline', 'will', 'archive', 'parish-hub', 'reconstruction']) {
  test(`${layout} passes page metadata and asset flags to the isolated head`, async () => {
    const source = readFileSync(new URL(`${layout}.liquid`, includes), 'utf8');
    const headCall = source.match(/\{% render "head"[\s\S]*?%\}/)?.[0];
    assert.ok(headCall);
    for (const overrides of [
      { content: 'An article', lightbox: true, description: 'Page description' },
      { content: 'A photograph #bwphoto', lightbox: false, description: '' }
    ]) {
      const data = {
        layout,
        script: 'round-hand',
        site: { url: 'https://example.com', title: 'Test site' },
        url: '/test/',
        title: 'Test page',
        tags: ['history', 'parish'],
        image: '/images/test.avif',
        ...overrides
      };
      assert.equal(await liquid.parseAndRender(headCall, data), await liquid.renderFile('head', data));
    }
  });

  if (layout === 'home') continue;

  test(`${layout} passes ancestors and page details to isolated breadcrumbs`, async () => {
    const source = readFileSync(new URL(`${layout}.liquid`, includes), 'utf8');
    const breadcrumbCall = source.match(/\{% render "breadcrumb.liquid"[\s\S]*?%\}/)?.[0];
    assert.ok(breadcrumbCall);
    for (const breadcrumbUseDate of [false, true]) {
      const data = {
        ancestorCrumb1: { url: '/parish/', label: 'Parish' },
        ancestorCrumb2: { url: '/parish/minutes/', label: 'Minutes' },
        breadcrumbUseDate,
        page: { date: new Date('1900-06-01') },
        title: 'Test page'
      };
      assert.equal(
        await liquid.parseAndRender(breadcrumbCall, data),
        await liquid.renderFile('breadcrumb.liquid', data)
      );
    }
  });
}
