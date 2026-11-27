import JSZip from 'jszip';
import * as fs from 'fs';
import * as path from 'path';
import {
  archivePathForBundle,
  attachmentFolder,
  attachmentLink,
  buildOpenUri,
  bundlePathForArchive,
  compareTreeOrder,
  convertToTextBundle,
  createRestoreLinkResolver,
  decodeLinkTarget,
  encodeLinkTarget,
  escapeHtml,
  compareSearchHits,
  fenceText,
  foldForSearch,
  formatBytes,
  highlightSegments,
  highlightTerms,
  parseSearchQuery,
  searchDocument,
  isConflictingChange,
  isMetadataFile,
  isExecutableFile,
  isSafeArchivePath,
  isTextBundleCompliant,
  listedFiles,
  isInFolder,
  listFolders,
  normalizeFolderPath,
  planFolderMove,
  planStandardLayout,
  sanitizeFileName,
  stripGeneratedFileList,
  uniquePath,
  validateName,
  parentFolder,
  pastedFileName,
  pickInitialFile,
  retargetLinks,
  planRestore,
  rewriteMarkdownLinks,
  rewriteWikiLinks,
  wikiLinksToMarkdown,
  declaredSize,
  hasTextExtension,
  isShowableAsText,
  looksLikeText,
} from '../src/utils';

describe('isMetadataFile', () => {
  it('detects info.json and the search index only at archive root', () => {
    expect(isMetadataFile('info.json')).toBe(true);
    expect(isMetadataFile('_search_index.json')).toBe(true);
    expect(isMetadataFile('Notizen/info.json')).toBe(false);
    expect(isMetadataFile('data.json')).toBe(false);
  });
});

describe('Search helpers', () => {
  it('folds case and accents without changing positions', () => {
    expect(foldForSearch('Ärger über Café')).toBe('arger uber cafe');
    expect(foldForSearch('Straße İ')).toHaveLength('Straße İ'.length);
  });

  it('splits a query into words, keeps quoted phrases together', () => {
    expect(parseSearchQuery('Hotel  BUCHUNG hotel')).toEqual(['hotel', 'buchung']);
    expect(parseSearchQuery('"New York" Flug')).toEqual(['new york', 'flug']);
    expect(parseSearchQuery('  ')).toEqual([]);
  });

  it('finds files containing all words in any order, accents ignored', () => {
    const text = 'Anreise\nDie Buchung für das Hotel ist bestätigt.\nRückflug am Freitag';
    expect(searchDocument('Reise.md', text, parseSearchQuery('hotel buchung'))).not.toBeNull();
    expect(searchDocument('Reise.md', text, parseSearchQuery('bestatigt rueck'))).toBeNull();
    expect(searchDocument('Reise.md', text, parseSearchQuery('bestatigt ruckflug'))?.matchCount).toBe(2);
    expect(searchDocument('Reise.md', text, parseSearchQuery('hotel taxi'))).toBeNull();
  });

  it('counts the file name as a match and ranks it higher', () => {
    const terms = parseSearchQuery('hotel');
    const byName = searchDocument('assets/Hotel.pdf', 'Rechnung', terms)!;
    const byText = searchDocument('Notiz.md', 'Das Hotel war gut', terms)!;
    expect(byName.matchCount).toBe(0);
    expect([byText, byName].sort(compareSearchHits).map((h) => h.path)).toEqual(['assets/Hotel.pdf', 'Notiz.md']);
  });

  it('counts folder and archive name as matches, ranked below the text', () => {
    const terms = parseSearchQuery('mallorca mietwagen');
    const inArchive = searchDocument('assets/Vermietung.md', 'Mietwagen ab Palma', terms, undefined, 3, 'Reisen/2025 Mallorca')!;
    expect(inArchive).not.toBeNull();
    expect(searchDocument('Vermietung.md', 'Mietwagen ab Palma', terms)).toBeNull();
    expect(searchDocument('Mallorca/Vermietung.md', 'Mietwagen', terms)).not.toBeNull();
    const inText = searchDocument('Notiz.md', 'Mietwagen auf Mallorca', terms)!;
    expect([inArchive, inText].sort(compareSearchHits)[0].path).toBe('Notiz.md');
  });

  it('gives passages with the most different words first', () => {
    const text = 'Hotel A\nnichts\nHotel und Buchung\nBuchung B';
    const hit = searchDocument('x.md', text, parseSearchQuery('hotel buchung'))!;
    expect(hit.excerpts).toEqual(['Hotel und Buchung', 'Hotel A', 'Buchung B']);
  });

  it('cuts long lines (e.g. PDF pages) around the match', () => {
    const text = 'x'.repeat(500) + ' Rechnung ' + 'y'.repeat(500);
    const [excerpt] = searchDocument('a.pdf', text, ['rechnung'])!.excerpts;
    expect(excerpt.startsWith('…')).toBe(true);
    expect(excerpt.endsWith('…')).toBe(true);
    expect(excerpt).toContain('Rechnung');
    expect(excerpt.length).toBeLessThan(170);
  });

  it('highlights several words, also with accents', () => {
    expect(highlightTerms('Café und Hotel', parseSearchQuery('hotel cafe'))).toEqual([
      { text: 'Café', match: true },
      { text: ' und ', match: false },
      { text: 'Hotel', match: true },
    ]);
  });

  it('splits a line into plain and highlighted segments', () => {
    expect(highlightSegments('Foo bar foo', 'foo')).toEqual([
      { text: 'Foo', match: true },
      { text: ' bar ', match: false },
      { text: 'foo', match: true },
    ]);
  });

  it('keeps HTML from archived text as plain text (no markup injection)', () => {
    const segments = highlightSegments('<img src=x onerror=alert(1)> Rechnung', 'rechnung');
    expect(segments).toEqual([
      { text: '<img src=x onerror=alert(1)> ', match: false },
      { text: 'Rechnung', match: true },
    ]);
  });

  it('shortens long lines around the first match', () => {
    const line = 'a'.repeat(200) + 'TREFFER' + 'b'.repeat(200);
    const segments = highlightSegments(line, 'treffer');
    const joined = segments.map((s) => s.text).join('');
    expect(joined.startsWith('...')).toBe(true);
    expect(joined.endsWith('...')).toBe(true);
    expect(joined.length).toBeLessThan(120);
    expect(segments.filter((s) => s.match).map((s) => s.text)).toEqual(['TREFFER']);
  });

  it('escapes HTML special characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});

describe('File list order and initial file', () => {
  it('sorts like the file tree: folders first, then files, alphabetically', () => {
    const paths = ['b.md', 'Ordner/z.md', 'a.pdf', 'Ordner/Unter/x.md', 'Archiv/y.md'];
    expect([...paths].sort(compareTreeOrder)).toEqual([
      'Archiv/y.md',
      'Ordner/Unter/x.md',
      'Ordner/z.md',
      'a.pdf',
      'b.md',
    ]);
  });

  it('opens the first Markdown file of the list', () => {
    expect(
      pickInitialFile(['40 Essen Linde 1856.md', '20 Fähre.md', '10 Spiekeroog.md', '30 Hotel Künstlerherberge.md'])
    ).toBe('10 Spiekeroog.md');
  });

  it('prefers a top-level Markdown file over files in folders', () => {
    expect(pickInitialFile(['Dokumente/Notiz.md', 'README.md', 'assets/bild.png'])).toBe('README.md');
    expect(pickInitialFile(['text.md', 'assets/Bild.png'])).toBe('text.md');
  });

  it('falls back to Markdown in folders, then to any file, then null', () => {
    expect(pickInitialFile(['scan.pdf', 'B/zwei.md', 'A/eins.md'])).toBe('A/eins.md');
    expect(pickInitialFile(['b.pdf', 'a.png'])).toBe('a.png');
    expect(pickInitialFile([])).toBeNull();
  });
});

describe('rewriteWikiLinks', () => {
  const resolve = (p: string) => (p === 'Bild.png' ? 'assets/Bild.png' : p === 'Notiz' ? 'Ordner/Notiz.md' : null);

  it('rewrites links and embeds, keeping anchors and aliases', () => {
    const input = '![[Bild.png]] und [[Notiz#Abschnitt|Alias]] und [[Notiz]]';
    expect(rewriteWikiLinks(input, resolve)).toBe(
      '![[assets/Bild.png]] und [[Ordner/Notiz.md#Abschnitt|Alias]] und [[Ordner/Notiz.md]]'
    );
  });

  it('keeps links the resolver does not know', () => {
    const input = 'Siehe [[Woanders]] und ![[fremd.pdf|Titel]]';
    expect(rewriteWikiLinks(input, resolve)).toBe(input);
  });
});

describe('planRestore', () => {
  it('restores a single-file bundle next to its assets and skips metadata', () => {
    const items = planRestore(
      ['info.json', '_search_index.json', 'text.md', 'assets/', 'assets/Bild.png', 'assets/Scan.pdf'],
      'Archiv/Reise',
      'Reise'
    );
    expect(items).toEqual([
      { archivePath: 'text.md', vaultPath: 'Archiv/Reise/Reise.md' },
      { archivePath: 'assets/Bild.png', vaultPath: 'Archiv/Reise/Bild.png' },
      { archivePath: 'assets/Scan.pdf', vaultPath: 'Archiv/Reise/Scan.pdf' },
    ]);
  });

  it('keeps the folder structure of folder archives, including a folder named assets', () => {
    const items = planRestore(['README.md', 'assets/bild.png', 'Notizen/TODO.md'], 'Projekt', 'Projekt');
    expect(items.map((i) => i.vaultPath)).toEqual([
      'Projekt/README.md',
      'Projekt/assets/bild.png',
      'Projekt/Notizen/TODO.md',
    ]);
  });
});

describe('createRestoreLinkResolver', () => {
  const items = [
    { archivePath: 'text.md', vaultPath: 'Out/Reise.md' },
    { archivePath: 'assets/Bild.png', vaultPath: 'Out/Bild.png' },
    { archivePath: 'a/Doppelt.md', vaultPath: 'Out/a/Doppelt.md' },
    { archivePath: 'b/Doppelt.md', vaultPath: 'Out/b/Doppelt.md' },
  ];
  const resolve = createRestoreLinkResolver(items);

  it('resolves exact archive paths and paths without .md', () => {
    expect(resolve('assets/Bild.png')).toBe('Out/Bild.png');
    expect(resolve('a/Doppelt')).toBe('Out/a/Doppelt');
  });

  it('resolves original links of single-file bundles by unique file name', () => {
    expect(resolve('Anhänge/Bild.png')).toBe('Out/Bild.png');
    expect(resolve('Bild.png')).toBe('Out/Bild.png');
  });

  it('does not guess when a name is ambiguous or unknown', () => {
    expect(resolve('Doppelt')).toBeNull();
    expect(resolve('Fehlt.png')).toBeNull();
  });
});

describe('Restore of the fixture archive', () => {
  let zip: JSZip;

  beforeAll(async () => {
    zip = await JSZip.loadAsync(fs.readFileSync(path.join(__dirname, 'fixtures', 'Test.textpack')));
  });

  it('restores all content files and no metadata', () => {
    const files = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
    const items = planRestore(files, 'Test', 'Test');
    const targets = items.map((i) => i.vaultPath).sort();
    expect(targets).toEqual([
      'Test/Dokumente/Notiz.md',
      'Test/Dokumente/beispiel.pdf',
      'Test/Notizen/Meeting Notes.md',
      'Test/Notizen/TODO.md',
      'Test/README.md',
      'Test/assets/test-bild.png',
    ]);
  });

  it('points all archive-internal links of README.md to the restored files', async () => {
    const files = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
    const items = planRestore(files, 'Test', 'Test');
    const readme = await zip.files['README.md'].async('string');
    const restored = rewriteWikiLinks(readme, createRestoreLinkResolver(items));

    expect(restored).toContain('[[Test/Notizen/Meeting Notes]]');
    expect(restored).toContain('![[Test/assets/test-bild.png]]');
    expect(restored).toContain('![[Test/Dokumente/beispiel.pdf]]');
  });
});

describe('isConflictingChange', () => {
  it('is no conflict when only other files of the archive changed', () => {
    expect(isConflictingChange('alt', 'alt', 'neu')).toBe(false);
  });

  it('is no conflict when the other side already has our version', () => {
    expect(isConflictingChange('neu', 'alt', 'neu')).toBe(false);
  });

  it('is no conflict when the file was deleted elsewhere (it is saved again)', () => {
    expect(isConflictingChange(null, 'alt', 'neu')).toBe(false);
  });

  it('is a conflict when the file was changed elsewhere differently', () => {
    expect(isConflictingChange('fremd', 'alt', 'neu')).toBe(true);
  });
});

describe('Index file helpers', () => {
  it('fences text so links, tags and tasks are inert', () => {
    expect(fenceText('- [ ] Aufgabe #tag [[Link]]')).toBe('```text\n- [ ] Aufgabe #tag [[Link]]\n```');
  });

  it('uses a longer fence when the text contains code blocks', () => {
    const fenced = fenceText('vorher\n```js\ncode\n```\nnachher');
    expect(fenced.startsWith('````text\n')).toBe(true);
    expect(fenced.endsWith('\n````')).toBe(true);
  });

  it('builds an encoded obsidian:// URI', () => {
    expect(buildOpenUri('Archiv/Reise 2024.textpack', 'Notizen/Tag 1.md')).toBe(
      'obsidian://textpack?archive=Archiv%2FReise%202024.textpack&file=Notizen%2FTag%201.md'
    );
  });
});

describe('Standard Markdown links', () => {
  it('encodes and decodes link targets with spaces, umlauts and brackets', () => {
    const path = 'assets/20 Fähre (neu).md';
    expect(encodeLinkTarget(path)).toBe('assets/20%20Fähre%20%28neu%29.md');
    expect(decodeLinkTarget(encodeLinkTarget(path))).toBe(path);
    expect(decodeLinkTarget('assets/20%20F%C3%A4hre.md')).toBe('assets/20 Fähre.md');
    expect(decodeLinkTarget('<assets/a b.md>')).toBe('assets/a b.md');
  });

  it('rewrites local link targets and keeps URLs, mail links and anchors', () => {
    const resolve = (p: string) => (p === 'bild.png' ? 'assets/bild.png' : p === 'Notiz.md' ? 'assets/Notiz.md' : null);
    const input = '![x](bild.png) [N](Notiz.md#Teil%20A "T") [W](https://x.de/a.md) [M](mailto:a@b.de) [S](#oben)';
    expect(rewriteMarkdownLinks(input, resolve)).toBe(
      '![x](assets/bild.png) [N](assets/Notiz.md#Teil%20A "T") [W](https://x.de/a.md) [M](mailto:a@b.de) [S](#oben)'
    );
  });

  it('converts wiki links of archive files to standard links', () => {
    const resolve = (p: string) =>
      ({ 'Bild.png': 'assets/Bild.png', '20 Fähre': 'assets/20 Fähre.md', 'Scan.pdf': 'assets/Scan.pdf' } as Record<string, string>)[p] ?? null;
    expect(wikiLinksToMarkdown('![[Bild.png|300]] ![[Bild.png|Strand]]', resolve)).toBe(
      '![](assets/Bild.png) ![Strand](assets/Bild.png)'
    );
    expect(wikiLinksToMarkdown('[[20 Fähre]] [[20 Fähre#Rückfahrt|zurück]] ![[Scan.pdf]]', resolve)).toBe(
      '[20 Fähre](assets/20%20Fähre.md) [zurück](assets/20%20Fähre.md#Rückfahrt) ![Scan.pdf](assets/Scan.pdf)'
    );
    expect(wikiLinksToMarkdown('[[Woanders]]', resolve)).toBe('[[Woanders]]');
  });
});

describe('TextBundle standard', () => {
  it('detects compliant archives', () => {
    expect(isTextBundleCompliant(['info.json', '_search_index.json', 'text.md', 'assets/a.png'])).toBe(true);
    expect(isTextBundleCompliant(['text.md', 'Notizen/a.md'])).toBe(false);
    expect(isTextBundleCompliant(['10 Reise.md', '20 Fähre.md'])).toBe(false);
  });

  it('makes the first note text.md, moves the rest to assets/ and keeps existing links', () => {
    const markdown = {
      '10 Mallorca.md': '# Mallorca\n\n- [[20 Flüge]]\n- [[30 Mietwagen|Auto]]\n![[Karte.png]]\n[[Woanders]]',
      '20 Flüge.md': 'Zurück zu [[10 Mallorca]], Ticket ![[Ticket.pdf]]',
      '30 Mietwagen.md': 'Vertrag',
    };
    const result = convertToTextBundle(
      ['info.json', '_search_index.json', '10 Mallorca.md', '20 Flüge.md', '30 Mietwagen.md', 'Karte.png', 'Ticket.pdf'],
      markdown,
      'Mallorca'
    );

    expect(result.mainOriginal).toBe('10 Mallorca.md');
    expect(result.moves).toEqual({
      '10 Mallorca.md': 'text.md',
      '20 Flüge.md': 'assets/20 Flüge.md',
      '30 Mietwagen.md': 'assets/30 Mietwagen.md',
      'Karte.png': 'assets/Karte.png',
      'Ticket.pdf': 'assets/Ticket.pdf',
    });
    expect(isTextBundleCompliant(Object.values(result.moves))).toBe(true);

    const text = result.texts['text.md'];
    expect(text).toContain('- [20 Flüge](assets/20%20Flüge.md)');
    expect(text).toContain('- [Auto](assets/30%20Mietwagen.md)');
    expect(text).toContain('![](assets/Karte.png)');
    expect(text).toContain('[[Woanders]]'); // not in the archive
    // Ticket.pdf is linked from 20 Flüge.md, which text.md links -> not listed again
    expect(text).not.toContain('## Weitere Dateien');

    expect(result.texts['assets/20 Flüge.md']).toBe('Zurück zu [[text.md]], Ticket ![[assets/Ticket.pdf]]');
  });

  it('lists all files in text.md when the note links to none of them', () => {
    const result = convertToTextBundle(['A.md', 'B.md', 'Ordner/C.md', 'scan.pdf'], { 'A.md': 'Text', 'B.md': '', 'Ordner/C.md': '' }, 'X');
    expect(result.texts['text.md']).toBe(
      'Text\n\n## Weitere Dateien\n\n- [C](assets/Ordner/C.md)\n- [B](assets/B.md)\n- [scan.pdf](assets/scan.pdf)\n'
    );
  });

  it('creates text.md when the archive has no note', () => {
    const result = convertToTextBundle(['scan.pdf'], {}, 'Belege 2026');
    expect(result.mainOriginal).toBeNull();
    expect(result.moves).toEqual({ 'scan.pdf': 'assets/scan.pdf' });
    expect(result.texts['text.md']).toBe('# Belege 2026\n\n## Weitere Dateien\n\n- [scan.pdf](assets/scan.pdf)\n');
  });

  it('avoids name clashes with files already in assets/', () => {
    const result = convertToTextBundle(['a.md', 'assets/bild.png', 'bild.png'], { 'a.md': '' }, 'X');
    expect(result.moves['assets/bild.png']).toBe('assets/bild.png');
    expect(result.moves['bild.png']).toBe('assets/bild (2).png');
  });
});

describe('Moving and renaming inside the archive', () => {
  it('points full-path links to the moved file (wiki and standard, encoded, with anchor)', () => {
    const content = [
      '[[assets/20 Flüge.md]] [[assets/20 Flüge#Rückflug|zurück]] ![[assets/20 Flüge.md]]',
      '[Flüge](assets/20%20Flüge.md) [R](assets/20%20Flüge.md#R%C3%BCckflug)',
      '[[20 Flüge]] [andere](assets/30%20Auto.md)',
    ].join('\n');
    expect(retargetLinks(content, 'assets/20 Flüge.md', 'assets/Reise/20 Flüge.md')).toBe(
      [
        '[[assets/Reise/20 Flüge.md]] [[assets/Reise/20 Flüge#Rückflug|zurück]] ![[assets/Reise/20 Flüge.md]]',
        '[Flüge](assets/Reise/20%20Flüge.md) [R](assets/Reise/20%20Flüge.md#Rückflug)',
        '[[20 Flüge]] [andere](assets/30%20Auto.md)', // name-only links still resolve after a move
      ].join('\n')
    );
  });

  it('changes name-only links on a rename', () => {
    expect(retargetLinks('[[Alt]] ![[bild.png|200]] [b](bild.png)', 'Alt.md', 'Neu.md')).toBe('[[Neu]] ![[bild.png|200]] [b](bild.png)');
    expect(retargetLinks('![[bild.png|200]] [b](bild.png)', 'assets/bild.png', 'assets/foto.png')).toBe(
      '![[foto.png|200]] [b](foto.png)'
    );
  });

  it('lists folders and cleans typed folder names', () => {
    expect(listFolders(['a.md', 'assets/x.png', 'assets/Reise/y.md'])).toEqual(['assets', 'assets/Reise']);
    expect(parentFolder('assets/Reise/y.md')).toBe('assets/Reise');
    expect(parentFolder('a.md')).toBe('');
    expect(normalizeFolderPath(' /Reise/ Belege/ ')).toBe('Reise/Belege');
    expect(normalizeFolderPath('../x')).toBeNull();
    expect(normalizeFolderPath('')).toBe('');
  });
});

describe('Folders inside the archive', () => {
  const files = ['a.md', 'Reise/b.md', 'Reise/Belege/c.pdf', 'Reise2/d.md'];

  it('knows which files are inside a folder', () => {
    expect(files.filter((p) => isInFolder(p, 'Reise'))).toEqual(['Reise/b.md', 'Reise/Belege/c.pdf']);
    expect(files.filter((p) => isInFolder(p, ''))).toEqual(files);
  });

  it('plans moving and renaming a folder', () => {
    expect(planFolderMove(files, 'Reise', 'Archiv/Reise')).toEqual([
      ['Reise/b.md', 'Archiv/Reise/b.md'],
      ['Reise/Belege/c.pdf', 'Archiv/Reise/Belege/c.pdf'],
    ]);
    expect(planFolderMove(files, 'Reise/Belege', 'Belege')).toEqual([['Reise/Belege/c.pdf', 'Belege/c.pdf']]);
  });

  it('refuses to move a folder into itself', () => {
    expect(planFolderMove(files, 'Reise', 'Reise/Belege/Reise')).toBeNull();
    expect(planFolderMove(files, 'Reise', 'Reise')).toBeNull();
  });

  it('validates typed names and cleans names of added files', () => {
    expect(validateName('  Belege 2026 ')).toBe('Belege 2026');
    expect(validateName('a/b')).toBeNull();
    expect(validateName('')).toBeNull();
    expect(sanitizeFileName('Rechnung #12 [Kopie].pdf')).toBe('Rechnung -12 -Kopie-.pdf');
  });

  it('finds a free name for added files', () => {
    const existing = new Set(['Reise/scan.pdf', 'Reise/scan (2).pdf']);
    expect(uniquePath('Reise/scan.pdf', (p) => existing.has(p))).toBe('Reise/scan (3).pdf');
    expect(uniquePath('Reise/neu.pdf', (p) => existing.has(p))).toBe('Reise/neu.pdf');
    expect(uniquePath('README', (p) => p === 'README')).toBe('README (2)');
  });
});

describe('Attachments in notes', () => {
  it('stores attachments in assets/ for TextBundles, otherwise next to the note', () => {
    expect(attachmentFolder('text.md', false)).toBe('assets');
    expect(attachmentFolder('assets/20 Flüge.md', true)).toBe('assets');
    expect(attachmentFolder('Reise/Notiz.md', false)).toBe('Reise');
    expect(attachmentFolder('Notiz.md', false)).toBe('');
  });

  it('builds wiki embeds/links and standard links', () => {
    expect(attachmentLink('Reise/Foto 1.png', false)).toBe('![[Reise/Foto 1.png]]');
    expect(attachmentLink('Ticket.pdf', false)).toBe('![[Ticket.pdf]]');
    expect(attachmentLink('Reise/Notiz.md', false)).toBe('[[Reise/Notiz]]');
    expect(attachmentLink('daten.xlsx', false)).toBe('[[daten.xlsx]]');
    expect(attachmentLink('assets/Foto 1.png', true)).toBe('![](assets/Foto%201.png)');
    expect(attachmentLink('assets/Ticket.pdf', true)).toBe('![Ticket.pdf](assets/Ticket.pdf)');
    expect(attachmentLink('assets/20 Flüge.md', true)).toBe('[20 Flüge](assets/20%20Flüge.md)');
  });

  it('names pasted screenshots like Obsidian', () => {
    const now = new Date(2026, 10, 23, 14, 55, 1);
    expect(pastedFileName('image.png', now)).toBe('Pasted image 20261123145501.png');
    expect(pastedFileName('Rechnung.pdf', now)).toBe('Rechnung.pdf');
  });

  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(formatBytes(655019)).toBe('639,7 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 MB');
  });
});

describe('Links inside tables ([[target\|alias]])', () => {
  const resolve = (p: string) => (p.endsWith('Flug XY123') ? 'assets/Flüge/Flug XY123.md' : p === 'pass.png' ? 'assets/pass.png' : null);

  it('keeps the escaped separator when rewriting wiki links', () => {
    expect(rewriteWikiLinks('| [[dates/USA/Flug XY123\|Tickets]] |', resolve)).toBe('| [[assets/Flüge/Flug XY123.md\|Tickets]] |');
  });

  it('converts table links to standard links with the alias as text', () => {
    expect(wikiLinksToMarkdown('| [[dates/USA/Flug XY123\|Tickets]] | ![[pass.png\|200]] |', resolve)).toBe(
      '| [Tickets](assets/Flüge/Flug%20XY123.md) | ![](assets/pass.png) |'
    );
  });

  it('retargets table links when a file is moved', () => {
    expect(retargetLinks('| [[assets/a.md\|A]] |', 'assets/a.md', 'assets/x/a.md')).toBe('| [[assets/x/a.md\|A]] |');
  });
});

describe('Refreshing a converted archive', () => {
  const textMd = [
    '| [[dates/USA/Flug XY123\|Tickets]] |',
    '',
    '## Weitere Dateien',
    '',
    '- [Flug XY123](assets/Fl%C3%BCge/Flug%20XY123.md)',
    '- [scan.pdf](assets/scan.pdf)',
    '',
  ].join('\n');
  const paths = ['info.json', 'text.md', 'assets/Flüge/Flug XY123.md', 'assets/scan.pdf'];

  it('reads and strips the generated list', () => {
    expect(listedFiles(textMd)).toEqual(['assets/Flüge/Flug XY123.md', 'assets/scan.pdf']);
    expect(stripGeneratedFileList(textMd)).toBe('| [[dates/USA/Flug XY123\|Tickets]] |\n');
    expect(stripGeneratedFileList('Text\n\n## Weitere Dateien\n\nFreier Text')).toBe('Text\n\n## Weitere Dateien\n\nFreier Text');
  });

  it('converts overlooked links and lists only files not linked above', () => {
    const result = convertToTextBundle(paths, { 'text.md': textMd, 'assets/Flüge/Flug XY123.md': '' }, 'USA');
    expect(Object.values(result.moves).sort()).toEqual(['assets/Flüge/Flug XY123.md', 'assets/scan.pdf', 'text.md']);
    expect(result.texts['text.md']).toBe(
      '| [Tickets](assets/Flüge/Flug%20XY123.md) |\n\n## Weitere Dateien\n\n- [scan.pdf](assets/scan.pdf)\n'
    );
  });

  it('is stable when refreshed again', () => {
    const first = convertToTextBundle(paths, { 'text.md': textMd, 'assets/Flüge/Flug XY123.md': '' }, 'USA');
    const second = convertToTextBundle(paths, { 'text.md': first.texts['text.md'], 'assets/Flüge/Flug XY123.md': '' }, 'USA');
    expect(second.texts['text.md']).toBe(first.texts['text.md']);
  });
});

describe('List of further files', () => {
  it('leaves out files linked from other notes and lists only what cannot be reached', () => {
    const result = convertToTextBundle(
      ['Reise.md', 'Flug/Flug.md', 'Flug/ticket.pdf', 'Hotel/Hotel.md', 'Hotel/rechnung.pdf', 'scan.pdf'],
      {
        'Reise.md': '[[Flug]]',
        'Flug/Flug.md': '![[ticket.pdf]]',
        'Hotel/Hotel.md': '![[rechnung.pdf]]',
      },
      'Reise'
    );
    // Flug + ticket reachable via text.md; Hotel not -> listed, its PDF is reachable through it
    expect(listedFiles(result.texts['text.md'])).toEqual(['assets/Hotel/Hotel.md', 'assets/scan.pdf']);
  });

  it('lists the note that links another unlinked note, not both', () => {
    const result = convertToTextBundle(['a.md', 'B.md', 'C.md'], { 'a.md': '', 'B.md': '', 'C.md': '[[B]]' }, 'X');
    expect(listedFiles(result.texts['text.md'])).toEqual(['assets/C.md']);
  });
});

describe('Links with parentheses and old names', () => {
  it('reads link targets with unencoded parentheses (as Obsidian writes them)', () => {
    const resolve = (p: string) => (p.endsWith('Voucher.pdf') ? 'assets/Mietwagen (Flughafen)/attachments/Voucher.pdf' : null);
    expect(rewriteMarkdownLinks('![](dates/USA/Mietwagen%20(Flughafen)/attachments/Voucher.pdf)', resolve)).toBe(
      '![](assets/Mietwagen%20%28Flughafen%29/attachments/Voucher.pdf)'
    );
  });

  it('points links to the old name of text.md to text.md when refreshing', () => {
    const result = convertToTextBundle(
      ['text.md', 'assets/Flug.md'],
      { 'text.md': '[[Flug]]', 'assets/Flug.md': '[USA](dates/USA/USA%20(2024).md)' },
      'USA',
      [['USA (2024).md', 'text.md']]
    );
    expect(result.texts['assets/Flug.md']).toBe('[USA](text.md)');
  });
});

describe('.textpack <-> .textbundle', () => {
  it('maps archive and bundle paths', () => {
    expect(bundlePathForArchive('Termine/Reise 2024.textpack')).toBe('Termine/Reise 2024.textbundle');
    expect(archivePathForBundle('Termine/Reise 2024.textbundle')).toBe('Termine/Reise 2024.textpack');
  });

  it('keeps a standard archive as it is', () => {
    const layout = planStandardLayout(
      ['info.json', '_search_index.json', 'text.md', 'assets/a.png'],
      ['assets/', 'assets/leer/'],
      { 'text.md': '![](assets/a.png)' },
      'X',
      { version: 2, 'net.example': { a: 1 } }
    );
    expect(layout.entries).toEqual([
      { path: 'text.md', source: 'text.md' },
      { path: 'assets/a.png', source: 'assets/a.png' },
    ]);
    expect(layout.folders).toEqual(['assets', 'assets/leer']);
    expect(layout.info).toEqual({ version: 2, 'net.example': { a: 1 } });
  });

  it('standardizes a folder archive and remembers the original name', () => {
    const layout = planStandardLayout(
      ['info.json', '10 Reise.md', '20 Flug.md', 'scan.pdf'],
      ['Leer/'],
      { '10 Reise.md': '[[20 Flug]]', '20 Flug.md': '![[scan.pdf]]' },
      'Reise',
      { version: 2 }
    );
    const byPath = Object.fromEntries(layout.entries.map((e) => [e.path, e]));
    expect(Object.keys(byPath).sort()).toEqual(['assets/20 Flug.md', 'assets/scan.pdf', 'text.md']);
    expect(byPath['text.md'].text).toBe('[20 Flug](assets/20%20Flug.md)');
    expect(byPath['assets/scan.pdf']).toEqual({ path: 'assets/scan.pdf', source: 'scan.pdf' });
    expect(layout.folders).toEqual(['assets/Leer']);
    expect(layout.info['com.obsidian.textpack']).toEqual({ version: 1, originalTextName: '10 Reise.md' });
  });
});

describe('File list heading in the app language', () => {
  it('writes the given heading and recognizes both languages when refreshing', () => {
    const en = convertToTextBundle(['a.md', 'b.pdf'], { 'a.md': 'Text' }, 'X', [], 'Further files');
    expect(en.texts['text.md']).toBe('Text\n\n## Further files\n\n- [b.pdf](assets/b.pdf)\n');
    expect(listedFiles(en.texts['text.md'])).toEqual(['assets/b.pdf']);
    // switching to German replaces the English list instead of adding a second one
    const de = convertToTextBundle(['text.md', 'assets/b.pdf'], { 'text.md': en.texts['text.md'] }, 'X', [], 'Weitere Dateien');
    expect(de.texts['text.md']).toBe('Text\n\n## Weitere Dateien\n\n- [b.pdf](assets/b.pdf)\n');
  });
});

describe('Crafted archive paths (zip slip)', () => {
  it('accepts normal paths, also with ":" in names', () => {
    expect(isSafeArchivePath('text.md')).toBe(true);
    expect(isSafeArchivePath('assets/Fwd: Bestätigung (2).pdf')).toBe(true);
    expect(isSafeArchivePath('assets/Leer/')).toBe(true);
  });

  it('rejects paths that could leave the target folder', () => {
    for (const p of ['../x.md', 'a/../../x.md', '/etc/passwd', '..\\..\\win.txt', 'C:/x.txt', 'a//b.md', './x.md', 'a/\u0000.md', '']) {
      expect(isSafeArchivePath(p)).toBe(false);
    }
  });

  it('never restores crafted entries', () => {
    const items = planRestore(['text.md', '/etc/abs.txt', '..\\evil.js', 'assets/ok.png'], 'Out', 'Out');
    expect(items.map((i) => i.vaultPath)).toEqual(['Out/Out.md', 'Out/ok.png']);
  });
});

describe('Text preview', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it('knows text extensions', () => {
    expect(hasTextExtension('assets/Daten.CSV')).toBe(true);
    expect(hasTextExtension('notiz.txt')).toBe(true);
    expect(hasTextExtension('assets/Fotos.zip')).toBe(false);
    expect(hasTextExtension('assets/Brief.docx')).toBe(false);
    expect(hasTextExtension('assets/LICENSE')).toBe(false);
  });

  it('recognises text by its content', () => {
    expect(looksLikeText(bytes('Zeile 1\r\n\tZeile 2 mit Umlauten: äöü\n'))).toBe(true);
    expect(looksLikeText(new Uint8Array(0))).toBe(true);
    expect(looksLikeText(new Uint8Array([0x47, 0x72, 0xfc, 0xdf, 0x65]))).toBe(true); // Latin-1
    expect(looksLikeText(new Uint8Array([0x50, 0x4b, 3, 4, 20, 0, 0, 0]))).toBe(false); // zip header
    expect(looksLikeText(Uint8Array.from({ length: 4096 }, (_, i) => 1 + ((i * 37) % 255)))).toBe(false);
  });

  it('shows known and text-like files, but no zip archives', async () => {
    const zip = new JSZip();
    zip.file('inner.txt', 'x'.repeat(1000));
    const nested = await zip.generateAsync({ type: 'uint8array' });
    expect(isShowableAsText('assets/Fotos.zip', nested)).toBe(false);
    expect(isShowableAsText('assets/README', bytes('Hallo'))).toBe(true);
    expect(isShowableAsText('assets/export.csv', bytes('a;b\n1;2\n'))).toBe(true);
  });

  it('reads the unpacked size of a loaded entry without unpacking it', async () => {
    const zip = new JSZip();
    zip.file('assets/gross.bin', new Uint8Array(3 * 1024 * 1024));
    expect(declaredSize(zip.files['assets/gross.bin'])).toBeNull(); // just added
    const loaded = await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(declaredSize(loaded.files['assets/gross.bin'])).toBe(3 * 1024 * 1024);
  });
});

describe('Executable files', () => {
  it('detects files the system would run', () => {
    expect(isExecutableFile('assets/rechnung.pdf.exe')).toBe(true);
    expect(isExecutableFile('Install.command')).toBe(true);
    expect(isExecutableFile('seite.html')).toBe(true);
    expect(isExecutableFile('assets/Rechnung.pdf')).toBe(false);
    expect(isExecutableFile('bild.PNG')).toBe(false);
    expect(isExecutableFile('.bashrc')).toBe(false);
  });
});
