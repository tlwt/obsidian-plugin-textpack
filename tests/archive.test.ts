import JSZip from 'jszip';
import * as fs from 'fs';
import * as path from 'path';

describe('TextPack Archive', () => {
  let testArchive: Buffer;
  let zip: JSZip;

  beforeAll(async () => {
    const fixturePath = path.join(__dirname, 'fixtures', 'Test.textpack');
    testArchive = fs.readFileSync(fixturePath);
    zip = await JSZip.loadAsync(testArchive);
  });

  describe('Archive Structure', () => {
    it('should contain info.json', () => {
      expect(zip.files['info.json']).toBeDefined();
    });

    it('should contain search index', () => {
      expect(zip.files['_search_index.json']).toBeDefined();
    });

    it('should have correct info.json format', async () => {
      const content = await zip.files['info.json'].async('string');
      const info = JSON.parse(content);

      expect(info.version).toBe(2);
      expect(info.type).toBe('net.daringfireball.markdown');
      expect(info.creatorIdentifier).toBe('com.obsidian.textpack');
    });

    it('should contain markdown files', () => {
      const mdFiles = Object.keys(zip.files).filter(f => f.endsWith('.md'));
      expect(mdFiles.length).toBeGreaterThan(0);
      expect(mdFiles).toContain('README.md');
    });

    it('should preserve folder structure', () => {
      const folders = Object.keys(zip.files).filter(f => f.includes('/'));
      expect(folders.length).toBeGreaterThan(0);
      expect(folders.some(f => f.startsWith('Notizen/'))).toBe(true);
      expect(folders.some(f => f.startsWith('Dokumente/'))).toBe(true);
    });
  });

  describe('Search Index', () => {
    let searchIndex: Record<string, string>;

    beforeAll(async () => {
      const content = await zip.files['_search_index.json'].async('string');
      searchIndex = JSON.parse(content);
    });

    it('should index markdown files', () => {
      expect(searchIndex['README.md']).toBeDefined();
      expect(searchIndex['Notizen/Meeting Notes.md']).toBeDefined();
    });

    it('should contain searchable text', () => {
      expect(searchIndex['README.md']).toContain('Test');
      expect(searchIndex['Notizen/Meeting Notes.md']).toContain('Meeting');
    });
  });

  describe('Markdown Content', () => {
    it('should have valid markdown in README', async () => {
      const content = await zip.files['README.md'].async('string');

      expect(content).toContain('# Test Archiv');
      expect(content).toContain('---'); // frontmatter
    });

    it('should contain internal links', async () => {
      const content = await zip.files['README.md'].async('string');

      expect(content).toContain('[[');
      expect(content).toContain('![[');
    });

    it('should have frontmatter', async () => {
      const content = await zip.files['README.md'].async('string');

      expect(content.startsWith('---')).toBe(true);
      expect(content).toContain('title:');
      expect(content).toContain('date:');
    });
  });

  describe('Assets', () => {
    it('should contain image files', () => {
      const imageFiles = Object.keys(zip.files).filter(f =>
        f.endsWith('.png') || f.endsWith('.jpg') || f.endsWith('.jpeg')
      );
      expect(imageFiles.length).toBeGreaterThan(0);
    });

    it('should contain PDF files', () => {
      const pdfFiles = Object.keys(zip.files).filter(f => f.endsWith('.pdf'));
      expect(pdfFiles.length).toBeGreaterThan(0);
    });

    it('should have valid PNG data', async () => {
      const pngFile = Object.keys(zip.files).find(f => f.endsWith('.png'));
      if (pngFile) {
        const data = await zip.files[pngFile].async('arraybuffer');
        const bytes = new Uint8Array(data);

        // PNG magic bytes
        expect(bytes[0]).toBe(0x89);
        expect(bytes[1]).toBe(0x50); // P
        expect(bytes[2]).toBe(0x4E); // N
        expect(bytes[3]).toBe(0x47); // G
      }
    });
  });
});

describe('Link Resolution', () => {
  it('should resolve relative links', () => {
    const resolveLink = (link: string, currentFile: string): string => {
      if (link.startsWith('/')) return link.slice(1);
      if (link.startsWith('../')) {
        const parts = currentFile.split('/');
        parts.pop(); // remove filename
        parts.pop(); // go up one level
        return [...parts, link.replace('../', '')].join('/');
      }
      const dir = currentFile.includes('/')
        ? currentFile.substring(0, currentFile.lastIndexOf('/'))
        : '';
      return dir ? `${dir}/${link}` : link;
    };

    expect(resolveLink('file.md', 'folder/current.md')).toBe('folder/file.md');
    expect(resolveLink('../file.md', 'folder/sub/current.md')).toBe('folder/file.md');
    expect(resolveLink('sub/file.md', 'current.md')).toBe('sub/file.md');
  });
});

describe('Archive Modification', () => {
  let zip: JSZip;

  beforeEach(async () => {
    const fixturePath = path.join(__dirname, 'fixtures', 'Test.textpack');
    const testArchive = fs.readFileSync(fixturePath);
    zip = await JSZip.loadAsync(testArchive);
  });

  it('should allow adding new files', async () => {
    zip.file('new-file.md', '# New File\n\nContent here.');

    const files = Object.keys(zip.files);
    expect(files).toContain('new-file.md');
  });

  it('should allow removing files', async () => {
    zip.remove('README.md');

    expect(zip.files['README.md']).toBeUndefined();
  });

  it('should allow renaming files', async () => {
    const content = await zip.files['README.md'].async('string');
    zip.remove('README.md');
    zip.file('RENAMED.md', content);

    expect(zip.files['README.md']).toBeUndefined();
    expect(zip.files['RENAMED.md']).toBeDefined();
  });

  it('should update links when renaming', async () => {
    const oldPath = 'Notizen/Meeting Notes.md';
    const newPath = 'Notizen/Meetings.md';

    // Get content that links to the old file
    let readme = await zip.files['README.md'].async('string');

    // Simulate link update
    readme = readme.replace(
      /\[\[Notizen\/Meeting Notes\]\]/g,
      '[[Notizen/Meetings]]'
    );

    // Update the archive
    const content = await zip.files[oldPath].async('string');
    zip.remove(oldPath);
    zip.file(newPath, content);
    zip.file('README.md', readme);

    // Verify
    expect(zip.files[newPath]).toBeDefined();
    const updatedReadme = await zip.files['README.md'].async('string');
    expect(updatedReadme).toContain('[[Notizen/Meetings]]');
  });

  it('should regenerate archive', async () => {
    zip.file('test.md', '# Test');

    const newArchive = await zip.generateAsync({ type: 'nodebuffer' });
    const reloaded = await JSZip.loadAsync(newArchive);

    expect(reloaded.files['test.md']).toBeDefined();
  });
});
