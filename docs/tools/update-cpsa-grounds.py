#!/usr/bin/env python3
"""Rebuilds assets/cpsa-grounds.json from the UK clay shooting grounds directory.

Usage: docs/tools/update-cpsa-grounds.py [saved-directory.html]
With no argument it downloads https://www.clayshooting.co.uk/directory (all grounds are on
that one page). Each ground card gives the name, "County, Region" and, for CPSA-affiliated
grounds, the line "CPSA affiliated shooting ground." Output: [{ name, county, cpsa? }],
sorted by name. The scorer uses it for the Registered competition ground lookup.
"""
import html
import json
import re
import sys
import urllib.request
from pathlib import Path

URL = 'https://www.clayshooting.co.uk/directory'
OUT = Path(__file__).resolve().parents[2] / 'assets' / 'cpsa-grounds.json'


def text(fragment):
    return html.unescape(re.sub(r'<[^>]+>', '', fragment)).strip()


def main():
    if len(sys.argv) > 1:
        page = Path(sys.argv[1]).read_text(encoding='utf-8')
    else:
        req = urllib.request.Request(URL, headers={'User-Agent': 'ClayScorer ground list'})
        page = urllib.request.urlopen(req, timeout=60).read().decode('utf-8')
    grounds = {}
    for card in page.split('<div class="gc">')[1:]:
        name = re.search(r'<h3><a href="/clubs/[^"]+">(.*?)</a></h3>', card)
        if not name:
            continue
        where = re.search(r'<p class="gc-where">.*?<span>(.*?)</span>', card, re.S)
        about = re.search(r'<p class="gc-about">(.*?)</p>', card, re.S)
        g = {'name': text(name.group(1)), 'county': text(where.group(1)).split(',')[0].strip() if where else ''}
        if about and 'CPSA affiliated' in text(about.group(1)):
            g['cpsa'] = True
        grounds[g['name'].lower()] = g
    items = sorted(grounds.values(), key=lambda g: g['name'].lower())
    if len(items) < 100:
        sys.exit(f'Only {len(items)} grounds found: the page layout has probably changed. Not writing.')
    OUT.write_text('[\n' + ',\n'.join(json.dumps(g, ensure_ascii=False) for g in items) + '\n]\n', encoding='utf-8')
    print(f'Wrote {OUT} ({len(items)} grounds, {sum(1 for g in items if g.get("cpsa"))} marked CPSA affiliated)')


if __name__ == '__main__':
    main()
