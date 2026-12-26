type ServiceItem = { url: string; date: Date; data: { offices?: Record<string, string[]> } };

const chairRoles = ['Chair', 'Acting chair'];
const roleKind = (role: string) => (chairRoles.includes(role) ? 'chair' : /clerk/i.test(role) ? 'clerk' : 'office');
const councilRoles = ['Councillor', ...chairRoles];
const rowGroup = (role: string) => (councilRoles.includes(role) ? 'Councillor' : role);
const rolePriority = (role: string) => (chairRoles.includes(role) ? chairRoles.length - chairRoles.indexOf(role) : 0);
const list = (items: string[]) =>
  items
    .map((item, index) => (index ? item.toLowerCase() : item))
    .join(', ')
    .replace(/, ([^,]*)$/, ' and $1');
const span = (first: number, last: number) => (first === last ? String(first) : `${first}–${last}`);

function runs<T>(years: [number, T][], same: (a: T, b: T) => boolean) {
  const result: { first: number; last: number; value: T }[] = [];
  for (const [year, value] of years.sort(([a], [b]) => a - b)) {
    const previous = result.at(-1);
    if (previous && previous.last === year - 1 && same(previous.value, value)) previous.last = year;
    else result.push({ first: year, last: year, value });
  }
  return result;
}

export function parishServiceTimeline(
  collections: Record<string, ServiceItem[]>,
  collectionNames: string[],
  minYear?: number,
  maxYear?: number,
  onlyRole?: string
) {
  // Councillors who also chaired share one row; each year shows the senior role held.
  const people = new Map<string, { name: string; years: Map<number, Map<string, string>> }>();
  const items = collectionNames.flatMap((collection) => {
    const found = collections[collection];
    if (!found) throw new Error(`Unknown parish service collection: ${collection}`);
    return found;
  });

  for (const item of items.sort((a, b) => a.date.getTime() - b.date.getTime())) {
    const year = item.date.getUTCFullYear();
    if (!item.data.offices || year < (minYear ?? -Infinity) || year > (maxYear ?? Infinity)) continue;
    for (const [role, names] of Object.entries(item.data.offices)) {
      if (onlyRole && role !== onlyRole) continue;
      if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) {
        throw new Error(`Parish offices in ${item.url} must list names for ${role}`);
      }
      for (const name of names) {
        const key = `${name}\t${rowGroup(role)}`;
        const person = people.get(key) ?? { name, years: new Map() };
        const roles = person.years.get(year) ?? new Map<string, string>();
        if (!roles.has(role)) roles.set(role, item.url);
        person.years.set(year, roles);
        people.set(key, person);
      }
    }
  }

  if (!people.size) throw new Error(`No parish service records to plot for ${collectionNames.join(', ')}`);

  const years = [...people.values()].flatMap((person) => [...person.years.keys()]);
  const first = minYear ?? Math.min(...years);
  const last = maxYear ?? Math.max(...years);
  const count = last - first + 1;
  const offset = (year: number) => ((year - first) / count) * 100;
  const step = count > 50 ? 10 : count > 20 ? 5 : 2;
  const ticks = Array.from({ length: count }, (_, index) => first + index)
    .filter(
      (year) => year === first || year === last || (year % step === 0 && year - first >= step && last - year >= step)
    )
    .map((year) => ({ year, position: offset(year) + 50 / count }));

  const documented = new Set(years);
  const gaps = runs(
    Array.from({ length: count }, (_, index): [number, null] => [first + index, null]).filter(
      ([year]) => !documented.has(year)
    ),
    () => true
  );
  const stop = (year: number) => `${offset(year)}%`;
  const gapBackground = gaps.length
    ? `linear-gradient(to right, ${gaps
        .map(
          ({ first: from, last: to }) =>
            `transparent ${stop(from)}, var(--service-gap) ${stop(from)} ${stop(to + 1)}, transparent ${stop(to + 1)}`
        )
        .join(', ')})`
    : 'none';

  const kinds = new Set<string>();
  const rows = [...people.values()]
    .map(({ name, years }) => {
      const roles = [...new Set([...years.values()].flatMap((held) => [...held.keys()]))].sort(
        (a, b) => councilRoles.indexOf(a) - councilRoles.indexOf(b)
      );
      const combined = roles.length > 1;
      const segments = runs(
        [...years].map(([year, held]): [number, { role: string; url: string }] => {
          const role = [...held.keys()].sort((a, b) => rolePriority(a) - rolePriority(b)).at(-1)!;
          return [year, { role, url: held.get(role)! }];
        }),
        (a, b) => a.role === b.role
      );
      const summaries = roles.map((role) => {
        const spans = runs(
          [...years].filter(([, held]) => held.has(role)).map(([year]): [number, null] => [year, null]),
          () => true
        ).map((period) => span(period.first, period.last));
        return combined ? `${role} ${spans.join(', ')}` : spans.join(', ');
      });
      const periods = segments.map(({ first: from, last: to, value }) => {
        const kind = roleKind(value.role);
        kinds.add(kind);
        return {
          url: value.url,
          role: value.role,
          kind,
          label: span(from, to),
          start: offset(from),
          width: ((to - from + 1) / count) * 100
        };
      });
      return { name, role: list(roles), dates: summaries.join('; '), first: periods[0].start, periods };
    })
    .sort((a, b) => a.first - b.first || a.name.localeCompare(b.name) || a.role.localeCompare(b.role));

  return {
    rows,
    ticks,
    count,
    legend: { office: kinds.has('office'), chair: kinds.has('chair'), clerk: kinds.has('clerk') },
    showsLegend: kinds.has('chair') || kinds.has('clerk'),
    hasGaps: gaps.length > 0,
    gapBackground
  };
}
